import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { Pool } from "pg";
import { buildApp } from "../../src/api/app";
import { createDb, type Db } from "../../src/config/db";
import {
  loadAdminCredentials,
  loadEnv,
  type AdminCredentials,
  type Env,
} from "../../src/config/env";
import {
  createBetterAuth,
  createBetterAuthService,
  extractToken,
  type AuthService,
} from "../../src/config/auth";
import { assertLocalDatabaseUrl } from "../helpers/local-db-guard";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const env = loadEnv();

const TEST_AUTH_SECRET =
  env.BETTER_AUTH_SECRET ?? "test-only-secret-value-0123456789abcdef";

let cachedTestAuth: AuthService | null = null;
let cachedTestBetterAuth: ReturnType<typeof createBetterAuth> | null = null;

/** In-process Better Auth service bound to the test DB (replaces the old
 *  GoTrue-backed `createTestSupabase`). Singleton: one pool for the run. */
export function createTestAuth(): AuthService {
  cachedTestAuth ??= createBetterAuthService(createTestDb(), {
    secret: TEST_AUTH_SECRET,
    baseURL: "http://127.0.0.1:3000",
  });
  return cachedTestAuth;
}

/** Raw Better Auth instance for tests that drive the auth API directly. */
export function createTestBetterAuth(): ReturnType<typeof createBetterAuth> {
  cachedTestBetterAuth ??= createBetterAuth(createTestDb(), {
    secret: TEST_AUTH_SECRET,
    baseURL: "http://127.0.0.1:3000",
  });
  return cachedTestBetterAuth;
}

// The suite signs in as the admin seeded into the test database, so IT
// needs the credential pair even though the
// server does not (ADR-0022 §9). Required once, here: the call sites that expect
// `testEnv().ADMIN_EMAIL` to be a string keep their type, and a missing value fails
// loudly instead of surfacing as an unexplained wrong-password denial.
const adminCredentials = loadAdminCredentials();

const testEnvValue: Env & AdminCredentials = { ...env, ...adminCredentials };

export function testEnv(): Env & AdminCredentials {
  return testEnvValue;
}

/**
 * The dedicated integration-test database — a sibling of the dev database in
 * the same local Postgres instance (`.../postgres` → `.../komyuter_test`).
 * Recreated + migrated at global setup and dropped at teardown, so the CRUD
 * suites never write to (or read from) the live dev database.
 */
export function testDatabaseUrl(envValue: Env = env): string {
  // Everything that drops, creates or migrates the test database derives its
  // URL here, so the loopback guard belongs at this single point.
  assertLocalDatabaseUrl(envValue.DATABASE_URL, "testDatabaseUrl");
  const url = new URL(envValue.DATABASE_URL);
  url.pathname = "/komyuter_test";
  return url.toString();
}

export function createTestDb(): Db {
  return createDb(testDatabaseUrl());
}

/** Standalone pool for global setup/teardown (avoids the Db → pool typing gap). */
export function createTestPool(): Pool {
  return new Pool({ connectionString: testDatabaseUrl() });
}

/** The dev database's pool — maintenance only (drop/create the test database
 *  from a connection that is not the test DB itself). Auth identities now
 *  live in the test DB with everything else (ADR-0035), so no test data is
 *  read from or written to the main database any more. */
export function createDevPool(): Pool {
  // Still destructive-capable, so it carries the same guard as the test DB.
  assertLocalDatabaseUrl(env.DATABASE_URL, "createDevPool");
  return new Pool({ connectionString: env.DATABASE_URL });
}

export function buildTestApp(envOverride?: Env): FastifyInstance {
  return buildApp({
    db: createTestDb(),
    auth: createTestAuth(),
    // The harness always drives the Better Auth provider; force it AFTER any
    // override so a defaulted `supabase` in the override cannot clobber it.
    env: { ...(envOverride ?? env), AUTH_PROVIDER: "better-auth" },
  });
}

/** An Env identical to the test env except for the given overrides. */
export function envWith(overrides: Record<string, string>): Env {
  return loadEnv({ ...process.env, ...overrides });
}

/**
 * Creates a dedicated admin user (confirmed, present in admin_users) that the
 * login tests can thrash without touching the seeded admin account. The Role
 * defaults to Administrator; pass a lower Role id to exercise a write-less or
 * grant-subset path.
 */
export async function createTestAdmin(
  prefix = "admin",
  roleId = "administrator",
): Promise<{ email: string; password: string; userId: string }> {
  const ba = createTestBetterAuth();
  const email = `${prefix}-${randomUUID()}@komyuter.test`;
  const password = "test-admin-password-1";
  const created = await ba.api.signUpEmail({
    body: { name: "Test Admin", email, password },
  });
  const userId = (created.user ?? created).id;
  const pool = createTestPool();
  try {
    // Better Auth's BA-level admin role (no BA handler is mounted; the app's
    // own Role/Permission checks still govern every route).
    await pool.query('update "user" set role = $1 where id = $2', [
      "admin",
      userId,
    ]);
    await pool.query(
      "insert into admin_users (user_id, role_id) values ($1, $2)",
      [userId, roleId],
    );
  } finally {
    await pool.end();
  }
  return { email, password, userId };
}

/** Signs in an arbitrary Account created by `createTestAdmin`. */
export async function signInAs(
  email: string,
  password: string,
): Promise<string> {
  const ba = createTestBetterAuth();
  const res = await ba.api.signInEmail({ body: { email, password } });
  const token = extractToken(res);
  if (!token) {
    throw new Error("signInEmail returned no token");
  }
  return token;
}

/**
 * A password the suite sets when it completes a Forced Password Change.
 * Comfortably above the shared minimum (12), and never a Temporary Password, so
 * a passing assertion cannot be explained by the generated credential.
 */
export const REPLACEMENT_PASSWORD = "integration-password-1";

/**
 * Completes a Forced Password Change and returns the session it answers with.
 * Replacing the password ends the Account's sessions at the identity provider,
 * so the token passed in is dead afterwards — the caller must use the returned
 * one.
 */
export async function changePassword(
  app: FastifyInstance,
  token: string,
  currentPassword: string,
  newPassword: string = REPLACEMENT_PASSWORD,
): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/password",
    headers: { authorization: `Bearer ${token}` },
    payload: { currentPassword, newPassword },
  });
  if (response.statusCode !== 200) {
    throw new Error(
      `Password change failed: ${response.statusCode} ${response.body}`,
    );
  }
  return response.json().data.access_token as string;
}

/**
 * Signs in an Account the API invited and completes its Forced Password Change,
 * so the returned session may use the rest of the admin API. Signing in is not
 * what the gate refuses (ADR-0019 §4); every other route is.
 */
export async function signInAndChangePassword(
  app: FastifyInstance,
  email: string,
  temporaryPassword: string,
): Promise<string> {
  const temporaryToken = await signInAs(email, temporaryPassword);
  return changePassword(app, temporaryToken, temporaryPassword);
}

export async function signInAdmin(): Promise<string> {
  const ba = createTestBetterAuth();
  const res = await ba.api.signInEmail({
    body: {
      email: testEnv().ADMIN_EMAIL,
      password: testEnv().ADMIN_PASSWORD,
    },
  });
  const token = extractToken(res);
  if (!token) {
    throw new Error("No token returned for admin sign-in");
  }
  return token;
}

export async function createNonAdminToken(): Promise<string> {
  const ba = createTestBetterAuth();
  const email = `nonadmin-${randomUUID()}@komyuter.test`;
  const password = "non-admin-test-password";
  // No BA admin role and no admin_users row: a plain authenticated identity.
  await ba.api.signUpEmail({
    body: { name: "Non Admin", email, password },
  });
  const res = await ba.api.signInEmail({ body: { email, password } });
  const token = extractToken(res);
  if (!token) {
    throw new Error("No token returned for non-admin sign-in");
  }
  return token;
}

export function uniqueRouteId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

/** Ids present in the database before a test run — the restore baseline. */
export interface DataBaseline {
  routeIds: string[];
  fareConfigIds: string[];
  /** Auth users created for tests (email suffix `@komyuter.test`). */
  testAuthUserIds: string[];
}

const TEST_EMAIL_SUFFIX = "%@komyuter.test";

/** Snapshot of the id columns the integration suite can write to. Everything
 *  (CRUD data and Better Auth identities alike) lives in the dedicated test
 *  database. */
export async function captureBaselineState(): Promise<DataBaseline> {
  const pool = createTestPool();
  try {
    const [routeRows, fareRows, testAuthRows] = await Promise.all([
      pool.query<{ id: string }>("select route_id as id from routes"),
      pool.query<{ id: string }>(
        "select fare_config_id as id from fare_configs",
      ),
      pool.query<{ id: string }>('select id from "user" where email like $1', [
        TEST_EMAIL_SUFFIX,
      ]),
    ]);
    return {
      routeIds: routeRows.rows.map((row) => row.id),
      fareConfigIds: fareRows.rows.map((row) => row.id),
      testAuthUserIds: testAuthRows.rows.map((row) => row.id),
    };
  } finally {
    await pool.end();
  }
}

/**
 * Deletes everything the test run created, restoring the baseline captured
 * before the run. Routes cascade to their directions → stops → detours →
 * restrictions (schema FKs), so clearing routes first covers the plotted
 * graph; fare configs and test auth identities (Better Auth `"user"` rows in
 * the test DB) are cleared explicitly.
 */
export async function restoreBaselineState(
  baseline: DataBaseline,
): Promise<void> {
  const pool = createTestPool();
  try {
    const routeIds = baseline.routeIds;
    if (routeIds.length === 0) {
      await pool.query("delete from routes");
    } else {
      await pool.query(
        `delete from routes where route_id not in (${routeIds
          .map((_, i) => `$${i + 1}`)
          .join(", ")})`,
        routeIds,
      );
    }

    const fareIds = baseline.fareConfigIds;
    if (fareIds.length === 0) {
      await pool.query("delete from fare_configs");
    } else {
      await pool.query(
        `delete from fare_configs where fare_config_id not in (${fareIds
          .map((_, i) => `$${i + 1}`)
          .join(", ")})`,
        fareIds,
      );
    }

    // Test auth identities (Better Auth rows in the test DB) — removed in FK
    // order: sessions/accounts reference "user", and Account rows reference
    // the identity too (0022 FK), so children go before the user rows.
    if (baseline.testAuthUserIds.length === 0) {
      await pool.query(
        `delete from session where "userId" in (select id from "user" where email like $1)`,
        [TEST_EMAIL_SUFFIX],
      );
      await pool.query(
        `delete from account where "userId" in (select id from "user" where email like $1)`,
        [TEST_EMAIL_SUFFIX],
      );
      await pool.query(
        `delete from admin_users where user_id in (select id from "user" where email like $1)`,
        [TEST_EMAIL_SUFFIX],
      );
      await pool.query('delete from "user" where email like $1', [
        TEST_EMAIL_SUFFIX,
      ]);
    } else {
      const placeholders = baseline.testAuthUserIds
        .map((_, i) => `$${i + 2}`)
        .join(", ");
      const params = [TEST_EMAIL_SUFFIX, ...baseline.testAuthUserIds];
      await pool.query(
        `delete from session where "userId" in (select id from "user" where email like $1 and id not in (${placeholders}))`,
        params,
      );
      await pool.query(
        `delete from account where "userId" in (select id from "user" where email like $1 and id not in (${placeholders}))`,
        params,
      );
      await pool.query(
        `delete from admin_users where user_id in (select id from "user" where email like $1 and id not in (${placeholders}))`,
        params,
      );
      await pool.query(
        `delete from "user" where email like $1 and id not in (${placeholders})`,
        params,
      );
    }
  } finally {
    await pool.end();
  }
}
