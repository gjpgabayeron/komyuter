import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const harness = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "g1-spike.mjs",
);

function run(args, envOverrides = {}, removeKeys = []) {
  const env = { ...process.env, ...envOverrides };
  for (const key of removeKeys) delete env[key];
  return spawnSync(process.execPath, [harness, ...args], {
    encoding: "utf8",
    env,
    timeout: 30000,
  });
}

const REFUSED_URL = "postgresql://u:p@127.0.0.1:1/db";

test("usage errors exit 2 before connecting", () => {
  const result = run(["--major", "0"], { G1_PG_URL: REFUSED_URL });
  assert.equal(result.status, 2);
});

test("missing connection configuration exits 2", () => {
  const result = run([], {}, [
    "G1_PG_URL",
    "PGUSER",
    "PGPASSWORD",
    "POSTGRES_DB",
    "G1_PROXY_HOST",
    "G1_PROXY_PORT",
  ]);
  assert.equal(result.status, 2);
});

test("refused connection retries then fails from CONNECTING", () => {
  const result = run(["--attempts", "2"], { G1_PG_URL: REFUSED_URL });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /"step":"FAILED","from":"CONNECTING"/);
  // Each attempt uses a fresh client, so the failure must be the refused
  // connection itself, never a client-reuse error.
  assert.doesNotMatch(result.stdout, /already been connected/);
});
