import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createBetterAuthService } from "../config/auth";
import { loadAdminCredentials, loadDatabaseUrl } from "../config/env";
import * as schema from "../db/schema";

/**
 * One-off owner bootstrap (ROADMAP M1).
 *
 * There is no dashboard surface that can create the FIRST Account: every admin
 * route sits behind the auth guard, which is a membership check against
 * `admin_users`, and the login endpoint refuses any identity that is not
 * already in that table. So the first Account is made out of band, by this
 * script, directly against the identity store.
 *
 * Two rows make an Account, and both are needed (ADR-0035: `admin_users.user_id`
 * is a foreign key to the Better Auth `"user"` table's id — no Account can
 * exist without an auth identity):
 *
 *   1. the Better Auth identity, created with the owner credential; and
 *   2. the `admin_users` row, which is what every admin gate actually checks.
 *
 * Idempotent by design: re-running adopts the existing identity and does not
 * fail, so the script is safe to run twice.
 *
 * Run with `pnpm --filter server bootstrap:owner` and ADMIN_EMAIL /
 * ADMIN_PASSWORD / BETTER_AUTH_SECRET / DATABASE_URL set. The first two are
 * required by THIS script (and the integration harness), not by the running
 * server, which boots without them (ADR-0022 §9) — so they belong in the
 * operator's shell, never in the deployed service's variables.
 */
async function findUserIdByEmail(
  pool: Pool,
  email: string,
): Promise<string | null> {
  const { rows } = await pool.query<{ id: string }>(
    'select id from "user" where lower(email) = lower($1)',
    [email],
  );
  return rows[0]?.id ?? null;
}

async function main(): Promise<void> {
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } =
    loadAdminCredentials();
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error(
      "BETTER_AUTH_SECRET is required to run bootstrap:owner (the Better Auth identity store)",
    );
  }
  const pool = new Pool({ connectionString: loadDatabaseUrl() });
  let userId: string;
  try {
    const db = drizzle(pool, { schema });
    const auth = createBetterAuthService(db, {
      secret,
      baseURL: process.env.BETTER_AUTH_URL,
    });

    const existing = await findUserIdByEmail(pool, email);
    if (existing) {
      userId = existing;
      await pool.query('update "user" set role = $1 where id = $2', [
        "admin",
        userId,
      ]);
      console.log(`Auth identity for ${email} already exists; adopting it.`);
    } else {
      const identity = await auth.createUser("", {
        email,
        password,
        name: "Owner",
      });
      userId = identity.id;
      console.log(`Created auth identity for ${email}.`);
    }

    // Raw pg (the script's own pool, closed below) rather than the drizzle
    // client. The seeded Administrator Role exists as of migration 0007;
    // ownership is the `is_super_admin` property, not a Role (ADR-0019).
    // Re-running promotes an existing row rather than leaving a pre-0007
    // Account without the ownership flag.
    const existingAccount = await pool.query(
      "select 1 from admin_users where user_id = $1",
      [userId],
    );
    await pool.query(
      `insert into admin_users (user_id, role_id, is_super_admin)
       values ($1, 'administrator', true)
       on conflict (user_id) do update set is_super_admin = true`,
      [userId],
    );
    console.log(
      existingAccount.rowCount === 1
        ? `Adopted ${email} (${userId}) as the Super Admin.`
        : `Granted the Super Admin ownership to ${email} (${userId}).`,
    );
  } finally {
    await pool.end();
  }

  console.log(`\nOwner ready: ${email} (user_id ${userId})`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
