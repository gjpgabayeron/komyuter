#!/usr/bin/env node
// Shared SQL migration runner (plan T010, ADR-0035).
//
// One runner for every context that applies the chain in
// `supabase/migrations/` (moving to `db/migrations/` in PR-C): local dev,
// the integration harness later, and the deploy pre-flight. Ordered files,
// one transaction per file (the history row commits with the migration),
// and an environment guard that must pass before anything connects.
//
// Guards, all fail-stop before the relevant step runs:
// - --env <local|staging|production> (or DB_MIGRATE_ENV) is required, and
//   production additionally requires --confirm-production.
// - --env local asserts a loopback DATABASE_URL host: the local runner must
//   never be pointed at a deployed database by a copied `.env`.
// - An applied migration missing from the directory, a checksum drift
//   against the recorded history, or a pending file sorting before the
//   last applied migration (out-of-order apply) aborts the run.
//
// Lifecycle (explicit FSM; FAILED is entered only through transition()):
//   INIT → LOADING → CONNECTING → HISTORY_READY → PLANNED → APPLYING → DONE
// Usage errors (bad flags, guard violations) exit 2 before the machine
// starts; step failures record FAILED and exit 1.
//
// Local shim: on bare Postgres the chain's 0002 references "auth"."users"
// and 0006 expects the `anon`/`authenticated` roles Supabase pre-creates.
// With --env local the runner idempotently creates exactly those two
// objects (roles, the auth schema, and a stub auth.users table) after the
// history table is ready. The shim retires in PR-C with the Supabase schema.
//
// Usage: node deploy/db-migrate.mjs --env <name> [--dir <path>]
//        [--attempts <n>] [--dry-run] [--confirm-production]

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
let pg;

export class UsageError extends Error {}

const USAGE = [
  "Usage: node deploy/db-migrate.mjs --env <local|staging|production> [options]",
  "",
  "Options:",
  "  --env <name>            target environment (or DB_MIGRATE_ENV); required",
  "  --dir <path>            migrations directory (default: supabase/migrations)",
  "  --attempts <n>          connection attempts before failing (default: 5)",
  "  --dry-run               connect, read history, print the plan, apply nothing",
  "  --confirm-production    required together with --env production",
  "  --help                  show this text",
  "",
  "DATABASE_URL is required for every environment.",
].join("\n");

const ENV_NAMES = ["local", "staging", "production"];

export function isLoopbackHost(hostname) {
  const host = String(hostname ?? "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

export function parseArgs(argv) {
  const args = {
    envName: process.env.DB_MIGRATE_ENV ?? null,
    dir: fileURLToPath(new URL("../supabase/migrations", import.meta.url)),
    attempts: 5,
    dryRun: false,
    confirmProduction: false,
    help: false,
  };
  const takeValue = (flag) => {
    const value = argv[++argvIndex];
    if (value === undefined || value.startsWith("--")) {
      throw new UsageError(`${flag} requires a value`);
    }
    return value;
  };
  let argvIndex = -1;
  for (argvIndex = 0; argvIndex < argv.length; argvIndex++) {
    const arg = argv[argvIndex];
    switch (arg) {
      case "--env":
        args.envName = takeValue(arg);
        break;
      case "--dir":
        args.dir = takeValue(arg);
        break;
      case "--attempts": {
        const raw = takeValue(arg);
        const parsed = Number(raw);
        if (!Number.isInteger(parsed) || parsed < 1) {
          throw new UsageError(
            `--attempts must be a positive integer, got "${raw}"`,
          );
        }
        args.attempts = parsed;
        break;
      }
      case "--dry-run":
        args.dryRun = true;
        break;
      case "--confirm-production":
        args.confirmProduction = true;
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        throw new UsageError(`unknown argument: ${arg}`);
    }
  }
  return args;
}

/**
 * The environment guard. Pure and run before any directory read or socket,
 * so a mis-pointed invocation fails with no side effects at all.
 */
export function validateEnvSelection({
  envName,
  databaseUrl,
  confirmProduction,
}) {
  if (!envName) {
    throw new UsageError(
      "--env <local|staging|production> (or DB_MIGRATE_ENV) is required",
    );
  }
  if (!ENV_NAMES.includes(envName)) {
    throw new UsageError(
      `--env must be one of ${ENV_NAMES.join(", ")}, got "${envName}"`,
    );
  }
  if (envName === "production" && !confirmProduction) {
    throw new UsageError("--env production requires --confirm-production");
  }
  if (!databaseUrl) {
    throw new UsageError("DATABASE_URL is required");
  }
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new UsageError("DATABASE_URL is not a valid URL");
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new UsageError("DATABASE_URL must be a postgres URL");
  }
  if (envName === "local" && !isLoopbackHost(url.hostname)) {
    throw new UsageError(
      `--env local requires a loopback DATABASE_URL host, got "${url.hostname}"`,
    );
  }
  const database = url.pathname.replace(/^\//, "") || null;
  return { envName, host: url.hostname, database };
}

/** sha256 of the LF-normalized file content, so CRLF checkouts match. */
export function fileChecksum(content) {
  const text = Buffer.isBuffer(content)
    ? content.toString("utf8")
    : String(content);
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

const MIGRATION_FILE_PATTERN = /^\d{4}_.+\.sql$/;

export function listMigrationFiles(dir) {
  return readdirSync(dir)
    .filter((name) => MIGRATION_FILE_PATTERN.test(name))
    .sort()
    .map((name) => {
      const filePath = path.join(dir, name);
      const buffer = readFileSync(filePath);
      return {
        name,
        filePath,
        checksum: fileChecksum(buffer),
        sql: buffer.toString("utf8"),
      };
    });
}

/**
 * Decide what may apply, or throw. `applied` is a Map of name → checksum
 * as recorded in schema_migrations. Three refusals: an applied migration
 * the directory no longer contains, a checksum drift, and a pending file
 * that sorts before the last applied migration (applying it now would
 * rewrite history the database already moved past).
 */
export function planMigrations(files, applied) {
  const byName = new Map(files.map((file) => [file.name, file]));
  for (const [name, checksum] of applied) {
    const file = byName.get(name);
    if (!file) {
      throw new Error(
        `applied migration "${name}" is not present in the migrations directory`,
      );
    }
    if (file.checksum !== checksum) {
      throw new Error(
        `checksum drift for applied migration "${name}": database ${checksum} != file ${file.checksum}`,
      );
    }
  }
  const pending = files.filter((file) => !applied.has(file.name));
  if (pending.length > 0 && applied.size > 0) {
    const lastApplied = [...applied.keys()].sort().at(-1);
    if (pending[0].name < lastApplied) {
      throw new Error(
        `out-of-order migration: "${pending[0].name}" sorts before already-applied "${lastApplied}"`,
      );
    }
  }
  return pending;
}

// --- Lifecycle state machine -------------------------------------------------

const TRANSITIONS = {
  INIT: ["LOADING", "FAILED"],
  LOADING: ["CONNECTING", "FAILED"],
  CONNECTING: ["HISTORY_READY", "FAILED"],
  HISTORY_READY: ["PLANNED", "FAILED"],
  PLANNED: ["APPLYING", "DONE", "FAILED"],
  APPLYING: ["APPLYING", "DONE", "FAILED"],
  DONE: [],
  FAILED: [],
};

let state = "INIT";
function transition(next) {
  if (!TRANSITIONS[state].includes(next)) {
    throw new Error(`illegal transition ${state} -> ${next}`);
  }
  state = next;
  console.log(JSON.stringify({ step: next }));
}

// Resolve `pg` inside the machine (G2 precedent): a broken install is a
// step failure recorded as FAILED from INIT, not an uncaught crash.
try {
  pg = require("pg");
} catch {
  try {
    pg = createRequire(new URL("../apps/server/package.json", import.meta.url))(
      "pg",
    );
  } catch (err) {
    const from = state;
    transition("FAILED");
    console.log(
      JSON.stringify({
        step: "FAILED",
        from,
        message: String(err?.message ?? err),
      }),
    );
    process.exit(1);
  }
}

// --- Steps -------------------------------------------------------------------

const HISTORY_DDL =
  "create table if not exists schema_migrations (" +
  "name text primary key, " +
  "checksum text not null, " +
  "applied_at timestamptz not null default now())";

async function readApplied(client) {
  const history = await client.query(
    "select name, checksum from schema_migrations order by name",
  );
  return new Map(history.rows.map((row) => [row.name, row.checksum]));
}

// Local-only parity objects for the chain's Supabase assumptions (see the
// header comment). Idempotent; runs only under --env local.
const LOCAL_SHIM_STATEMENTS = [
  `do $$ begin
     if not exists (select 1 from pg_roles where rolname = 'anon') then
       create role anon nologin;
     end if;
     if not exists (select 1 from pg_roles where rolname = 'authenticated') then
       create role authenticated nologin;
     end if;
   end $$`,
  "create schema if not exists auth",
  "create table if not exists auth.users (id uuid primary key, email text)",
];

async function connectWithRetry({ connectionString, ssl, attempts }) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    // A pg client cannot reconnect after a failed connect() (the G1 spike
    // lesson), so every attempt gets a fresh client.
    const candidate = new pg.Client({ connectionString, ssl });
    try {
      await candidate.connect();
      return candidate;
    } catch (err) {
      lastError = err;
      await candidate.end().catch(() => undefined);
      if (attempt < attempts) {
        await new Promise((resolve) =>
          setTimeout(resolve, 1000 * 2 ** (attempt - 1)),
        );
      }
    }
  }
  throw lastError ?? new Error("connection failed");
}

async function main() {
  let args;
  let target;
  try {
    args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log(USAGE);
      return;
    }
    // Local convenience mirroring apps/server/src/config/env.ts: when no
    // DATABASE_URL is in the shell environment, load apps/server/.env.
    // Local only — deployed environments inject DATABASE_URL directly.
    let databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl && args.envName === "local") {
      try {
        process.loadEnvFile(
          fileURLToPath(new URL("../apps/server/.env", import.meta.url)),
        );
        databaseUrl = process.env.DATABASE_URL;
      } catch {
        // Optional autoload: validation below refuses with a clear message.
      }
    }
    target = validateEnvSelection({
      envName: args.envName,
      databaseUrl,
      confirmProduction: args.confirmProduction,
    });
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(JSON.stringify({ step: "USAGE", message: err.message }));
      process.exit(2);
    }
    throw err;
  }

  const connectionString = process.env.DATABASE_URL;
  const ssl = isLoopbackHost(target.host)
    ? false
    : { rejectUnauthorized: false };
  let client;
  let pendingNames = [];
  const appliedNow = [];
  try {
    transition("LOADING");
    const files = listMigrationFiles(args.dir);
    console.log(JSON.stringify({ step: "LOADED", count: files.length }));

    transition("CONNECTING");
    client = await connectWithRetry({
      connectionString,
      ssl,
      attempts: args.attempts,
    });
    console.log(
      JSON.stringify({
        step: "TARGET",
        env: target.envName,
        host: target.host,
        database: target.database,
      }),
    );

    transition("HISTORY_READY");
    let applied;
    if (args.dryRun) {
      // Dry-run writes nothing: read history only if the table already
      // exists; skip both the DDL and the local shim.
      const probe = await client.query(
        "select to_regclass('public.schema_migrations') is not null as present",
      );
      applied = probe.rows[0].present ? await readApplied(client) : new Map();
    } else {
      await client.query(HISTORY_DDL);
      applied = await readApplied(client);
    }
    console.log(
      JSON.stringify({ step: "HISTORY_READY", applied: [...applied.keys()] }),
    );
    if (!args.dryRun && target.envName === "local") {
      for (const statement of LOCAL_SHIM_STATEMENTS) {
        await client.query(statement);
      }
      console.log(JSON.stringify({ step: "LOCAL_SHIM" }));
    }

    transition("PLANNED");
    // Recorded before planning so a drift/out-of-order refusal still
    // names the pending set in its FAILED record.
    pendingNames = files
      .filter((file) => !applied.has(file.name))
      .map((file) => file.name);
    const pending = planMigrations(files, applied);
    console.log(
      JSON.stringify({
        step: "PLANNED",
        pending: pendingNames,
        dryRun: args.dryRun,
      }),
    );
    if (args.dryRun || pending.length === 0) {
      transition("DONE");
      console.log(
        JSON.stringify({
          step: "DONE",
          appliedNow,
          totalFiles: files.length,
          dryRun: args.dryRun,
        }),
      );
      return;
    }

    transition("APPLYING");
    for (const [index, file] of pending.entries()) {
      console.log(
        JSON.stringify({
          step: "APPLYING_FILE",
          name: file.name,
          index: index + 1,
          total: pending.length,
        }),
      );
      await client.query("BEGIN");
      try {
        await client.query(file.sql);
        await client.query(
          "insert into schema_migrations (name, checksum) values ($1, $2)",
          [file.name, file.checksum],
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      }
      appliedNow.push(file.name);
      console.log(JSON.stringify({ step: "APPLIED", name: file.name }));
    }

    transition("DONE");
    console.log(
      JSON.stringify({
        step: "DONE",
        appliedNow,
        totalFiles: files.length,
        dryRun: false,
      }),
    );
  } catch (err) {
    const from = state;
    transition("FAILED");
    console.log(
      JSON.stringify({
        step: "FAILED",
        from,
        message: String(err?.message ?? err),
        pending: pendingNames,
        appliedNow,
      }),
    );
    process.exitCode = 1;
  } finally {
    if (client) {
      await client.end().catch(() => undefined);
    }
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch((err) => {
    console.error(
      JSON.stringify({ step: "FATAL", message: String(err?.message ?? err) }),
    );
    process.exit(1);
  });
}
