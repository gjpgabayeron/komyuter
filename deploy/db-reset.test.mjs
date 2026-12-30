import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const harness = fileURLToPath(new URL("./db-reset.mjs", import.meta.url));

function runReset(databaseUrl) {
  const env = { ...process.env, DATABASE_URL: databaseUrl };
  return spawnSync(process.execPath, [harness], {
    encoding: "utf8",
    env,
    timeout: 30000,
  });
}

test("refuses a non-loopback DATABASE_URL before any docker command", () => {
  const result = runReset("postgresql://postgres@db.example.com:5432/postgres");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /"step":"USAGE"/);
  assert.match(result.stderr, /local-only/);
});

test("refuses an invalid DATABASE_URL", () => {
  const result = runReset("not-a-url");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /not a valid URL/);
});
