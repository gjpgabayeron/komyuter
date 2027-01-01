// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { useState } from "react";
import { AuthProvider, useAuth } from "@/features/auth/auth";
import {
  ApiError,
  clearStoredToken,
  getStoredToken,
  setStoredToken,
} from "@/lib/api";
import { queryClient } from "@/lib/queryClient";
import { usePlottingStore } from "@/lib/plottingStore";
import { useDetourStore } from "@/features/detours/detourStore";
import {
  resetRestrictionEditor,
  resetSessionStore,
} from "@/features/routes/workspace/editing";
import {
  emitAccessRevoked,
  emitSessionExpired,
} from "@/features/auth/authEvents";

const mocks = vi.hoisted(() => {
  const user = (id: string, name: string) => ({
    id,
    email: `${id}@komyuter.ph`,
    name,
    role: { roleId: "role-1", name: "Administrator" },
    isSuperAdmin: false,
    permissions: [],
    mustChangePassword: false,
  });
  return {
    login: vi.fn(),
    me: vi.fn(),
    logout: vi.fn(),
    changePassword: vi.fn(),
    userA: user("user-a", "Ana"),
    userB: user("user-b", "Ben"),
  };
});

vi.mock("@/features/auth/api", () => ({
  login: mocks.login,
  me: mocks.me,
  logout: mocks.logout,
  changePassword: mocks.changePassword,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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
  const [outcome, setOutcome] = useState("");
  return (
    <div
      data-testid="auth-probe"
      data-status={auth.status}
      data-end-reason={auth.endReason}
      data-user={auth.user?.id ?? ""}
      data-expired={String(auth.sessionExpired)}
      data-revoked={String(auth.accessRevoked)}
      data-outcome={outcome}
    >
      <button
        data-testid="sign-in"
        onClick={() => void auth.signIn("a@b.ph", "secret").catch(() => {})}
      >
        Sign in
      </button>
      <button data-testid="sign-out" onClick={auth.signOut}>
        Sign out
      </button>
      <button
        data-testid="refresh-twice"
        onClick={() => {
          void auth.refreshUser().catch(() => {});
          void auth.refreshUser().catch(() => {});
        }}
      >
        Refresh twice
      </button>
      <button
        data-testid="change-password"
        onClick={() => {
          void auth
            .changeOwnPassword("old-password", "new-password")
            .then((next) => setOutcome(next.status))
            .catch(() => setOutcome("error"));
        }}
      >
        Change password
      </button>
    </div>
  );
}

function renderAuth(): void {
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
}

beforeEach(() => {
  mocks.login.mockReset();
  mocks.me.mockReset();
  mocks.logout.mockReset();
  mocks.changePassword.mockReset();
  mocks.logout.mockResolvedValue(undefined);
  clearStoredToken();
  queryClient.clear();
  usePlottingStore.getState().reset();
  useDetourStore.getState().close();
  resetRestrictionEditor();
  resetSessionStore();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Session lifecycle hardening (S2, S4, S7)", () => {
  it("does not let a late restore overwrite a fresh sign-in (S2)", async () => {
    setStoredToken("token-1");
    const restore = deferred<unknown>();
    mocks.me.mockReturnValueOnce(restore.promise);
    mocks.login.mockResolvedValue(mocks.userB);

    renderAuth();
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.status).toBe("loading");

    fireEvent.click(screen.getByTestId("sign-in"));
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.status).toBe(
      "authenticated",
    );
    expect(screen.getByTestId("auth-probe").dataset.user).toBe("user-b");

    restore.resolve(mocks.userA);
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.user).toBe("user-b");
  });

  it("clears the previous identity when a sign-in attempt fails (S4)", async () => {
    setStoredToken("token-1");
    mocks.me.mockResolvedValue(mocks.userA);
    mocks.login.mockRejectedValue(
      new ApiError("UNAUTHORIZED", "Bad login", 401),
    );

    renderAuth();
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.user).toBe("user-a");

    fireEvent.click(screen.getByTestId("sign-in"));
    await flush();

    expect(screen.getByTestId("auth-probe").dataset.status).toBe(
      "unauthenticated",
    );
    expect(screen.getByTestId("auth-probe").dataset.user).toBe("");
  });

  it("records one end reason instead of two flags (S7)", async () => {
    setStoredToken("token-1");
    mocks.me.mockResolvedValue(mocks.userA);
    renderAuth();
    await flush();

    act(() => emitSessionExpired());
    expect(screen.getByTestId("auth-probe").dataset.endReason).toBe("expired");
    expect(screen.getByTestId("auth-probe").dataset.revoked).toBe("false");

    act(() => emitAccessRevoked());
    expect(screen.getByTestId("auth-probe").dataset.endReason).toBe("revoked");
    expect(screen.getByTestId("auth-probe").dataset.expired).toBe("false");
  });

  it("lets revocation win over an expiry that arrives afterwards (RA-38)", async () => {
    setStoredToken("token-1");
    mocks.me.mockResolvedValue(mocks.userA);
    renderAuth();
    await flush();

    act(() => emitAccessRevoked());
    act(() => emitSessionExpired());

    expect(screen.getByTestId("auth-probe").dataset.endReason).toBe("revoked");
    expect(screen.getByTestId("auth-probe").dataset.expired).toBe("false");
    expect(screen.getByTestId("auth-probe").dataset.revoked).toBe("true");
  });

  it("drops cached data when the session expires (RA-26)", async () => {
    setStoredToken("token-1");
    mocks.me.mockResolvedValue(mocks.userA);
    renderAuth();
    await flush();

    queryClient.setQueryData(["private"], { secret: true });
    act(() => emitSessionExpired());
    await flush();

    expect(queryClient.getQueryData(["private"])).toBeUndefined();
  });

  it("does not store the password-change token after a sign-out (RA-36)", async () => {
    setStoredToken("token-1");
    mocks.me.mockResolvedValue(mocks.userA);
    const change = deferred<unknown>();
    mocks.changePassword.mockReturnValue(change.promise);

    renderAuth();
    await flush();

    fireEvent.click(screen.getByTestId("change-password"));
    await flush();
    fireEvent.click(screen.getByTestId("sign-out"));
    await flush();

    change.resolve({ status: "changed", user: mocks.userB });
    await flush();

    expect(localStorage.getItem("komyuter.admin.token")).toBeNull();
    expect(screen.getByTestId("auth-probe").dataset.status).toBe(
      "unauthenticated",
    );
    expect(screen.getByTestId("auth-probe").dataset.user).toBe("");
  });
});

describe("Password change handover (M-16)", () => {
  it("keeps the session when the identity read after the change failed", async () => {
    setStoredToken("token-1");
    mocks.me.mockResolvedValue(mocks.userA);
    mocks.changePassword.mockResolvedValue({ status: "changed-unread" });

    renderAuth();
    await flush();
    fireEvent.click(screen.getByTestId("change-password"));
    await flush();

    const probe = screen.getByTestId("auth-probe");
    expect(probe.dataset.outcome).toBe("changed-unread");
    expect(probe.dataset.status).toBe("authenticated");
    expect(probe.dataset.user).toBe("user-a");
  });

  it("does not claim a superseded change in this tab", async () => {
    setStoredToken("token-1");
    mocks.me.mockResolvedValue(mocks.userA);
    mocks.changePassword.mockResolvedValue({ status: "superseded" });

    renderAuth();
    await flush();
    fireEvent.click(screen.getByTestId("change-password"));
    await flush();

    const probe = screen.getByTestId("auth-probe");
    expect(probe.dataset.outcome).toBe("superseded");
    // The identity this tab holds came from the session it already had; the
    // superseded answer must not be mistaken for this tab's success.
    expect(probe.dataset.user).toBe("user-a");
  });

  it("adopts the identity a completed change answers", async () => {
    setStoredToken("token-1");
    mocks.me.mockResolvedValue(mocks.userA);
    mocks.changePassword.mockResolvedValue({
      status: "changed",
      user: mocks.userB,
    });

    renderAuth();
    await flush();
    fireEvent.click(screen.getByTestId("change-password"));
    await flush();

    const probe = screen.getByTestId("auth-probe");
    expect(probe.dataset.outcome).toBe("changed");
    expect(probe.dataset.user).toBe("user-b");
  });
});

describe("Unreachable recovery (S3)", () => {
  it("retries on its own and resumes the session", async () => {
    vi.useFakeTimers();
    setStoredToken("token-1");
    mocks.me
      .mockRejectedValueOnce(
        new ApiError("NETWORK", "Cannot reach the server."),
      )
      .mockResolvedValueOnce(mocks.userA);

    renderAuth();
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.status).toBe("unreachable");

    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId("auth-probe").dataset.status).toBe(
      "authenticated",
    );
  });

  it("keeps backing off after a failed retry instead of stopping (RA-22)", async () => {
    vi.useFakeTimers();
    setStoredToken("token-1");
    mocks.me.mockRejectedValue(
      new ApiError("NETWORK", "Cannot reach the server."),
    );

    renderAuth();
    await flush();
    expect(mocks.me).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.me).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("auth-probe").dataset.status).toBe("unreachable");

    await act(async () => {
      vi.advanceTimersByTime(20_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.me).toHaveBeenCalledTimes(3);
  });
});

describe("Identity freshness (S6)", () => {
  it("re-reads /me when the window regains focus", async () => {
    setStoredToken("token-1");
    mocks.me
      .mockResolvedValueOnce(mocks.userA)
      .mockResolvedValueOnce(mocks.userB);

    renderAuth();
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.user).toBe("user-a");

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush();

    expect(mocks.me).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("auth-probe").dataset.user).toBe("user-b");
  });
});

describe("Sign-out clears client state (S5)", () => {
  it("ends the provider session, calls logout and drops cached data", async () => {
    setStoredToken("token-1");
    mocks.me.mockResolvedValue(mocks.userA);
    queryClient.setQueryData(["private"], { secret: true });
    usePlottingStore.setState({ routeId: "route-a" });

    renderAuth();
    await flush();

    fireEvent.click(screen.getByTestId("sign-out"));
    await flush();

    expect(mocks.logout).toHaveBeenCalledWith("token-1");
    expect(screen.getByTestId("auth-probe").dataset.status).toBe(
      "unauthenticated",
    );
    expect(queryClient.getQueryData(["private"])).toBeUndefined();
    expect(usePlottingStore.getState().routeId).toBeNull();
    expect(localStorage.getItem("komyuter.admin.token")).toBeNull();
  });

  it("follows a token written by another tab (RA-23)", async () => {
    mocks.me.mockResolvedValue(mocks.userA);
    setStoredToken("token-1");
    renderAuth();
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.user).toBe("user-a");

    // Tab B signs in as someone else: it rewrites the shared token.
    mocks.me.mockResolvedValue(mocks.userB);
    setStoredToken("token-2");
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "komyuter.admin.token",
          newValue: "token-2",
        }),
      );
    });
    await flush();

    expect(screen.getByTestId("auth-probe").dataset.user).toBe("user-b");
  });
});

describe("Sign-in failure ownership (M-3, M-4)", () => {
  it("does not clear a token another tab stored while this sign-in failed", async () => {
    const pending = deferred<unknown>();
    mocks.login.mockReturnValueOnce(pending.promise);
    renderAuth();
    fireEvent.click(screen.getByTestId("sign-in"));
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.status).toBe(
      "authenticating",
    );

    // Another tab signs in while this attempt is still in flight. Same-tab
    // localStorage writes do not fire a storage event, so this tab keeps its
    // epoch and still runs the failure branch.
    setStoredToken("foreign-token");

    await act(async () => {
      pending.reject(new ApiError("UNAUTHORIZED", "Bad login.", 401));
      await Promise.resolve();
    });
    await flush();

    expect(getStoredToken()).toBe("foreign-token");
    expect(screen.getByTestId("auth-probe").dataset.status).toBe(
      "unauthenticated",
    );
  });

  it("stays unauthenticated when the login request itself is unreachable", async () => {
    mocks.login.mockRejectedValueOnce(
      new ApiError("NETWORK", "The API is unreachable."),
    );
    renderAuth();
    await flush();
    fireEvent.click(screen.getByTestId("sign-in"));
    await flush();

    // No token was stored, so there is no session for the unreachable plate
    // to protect; the form keeps the error and the user can retry.
    expect(screen.getByTestId("auth-probe").dataset.status).toBe(
      "unauthenticated",
    );
    expect(getStoredToken()).toBeNull();
  });
});

describe("Identity change clears client state (T3)", () => {
  it("drops the previous Account's caches, workspace and latches", async () => {
    mocks.me.mockResolvedValue(mocks.userA);
    setStoredToken("token-1");
    renderAuth();
    await flush();

    const probe = screen.getByTestId("auth-probe");
    expect(probe.dataset.user).toBe("user-a");
    expect(probe.dataset.status).toBe("authenticated");

    // The previous Account's data: a warm React Query cache and a workspace
    // draft in the plotting store.
    queryClient.setQueryData(["admin", "routes"], [{ id: "route-a" }]);
    usePlottingStore.getState().openRoute("route-a");
    usePlottingStore.getState().addStop([122.5, 10.6], "Stop A");
    expect(queryClient.getQueryCache().getAll()).not.toHaveLength(0);
    expect(usePlottingStore.getState().stops).toHaveLength(1);
    expect(usePlottingStore.getState().routeId).toBe("route-a");

    // Another tab signs in as someone else and the shared token changes.
    mocks.me.mockResolvedValue(mocks.userB);
    setStoredToken("token-2");
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "komyuter.admin.token",
          newValue: "token-2",
        }),
      );
    });
    await flush();

    const next = screen.getByTestId("auth-probe");
    expect(next.dataset.user).toBe("user-b");
    expect(next.dataset.status).toBe("authenticated");
    // A successful restore is a new session: the previous ending is cleared.
    expect(next.dataset.endReason).toBe("none");
    expect(next.dataset.expired).toBe("false");
    expect(next.dataset.revoked).toBe("false");
    // Nothing the previous Account fetched or plotted survives the swap.
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(usePlottingStore.getState().stops).toHaveLength(0);
    expect(usePlottingStore.getState().routeId).toBeNull();
  });
});

describe("Session edges (L-7, L-8, L-10, L-11)", () => {
  it("stops vouching for the old identity the moment the token is swapped (L-7)", async () => {
    mocks.me.mockResolvedValue(mocks.userA);
    setStoredToken("token-1");
    renderAuth();
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.user).toBe("user-a");

    // The restore for the new token has not answered yet: the tab must not keep
    // showing (and acting as) the Account the old token named.
    const pending = deferred<typeof mocks.userA | null>();
    mocks.me.mockReturnValue(pending.promise);
    act(() => {
      setStoredToken("token-2");
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "komyuter.admin.token",
          newValue: "token-2",
        }),
      );
    });

    const during = screen.getByTestId("auth-probe");
    expect(during.dataset.status).toBe("loading");
    expect(during.dataset.user).toBe("");

    await act(async () => {
      pending.resolve(mocks.userB);
      await pending.promise;
    });
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.user).toBe("user-b");
  });

  it("keeps the token and retries when the identity read fails unexpectedly (L-8)", async () => {
    mocks.me.mockRejectedValue(new ApiError("INTERNAL", "boom", 400));
    setStoredToken("token-1");
    renderAuth();
    await flush();

    const probe = screen.getByTestId("auth-probe");
    // Reporting a signed-out state while the token is still stored would send
    // the operator to the sign-in plate holding a session that may be valid.
    expect(probe.dataset.status).toBe("unreachable");
    expect(getStoredToken()).toBe("token-1");
  });

  it("shares one identity read between simultaneous requests (L-10)", async () => {
    mocks.me.mockResolvedValue(mocks.userA);
    setStoredToken("token-1");
    renderAuth();
    await flush();

    const pending = deferred<typeof mocks.userA | null>();
    mocks.me.mockReturnValue(pending.promise);
    mocks.me.mockClear();
    fireEvent.click(screen.getByTestId("refresh-twice"));

    expect(mocks.me).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve(mocks.userA);
      await pending.promise;
    });
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.user).toBe("user-a");
  });

  it("clears an earlier ending once a newer restore says the session is gone (L-11)", async () => {
    mocks.me.mockResolvedValue(mocks.userA);
    setStoredToken("token-1");
    renderAuth();
    await flush();

    act(() => emitAccessRevoked());
    await flush();
    expect(screen.getByTestId("auth-probe").dataset.endReason).toBe("revoked");

    // A fresh reading that finds no session supersedes that explanation; the
    // sign-in plate must not keep captioning an ending the operator left behind.
    act(() => {
      clearStoredToken();
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "komyuter.admin.token",
          newValue: null,
        }),
      );
    });
    await flush();

    const probe = screen.getByTestId("auth-probe");
    expect(probe.dataset.endReason).toBe("none");
    expect(probe.dataset.revoked).toBe("false");
    expect(probe.dataset.status).toBe("unauthenticated");
  });
});
