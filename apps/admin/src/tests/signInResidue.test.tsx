// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError, type InternalAxiosRequestConfig } from "axios";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { AuthProvider, useAuth } from "@/features/auth/auth";
import { api, clearStoredToken, setStoredToken } from "@/lib/api";
import { onAccessRevoked, onSessionExpired } from "@/features/auth/authEvents";
import { useRequestHealth } from "@/lib/requestHealth";

function installStorage(): void {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
}

function failure(
  config: InternalAxiosRequestConfig,
  status: number,
  data: unknown,
): AxiosError {
  const response = {
    data,
    status,
    statusText: "Error",
    headers: {},
    config,
    request: {},
  };
  return new AxiosError(
    "Request failed",
    AxiosError.ERR_BAD_REQUEST,
    config,
    undefined,
    response as never,
  );
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function Probe(): ReactNode {
  const auth = useAuth();
  return (
    <div data-testid="auth-probe" data-status={auth.status}>
      <button
        data-testid="sign-in"
        onClick={() => void auth.signIn("a@b.ph", "secret").catch(() => {})}
      >
        Sign in
      </button>
    </div>
  );
}

const unauthorized = {
  success: false,
  error: { code: "UNAUTHORIZED", message: "Session expired" },
};

const deactivated = {
  success: false,
  error: { code: "ACCOUNT_DEACTIVATED", message: "Account deactivated" },
};

beforeEach(() => {
  installStorage();
  useRequestHealth.setState({ degraded: false, failures: 0 });
  clearStoredToken();
});

afterEach(() => {
  cleanup();
  delete api.defaults.adapter;
  clearStoredToken();
  useRequestHealth.setState({ degraded: false, failures: 0 });
});

describe("Just-expired token residue (L-9)", () => {
  it("does not attribute a late refusal to the session a failed sign-in replaced", async () => {
    // A request is already on the wire with the session's token. It is the only
    // way that token can come back after the session ended, because storing a
    // new token clears the residue by itself.
    const slow = deferred();
    api.defaults.adapter = async (config) => {
      if (config.url === "/api/admin/slow") {
        await slow.promise;
        throw failure(config, 403, deactivated);
      }
      throw failure(config, 401, unauthorized);
    };

    setStoredToken("token-old");
    const late = api.get("/api/admin/slow").catch(() => {});
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    // The restore's 401 ends the session and leaves `token-old` as the residue.
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.status).toBe(
      "unauthenticated",
    );

    // The operator tries again and the POST is refused. Whatever the late
    // request ends up saying belongs to the attempt that just failed, not to a
    // session this tab still holds.
    fireEvent.click(screen.getByTestId("sign-in"));
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.status).toBe(
      "unauthenticated",
    );

    const revoked = vi.fn();
    const expired = vi.fn();
    const offRevoked = onAccessRevoked(revoked);
    const offExpired = onSessionExpired(expired);
    // The response interceptor clears the store before it emits, exactly as a
    // deactivated Account's refusal does.
    slow.resolve();
    await act(async () => {
      await late;
    });
    offRevoked();
    offExpired();

    expect(revoked).not.toHaveBeenCalled();
    expect(expired).not.toHaveBeenCalled();
  });
});
