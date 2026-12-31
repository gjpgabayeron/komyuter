import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, getStoredToken, setStoredToken } from "@/lib/api";
import { restoreSession } from "@/features/auth/auth";
import type { AuthUser } from "@/features/auth/api";

vi.mock("@/features/auth/api", () => ({
  login: vi.fn(),
  me: vi.fn(),
}));

import { me } from "@/features/auth/api";

const mockedMe = vi.mocked(me);

function installLocalStorage(): void {
  const store = new Map<string, string>();
  const storage: Storage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, String(value));
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
  globalThis.localStorage = storage;
}

const ADMIN: AuthUser = {
  id: "u1",
  email: "admin@komyuter.ph",
  name: "Admin",
  role: {
    roleId: "administrator",
    name: "Administrator",
    position: 100,
    permissions: [
      "ROUTES_EDIT",
      "FARES_EDIT",
      "EXPORT_DATASET",
      "MAPBOX_GEOSERVICES",
      "ADMIN_MANAGE",
    ],
  },
  isSuperAdmin: true,
  permissions: [
    "ROUTES_EDIT",
    "FARES_EDIT",
    "EXPORT_DATASET",
    "MAPBOX_GEOSERVICES",
    "ADMIN_MANAGE",
  ],
  mustChangePassword: false,
};

describe("restoreSession", () => {
  beforeEach(() => {
    installLocalStorage();
    mockedMe.mockReset();
  });

  it("goes straight to unauthenticated when no token is stored", async () => {
    const result = await restoreSession();
    expect(result.status).toBe("unauthenticated");
    expect(mockedMe).not.toHaveBeenCalled();
  });

  it("restores to authenticated when the session is still valid", async () => {
    setStoredToken("valid-token");
    mockedMe.mockResolvedValue(ADMIN);

    const result = await restoreSession();
    expect(result).toEqual({ status: "authenticated", user: ADMIN });
  });

  it("flips to unauthenticated and clears the token on a 401", async () => {
    setStoredToken("expired-token");
    mockedMe.mockRejectedValue(
      new ApiError(
        "UNAUTHORIZED",
        "Invalid or expired token",
        401,
        undefined,
        "expired-token",
      ),
    );

    const result = await restoreSession();
    expect(result.status).toBe("unauthenticated");
    expect(getStoredToken()).toBeNull();
  });

  it("flips to unreachable and keeps the token on a network failure", async () => {
    setStoredToken("still-good-token");
    mockedMe.mockRejectedValue(
      new ApiError("NETWORK", "Cannot reach the server."),
    );

    const result = await restoreSession();
    expect(result.status).toBe("unreachable");
    expect(getStoredToken()).toBe("still-good-token");
  });

  it("flips to unreachable and keeps the token on a 5xx", async () => {
    setStoredToken("still-good-token");
    mockedMe.mockRejectedValue(
      new ApiError("INTERNAL", "Server exploded", 503),
    );

    const result = await restoreSession();
    expect(result.status).toBe("unreachable");
    expect(getStoredToken()).toBe("still-good-token");
  });

  it("keeps an unexpected refusal unreachable, not signed out", async () => {
    setStoredToken("odd-token");
    mockedMe.mockRejectedValue(new ApiError("FORBIDDEN", "Not allowed", 403));

    const result = await restoreSession();
    // L-8: the token is still stored, so the identity layer has not said the
    // session ended. Only a 401 may claim that.
    expect(result.status).toBe("unreachable");
    expect(getStoredToken()).toBe("odd-token");
  });
});
