import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import {
  type AuthUser,
  type PasswordChangeOutcome,
  changePassword,
  login,
  logout,
  me,
} from "@/features/auth/api";
import {
  ApiError,
  AUTH_TOKEN_KEY,
  clearStoredToken,
  forgetExpiredToken,
  getStoredToken,
} from "@/lib/api";
import {
  onAccessRevoked,
  onPasswordChangeRequired,
  onPermissionChanged,
  onSessionExpired,
} from "@/features/auth/authEvents";
import { type EndReason } from "@/features/auth/endReason";
import { retryDelayMs } from "@/features/auth/retryPolicy";
import { clearClientState } from "@/features/auth/clientState";

export type AuthStatus =
  | "loading"
  | "unauthenticated"
  | "authenticating"
  | "authenticated"
  | "unreachable";

export type RestoreResult =
  | { status: "authenticated"; user: AuthUser }
  | { status: "unauthenticated" | "unreachable"; user: null };

export interface AuthContextValue {
  status: AuthStatus;
  user: AuthUser | null;
  /** One value for why the session ended, instead of two flags (S7). */
  endReason: EndReason;
  sessionExpired: boolean;
  /** True when the session ended because the Account was deactivated. */
  accessRevoked: boolean;
  retrying: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => void;
  retry: () => Promise<void>;
  /** Re-reads the identity — after a password change, or when the flag appears. */
  refreshUser: () => Promise<void>;
  /** Replaces the Account's own password and adopts the identity it answers. */
  changeOwnPassword: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<PasswordChangeOutcome>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Startup session restoration. Distinguishes four outcomes:
 *  - valid session            → `authenticated`
 *  - 401 (expired/invalid)    → `unauthenticated`, token cleared
 *  - unreachable backend      → `unreachable`, token KEPT so a retry (or a
 *    later reload) can resume the session without re-signing in. The token is
 *    only ever dropped for an actual UNAUTHORIZED response.
 *  - anything else            → `unreachable` too (L-8): the answer says nothing
 *    about the token, so claiming signed-out while still holding it would be a
 *    lie and the next request could well succeed.
 */
export async function restoreSession(): Promise<RestoreResult> {
  if (!getStoredToken()) {
    return { status: "unauthenticated", user: null };
  }
  try {
    const currentUser = await me();
    return currentUser
      ? { status: "authenticated", user: currentUser }
      : { status: "unauthenticated", user: null };
  } catch (error) {
    if (error instanceof ApiError && error.code === "UNAUTHORIZED") {
      // `me()` clears the stored token only when the failing token is still the
      // current one; keep the same rule here so a late 401 for a replaced token
      // cannot sign the newer session out (RA-07).
      if (error.token != null && error.token === getStoredToken()) {
        clearStoredToken();
      }
      return { status: "unauthenticated", user: null };
    }
    if (isUnreachable(error)) {
      return { status: "unreachable", user: null };
    }
    // L-8: anything else (an unexpected 4xx, a malformed answer) leaves the
    // session's validity unknown, and the token is still stored. Reporting
    // `unauthenticated` while holding that token would send the operator to the
    // sign-in plate with a session Secret still in storage — and the next
    // request could well succeed. `unreachable` is the honest state: it keeps
    // the token and retries, and signing out is available from that plate.
    return { status: "unreachable", user: null };
  }
}

/** Transport failures (no response) or 5xx = the backend itself is the problem. */
function isUnreachable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if ((error.status ?? 0) >= 500) return true;
  return error.code === "NETWORK" && error.status === undefined;
}

const FOCUS_REFRESH_MS = 30_000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<AuthUser | null>(null);
  const [endReason, setEndReason] = useState<EndReason>("none");
  const [retrying, setRetrying] = useState(false);
  // Re-arms the unreachable backoff after each failed attempt (RA-22).
  const [retryTick, setRetryTick] = useState(0);

  /**
   * Every asynchronous restore or identity read carries the epoch it started
   * in. Signing in, signing out, or ending the session bumps the epoch, so a
   * late response from the previous session cannot overwrite the new one (S2).
   */
  const epochRef = useRef(0);
  const endReasonRef = useRef<EndReason>("none");
  const retryingRef = useRef(false);
  const retryAttemptRef = useRef(0);
  const lastFocusRefreshRef = useRef(0);
  /**
   * L-10: the identity read is shared while one is in flight. Several 403s can
   * land together (a page firing parallel requests, plus a focus refresh), and
   * N independent `/me` calls would each resolve with a different Permission
   * set — the last one wins, so the screen could briefly show a set the server
   * has already moved past.
   */
  const refreshInFlightRef = useRef<{
    epoch: number;
    promise: Promise<void>;
  } | null>(null);

  const applyRestore = useCallback((result: RestoreResult, epoch: number) => {
    if (epoch !== epochRef.current) return;
    // H5: a successful restore is a new session. Clear the latch left by an
    // earlier revocation, or its next real expiry is swallowed forever.
    // L-11: an `unauthenticated` answer is the identity layer's final word on
    // the session too — the latch described a session that no longer exists, so
    // leaving it set would caption the sign-in plate with an ending the operator
    // has already moved past. `unreachable` says nothing about the session, so
    // the explanation stays until a reading actually lands.
    if (result.status !== "unreachable") {
      endReasonRef.current = "none";
      setEndReason("none");
    }
    setUser(result.user);
    setStatus(result.status);
  }, []);

  // A 401 from any protected request (mid-use token expiry) kicks the user
  // back to the login screen with the `expired` reason set so the screen can
  // explain why they were signed out. The interceptor only emits this for the
  // token the request actually used (S1).
  useEffect(() => {
    return onSessionExpired(() => {
      // Revocation is the stronger ending: once access is gone, a later expiry
      // must not relabel it (RA-38).
      if (endReasonRef.current === "revoked") return;
      epochRef.current += 1;
      endReasonRef.current = "expired";
      setEndReason("expired");
      setUser(null);
      setStatus("unauthenticated");
      // The cached data belonged to the session that just ended (RA-26).
      clearClientState();
    });
  }, []);

  // A Deactivated Account is the other ending: the server refuses its live
  // session with 403 ACCOUNT_DEACTIVATED, the token is already cleared by the
  // interceptor, and the login screen explains that signing in again will not
  // help. It is not read as an expiry. Any cached data belongs to the Account
  // that just lost access, so it is dropped (S5).
  useEffect(() => {
    return onAccessRevoked(() => {
      epochRef.current += 1;
      endReasonRef.current = "revoked";
      setEndReason("revoked");
      setUser(null);
      setStatus("unauthenticated");
      clearClientState();
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const epoch = epochRef.current;
    void restoreSession().then((result) => {
      if (!cancelled) applyRestore(result, epoch);
    });
    return () => {
      cancelled = true;
    };
  }, [applyRestore]);

  // RA-23: a sign-in, sign-out or password change in another tab rewrites the
  // stored token. Re-read the identity under a fresh epoch so this tab follows
  // instead of keeping an identity the token no longer belongs to.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== AUTH_TOKEN_KEY) return;
      // M22: the token now names a different session (sign-out, sign-in as
      // another Account, password rotation). Everything cached belongs to the
      // old identity; the draft writer is userId-keyed and would otherwise
      // persist the old workspace under the new Account's key.
      clearClientState();
      epochRef.current += 1;
      const epoch = epochRef.current;
      // L-7: the stored token no longer names the identity on screen, and the
      // restore below is a network round trip. Showing the previous Account
      // until it lands (and leaving its Permissions usable) would act on an
      // identity this tab can no longer vouch for.
      setUser(null);
      setStatus("loading");
      void restoreSession()
        .then((result) => applyRestore(result, epoch))
        .catch(() => {});
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [applyRestore]);

  const signIn = useCallback(async (email: string, password: string) => {
    // Any earlier restore or refresh is stale from this moment on (S2), and the
    // previous identity must not survive a failed attempt (S4). M23: capture the
    // epoch so a late result cannot overwrite (or clear) a newer session.
    const epoch = ++epochRef.current;
    endReasonRef.current = "none";
    setStatus("authenticating");
    setEndReason("none");
    setUser(null);
    // L-9: the residue exists so a late refusal for the token that just expired
    // is still attributed to that session (RA-38). A new attempt is a new
    // session: request health from the old one must not relabel this one.
    forgetExpiredToken();
    // M-3: what this attempt starts with. A failed attempt may only clear that
    // token; another tab may have stored a fresh one while it was in flight.
    const startingToken = getStoredToken();
    try {
      const currentUser = await login(email, password, () => {
        return epoch === epochRef.current;
      });
      if (epoch !== epochRef.current) return;
      setUser(currentUser);
      setStatus("authenticated");
    } catch (error) {
      if (epoch !== epochRef.current) throw error;
      // M26: login stores the token before reading `/me`. A network/5xx failure
      // after a successful sign-in is not an authentication failure — keep the
      // valid token and let the unreachable retry recover it. M-4: a failure
      // with no token (the login POST itself) has no session to recover, so it
      // stays a normal sign-in failure and shows the error on the form.
      if (isUnreachable(error) && getStoredToken() !== null) {
        setUser(null);
        setStatus("unreachable");
        throw error;
      }
      // M-3: clear only the token this attempt started with. A successful
      // sign-in in another tab must survive this tab's failure.
      if (getStoredToken() === startingToken) clearStoredToken();
      setUser(null);
      setStatus("unauthenticated");
      throw error;
    }
  }, []);

  const signOut = useCallback(() => {
    epochRef.current += 1;
    const token = getStoredToken();
    // The local session ends immediately; the server-side session is ended in
    // the background with the token being discarded (S5).
    void logout(token)
      .catch(() => {})
      .finally(() => {
        if (getStoredToken() === token) clearStoredToken();
      });
    clearStoredToken();
    forgetExpiredToken();
    clearClientState();
    setUser(null);
    endReasonRef.current = "none";
    setEndReason("none");
    setStatus("unauthenticated");
  }, []);

  /** Re-reads the identity the server currently resolves for this session. */
  const refreshUser = useCallback(async () => {
    const epoch = epochRef.current;
    const inFlight = refreshInFlightRef.current;
    if (inFlight && inFlight.epoch === epoch) return inFlight.promise;
    const promise = (async () => {
      const currentUser = await me();
      if (epoch === epochRef.current && currentUser) {
        setUser(currentUser);
      }
    })();
    refreshInFlightRef.current = { epoch, promise };
    try {
      await promise;
    } finally {
      if (refreshInFlightRef.current?.promise === promise) {
        refreshInFlightRef.current = null;
      }
    }
  }, []);

  const changeOwnPassword = useCallback(
    async (
      currentPassword: string,
      newPassword: string,
    ): Promise<PasswordChangeOutcome> => {
      // The action stores the session it answers with before this resolves, so
      // the identity read here is made with a live token. If the session ended
      // while the request was in flight the token is not stored at all (RA-36).
      // M24: advance the epoch before the request. An in-flight `/me` from the
      // old session must not land after the fresh user and restore
      // `mustChangePassword`, or end the session on the old token's 401.
      const epoch = ++epochRef.current;
      const result = await changePassword(currentPassword, newPassword, () => {
        return epoch === epochRef.current;
      });
      if (result.status === "changed" && epoch === epochRef.current) {
        setUser(result.user);
      }
      return result;
    },
    [],
  );

  // The third ending: a request refused with 403 PASSWORD_CHANGE_REQUIRED means
  // the flag appeared while the Account was working (a forced reset from
  // elsewhere). The token is still valid, so the session is not ended — the
  // identity is re-read, and the fresh `mustChangePassword` is what sends the
  // Account to the change screen.
  useEffect(
    () =>
      onPasswordChangeRequired(() => {
        void refreshUser().catch(() => {});
      }),
    [refreshUser],
  );

  // A bare 403 means the cached Permission set is behind the server (S6). The
  // token is still valid, so re-read the identity instead of ending anything.
  useEffect(
    () =>
      onPermissionChanged(() => {
        void refreshUser().catch(() => {});
      }),
    [refreshUser],
  );

  const retry = useCallback(async () => {
    if (retryingRef.current) return;
    retryingRef.current = true;
    setRetrying(true);
    const epoch = epochRef.current;
    try {
      applyRestore(await restoreSession(), epoch);
    } finally {
      retryingRef.current = false;
      setRetrying(false);
    }
  }, [applyRestore]);

  // `unreachable` is not a dead end (S3): retry with bounded backoff, and
  // immediately when the browser reports it is back online or the tab becomes
  // visible. Signing out remains available on the plate itself.
  useEffect(() => {
    if (status !== "unreachable") {
      retryAttemptRef.current = 0;
      return;
    }
    const delay = retryDelayMs(retryAttemptRef.current);
    const timer = window.setTimeout(() => {
      retryAttemptRef.current += 1;
      // Re-run this effect after the attempt so a still-unreachable backend
      // schedules the next, longer delay instead of stopping at one (RA-22).
      setRetryTick((tick) => tick + 1);
      void retry();
    }, delay);
    const wake = () => {
      retryAttemptRef.current = 0;
      void retry();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") wake();
    };
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [status, retry, retryTick]);

  // Capabilities freeze until reload otherwise (S6). Re-read `/me` when the
  // window regains focus, at most once per 30 seconds.
  useEffect(() => {
    if (status !== "authenticated") return;
    const refresh = () => {
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < FOCUS_REFRESH_MS) return;
      lastFocusRefreshRef.current = now;
      void refreshUser().catch(() => {});
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [status, refreshUser]);

  const value = useMemo(
    () => ({
      status,
      user,
      endReason,
      sessionExpired: endReason === "expired",
      accessRevoked: endReason === "revoked",
      retrying,
      signIn,
      signOut,
      retry,
      refreshUser,
      changeOwnPassword,
    }),
    [
      status,
      user,
      endReason,
      retrying,
      signIn,
      signOut,
      retry,
      refreshUser,
      changeOwnPassword,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
