// G2 spike (migration plan T008 / issue #105): prove Better Auth's
// server-side semantics map onto the behaviours the current GoTrue flows
// rely on, before ADR 0035 commits the migration to them.
//
// QUARANTINED: throwaway spike code on the migration branch only. Never
// merge to `dev`; Phase 3 (PR-B) supersedes this file with the real
// in-app auth wiring.
//
// Usage (from the repo root; packages resolve via apps/server — see below):
//   $env:G2_PG_URL = "postgresql://postgres:spike@127.0.0.1:55432/g2_spike"
//   node deploy/g2-spike.mjs [--keep] [--attempts 10]
//
// Connection: G2_PG_URL is required (exit 2 when missing). The spike
// drops and recreates its four Better Auth tables in the target database
// (point it only at a scratch database) and drops them again at the end
// unless --keep is given. Exit codes: 0 = verified, 1 = a step failed,
// 2 = usage/configuration error.

import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

// This script lives in deploy/, outside any workspace package, so package
// resolution goes through apps/server (which carries pg, drizzle-orm and
// — for this spike — better-auth).
async function load(name) {
  try {
    return await import(name);
  } catch {
    return createRequire(path.join(here, "../apps/server/package.json"))(name);
  }
}

let betterAuth, admin, bearer, drizzleAdapter, pg, drizzle;
let pgTable, text, boolean, timestamp;

const args = process.argv.slice(2);
const keepSchema = args.includes("--keep");
let maxAttempts = 10;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--attempts") {
    maxAttempts = Number(args[i + 1]);
    i++;
  } else if (args[i] !== "--keep") {
    console.error(`unknown argument: ${args[i]}`);
    process.exit(2);
  }
}
if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
  console.error("--attempts must be a positive integer");
  process.exit(2);
}

function connectionString() {
  const url = process.env.G2_PG_URL;
  if (!url) {
    console.error(
      "G2_PG_URL is required (point it only at a scratch database)",
    );
    process.exit(2);
  }
  return url;
}

// --- Lifecycle state machine -------------------------------------------
// Every step transition goes through transition(); the catch block enters
// FAILED through the map too, never by direct assignment.
const TRANSITIONS = {
  INIT: ["CONFIGURING", "FAILED"],
  CONFIGURING: ["SCHEMA_READY", "FAILED"],
  SCHEMA_READY: ["SEEDED", "FAILED"],
  SEEDED: ["PASSWORD_FLOOR_VERIFIED", "FAILED"],
  PASSWORD_FLOOR_VERIFIED: ["SIGNIN_VERIFIED", "FAILED"],
  SIGNIN_VERIFIED: ["BEARER_VERIFIED", "FAILED"],
  BEARER_VERIFIED: ["FIELDS_VERIFIED", "FAILED"],
  FIELDS_VERIFIED: ["REVOCATION_VERIFIED", "FAILED"],
  REVOCATION_VERIFIED: ["FORCE_RESET_VERIFIED", "FAILED"],
  FORCE_RESET_VERIFIED: ["SIGNOUT_VERIFIED", "FAILED"],
  SIGNOUT_VERIFIED: ["CLEANED_UP", "DONE", "FAILED"],
  CLEANED_UP: ["DONE"],
  DONE: [],
  FAILED: [],
};

let state = "INIT";
function transition(next) {
  if (!TRANSITIONS[state].includes(next)) {
    throw new Error(`illegal transition ${state} -> ${next}`);
  }
  state = next;
  console.log(JSON.stringify({ step: state }));
}

// Loads run after the machine definition so a resolution failure (e.g.
// dependencies never installed in this checkout) is recorded as FAILED
// from INIT through the map instead of an uncaught crash.
try {
  ({ betterAuth } = await load("better-auth"));
  ({ admin, bearer } = await load("better-auth/plugins"));
  ({ drizzleAdapter } = await load("@better-auth/drizzle-adapter"));
  const pgModule = await load("pg");
  pg = pgModule.default ?? pgModule;
  ({ drizzle } = await load("drizzle-orm/node-postgres"));
  ({ pgTable, text, boolean, timestamp } = await load("drizzle-orm/pg-core"));
} catch (err) {
  console.log(
    JSON.stringify({
      step: "FAILED",
      from: state,
      message: String(err?.message ?? err),
    }),
  );
  transition("FAILED");
  process.exit(1);
}

function assert(cond, label) {
  if (!cond) throw new Error(`check failed: ${label}`);
}

async function captureRejection(label, fn) {
  try {
    await fn();
    return { label, rejected: false };
  } catch (err) {
    return {
      label,
      rejected: true,
      status: err?.status ?? err?.statusCode ?? null,
    };
  }
}

async function expectReject(label, fn) {
  const result = await captureRejection(label, fn);
  if (!result.rejected) throw new Error(`expected rejection: ${label}`);
  return result;
}

function bearerHeaders(token) {
  return new Headers({ authorization: `Bearer ${token}` });
}

function extractToken(res) {
  if (!res) return null;
  if (typeof res.token === "string" && res.token) return res.token;
  const headers = res.headers;
  const value =
    headers?.get?.("set-auth-token") ??
    headers?.get?.("Set-Auth-Token") ??
    null;
  return value || null;
}

// --- Better Auth schema (mirrors the DDL below) -------------------------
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

const DROP_SQL = `
  DROP TABLE IF EXISTS "session";
  DROP TABLE IF EXISTS "account";
  DROP TABLE IF EXISTS "verification";
  DROP TABLE IF EXISTS "user";
`;

const CREATE_SQL = `
  CREATE TABLE "user" (
    "id" text PRIMARY KEY,
    "name" text NOT NULL,
    "email" text NOT NULL UNIQUE,
    "emailVerified" boolean NOT NULL DEFAULT false,
    "image" text,
    "createdAt" timestamp NOT NULL,
    "updatedAt" timestamp NOT NULL,
    "role" text NOT NULL DEFAULT 'user',
    "banned" boolean DEFAULT false,
    "banReason" text,
    "banExpires" timestamp
  );
  CREATE TABLE "session" (
    "id" text PRIMARY KEY,
    "expiresAt" timestamp NOT NULL,
    "token" text NOT NULL UNIQUE,
    "createdAt" timestamp NOT NULL,
    "updatedAt" timestamp NOT NULL,
    "ipAddress" text,
    "userAgent" text,
    "impersonatedBy" text,
    "userId" text NOT NULL REFERENCES "user"("id")
  );
  CREATE TABLE "account" (
    "id" text PRIMARY KEY,
    "accountId" text NOT NULL,
    "providerId" text NOT NULL,
    "userId" text NOT NULL REFERENCES "user"("id"),
    "accessToken" text,
    "refreshToken" text,
    "idToken" text,
    "accessTokenExpiresAt" timestamp,
    "refreshTokenExpiresAt" timestamp,
    "scope" text,
    "password" text,
    "createdAt" timestamp NOT NULL,
    "updatedAt" timestamp NOT NULL
  );
  CREATE TABLE "verification" (
    "id" text PRIMARY KEY,
    "identifier" text NOT NULL,
    "value" text NOT NULL,
    "expiresAt" timestamp NOT NULL,
    "createdAt" timestamp,
    "updatedAt" timestamp
  );
`;

// Spike-only credentials (local scratch database; never production).
const ADMIN_EMAIL = "spike-admin@komyuter.local";
const ADMIN_PASSWORD = "spike-admin-password-1";
const OPERATOR_EMAIL = "spike-op@komyuter.local";
const OPERATOR_TEMP_PASSWORD = "spike-operator-temp-1";
const OPERATOR_NEW_PASSWORD = "spike-operator-new-1";
const OPERATOR_RESET_PASSWORD = "spike-operator-reset-1";
const SHORT_PASSWORD = "elevenchars"; // exactly 11 characters

const evidence = { checks: {} };
let pool = null;
let schemaCreated = false;

try {
  transition("CONFIGURING");
  const url = connectionString();
  const needsSsl = !/(127\.0\.0\.1|localhost)/.test(url);

  // Fresh pool per attempt: a pool/client that failed to connect cannot
  // be assumed reusable (the G1 spike audit's retry lesson).
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const candidate = new pg.Pool({
      connectionString: url,
      ssl: needsSsl ? { rejectUnauthorized: false } : false,
    });
    try {
      await candidate.query("select 1");
      pool = candidate;
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      await candidate.end().catch(() => undefined);
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
      }
    }
  }
  if (lastError) throw lastError;

  const db = drizzle(pool);
  const auth = betterAuth({
    secret: "g2-spike-secret-not-for-production-0123456789",
    baseURL: "http://localhost:3999",
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user, session, account, verification },
    }),
    emailAndPassword: { enabled: true, minPasswordLength: 12 },
    plugins: [admin(), bearer()],
  });

  transition("SCHEMA_READY");
  // Split multi-statement SQL: pg's simple-query path handles it, but
  // execute statement-by-statement so a failure names its statement.
  for (const sql of [...DROP_SQL.split(";"), ...CREATE_SQL.split(";")]) {
    const statement = sql.trim();
    if (statement) await pool.query(statement);
  }
  schemaCreated = true;
  const versionRow = await pool.query("select version() as v");
  evidence.pgVersion = versionRow.rows[0].v;
  transition("SEEDED");

  // Bootstrap admin: sign up, then promote the role directly in the DB.
  // (The production equivalent is the PR-B bootstrap-owner script.)
  const bootstrap = await auth.api.signUpEmail({
    body: { name: "Spike Admin", email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  assert(bootstrap?.user?.id, "bootstrap sign-up returns a user id");
  const promoted = await pool.query(
    `update "user" set "role" = 'admin' where "email" = $1`,
    [ADMIN_EMAIL],
  );
  assert(
    promoted.rowCount === 1,
    "bootstrap admin role promotion hits one row",
  );

  const adminSignIn = await auth.api.signInEmail({
    body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  const adminToken = extractToken(adminSignIn);
  assert(adminToken, "admin sign-in returns a token");
  const adminHeaders = bearerHeaders(adminToken);

  // Invite-style creation: server-generated temporary password, verified.
  const created = await auth.api.createUser({
    body: {
      name: "Spike Operator",
      email: OPERATOR_EMAIL,
      password: OPERATOR_TEMP_PASSWORD,
      emailVerified: true,
    },
    headers: adminHeaders,
  });
  const operator = created?.user ?? created;
  assert(
    typeof operator?.id === "string" && operator.id,
    "admin createUser returns an id",
  );
  const operatorId = operator.id;
  evidence.checks.inviteCreate = {
    emailVerified: operator.emailVerified ?? null,
    hasRoleField: "role" in operator,
  };

  transition("PASSWORD_FLOOR_VERIFIED");
  // Recorded, not asserted: whether the admin invite-create path honours
  // minPasswordLength is itself a mapping result for the ADR.
  const floorAdmin = await captureRejection(
    "admin createUser rejects 11-char password",
    () =>
      auth.api.createUser({
        body: {
          name: "Short",
          email: "short@komyuter.local",
          password: SHORT_PASSWORD,
          emailVerified: true,
        },
        headers: adminHeaders,
      }),
  );
  const floorSignUp = await expectReject(
    "signUpEmail rejects 11-char password",
    () =>
      auth.api.signUpEmail({
        body: {
          name: "Short",
          email: "short2@komyuter.local",
          password: SHORT_PASSWORD,
        },
      }),
  );
  evidence.checks.passwordFloor = {
    adminCreate: floorAdmin,
    signUp: floorSignUp,
  };

  transition("SIGNIN_VERIFIED");
  const signInA = await auth.api.signInEmail({
    body: { email: OPERATOR_EMAIL, password: OPERATOR_TEMP_PASSWORD },
  });
  const tokenA = extractToken(signInA);
  assert(tokenA, "operator sign-in returns token A");
  const wrongPassword = await expectReject("wrong password rejected", () =>
    auth.api.signInEmail({
      body: { email: OPERATOR_EMAIL, password: "definitely-wrong-password" },
    }),
  );
  evidence.checks.wrongPasswordRejected = wrongPassword;
  const signInB = await auth.api.signInEmail({
    body: { email: OPERATOR_EMAIL, password: OPERATOR_TEMP_PASSWORD },
  });
  const tokenB = extractToken(signInB);
  assert(
    tokenB && tokenB !== tokenA,
    "second sign-in returns a distinct token B",
  );

  transition("BEARER_VERIFIED");
  const sessionA = await auth.api.getSession({
    headers: bearerHeaders(tokenA),
  });
  assert(
    sessionA?.user?.id === operatorId,
    "bearer token A resolves to the operator",
  );
  const bogusSession = await auth.api.getSession({
    headers: bearerHeaders("bogus-token"),
  });
  assert(!bogusSession, "bogus bearer token resolves to no session");
  const anonymousSession = await auth.api.getSession({
    headers: new Headers(),
  });
  assert(!anonymousSession, "missing bearer token resolves to no session");

  transition("FIELDS_VERIFIED");
  const fieldsUser = sessionA.user;
  evidence.checks.userFields = Object.keys(fieldsUser).sort();
  evidence.checks.nameEmail = {
    name: fieldsUser.name,
    email: fieldsUser.email,
    emailVerified: fieldsUser.emailVerified,
  };
  assert(
    fieldsUser.name === "Spike Operator",
    "name survives the invite-create round trip",
  );
  assert(fieldsUser.email === OPERATOR_EMAIL, "email round-trips");
  const sessionsResult = await auth.api.listUserSessions({
    body: { userId: operatorId },
    headers: adminHeaders,
  });
  const sessions = Array.isArray(sessionsResult)
    ? sessionsResult
    : (sessionsResult?.sessions ?? []);
  assert(sessions.length >= 2, "both sign-in sessions are listable");
  evidence.checks.sessionsListable = {
    count: sessions.length,
    hasCreatedAt: sessions.every((s) => s.createdAt != null),
    hasTokenField: sessions.every((s) => typeof s.token === "string"),
    lastSignInAtOnUser: "lastSignInAt" in fieldsUser,
  };

  transition("REVOCATION_VERIFIED");
  await auth.api.changePassword({
    body: {
      currentPassword: OPERATOR_TEMP_PASSWORD,
      newPassword: OPERATOR_NEW_PASSWORD,
      revokeOtherSessions: true,
    },
    headers: bearerHeaders(tokenA),
  });
  const sessionBAfter = await auth.api.getSession({
    headers: bearerHeaders(tokenB),
  });
  assert(!sessionBAfter, "password change revokes the other session (token B)");
  const sessionAAfter = await auth.api.getSession({
    headers: bearerHeaders(tokenA),
  });
  evidence.checks.passwordChange = {
    otherSessionRevoked: !sessionBAfter,
    currentSessionSurvives: Boolean(sessionAAfter),
  };
  const signInC = await auth.api.signInEmail({
    body: { email: OPERATOR_EMAIL, password: OPERATOR_NEW_PASSWORD },
  });
  const tokenC = extractToken(signInC);
  assert(tokenC, "fresh sign-in with the new password issues token C");

  transition("FORCE_RESET_VERIFIED");
  await auth.api.setUserPassword({
    body: { userId: operatorId, newPassword: OPERATOR_RESET_PASSWORD },
    headers: adminHeaders,
  });
  const sessionCAfterReset = await auth.api.getSession({
    headers: bearerHeaders(tokenC),
  });
  // Recorded, not asserted: whether setUserPassword alone revokes is a
  // mapping result for the ADR. The composed flow PR-B needs is
  // setUserPassword + revokeUserSessions.
  await auth.api.revokeUserSessions({
    body: { userId: operatorId },
    headers: adminHeaders,
  });
  const sessionCAfter = await auth.api.getSession({
    headers: bearerHeaders(tokenC),
  });
  assert(
    !sessionCAfter,
    "force-reset composed with revokeUserSessions revokes token C",
  );
  evidence.checks.forceReset = {
    setPasswordAloneRevokes: !sessionCAfterReset,
    composedRevokes: !sessionCAfter,
  };
  const signInD = await auth.api.signInEmail({
    body: { email: OPERATOR_EMAIL, password: OPERATOR_RESET_PASSWORD },
  });
  const tokenD = extractToken(signInD);
  assert(tokenD, "sign-in with the reset password issues token D");

  transition("SIGNOUT_VERIFIED");
  const signInE = await auth.api.signInEmail({
    body: { email: OPERATOR_EMAIL, password: OPERATOR_RESET_PASSWORD },
  });
  const tokenE = extractToken(signInE);
  assert(tokenE && tokenE !== tokenD, "second live session token E issued");
  await auth.api.signOut({ headers: bearerHeaders(tokenD) });
  const sessionDAfter = await auth.api.getSession({
    headers: bearerHeaders(tokenD),
  });
  assert(!sessionDAfter, "signOut revokes the current session (token D)");
  const sessionEAfterSignOut = await auth.api.getSession({
    headers: bearerHeaders(tokenE),
  });
  evidence.checks.signOutScope = {
    currentRevoked: !sessionDAfter,
    otherSurvivesSignOut: Boolean(sessionEAfterSignOut),
  };
  await auth.api.revokeUserSessions({
    body: { userId: operatorId },
    headers: adminHeaders,
  });
  const sessionEAfterRevoke = await auth.api.getSession({
    headers: bearerHeaders(tokenE),
  });
  assert(
    !sessionEAfterRevoke,
    "revokeUserSessions revokes every remaining session (token E)",
  );
  evidence.checks.revokeUserSessionsRevokesAll = !sessionEAfterRevoke;
} catch (err) {
  console.log(
    JSON.stringify({
      step: "FAILED",
      from: state,
      message: String(err?.message ?? err),
    }),
  );
  transition("FAILED");
  // Recorded-not-asserted mapping results must survive a later failure:
  // the accumulated evidence is the spike's deliverable.
  console.log(JSON.stringify({ step: "EVIDENCE_PARTIAL", ...evidence }));
  process.exitCode = 1;
} finally {
  if (pool && schemaCreated && !keepSchema) {
    try {
      for (const sql of DROP_SQL.split(";")) {
        const statement = sql.trim();
        if (statement) await pool.query(statement);
      }
      if (state !== "FAILED") transition("CLEANED_UP");
    } catch (cleanupErr) {
      // Cleanup failure must not mask the verified result; the tables are
      // dropped at the next run's SCHEMA_READY step regardless.
      console.log(
        JSON.stringify({
          step: "CLEANUP_FAILED",
          message: String(cleanupErr?.message ?? cleanupErr),
        }),
      );
    }
  }
  if (pool) await pool.end().catch(() => undefined);
}

if (state !== "FAILED") {
  transition("DONE");
  console.log(JSON.stringify({ step: "EVIDENCE", ...evidence }));
}
