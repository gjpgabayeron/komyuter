#!/usr/bin/env node
// Railway-native data-plane probe: proves a target environment's
// Postgres is reachable, has PostGIS, matches the migration chain in
// db/migrations, and carries a seeded Super Admin owner. Replaces the
// retired Supabase-era probe (dashboard auth policy, project refs).
//
// Usage: node deploy/check-data-plane.mjs [--env <name>] [--dir <path>]
// Environment selection mirrors deploy/db-migrate.mjs:
// - --env, else EXPECTED_ENVIRONMENT, else RAILWAY_ENVIRONMENT_NAME
// - EXPECTED_ENVIRONMENT and RAILWAY_ENVIRONMENT_NAME must agree when
//   both are set
// - env=local autoloads apps/server/.env when DATABASE_URL is unset
//
// Each check prints one JSON line {check, ok, detail}; the last line is
// the summary. Exit 0 = every check passed, 1 = a check failed,
// 2 = usage/refusal. No secret is ever printed.

import { createRequire } from "node:module";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

let pg;
try {
  pg = createRequire(import.meta.url)("pg");
} catch {
  // Repo layout (apps/server/node_modules) and image layout
  // (/app/server/node_modules) anchor `pg` differently.
  let lastErr;
  for (const anchor of [
    "../apps/server/package.json",
    "../server/package.json",
  ]) {
    try {
      pg = createRequire(new URL(anchor, import.meta.url))("pg");
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!pg) throw lastErr;
}

const DEFAULT_DIR = fileURLToPath(new URL("../db/migrations", import.meta.url));
const ENVIRONMENTS = ["local", "staging", "production"];

export class UsageError extends Error {}

export function parseArgs(argv) {
  const args = {
    envName: null,
    dir: process.env.MIGRATIONS_DIR ?? DEFAULT_DIR,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (arg === "--env" || arg === "--dir") {
      const value = argv[++i];
      if (!value) throw new UsageError(`${arg} requires a value`);
      if (arg === "--env") args.envName = value;
      else args.dir = value;
    } else {
      throw new UsageError(`unknown argument: ${arg}`);
    }
  }
  return args;
}

export function validateEnvIdentity({ envName, expectedEnv, railwayEnv }) {
  const expected = envName ?? expectedEnv ?? railwayEnv ?? null;
  if (!expected) {
    throw new UsageError(
      "environment is required: pass --env, or set EXPECTED_ENVIRONMENT / RAILWAY_ENVIRONMENT_NAME",
    );
  }
  if (!ENVIRONMENTS.includes(expected)) {
    throw new UsageError(
      `environment must be one of ${ENVIRONMENTS.join(", ")} (got "${expected}")`,
    );
  }
  if (expectedEnv && railwayEnv && expectedEnv !== railwayEnv) {
    throw new UsageError(
      `Environment mismatch: EXPECTED_ENVIRONMENT=${expectedEnv} but RAILWAY_ENVIRONMENT_NAME=${railwayEnv}`,
    );
  }
  return { envName: expected };
}

export function listChainFiles(dir) {
  return readdirSync(dir)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();
}

export function planParity(chainFiles, appliedNames) {
  const applied = new Set(appliedNames);
  const chain = new Set(chainFiles);
  return {
    pending: chainFiles.filter((name) => !applied.has(name)),
    unknown: appliedNames.filter((name) => !chain.has(name)),
  };
}

export function parityVerdict(chainFiles, appliedNames) {
  if (chainFiles.length === 0) {
    return { ok: false, detail: "chain is empty: no migration files found" };
  }
  const { pending, unknown } = planParity(chainFiles, appliedNames);
  const ok = pending.length === 0 && unknown.length === 0;
  return {
    ok,
    detail: ok
      ? `${appliedNames.length} applied, chain head ${chainFiles.at(-1)}`
      : `pending=[${pending.join(", ")}] unknown=[${unknown.join(", ")}]`,
  };
}

function isLoopbackHost(host) {
  const h = host.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

function autoloadLocalEnv(envName) {
  if (envName !== "local" || process.env.DATABASE_URL) return;
  try {
    process.loadEnvFile(
      fileURLToPath(new URL("../apps/server/.env", import.meta.url)),
    );
  } catch {
    // Optional: the DATABASE_URL check below refuses with a clear name.
  }
}

async function probe({ connectionString, chainFiles }) {
  const checks = [];
  const record = (check, ok, detail) => checks.push({ check, ok, detail });
  const url = new URL(connectionString);
  const ssl = isLoopbackHost(url.hostname)
    ? false
    : { rejectUnauthorized: false };
  const client = new pg.Client({ connectionString, ssl });
  try {
    await client.connect();
    record("reachability", true, `${url.hostname}/${url.pathname.slice(1)}`);
  } catch (err) {
    record("reachability", false, err.message);
    return checks;
  }
  try {
    const { rows } = await client.query("select postgis_version() as v");
    record("postgis", Boolean(rows[0]?.v), rows[0]?.v ?? "no PostGIS version");
  } catch (err) {
    record("postgis", false, err.message);
  }
  try {
    const { rows } = await client.query(
      "select to_regclass('public.schema_migrations') as t",
    );
    if (!rows[0]?.t) {
      record(
        "migration-parity",
        false,
        `schema_migrations missing; ${chainFiles.length} chain file(s) pending`,
      );
    } else {
      const applied = (
        await client.query("select name from schema_migrations order by name")
      ).rows.map((r) => r.name);
      const verdict = parityVerdict(chainFiles, applied);
      record("migration-parity", verdict.ok, verdict.detail);
    }
  } catch (err) {
    record("migration-parity", false, err.message);
  }
  try {
    const { rows } = await client.query(
      `select count(*)::int as n from admin_users a
       join "user" u on u.id = a.user_id where a.is_super_admin`,
    );
    record("seeded-owner", rows[0].n >= 1, `${rows[0].n} super admin(s)`);
  } catch (err) {
    record("seeded-owner", false, err.message);
  }
  await client.end().catch(() => {});
  return checks;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(JSON.stringify({ step: "USAGE", message: err.message }));
      process.exit(2);
    }
    throw err;
  }
  if (args.help) {
    console.log(
      "Usage: node deploy/check-data-plane.mjs [--env <local|staging|production>] [--dir <path>]",
    );
    return;
  }

  let selection;
  try {
    selection = validateEnvIdentity({
      envName: args.envName,
      expectedEnv: process.env.EXPECTED_ENVIRONMENT,
      railwayEnv: process.env.RAILWAY_ENVIRONMENT_NAME,
    });
  } catch (err) {
    console.error(JSON.stringify({ step: "USAGE", message: err.message }));
    process.exit(2);
  }

  autoloadLocalEnv(selection.envName);
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error(
      JSON.stringify({ step: "USAGE", message: "DATABASE_URL is required" }),
    );
    process.exit(2);
  }
  if (!existsSync(args.dir)) {
    console.error(
      JSON.stringify({
        step: "USAGE",
        message: `migrations directory not found: ${args.dir}`,
      }),
    );
    process.exit(2);
  }
  const chainFiles = listChainFiles(args.dir);
  console.log(
    JSON.stringify({
      step: "TARGET",
      env: selection.envName,
      chainFiles: chainFiles.length,
    }),
  );
  const checks = await probe({
    connectionString,
    chainFiles,
  });
  for (const check of checks) console.log(JSON.stringify(check));
  const ok = checks.every((c) => c.ok);
  console.log(
    JSON.stringify({ step: "CHECK_DATA_PLANE", ok, checks: checks.length }),
  );
  process.exit(ok ? 0 : 1);
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch((err) => {
    console.error(JSON.stringify({ step: "FATAL", message: err.message }));
    process.exit(1);
  });
}
