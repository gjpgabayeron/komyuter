// Hermetic tests for deploy/db-migrate.mjs (plan T010).
//
// Covers the pure surface (argument parsing, the environment guard, the
// migration planner) plus the CLI's pre-connection refusals. Anything that
// needs a live database is covered by the fresh `db:reset` run instead.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  UsageError,
  fileChecksum,
  isLoopbackHost,
  listMigrationFiles,
  parseArgs,
  planMigrations,
  validateEnvSelection,
} from "./db-migrate.mjs";

const harness = fileURLToPath(new URL("./db-migrate.mjs", import.meta.url));

test("parseArgs applies defaults and reads flags", () => {
  const base = parseArgs([]);
  assert.equal(base.attempts, 5);
  assert.equal(base.dryRun, false);
  assert.equal(base.confirmProduction, false);
  assert.match(base.dir, /supabase[/\\]migrations$/);

  const flagged = parseArgs([
    "--env",
    "local",
    "--dry-run",
    "--attempts",
    "2",
    "--confirm-production",
  ]);
  assert.equal(flagged.envName, "local");
  assert.equal(flagged.dryRun, true);
  assert.equal(flagged.attempts, 2);
  assert.equal(flagged.confirmProduction, true);
});

test("parseArgs honours DB_MIGRATE_ENV and a --dir override", () => {
  const previous = process.env.DB_MIGRATE_ENV;
  process.env.DB_MIGRATE_ENV = "staging";
  try {
    assert.equal(parseArgs([]).envName, "staging");
    assert.equal(
      parseArgs(["--dir", "/tmp/migrations"]).dir,
      "/tmp/migrations",
    );
    assert.equal(parseArgs(["--env", "local"]).envName, "local");
  } finally {
    if (previous === undefined) delete process.env.DB_MIGRATE_ENV;
    else process.env.DB_MIGRATE_ENV = previous;
  }
});

test("parseArgs refuses unknown flags, missing values, and bad attempts", () => {
  assert.throws(() => parseArgs(["--bogus"]), UsageError);
  assert.throws(() => parseArgs(["positional"]), UsageError);
  assert.throws(() => parseArgs(["--env"]), UsageError);
  assert.throws(() => parseArgs(["--attempts", "0"]), UsageError);
  assert.throws(() => parseArgs(["--attempts", "two"]), UsageError);
});

test("isLoopbackHost recognises loopback spellings only", () => {
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("localhost"), true);
  assert.equal(isLoopbackHost("::1"), true);
  assert.equal(isLoopbackHost("[::1]"), true);
  assert.equal(isLoopbackHost("db.example.com"), false);
  assert.equal(isLoopbackHost("127.0.0.1.evil.com"), false);
  assert.equal(isLoopbackHost(""), false);
});

test("validateEnvSelection enforces the environment guard", () => {
  const loopback = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  const remote = "postgresql://u:p@db.example.com:5432/app";

  assert.throws(
    () => validateEnvSelection({ databaseUrl: loopback }),
    /is required/,
  );
  assert.throws(
    () => validateEnvSelection({ envName: "prod", databaseUrl: loopback }),
    /must be one of/,
  );
  assert.throws(
    () => validateEnvSelection({ envName: "staging" }),
    /DATABASE_URL is required/,
  );
  assert.throws(
    () =>
      validateEnvSelection({
        envName: "staging",
        databaseUrl: "not-a-url",
      }),
    /not a valid URL/,
  );
  assert.throws(
    () =>
      validateEnvSelection({
        envName: "staging",
        databaseUrl: "mysql://u:p@127.0.0.1/db",
      }),
    /postgres URL/,
  );

  // production requires the explicit confirmation flag
  assert.throws(
    () => validateEnvSelection({ envName: "production", databaseUrl: remote }),
    /--confirm-production/,
  );
  const prod = validateEnvSelection({
    envName: "production",
    databaseUrl: remote,
    confirmProduction: true,
  });
  assert.deepEqual(prod, {
    envName: "production",
    host: "db.example.com",
    database: "app",
  });

  // local refuses any non-loopback target
  assert.throws(
    () => validateEnvSelection({ envName: "local", databaseUrl: remote }),
    /loopback/,
  );
  const local = validateEnvSelection({
    envName: "local",
    databaseUrl: loopback,
  });
  assert.deepEqual(local, {
    envName: "local",
    host: "127.0.0.1",
    database: "postgres",
  });

  // staging imposes no host constraint
  assert.equal(
    validateEnvSelection({ envName: "staging", databaseUrl: remote }).host,
    "db.example.com",
  );
});

test("fileChecksum is LF-normalised sha256", () => {
  assert.equal(
    fileChecksum("a\r\nb\nc\r\n"),
    fileChecksum(Buffer.from("a\nb\nc\n")),
  );
  assert.notEqual(fileChecksum("a\n"), fileChecksum("b\n"));
  assert.match(fileChecksum("x"), /^[0-9a-f]{64}$/);
});

function fakeFiles(names) {
  return names.map((name) => ({
    name,
    filePath: `/m/${name}`,
    checksum: `sum-${name}`,
    sql: "",
  }));
}

test("planMigrations returns pending files in order", () => {
  const files = fakeFiles(["0000_a.sql", "0001_b.sql", "0002_c.sql"]);
  assert.deepEqual(
    planMigrations(files, new Map()).map((f) => f.name),
    ["0000_a.sql", "0001_b.sql", "0002_c.sql"],
  );
  const applied = new Map([
    ["0000_a.sql", "sum-0000_a.sql"],
    ["0001_b.sql", "sum-0001_b.sql"],
  ]);
  assert.deepEqual(
    planMigrations(files, applied).map((f) => f.name),
    ["0002_c.sql"],
  );
  assert.deepEqual(
    planMigrations(files, new Map(files.map((f) => [f.name, f.checksum]))),
    [],
  );
});

test("planMigrations refuses unknown applied, drift, and out-of-order", () => {
  const files = fakeFiles(["0000_a.sql", "0001_b.sql", "0002_c.sql"]);
  assert.throws(
    () =>
      planMigrations(files, new Map([["0009_gone.sql", "sum-0009_gone.sql"]])),
    /not present/,
  );
  assert.throws(
    () => planMigrations(files, new Map([["0000_a.sql", "stale"]])),
    /drift/,
  );
  assert.throws(
    () => planMigrations(files, new Map([["0002_c.sql", "sum-0002_c.sql"]])),
    /out-of-order/,
  );
});

test("listMigrationFiles filters, sorts, and checksums a directory", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "db-migrate-test-"));
  try {
    writeFileSync(path.join(dir, "0001_b.sql"), "select 2;\n");
    writeFileSync(path.join(dir, "0000_a.sql"), "select 1;\r\n");
    writeFileSync(path.join(dir, "notes.md"), "ignore me");
    writeFileSync(path.join(dir, "999_short.sql"), "ignore me too");
    const files = listMigrationFiles(dir);
    assert.deepEqual(
      files.map((f) => f.name),
      ["0000_a.sql", "0001_b.sql"],
    );
    assert.equal(files[0].checksum, fileChecksum("select 1;\n"));
    assert.match(files[1].sql, /select 2;/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runCli(args, envOverrides = {}) {
  const env = { ...process.env };
  delete env.DATABASE_URL;
  delete env.DB_MIGRATE_ENV;
  Object.assign(env, envOverrides);
  return spawnSync(process.execPath, [harness, ...args], {
    encoding: "utf8",
    env,
    timeout: 30000,
  });
}

test("CLI refuses to run without an environment selection", () => {
  const result = runCli([], {
    DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/db",
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /"step":"USAGE"/);
});

test("CLI refuses --env local against a non-loopback URL", () => {
  const result = runCli(["--env", "local"], {
    DATABASE_URL: "postgresql://u:p@db.example.com:5432/db",
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /loopback/);
});

test("CLI refuses --env production without confirmation", () => {
  const result = runCli(["--env", "production"], {
    DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/db",
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--confirm-production/);
});

test("CLI refuses unknown arguments", () => {
  const result = runCli(["--bogus"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown argument/);
});

test("CLI records FAILED from CONNECTING when the database refuses", () => {
  const result = runCli(["--env", "local", "--attempts", "1"], {
    DATABASE_URL: "postgresql://postgres@127.0.0.1:1/postgres",
  });
  assert.equal(result.status, 1);
  const failed = result.stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .find((entry) => entry.step === "FAILED" && "from" in entry);
  assert.equal(failed?.from, "CONNECTING");
  assert.match(failed?.message ?? "", /ECONNREFUSED/);
  assert.doesNotMatch(result.stdout, /already been connected/);
});
