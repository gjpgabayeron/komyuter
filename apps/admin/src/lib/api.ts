import axios from "axios";
import type { InternalAxiosRequestConfig } from "axios";
import {
  classifyAuthFailure,
  emitAccessRevoked,
  emitPasswordChangeRequired,
  emitPermissionChanged,
  emitSessionExpired,
} from "@/features/auth/authEvents";
import { saveReturnPath } from "@/features/auth/redirect";
import {
  reportRequestFailure,
  reportRequestSuccess,
} from "@/lib/requestHealth";

export const AUTH_TOKEN_KEY = "komyuter.admin.token";

export class ApiError extends Error {
  readonly code: string;
  /** HTTP status when the failure came from an actual response. */
  readonly status?: number;
  /** On VERSION_CONFLICT: the version the server now holds (ADR-0020). */
  readonly currentVersion?: number;
  /** The token the failing request actually carried (S1, RA-07). */
  readonly token?: string | null;

  constructor(
    code: string,
    message: string,
    status?: number,
    currentVersion?: number,
    token?: string | null,
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.currentVersion = currentVersion;
    this.token = token;
  }
}

/**
 * The token a request actually went out with (S1).
 *
 * A 401 must only end the session it belongs to. Without the stamp, a request
 * sent with the pre-password-change token could land after the change and
 * clear the fresh token it never used.
 */
interface TokenStampedConfig extends InternalAxiosRequestConfig {
  authToken?: string | null;
}

export function getStoredToken(): string | null {
  return localStorage.getItem(AUTH_TOKEN_KEY);
}

export function setStoredToken(token: string): void {
  // R3: a new session invalidates the 401 marker from the previous one.
  lastExpiredToken = null;
  localStorage.setItem(AUTH_TOKEN_KEY, token);
}

/** R3: sign-out ends the session deliberately; a later 403 for its old token
 *  must not be reported as a revocation. */
export function forgetExpiredToken(): void {
  lastExpiredToken = null;
}

export function clearStoredToken(): void {
  localStorage.removeItem(AUTH_TOKEN_KEY);
}

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL,
  headers: { "Content-Type": "application/json" },
  // W10: a hung request must release the workspace's save lock rather than
  // holding it forever. The batch's total ceiling is enforced by this timeout
  // per request; the Save affordance re-enables when the rejection lands.
  timeout: 20_000,
});

/** M/L4: the token whose 401 was processed first. A simultaneous 403
 *  ACCOUNT_DEACTIVATED for the same token must still be reported as a
 *  revocation rather than being ignored because the token is already gone. */
let lastExpiredToken: string | null = null;

api.interceptors.request.use((config) => {
  const token = getStoredToken();
  (config as TokenStampedConfig).authToken = token;
  // An explicit header wins: sign-out sends the token it is ending even though
  // the stored token is already gone (S5).
  if (token && !config.headers.has("Authorization")) {
    config.headers.set("Authorization", `Bearer ${token}`);
  }
  return config;
});

api.interceptors.response.use(
  (response) => {
    reportRequestSuccess();
    const body = response.data;
    if (body && typeof body === "object" && "success" in body) {
      if (body.success === true) {
        response.data = body.data;
      } else {
        return Promise.reject(
          new ApiError(
            body.error?.code ?? "INTERNAL",
            body.error?.message ?? "Request failed.",
            response.status,
            undefined,
            (response.config as TokenStampedConfig).authToken,
          ),
        );
      }
    }
    return response;
  },
  (error) => {
    if (axios.isCancel(error)) {
      return Promise.reject(error);
    }
    const status = error.response?.status;
    const body = error.response?.data;
    const envelopeCode =
      body && typeof body === "object" && "success" in body
        ? (body as { error?: { code?: string } }).error?.code
        : undefined;

    if (status === undefined || status >= 500) {
      reportRequestFailure();
    }

    // The three ways a session ends are told apart here, once: a Deactivated
    // Account (403 ACCOUNT_DEACTIVATED) is access revoked — the token is
    // dropped and the app shows its own notice, because signing in again will
    // not help; an expired or invalid token (401) is session expiry, and the
    // path is remembered so a fresh sign-in can resume it; an Account under
    // Forced Password Change (403 PASSWORD_CHANGE_REQUIRED) is still signed in,
    // so the token is KEPT and the change screen is opened instead. Login
    // failures are none of them: they render the ordinary "invalid credentials"
    // message.
    const stamped = (error.config as TokenStampedConfig | undefined)?.authToken;
    // A tokenless request must never be treated as a match (RA-37).
    const tokenMatches = stamped != null && stamped === getStoredToken();
    const sameJustExpired =
      stamped != null &&
      stamped === lastExpiredToken &&
      getStoredToken() === null;
    if (!isLoginRequest(error.config?.url)) {
      const failure = classifyAuthFailure(status, envelopeCode);
      if (failure === "access-revoked" && (tokenMatches || sameJustExpired)) {
        clearStoredToken();
        emitAccessRevoked();
      } else if (failure === "password-change-required" && tokenMatches) {
        emitPasswordChangeRequired();
      } else if (failure === "session-expired" && tokenMatches) {
        // Remember where the user was so a fresh sign-in can drop them back
        // (survives a full reload, unlike location.state).
        saveReturnPath(currentPath());
        lastExpiredToken = stamped ?? null;
        clearStoredToken();
        emitSessionExpired();
      } else if (
        status === 403 &&
        envelopeCode !== "ACCOUNT_DEACTIVATED" &&
        envelopeCode !== "ACCOUNT_INACTIVE" &&
        envelopeCode !== "PASSWORD_CHANGE_REQUIRED"
      ) {
        // A bare 403 means the cached Permissions are stale (S6). Ask the
        // identity layer to re-read them; it is not a connectivity failure.
        emitPermissionChanged();
      }
    }
    if (body && body.success === false) {
      return Promise.reject(
        new ApiError(
          body.error?.code ?? "INTERNAL",
          body.error?.message ?? "Request failed.",
          status,
          body.error?.current_version,
          stamped,
        ),
      );
    }
    if (status === 401) {
      // Raw 401 without an envelope (defensive — the API always envelopes,
      // but a proxy or mock may not): classify it like the envelope case.
      return Promise.reject(
        new ApiError(
          "UNAUTHORIZED",
          "Invalid or expired token",
          status,
          undefined,
          stamped,
        ),
      );
    }
    return Promise.reject(
      new ApiError(
        "NETWORK",
        "Cannot reach the server.",
        status,
        undefined,
        stamped,
      ),
    );
  },
);

function isLoginRequest(url: string | undefined): boolean {
  return Boolean(url && url.endsWith("/api/auth/login"));
}

function currentPath(): string {
  if (typeof window === "undefined") return "/";
  return window.location.pathname + window.location.search;
}
