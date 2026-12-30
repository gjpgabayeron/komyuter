import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { pgTable, text, boolean, timestamp } from "drizzle-orm/pg-core";
import { betterAuth } from "better-auth";
import { admin, bearer } from "better-auth/plugins";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { loadAdminCredentials, loadDatabaseUrl } from "../config/env";

/**
 * Local-dev seed (roadmap migration, ADR-0035, PR-A/T012).
 *
 * Provisions what `supabase/seed.sql` used to provide on first start, against
 * the local compose Postgres (apps/server/docker-compose.yml):
 *
 *   1. the dev admin identity, created through the Better Auth API (never by
 *      inserting a password hash directly — seed.sql's pgcrypto bypass is gone),
 *   2. the matching `admin_users` row (Super Admin / Administrator Role), and
 *   3. the default fare configuration (FR-015/FR-016), mirroring seed.sql.
 *
 * Idempotent: re-running adopts the existing identity and re-asserts the
 * Account + fare rows. Safe to run repeatedly; `pnpm --filter server
 * db:reset` runs it after a clean `docker compose down -v`.
 *
 * LOOPBACK ONLY. Refuses any non-loopback DATABASE_URL host before touching
 * the database — this script writes an Owner Account, and no hosted database
 * (staging/production) may ever receive one from a developer machine.
 * Production/staging identities are provisioned by the cutover scripts
 * (PR-C), not by this file.
 *
 * Credentials: ADMIN_EMAIL/ADMIN_PASSWORD from the environment when either is
 * set (validated by loadAdminCredentials, >=12 chars), else the committed dev
 * defaults below — the same dev credential seed.sql documented.
 */

const DEFAULT_ADMIN_EMAIL = "admin@komyuter.ph";
const DEFAULT_ADMIN_PASSWORD = "komyuter-admin-dev"; // DEV-ONLY, loopback only

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

// Better Auth table definitions, mirroring migration
// 0021_better_auth_tables.sql (the G2 spike proved this shape against
// PostgreSQL 17). Table/column names are quoted camelCase in DDL.
const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("emailVerified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("createdAt").notNull(),
  updatedAt: timestamp("updatedAt").notNull(),
  role: text("role").notNull().default("user"),
  banned: boolean("banned").default(false),
  banReason: text("banReason"),
  banExpires: timestamp("banExpires"),
});
const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expiresAt").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("createdAt").notNull(),
  updatedAt: timestamp("updatedAt").notNull(),
  ipAddress: text("ipAddress"),
  userAgent: text("userAgent"),
  impersonatedBy: text("impersonatedBy"),
  userId: text("userId")
    .notNull()
    .references(() => user.id),
});
const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("accountId").notNull(),
  providerId: text("providerId").notNull(),
  userId: text("userId")
    .notNull()
    .references(() => user.id),
  accessToken: text("accessToken"),
  refreshToken: text("refreshToken"),
  idToken: text("idToken"),
  accessTokenExpiresAt: timestamp("accessTokenExpiresAt"),
  refreshTokenExpiresAt: timestamp("refreshTokenExpiresAt"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("createdAt").notNull(),
  updatedAt: timestamp("updatedAt").notNull(),
});
const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expiresAt").notNull(),
  createdAt: timestamp("createdAt"),
  updatedAt: timestamp("updatedAt"),
});

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function main(): Promise<void> {
  const databaseUrl = loadDatabaseUrl();
  const { hostname } = new URL(databaseUrl);
  if (!LOOPBACK_HOSTS.has(hostname)) {
    throw new Error(
      `seed-local refuses non-loopback DATABASE_URL host "${hostname}" (loopback only)`,
    );
  }

  const useEnvCredentials = Boolean(
    process.env.ADMIN_EMAIL || process.env.ADMIN_PASSWORD,
  );
  const credentials = useEnvCredentials
    ? loadAdminCredentials()
    : {
        ADMIN_EMAIL: DEFAULT_ADMIN_EMAIL,
        ADMIN_PASSWORD: DEFAULT_ADMIN_PASSWORD,
      };
  const email = credentials.ADMIN_EMAIL;
  const password = credentials.ADMIN_PASSWORD;

  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const db = drizzle(pool);
    const auth = betterAuth({
      secret: process.env.BETTER_AUTH_SECRET ?? "local-dev-only-not-a-secret",
      baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
      database: drizzleAdapter(db, {
        provider: "pg",
        schema: { user, session, account, verification },
      }),
      emailAndPassword: {
        enabled: true,
        // ADR-0035/T008: floor of 12 (mirrors the old Supabase dashboard
        // policy). Enforced by Better Auth on sign-up/password-change; the
        // admin-create path does not enforce it (G2 finding), which is why
        // PR-B keeps server-generated invite passwords >= 12 chars too.
        minPasswordLength: 12,
        // Invite-only local accounts are usable immediately; createUser
        // cannot set emailVerified (G2 finding), so verification must stay
        // non-required for the seeded-login flow to work.
        requireEmailVerification: false,
      },
      plugins: [admin(), bearer()],
      advanced: {
        database: {
          // Local `admin_users.user_id` is a uuid FK (to the local shim's
          // auth.users, until PR-C retargets it to this table), so Better
          // Auth ids must be uuids locally.
          generateId: () => randomUUID(),
        },
      },
    });

    const existing = await pool.query<{ id: string }>(
      'select id from "user" where email = $1',
      [email],
    );

    let userId: string;
    if (existing.rows[0]) {
      userId = existing.rows[0].id;
      try {
        await auth.api.signInEmail({ body: { email, password } });
      } catch {
        throw new Error(
          "existing Better Auth user present but the configured credential " +
            "cannot sign in — run `pnpm --filter server db:reset` for a clean reseed (or fix ADMIN_EMAIL/ADMIN_PASSWORD)",
        );
      }
    } else {
      const created = await auth.api.signUpEmail({
        body: { email, password, name: "Owner" },
      });
      userId = created.user.id;
      if (!UUID_RE.test(userId)) {
        throw new Error(
          `Better Auth generated a non-uuid user id "${userId}"; ` +
            "advanced.database.generateId must return uuids for the local FK (see header)",
        );
      }
      await pool.query('update "user" set role = $1 where id = $2', [
        "admin",
        userId,
      ]);
    }

    // Local shim table (runner's local-only auth.users): keeps migration
    // 0002's FK satisfiable until PR-C retargets admin_users to "user"(id).
    await pool.query(
      "insert into auth.users (id, email) values ($1, $2) on conflict (id) do nothing",
      [userId, email],
    );

    // The Account row (mirrors bootstrap-owner.ts): Super Admin, safe to
    // re-run.
    await pool.query(
      `insert into admin_users (user_id, role_id, is_super_admin)
       values ($1, 'administrator', true)
       on conflict (user_id) do update set is_super_admin = true`,
      [userId],
    );

    // Default fare configuration, mirroring supabase/seed.sql (FR-015).
    await pool.query(
      `insert into fare_configs (fare_config_id, label, base_fare, base_distance_km, rate_per_km, student_discount_pct, senior_discount_pct, is_default, is_active)
       values ('default', 'LTFRB Default Fare', 13.00, 4.00, 1.80, 20.00, 20.00, true, true)
       on conflict (fare_config_id) do nothing`,
    );

    // Proof: the seeded credential signs in and yields a bearer token.
    const proof = await auth.api.signInEmail({ body: { email, password } });
    if (!proof.token) {
      throw new Error("seeded sign-in proof failed: no token returned");
    }

    console.log(JSON.stringify({ step: "SEEDED", email, host: hostname }));
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      step: "SEED_FAILED",
      message: String(err instanceof Error ? err.message : err),
    }),
  );
  process.exit(1);
});
