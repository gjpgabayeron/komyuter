#!/usr/bin/env node
// Local development reset orchestrator (plan T012, ADR-0035).
//
// `pnpm --filter server db:reset` runs the whole fresh-machine sequence:
// drop the compose Postgres volume, bring the pinned Postgres+PostGIS
// container up, apply every migration through the shared runner
// (deploy/db-migrate.mjs), then seed the local owner through the auth API
// (apps/server/src/scripts/seed-local.ts).
//
// Safety: the resolved DATABASE_URL (process env, else the compose
// default) must be loopback. The refusal happens before any docker command
// runs, so a copied deployment `.env` can never make this script tear down
// or migrate a remote database. Exit codes: 2 = refused target (pre-flight),
// 1 = a step failed (the FAILED record names the step), 0 = reset complete.
//
// Lifecycle (explicit FSM; FAILED is entered only through transition()):
//   INIT → COMPOSE_DOWN → COMPOSE_UP → DB_READY → MIGRATING → SEEDING → DONE

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_DATABASE_URL =
  "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const serverDir = path.join(repoRoot, "apps", "server");
const runnerPath = path.join(scriptDir, "db-migrate.mjs");

function isLoopbackHost(hostname) {
  const host = String(hostname ?? "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// --- Lifecycle state machine -------------------------------------------------

const TRANSITIONS = {
  INIT: ["COMPOSE_DOWN"],
  COMPOSE_DOWN: ["COMPOSE_UP", "FAILED"],
  COMPOSE_UP: ["DB_READY", "FAILED"],
  DB_READY: ["MIGRATING", "FAILED"],
  MIGRATING: ["SEEDING", "FAILED"],
  SEEDING: ["DONE", "FAILED"],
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

// --- Steps -------------------------------------------------------------------

function runStep(label, command, argsList, options = {}) {
  const result = spawnSync(command, argsList, { stdio: "inherit", ...options });
  if (result.error) {
    throw new Error(`${label} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${label} exited with code ${result.status}`);
  }
}

function resolveLoopbackTarget() {
  const databaseUrl = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    console.error(
      JSON.stringify({
        step: "USAGE",
        message: "DATABASE_URL is not a valid URL",
      }),
    );
    process.exit(2);
  }
  if (!isLoopbackHost(url.hostname)) {
    console.error(
      JSON.stringify({
        step: "USAGE",
        message: `db:reset is local-only and refuses the non-loopback DATABASE_URL host "${url.hostname}"`,
      }),
    );
    process.exit(2);
  }
  return { databaseUrl, host: url.hostname };
}

function main() {
  const target = resolveLoopbackTarget();
  const childEnv = { ...process.env, DATABASE_URL: target.databaseUrl };
  try {
    transition("COMPOSE_DOWN");
    runStep("compose-down", "docker", ["compose", "down", "-v"], {
      cwd: serverDir,
    });

    transition("COMPOSE_UP");
    runStep("compose-up", "docker", ["compose", "up", "-d"], {
      cwd: serverDir,
    });
    let ready = false;
    for (let attempt = 1; attempt <= 30; attempt++) {
      const probe = spawnSync(
        "docker",
        [
          "compose",
          "exec",
          "-T",
          "postgres",
          "pg_isready",
          "-U",
          "postgres",
          "-d",
          "postgres",
        ],
        { cwd: serverDir, stdio: "ignore" },
      );
      if (probe.status === 0) {
        ready = true;
        break;
      }
      sleepSync(1000);
    }
    if (!ready) {
      throw new Error("compose-up: postgres did not become ready within 30s");
    }

    transition("DB_READY");
    transition("MIGRATING");
    runStep("db-migrate", process.execPath, [runnerPath, "--env", "local"], {
      cwd: repoRoot,
      env: childEnv,
    });

    transition("SEEDING");
    runStep(
      "db-seed",
      "corepack",
      [
        "pnpm",
        "--filter",
        "server",
        "exec",
        "tsx",
        "src/scripts/seed-local.ts",
      ],
      { cwd: repoRoot, shell: process.platform === "win32", env: childEnv },
    );

    transition("DONE");
    console.log(JSON.stringify({ step: "RESET_COMPLETE", host: target.host }));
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
    process.exitCode = 1;
  }
}

main();
