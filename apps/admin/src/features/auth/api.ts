import type {
  ChangePasswordResponse,
  MeResponse,
  Permission,
  RoleSummary,
} from "@komyuter/shared";
import {
  api,
  ApiError,
  clearStoredToken,
  getStoredToken,
  setStoredToken,
} from "@/lib/api";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  /** The Role the Account holds — descriptive for the owner, who holds all. */
  role: RoleSummary;
  isSuperAdmin: boolean;
  /** The effective set, as computed by the server (ADR-0019 §7). */
  permissions: Permission[];
  /**
   * True while a Temporary Password is still in place: the SPA may reach only
   * the change screen, which is where `RequireAuth` points it.
   */
  mustChangePassword: boolean;
}

interface LoginResponse {
  access_token: string;
  user: {
    id: string;
    email: string;
    name: string;
  };
}

/**
 * Ends the identity provider's session for the token being discarded (S5).
 * The token is passed explicitly because the SPA clears its stored copy at the
 * same moment; without it, the logout request would arrive unauthenticated and
 * the server-side session would outlive the sign-out.
 */
export async function logout(token: string | null): Promise<void> {
  if (!token) return;
  await api.post(
    "/api/auth/logout",
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  );
}

export async function login(
  email: string,
  password: string,
  isCurrent: () => boolean = () => true,
): Promise<AuthUser> {
  const previousToken = getStoredToken();
  const { data } = await api.post<LoginResponse>("/api/auth/login", {
    email,
    password,
  });
  // L5: a sign-in that was superseded (another tab signed in, or the operator
  // tried again) must not write its token over the newer session.
  if (!isCurrent()) {
    throw new Error("Sign-in was superseded by a newer session.");
  }
  setStoredToken(data.access_token);
  try {
    const currentUser = await me();
    if (!currentUser) {
      throw new Error(
        "Sign-in succeeded but the session could not be restored",
      );
    }
    if (!isCurrent()) {
      throw new Error("Sign-in was superseded by a newer session.");
    }
    return currentUser;
  } catch (error) {
    // A failed identity read (M26 keeps the token for an unreachable retry)
    // must not leave this abandoned attempt's token behind.
    if (!isCurrent() && getStoredToken() === data.access_token) {
      if (previousToken) setStoredToken(previousToken);
      else clearStoredToken();
    }
    throw error;
  }
}

export async function me(): Promise<AuthUser | null> {
  try {
    const { data } = await api.get<MeResponse>("/api/admin/me");
    return {
      id: data.userId,
      email: data.email,
      name: data.name,
      role: data.role,
      isSuperAdmin: data.isSuperAdmin,
      permissions: data.permissions,
      mustChangePassword: data.mustChangePassword,
    };
  } catch (error) {
    if (error instanceof ApiError && error.code === "UNAUTHORIZED") {
      // Only the token that actually failed may be discarded; a late 401 for a
      // token that has since been replaced must not end the newer session
      // (RA-07).
      if (error.token != null && error.token === getStoredToken()) {
        clearStoredToken();
      }
      return null;
    }
    throw error;
  }
}

/**
 * The three honest outcomes of replacing one's own password (M-16).
 *
 * `changed-unread` exists because the password really did change: the rotated
 * token was adopted, but the identity read that follows it did not answer. That
 * is not a failure and must not be reported as one — the form would ask for a
 * current password that no longer exists.
 *
 * `superseded` means another session took the tab over while the request was in
 * flight, so this tab must not adopt the answer or claim the success.
 */
export type PasswordChangeOutcome =
  | { status: "changed"; user: AuthUser }
  | { status: "changed-unread" }
  | { status: "superseded" };

/**
 * Replaces the Account's own password, then re-reads the identity.
 *
 * Replacing the password ends every session the Account holds at the identity
 * provider, so the server answers with a fresh one and it is stored before the
 * re-read — otherwise the next request would 401 and the SPA would treat a
 * successful change as an expired session.
 */
export async function changePassword(
  currentPassword: string,
  newPassword: string,
  isCurrent?: () => boolean,
): Promise<PasswordChangeOutcome> {
  const { data } = await api.post<ChangePasswordResponse>(
    "/api/auth/password",
    { currentPassword, newPassword },
  );
  // The session may have ended while the request was in flight; storing the
  // fresh token after that would resurrect a dead session (RA-36).
  if (isCurrent && !isCurrent()) return { status: "superseded" };
  setStoredToken(data.access_token);
  let currentUser: AuthUser | null;
  try {
    currentUser = await me();
  } catch {
    // The change itself is committed; only the identity read failed.
    return { status: "changed-unread" };
  }
  if (!currentUser) return { status: "changed-unread" };
  return { status: "changed", user: currentUser };
}
