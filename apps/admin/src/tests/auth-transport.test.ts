import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError } from "axios";
import {
  api,
  ApiError,
  clearStoredToken,
  getStoredToken,
  setStoredToken,
} from "@/lib/api";
import {
  onAccessRevoked,
  onPermissionChanged,
  onSessionExpired,
} from "@/features/auth/authEvents";
import { useRequestHealth } from "@/lib/requestHealth";

function installStorage(): void {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
}

function rejectWith(
  status: number,
  data: unknown,
  afterConfig?: (config: { headers?: unknown }) => void,
): void {
  api.defaults.adapter = async (config) => {
    afterConfig?.(config);
    const response = {
      data,
      status,
      statusText: "Error",
      headers: {},
      config,
      request: {},
    };
    throw new AxiosError(
      "Request failed",
      AxiosError.ERR_BAD_REQUEST,
      config,
      undefined,
      response as never,
    );
  };
}

function okWith(data: unknown): void {
  api.defaults.adapter = async (config) => ({
    data,
    status: 200,
    statusText: "OK",
    headers: {},
    config,
    request: {},
  });
}

const unauthorized = {
  success: false,
  error: { code: "UNAUTHORIZED", message: "Session expired" },
};

describe("Token-stamped session endings (S1)", () => {
  beforeEach(() => {
    installStorage();
    useRequestHealth.setState({ degraded: false, failures: 0 });
  });

  afterEach(() => {
    delete api.defaults.adapter;
    clearStoredToken();
  });

  it("does not end a newer session when a stale request resolves 401", async () => {
    const expired = vi.fn();
    const off = onSessionExpired(expired);
    setStoredToken("token-1");
    rejectWith(401, unauthorized, () => {
      // The password change rotated the token while the request was in flight.
      setStoredToken("token-2");
    });

    await expect(api.get("/api/admin/routes")).rejects.toBeInstanceOf(ApiError);

    expect(getStoredToken()).toBe("token-2");
    expect(expired).not.toHaveBeenCalled();
    off();
  });

  it("ends the session when the failing request used the current token", async () => {
    const expired = vi.fn();
    const off = onSessionExpired(expired);
    setStoredToken("token-1");
    rejectWith(401, unauthorized);

    await expect(api.get("/api/admin/routes")).rejects.toBeInstanceOf(ApiError);

    expect(getStoredToken()).toBeNull();
    expect(expired).toHaveBeenCalledTimes(1);
    off();
  });

  it("does not treat a tokenless 401 as a match (RA-37)", async () => {
    const expired = vi.fn();
    const off = onSessionExpired(expired);
    rejectWith(401, unauthorized);

    await expect(api.get("/api/admin/routes")).rejects.toBeInstanceOf(ApiError);

    expect(expired).not.toHaveBeenCalled();
    off();
  });

  it("keeps a rotated token when a stale /me answers 401 (RA-07)", async () => {
    setStoredToken("token-1");
    rejectWith(401, unauthorized, () => setStoredToken("token-2"));

    const { me } = await import("@/features/auth/api");
    await expect(me()).resolves.toBeNull();

    expect(getStoredToken()).toBe("token-2");
  });

  it("does not revoke a newer session from a stale deactivation response", async () => {
    const revoked = vi.fn();
    const off = onAccessRevoked(revoked);
    setStoredToken("token-1");
    rejectWith(
      403,
      { success: false, error: { code: "ACCOUNT_DEACTIVATED", message: "No" } },
      () => setStoredToken("token-2"),
    );

    await expect(api.get("/api/admin/routes")).rejects.toBeInstanceOf(ApiError);

    expect(getStoredToken()).toBe("token-2");
    expect(revoked).not.toHaveBeenCalled();
    off();
  });
});

describe("Bare 403 asks for a fresh identity (S6)", () => {
  beforeEach(() => {
    installStorage();
  });

  afterEach(() => {
    delete api.defaults.adapter;
    clearStoredToken();
  });

  it("emits a permission-change event without ending the session", async () => {
    const changed = vi.fn();
    const off = onPermissionChanged(changed);
    setStoredToken("token-1");
    rejectWith(403, {
      success: false,
      error: { code: "FORBIDDEN", message: "Missing permission" },
    });

    await expect(api.get("/api/admin/accounts")).rejects.toBeInstanceOf(
      ApiError,
    );

    expect(getStoredToken()).toBe("token-1");
    expect(changed).toHaveBeenCalledTimes(1);
    off();
  });

  it("does not treat an inactive-Account refusal as a permission change (RA-14)", async () => {
    // ACCOUNT_INACTIVE names the *target's* state, not the actor's cached
    // Permissions, so re-reading /me would be a spurious identity refresh.
    const changed = vi.fn();
    const off = onPermissionChanged(changed);
    setStoredToken("token-1");
    rejectWith(403, {
      success: false,
      error: { code: "ACCOUNT_INACTIVE", message: "Reactivate it first" },
    });

    await expect(
      api.put("/api/admin/accounts/other/role", { roleId: "viewer" }),
    ).rejects.toMatchObject({ code: "ACCOUNT_INACTIVE" });

    expect(changed).not.toHaveBeenCalled();
    expect(getStoredToken()).toBe("token-1");
    off();
  });
});

describe("Request health surface (S8)", () => {
  beforeEach(() => {
    installStorage();
    useRequestHealth.setState({ degraded: false, failures: 0 });
  });

  afterEach(() => {
    delete api.defaults.adapter;
    clearStoredToken();
  });

  it("raises the degraded notice on a 5xx and clears it on the next success", async () => {
    setStoredToken("token-1");
    rejectWith(503, {
      success: false,
      error: { code: "INTERNAL", message: "" },
    });
    await expect(api.get("/api/admin/routes")).rejects.toBeInstanceOf(ApiError);
    expect(useRequestHealth.getState().degraded).toBe(true);

    okWith({ success: true, data: [] });
    await api.get("/api/admin/routes");
    expect(useRequestHealth.getState().degraded).toBe(false);
  });

  it("does not raise it for a 401", async () => {
    setStoredToken("token-1");
    rejectWith(401, unauthorized);
    await expect(api.get("/api/admin/routes")).rejects.toBeInstanceOf(ApiError);
    expect(useRequestHealth.getState().degraded).toBe(false);
  });
});
