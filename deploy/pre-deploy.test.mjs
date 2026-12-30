import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runnerArgs, validatePreDeployEnv } from "./pre-deploy.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PRE_DEPLOY = path.join(HERE, "pre-deploy.mjs");

const GOOD = {
  DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  RAILWAY_ENVIRONMENT_NAME: "staging",
  EXPECTED_ENVIRONMENT: "staging",
};

test("validatePreDeployEnv accepts a matching staging pair", () => {
  assert.deepEqual(validatePreDeployEnv(GOOD), { envName: "staging" });
});

test("validatePreDeployEnv accepts local for rehearsals", () => {
  assert.deepEqual(
    validatePreDeployEnv({
      ...GOOD,
      RAILWAY_ENVIRONMENT_NAME: "local",
      EXPECTED_ENVIRONMENT: "local",
    }),
    { envName: "local" },
  );
});

test("validatePreDeployEnv names each missing variable", () => {
  for (const name of Object.keys(GOOD)) {
    const env = { ...GOOD };
    delete env[name];
    assert.throws(() => validatePreDeployEnv(env), new RegExp(name));
  }
});

test("validatePreDeployEnv refuses an environment mismatch", () => {
  assert.throws(
    () =>
      validatePreDeployEnv({ ...GOOD, RAILWAY_ENVIRONMENT_NAME: "production" }),
    /mismatch/,
  );
});

test("validatePreDeployEnv refuses an unknown expected environment", () => {
  assert.throws(
    () =>
      validatePreDeployEnv({
        ...GOOD,
        EXPECTED_ENVIRONMENT: "qa",
        RAILWAY_ENVIRONMENT_NAME: "qa",
      }),
    /EXPECTED_ENVIRONMENT must be one of/,
  );
});

test("runnerArgs confirms production only", () => {
  assert.deepEqual(runnerArgs("staging"), ["--env", "staging"]);
  assert.deepEqual(runnerArgs("local"), ["--env", "local"]);
  assert.deepEqual(runnerArgs("production"), [
    "--env",
    "production",
    "--confirm-production",
  ]);
});

function makeStub(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "pre-deploy-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stub = path.join(dir, "stub-runner.mjs");
  const log = path.join(dir, "argv.jsonl");
  writeFileSync(
    stub,
    [
      'import { appendFileSync } from "node:fs";',
      "appendFileSync(process.env.STUB_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');",
      'process.exit(Number(process.env.STUB_EXIT ?? "0"));',
      "",
    ].join("\n"),
  );
  return { stub, log };
}

function runPreDeploy(env) {
  return spawnSync(process.execPath, [PRE_DEPLOY], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });
}

test("CLI spawns the runner for staging without confirmation", (t) => {
  const { stub, log } = makeStub(t);
  const run = runPreDeploy({
    ...GOOD,
    DB_MIGRATE_PATH: stub,
    STUB_LOG: log,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(readFileSync(log, "utf8").trim()), [
    "--env",
    "staging",
  ]);
});

test("CLI spawns the runner for production with confirmation", (t) => {
  const { stub, log } = makeStub(t);
  const run = runPreDeploy({
    ...GOOD,
    RAILWAY_ENVIRONMENT_NAME: "production",
    EXPECTED_ENVIRONMENT: "production",
    DB_MIGRATE_PATH: stub,
    STUB_LOG: log,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(readFileSync(log, "utf8").trim()), [
    "--env",
    "production",
    "--confirm-production",
  ]);
});

test("CLI refuses an environment mismatch before spawning", (t) => {
  const { stub, log } = makeStub(t);
  const run = runPreDeploy({
    ...GOOD,
    RAILWAY_ENVIRONMENT_NAME: "production",
    DB_MIGRATE_PATH: stub,
    STUB_LOG: log,
  });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /USAGE/);
  assert.throws(() => readFileSync(log, "utf8"));
});

test("CLI propagates a runner failure status", (t) => {
  const { stub, log } = makeStub(t);
  const run = runPreDeploy({
    ...GOOD,
    DB_MIGRATE_PATH: stub,
    STUB_LOG: log,
    STUB_EXIT: "3",
  });
  assert.equal(run.status, 3);
});
