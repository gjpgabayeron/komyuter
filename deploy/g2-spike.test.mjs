// Hermetic tests for the G2 spike harness (migration plan T008 / issue
// #105). These cover only the paths reachable without a database: usage
// errors (exit 2) and a refused connection (exit 1, FAILED through the
// transition map). The full Better Auth semantics need a live Postgres
// and are exercised by running deploy/g2-spike.mjs against a scratch
// database — see the usage header in that file.
//
// Run: node --test deploy/g2-spike.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const harness = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "g2-spike.mjs",
);

const BOGUS_URL = "postgresql://postgres:spike@127.0.0.1:1/g2_spike";

function run(args, envOverrides = {}, removeKeys = []) {
  const env = { ...process.env, ...envOverrides };
  for (const key of removeKeys) {
    delete env[key];
  }
  return spawnSync(process.execPath, [harness, ...args], {
    encoding: "utf8",
    env,
    timeout: 30000,
  });
}

test("unknown argument exits 2", () => {
  const r = run(["--nope"], { G2_PG_URL: BOGUS_URL });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown argument/);
});

test("invalid --attempts exits 2", () => {
  const r = run(["--attempts", "0"], { G2_PG_URL: BOGUS_URL });
  assert.equal(r.status, 2);
});

test("missing G2_PG_URL exits 2", () => {
  const r = run([], {}, ["G2_PG_URL"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /G2_PG_URL is required/);
});

test("refused connection enters FAILED through the transition map", () => {
  const r = run(["--attempts", "2"], { G2_PG_URL: BOGUS_URL });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /"step":"FAILED"/);
  assert.match(r.stdout, /EVIDENCE_PARTIAL/);
  // Each attempt uses a fresh pool, so the failure must be the genuine
  // connection refusal — not a client-reuse error from the retry loop.
  assert.doesNotMatch(r.stdout, /already been connected/);
});
