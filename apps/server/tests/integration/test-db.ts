import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Pool } from "pg";
import {
  createDevPool,
  createTestBetterAuth,
  createTestPool,
  testDatabaseUrl,
  testEnv,
} from "./helpers";

const MIGRATIONS_DIR = join(__dirname, "../../../../db/migrations");

/**
 * Dedicated integration-test database lifecycle (product decision):
 *
 * Every suite run starts by DROPPING and recreating `komyuter_test` (a
 * sibling of the dev database in the same local Postgres instance) and
 * replaying the project migrations onto it, and ends by dropping it again —
 * the test pool is destroyed after testing. The live dev database the admin
 * dashboard reads is never touched by CRUD tests.
 *
 * Identity included: since migration 0022 the `admin_users` FK points at
 * Better Auth's `"user"` table in the SAME database, so the test DB needs no
 * auth stub or main-DB identities. The `auth` schema stub below exists only
 * so migrations 0002/0006 replay on a bare Postgres (their FK target and
 * role grants); it is dropped as soon as the chain has run.
 */
export async function recreateTestDatabase(): Promise<void> {
  const devPool = createDevPool();
  try {
    // DROP DATABASE cannot run inside a transaction or against the target
    // DB itself, and the maintenance connection must not be the test DB.
    await devPool.query("drop database if exists komyuter_test with (force)");
    await devPool.query("create database komyuter_test");
  } finally {
    await devPool.end();
  }

  const testPool = createTestPool();
  try {
    // Replay project migrations in filename order on a clean database, so
    // the test DB's schema is always exactly the current migrations.
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((file) => file.endsWith(".sql"))
      .sort();
    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      await testPool.query(sql);
    }

    // Seed the test DB's admin identity + Account row for the suite's
    // seeded-admin flows, created through Better Auth itself so the guard
    // resolves exactly like it does in dev. The authz suite promotes this
    // Account to Super Admin through `promoteOwner`; lower-Role Accounts are
    // created by `createTestAdmin`.
    const ba = createTestBetterAuth();
    const created = await ba.api.signUpEmail({
      body: {
        name: "Admin Komyuter",
        email: testEnv().ADMIN_EMAIL,
        password: testEnv().ADMIN_PASSWORD,
      },
    });
    const adminId = (created.user ?? created).id;
    await testPool.query('update "user" set role = $1 where id = $2', [
      "admin",
      adminId,
    ]);
    await testPool.query(
      "insert into admin_users (user_id, role_id) values ($1, 'administrator') on conflict do nothing",
      [adminId],
    );
  } finally {
    await testPool.end();
  }
}

/** Destroys the test database (vitest teardown — nothing survives a run). */
export async function destroyTestDatabase(): Promise<void> {
  const devPool = createDevPool();
  try {
    await devPool.query("drop database if exists komyuter_test with (force)");
  } finally {
    await devPool.end();
  }
}

/** Convenience exporter for scripts that need to check the test DB exists. */
export function testDatabaseIdentifier(): string {
  return new URL(testDatabaseUrl()).pathname.slice(1);
}

export type { Pool };
