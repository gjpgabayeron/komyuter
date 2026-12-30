import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  listChainFiles,
  parityVerdict,
  parseArgs,
  planParity,
  UsageError,
  validateEnvIdentity,
} from "./check-data-plane.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "check-data-plane.mjs");
const CHAIN_DIR = path.join(HERE, "..", "db", "migrations");

test("parseArgs defaults and flags", () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.envName, null);
  assert.match(defaults.dir, /db[/\\]migrations$/);
  assert.deepEqual(parseArgs(["--env", "staging", "--dir", "/tmp/x"]), {
    envName: "staging",
    dir: "/tmp/x",
    help: false,
  });
});

test("parseArgs refuses unknown arguments and missing values", () => {
  assert.throws(() => parseArgs(["--bogus"]), UsageError);
  assert.throws(() => parseArgs(["positional"]), UsageError);
  assert.throws(() => parseArgs(["--env"]), UsageError);
});

test("parityVerdict fails an empty chain even with nothing applied", () => {
  const verdict = parityVerdict([], []);
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail, /chain is empty/);
});

test("parityVerdict passes only on an exact chain match", () => {
  const chain = ["0000_a.sql", "0001_b.sql"];
  const ok = parityVerdict(chain, [...chain]);
  assert.equal(ok.ok, true);
  assert.match(ok.detail, /2 applied, chain head 0001_b\.sql/);
  const pending = parityVerdict(chain, ["0000_a.sql"]);
  assert.equal(pending.ok, false);
  assert.match(pending.detail, /pending=\[0001_b\.sql\]/);
  const unknown = parityVerdict(chain, [...chain, "0009_x.sql"]);
  assert.equal(unknown.ok, false);
  assert.match(unknown.detail, /unknown=\[0009_x\.sql\]/);
});

test("validateEnvIdentity resolves --env over the environment", () => {
  assert.deepEqual(
    validateEnvIdentity({
      envName: "local",
      expectedEnv: "staging",
      railwayEnv: "staging",
    }),
    { envName: "local" },
  );
  assert.deepEqual(
    validateEnvIdentity({
      envName: null,
      expectedEnv: "production",
      railwayEnv: "production",
    }),
    { envName: "production" },
  );
});

test("validateEnvIdentity refuses absence, unknowns and mismatches", () => {
  assert.throws(
    () =>
      validateEnvIdentity({
        envName: null,
        expectedEnv: null,
        railwayEnv: null,
      }),
    /environment is required/,
  );
  assert.throws(
    () =>
      validateEnvIdentity({
        envName: "qa",
        expectedEnv: null,
        railwayEnv: null,
      }),
    /must be one of/,
  );
  assert.throws(
    () =>
      validateEnvIdentity({
        envName: null,
        expectedEnv: "staging",
        railwayEnv: "production",
      }),
    /mismatch/,
  );
});

test("planParity reports pending and unknown migrations", () => {
  assert.deepEqual(planParity(["0000_a.sql", "0001_b.sql"], ["0000_a.sql"]), {
    pending: ["0001_b.sql"],
    unknown: [],
  });
  assert.deepEqual(planParity(["0000_a.sql"], ["0000_a.sql", "9999_x.sql"]), {
    pending: [],
    unknown: ["9999_x.sql"],
  });
  assert.deepEqual(planParity(["0000_a.sql"], ["0000_a.sql"]), {
    pending: [],
    unknown: [],
  });
});

test("listChainFiles reads the real chain in order", () => {
  const files = listChainFiles(CHAIN_DIR);
  assert.ok(files.length >= 23, `expected >= 23 files, got ${files.length}`);
  assert.equal(files[0], "0000_create_postgis.sql");
  assert.match(files.at(-1), /^0022_/);
});

function runCli(args, env) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });
}

test("CLI refuses to run without an environment selection", () => {
  const run = runCli([], {});
  assert.equal(run.status, 2);
  assert.match(run.stderr, /USAGE/);
});

test("CLI refuses an EXPECTED/RAILWAY mismatch", () => {
  const run = runCli(["--env", "staging"], {
    EXPECTED_ENVIRONMENT: "staging",
    RAILWAY_ENVIRONMENT_NAME: "production",
    DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /mismatch/);
});

test("CLI refuses unknown arguments", () => {
  const run = runCli(["--bogus"], { EXPECTED_ENVIRONMENT: "staging" });
  assert.equal(run.status, 2);
});
