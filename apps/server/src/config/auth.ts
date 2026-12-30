import { randomUUID } from "node:crypto";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { betterAuth } from "better-auth";
import { admin, bearer } from "better-auth/plugins";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { eq, sql } from "drizzle-orm";
import type { Db } from "./db";
import type { Env } from "./env";
import { createSupabaseAdmin } from "./supabase";
import {
  authAccounts,
  authSessions,
  authUsers,
  authVerifications,
} from "../db/schema";

/**
 * Provider-neutral auth seam (ADR-0035, PR-B).
 *
 * The routes used to call GoTrue directly through `deps.supabase`; they now
 * depend on this interface instead. `AUTH_PROVIDER=supabase` (the default
 * until the PR-C cutover) reproduces the GoTrue behaviour exactly; the
 * Better Auth implementation composes the semantics proven in the G2 spike
 * (deploy/g2-spike.mjs): password replacement revokes every session, a
 * force-reset is set-password + revoke-sessions, and sign-out everywhere is
 * revoke-all-sessions with a current-session fallback.
 */
export interface AuthIdentity {
  id: string;
  email: string;
  name: string;
  lastSignInAt: string | null;
}

export interface AuthService {
  verifyToken(token: string): Promise<AuthIdentity | null>;
  signIn(
    email: string,
    password: string,
  ): Promise<{ token: string; identity: AuthIdentity } | null>;
  verifyPassword(email: string, password: string): Promise<boolean>;
  /**
   * Replace the password and end every existing session (the GoTrue
   * `updateUserById` behaviour). The Better Auth implementation uses
   * `changePassword` with `revokeOtherSessions`, which needs the current
   * password the caller has just verified.
   */
  replacePassword(
    actorToken: string,
    userId: string,
    newPassword: string,
    currentPassword: string,
  ): Promise<void>;
  issueToken(email: string, password: string): Promise<string>;
  createUser(
    actorToken: string,
    input: { email: string; password: string; name: string },
  ): Promise<AuthIdentity>;
  deleteUser(actorToken: string, userId: string): Promise<void>;
  /** Force-reset: set the password AND revoke the target's sessions. */
  setUserPassword(
    actorToken: string,
    userId: string,
    password: string,
  ): Promise<void>;
  revokeAllSessions(actorToken: string, userId: string): Promise<void>;
  signOutEverywhere(token: string): Promise<void>;
  getIdentity(userId: string): Promise<AuthIdentity | null>;
  listIdentities(): Promise<Map<string, AuthIdentity>>;
  findUserIdByEmail(email: string): Promise<string | null>;
}

/** Error carrying a stable `code`, mirroring GoTrue's `email_exists`. */
export class AuthCodedError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function toEmailExistsError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  if (/already|exist|duplicate|registered/i.test(message)) {
    return new AuthCodedError("email_exists", message);
  }
  return err instanceof Error ? err : new Error(message);
}

export function bearerHeaders(token: string): Headers {
  return new Headers({ authorization: `Bearer ${token}` });
}

export function extractToken(res: unknown): string | null {
  if (!res || typeof res !== "object") return null;
  const record = res as {
    token?: unknown;
    session?: { token?: unknown };
    headers?: Headers;
  };
  if (typeof record.token === "string" && record.token) return record.token;
  if (typeof record.session?.token === "string" && record.session.token) {
    return record.session.token;
  }
  const headers = record.headers;
  if (headers && typeof headers.get === "function") {
    return headers.get("set-auth-token") ?? headers.get("Set-Auth-Token");
  }
  return null;
}

function userOf(
  res: unknown,
): { id: string; email: string; name: string } | null {
  if (!res || typeof res !== "object") return null;
  const wrapped = (res as { user?: unknown }).user;
  const target = (wrapped && typeof wrapped === "object" ? wrapped : res) as {
    id?: unknown;
    email?: unknown;
    name?: unknown;
  };
  if (typeof target.id !== "string" || !target.id) return null;
  return {
    id: target.id,
    email: typeof target.email === "string" ? target.email : "",
    name: typeof target.name === "string" ? target.name : "",
  };
}

export function createBetterAuth(
  db: Db,
  opts: { secret: string; baseURL?: string },
) {
  return betterAuth({
    secret: opts.secret,
    ...(opts.baseURL ? { baseURL: opts.baseURL } : {}),
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: authUsers,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
      },
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      requireEmailVerification: false,
    },
    session: { expiresIn: 60 * 60 * 24, updateAge: 60 * 60 },
    // Identity ids are uuids: admin_users.user_id is a uuid FK into
    // "user"(id) since migration 0022, so Better Auth must generate uuids
    // rather than its default opaque ids.
    advanced: { database: { generateId: () => randomUUID() } },
    plugins: [admin(), bearer()],
  });
}

type BetterAuthInstance = ReturnType<typeof createBetterAuth>;

export function createBetterAuthService(
  db: Db,
  opts: { secret: string; baseURL?: string },
): AuthService {
  return wrapBetterAuth(db, createBetterAuth(db, opts));
}

function wrapBetterAuth(db: Db, auth: BetterAuthInstance): AuthService {
  async function lastSignInFor(userId: string): Promise<string | null> {
    const rows = await db
      .select({ createdAt: authSessions.createdAt })
      .from(authSessions)
      .where(eq(authSessions.userId, userId))
      .orderBy(sql`${authSessions.createdAt} desc`)
      .limit(1);
    const value: unknown = rows[0]?.createdAt;
    if (value instanceof Date) return value.toISOString();
    return typeof value === "string" ? value : null;
  }

  async function toIdentity(user: {
    id: string;
    email: string;
    name: string;
  }): Promise<AuthIdentity> {
    return {
      id: user.id,
      email: user.email ?? "",
      name: user.name ?? "",
      lastSignInAt: await lastSignInFor(user.id),
    };
  }

  async function signIn(
    email: string,
    password: string,
  ): Promise<{ token: string; identity: AuthIdentity } | null> {
    try {
      const res = await auth.api.signInEmail({ body: { email, password } });
      const token = extractToken(res);
      const user = userOf(res);
      if (!token || !user) return null;
      return { token, identity: await toIdentity(user) };
    } catch {
      return null;
    }
  }

  return {
    async verifyToken(token) {
      if (!token) return null;
      const session = await auth.api
        .getSession({ headers: bearerHeaders(token) })
        .catch(() => null);
      const user = userOf(session);
      return user ? toIdentity(user) : null;
    },

    signIn,

    async verifyPassword(email, password) {
      return (await signIn(email, password)) !== null;
    },

    async replacePassword(actorToken, _userId, newPassword, currentPassword) {
      await auth.api.changePassword({
        body: {
          currentPassword,
          newPassword,
          revokeOtherSessions: true,
        },
        headers: bearerHeaders(actorToken),
      });
    },

    async issueToken(email, password) {
      const res = await auth.api.signInEmail({ body: { email, password } });
      const token = extractToken(res);
      if (!token) throw new Error("no session returned");
      return token;
    },

    async createUser(actorToken, { email, password, name }) {
      const displayName = name.trim() ? name : (email.split("@")[0] ?? email);
      let created: unknown;
      try {
        created = await auth.api.createUser({
          body: { name: displayName, email, password },
          headers: bearerHeaders(actorToken),
        });
      } catch (err) {
        throw toEmailExistsError(err);
      }
      const user = userOf(created);
      if (!user) throw new Error("Could not create the user");
      // The BA `role` is not the app Role; 'admin' here only unlocks the
      // admin-plugin endpoints this service calls with the actor token.
      // An empty input name keeps the localpart only for the create call
      // above; stored and returned, the identity matches the Supabase
      // implementation's empty name for a nameless invite.
      await db
        .update(authUsers)
        .set(name.trim() ? { role: "admin" } : { role: "admin", name: "" })
        .where(eq(authUsers.id, user.id));
      return {
        id: user.id,
        email: user.email ?? email,
        name: name.trim() ? name : "",
        lastSignInAt: null,
      };
    },

    async deleteUser(_actorToken, userId) {
      await db.delete(authSessions).where(eq(authSessions.userId, userId));
      await db.delete(authAccounts).where(eq(authAccounts.userId, userId));
      await db.delete(authUsers).where(eq(authUsers.id, userId));
    },

    async setUserPassword(actorToken, userId, password) {
      const headers = bearerHeaders(actorToken);
      await auth.api.setUserPassword({
        body: { userId, newPassword: password },
        headers,
      });
      await auth.api.revokeUserSessions({ body: { userId }, headers });
    },

    async revokeAllSessions(actorToken, userId) {
      await auth.api.revokeUserSessions({
        body: { userId },
        headers: bearerHeaders(actorToken),
      });
    },

    async signOutEverywhere(token) {
      const headers = bearerHeaders(token);
      const session = await auth.api.getSession({ headers }).catch(() => null);
      const user = userOf(session);
      if (user) {
        try {
          await auth.api.revokeUserSessions({
            body: { userId: user.id },
            headers,
          });
          return;
        } catch {
          // Fall through to current-session sign-out (best-effort logout).
        }
      }
      await auth.api.signOut({ headers });
    },

    async getIdentity(userId) {
      const rows = await db
        .select()
        .from(authUsers)
        .where(eq(authUsers.id, userId))
        .limit(1);
      const row = rows[0];
      return row ? toIdentity(row) : null;
    },

    async listIdentities() {
      const users = await db.select().from(authUsers);
      const identities = new Map<string, AuthIdentity>();
      for (const user of users) {
        identities.set(user.id, await toIdentity(user));
      }
      return identities;
    },

    async findUserIdByEmail(email) {
      const rows = await db
        .select({ id: authUsers.id })
        .from(authUsers)
        .where(sql`lower(${authUsers.email}) = lower(${email})`)
        .limit(1);
      return rows[0]?.id ?? null;
    },
  };
}

function identityOfUser(user: User): AuthIdentity {
  const metadata = user.user_metadata as { full_name?: unknown } | undefined;
  return {
    id: user.id,
    email: user.email ?? "",
    name: typeof metadata?.full_name === "string" ? metadata.full_name : "",
    lastSignInAt: user.last_sign_in_at ?? null,
  };
}

function errorFromSupabase(
  error: { message: string; code?: string } | null,
): Error {
  const err = new Error(error?.message ?? "Supabase auth operation failed");
  if (error?.code) (err as { code?: string }).code = error.code;
  return err;
}

function createSupabaseAuthService(supabase: SupabaseClient): AuthService {
  async function signIn(
    email: string,
    password: string,
  ): Promise<{ token: string; identity: AuthIdentity } | null> {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (error || !data.session || !data.user) return null;
    return {
      token: data.session.access_token,
      identity: identityOfUser(data.user),
    };
  }

  async function listIdentities(): Promise<Map<string, AuthIdentity>> {
    const identities = new Map<string, AuthIdentity>();
    for (let page = 1; ; page += 1) {
      const { data, error } = await supabase.auth.admin.listUsers({
        page,
        perPage: 1000,
      });
      if (error) throw errorFromSupabase(error);
      for (const user of data.users) {
        identities.set(user.id, identityOfUser(user));
      }
      if (data.users.length < 1000) break;
    }
    return identities;
  }

  return {
    async verifyToken(token) {
      if (!token) return null;
      const { data, error } = await supabase.auth.getUser(token);
      if (error || !data.user) return null;
      return identityOfUser(data.user);
    },

    signIn,

    async verifyPassword(email, password) {
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      return !error;
    },

    async replacePassword(_actorToken, userId, newPassword) {
      const { error } = await supabase.auth.admin.updateUserById(userId, {
        password: newPassword,
      });
      if (error) throw errorFromSupabase(error);
    },

    async issueToken(email, password) {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      if (error) throw errorFromSupabase(error);
      const token = data.session?.access_token;
      if (!token) throw new Error("no session returned");
      return token;
    },

    async createUser(_actorToken, { email, password, name }) {
      const { data, error } = await supabase.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        ...(name ? { user_metadata: { full_name: name } } : {}),
      });
      if (error) throw errorFromSupabase(error);
      if (!data.user) throw new Error("Could not create the user");
      return identityOfUser(data.user);
    },

    async deleteUser(_actorToken, userId) {
      const { error } = await supabase.auth.admin.deleteUser(userId);
      if (error) throw errorFromSupabase(error);
    },

    async setUserPassword(_actorToken, userId, password) {
      const { error } = await supabase.auth.admin.updateUserById(userId, {
        password,
      });
      if (error) throw errorFromSupabase(error);
    },

    async revokeAllSessions(actorToken) {
      const { error } = await supabase.auth.admin.signOut(actorToken, "global");
      if (error) throw errorFromSupabase(error);
    },

    async signOutEverywhere(token) {
      const { error } = await supabase.auth.admin.signOut(token, "global");
      if (error) throw errorFromSupabase(error);
    },

    async getIdentity(userId) {
      const { data, error } = await supabase.auth.admin.getUserById(userId);
      if (error || !data.user) return null;
      return identityOfUser(data.user);
    },

    listIdentities,

    async findUserIdByEmail(email) {
      const identities = await listIdentities();
      const wanted = email.toLowerCase();
      for (const identity of identities.values()) {
        if (identity.email.toLowerCase() === wanted) return identity.id;
      }
      return null;
    },
  };
}

export function createAuthService(env: Env, db: Db): AuthService {
  if (env.AUTH_PROVIDER === "better-auth") {
    const secret = env.BETTER_AUTH_SECRET ?? "";
    if (!secret.trim()) {
      throw new Error(
        "BETTER_AUTH_SECRET is required when AUTH_PROVIDER=better-auth",
      );
    }
    return createBetterAuthService(db, {
      secret,
      baseURL: env.BETTER_AUTH_URL,
    });
  }
  if (env.AUTH_PROVIDER === "supabase") {
    return createSupabaseAuthService(
      createSupabaseAdmin(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY),
    );
  }
  throw new Error(`Unknown AUTH_PROVIDER: ${String(env.AUTH_PROVIDER)}`);
}
