#!/usr/bin/env node
// Guarded pre-deploy migration step (Railway `preDeployCommand`).
//
// Thin wrapper around the shared migration runner (deploy/db-migrate.mjs):
// it refuses to spawn anything unless the deployment environment matches
// the environment this service instance is declared for, then delegates
// with the matching --env. Railway runs this BEFORE the new container
// serves traffic (and possibly before production approval), so the
// expand/contract rule in docs/ROLLBACK.md still applies: migrations
// must be backward-compatible with the currently-running container.
//
// Guards (all checked before spawning, exit 2 on refusal):
// - DATABASE_URL, RAILWAY_ENVIRONMENT_NAME and EXPECTED_ENVIRONMENT set
// - EXPECTED_ENVIRONMENT is local | staging | production
// - RAILWAY_ENVIRONMENT_NAME === EXPECTED_ENVIRONMENT
//
// DB_MIGRATE_PATH overrides the runner path (hermetic-test seam, same
// pattern the retired Supabase-CLI wrapper used).

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REQUIRED_VARIABLES = [
  "DATABASE_URL",
  "RAILWAY_ENVIRONMENT_NAME",
  "EXPECTED_ENVIRONMENT",
];

export const ENVIRONMENTS = ["local", "staging", "production"];

export function validatePreDeployEnv(env) {
  for (const name of REQUIRED_VARIABLES) {
    if (!env[name]?.trim()) {
      throw new Error(`${name} is required`);
    }
  }
  const expected = env.EXPECTED_ENVIRONMENT;
  const actual = env.RAILWAY_ENVIRONMENT_NAME;
  if (!ENVIRONMENTS.includes(expected)) {
    throw new Error(
      `EXPECTED_ENVIRONMENT must be one of ${ENVIRONMENTS.join(", ")} (got "${expected}")`,
    );
  }
  if (actual !== expected) {
    throw new Error(
      `Environment mismatch: EXPECTED_ENVIRONMENT=${expected} but RAILWAY_ENVIRONMENT_NAME=${actual}`,
    );
  }
  return { envName: expected };
}

export function runnerArgs(envName) {
  // Production gets its confirmation here: reaching pre-deploy at all
  // means Railway accepted the deployment for this environment, which
  // is the deliberate act the runner's flag guards for shell use.
  return [
    "--env",
    envName,
    ...(envName === "production" ? ["--confirm-production"] : []),
  ];
}

export function resolveRunnerPath(env = process.env) {
  if (env.DB_MIGRATE_PATH) return env.DB_MIGRATE_PATH;
  return fileURLToPath(new URL("./db-migrate.mjs", import.meta.url));
}

async function main() {
  let selection;
  try {
    selection = validatePreDeployEnv(process.env);
  } catch (err) {
    console.error(JSON.stringify({ step: "USAGE", message: err.message }));
    process.exit(2);
  }

  const runnerPath = resolveRunnerPath();
  if (!existsSync(runnerPath)) {
    console.error(
      JSON.stringify({
        step: "USAGE",
        message: `migration runner not found: ${runnerPath}`,
      }),
    );
    process.exit(2);
  }

  console.log(
    JSON.stringify({
      step: "PRE_DEPLOY",
      env: selection.envName,
      runner: path.basename(runnerPath),
    }),
  );
  const result = spawnSync(
    process.execPath,
    [runnerPath, ...runnerArgs(selection.envName)],
    { stdio: "inherit", env: process.env },
  );
  if (result.error) {
    console.error(
      JSON.stringify({
        step: "PRE_DEPLOY_FAILED",
        message: result.error.message,
      }),
    );
    process.exit(1);
  }
  process.exit(result.status ?? 1);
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
