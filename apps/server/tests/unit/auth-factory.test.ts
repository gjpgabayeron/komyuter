import { describe, expect, it } from "vitest";
import { createAuthService } from "../../src/config/auth";
import type { Db } from "../../src/config/db";
import type { Env } from "../../src/config/env";

const dummyDb = {} as unknown as Db;

function envWith(overrides: Partial<Env>): Env {
  return {
    DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    BETTER_AUTH_SECRET: "test-secret-for-factory",
    PORT: 3000,
    ALLOW_DEV_CREDENTIAL: false,
    ADMIN_ORIGINS: "http://localhost:5173",
    ...overrides,
  };
}

describe("createAuthService", () => {
  it("constructs the Better Auth service", () => {
    expect(() => createAuthService(envWith({}), dummyDb)).not.toThrow();
  });

  it("refuses an empty secret", () => {
    expect(() =>
      createAuthService(envWith({ BETTER_AUTH_SECRET: "" }), dummyDb),
    ).toThrow(/BETTER_AUTH_SECRET is required/);
  });

  it("refuses a whitespace-only secret", () => {
    expect(() =>
      createAuthService(envWith({ BETTER_AUTH_SECRET: "  " }), dummyDb),
    ).toThrow(/BETTER_AUTH_SECRET is required/);
  });
});
