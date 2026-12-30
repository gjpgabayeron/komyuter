import { describe, expect, it } from "vitest";
import { createAuthService } from "../../src/config/auth";
import type { Db } from "../../src/config/db";
import type { Env } from "../../src/config/env";

const dummyDb = {} as unknown as Db;

function envWith(overrides: Partial<Env>): Env {
  return {
    DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    AUTH_PROVIDER: "supabase",
    PORT: 3000,
    ALLOW_DEV_CREDENTIAL: false,
    ADMIN_ORIGINS: "http://localhost:5173",
    ...overrides,
  };
}

describe("createAuthService provider selection", () => {
  it("constructs the default Supabase service", () => {
    expect(() => createAuthService(envWith({}), dummyDb)).not.toThrow();
  });

  it("constructs Better Auth when a secret is provided", () => {
    expect(() =>
      createAuthService(
        envWith({
          AUTH_PROVIDER: "better-auth",
          BETTER_AUTH_SECRET: "test-secret-for-factory",
        }),
        dummyDb,
      ),
    ).not.toThrow();
  });

  it("refuses Better Auth without a secret", () => {
    expect(() =>
      createAuthService(envWith({ AUTH_PROVIDER: "better-auth" }), dummyDb),
    ).toThrow(/BETTER_AUTH_SECRET/);
    expect(() =>
      createAuthService(
        envWith({
          AUTH_PROVIDER: "better-auth",
          BETTER_AUTH_SECRET: "  ",
        }),
        dummyDb,
      ),
    ).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("refuses an unknown provider instead of silently falling back", () => {
    expect(() =>
      createAuthService(
        envWith({ AUTH_PROVIDER: "oauth" as Env["AUTH_PROVIDER"] }),
        dummyDb,
      ),
    ).toThrow(/AUTH_PROVIDER/);
  });
});
