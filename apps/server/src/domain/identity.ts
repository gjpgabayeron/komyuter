import type { AuthIdentity, AuthService } from "../config/auth";
import type { AccountIdentity } from "./authorization";

/**
 * Identity summaries over the provider-neutral AuthService (ADR-0035). The
 * shape is unchanged from the GoTrue era: `{ email, name, lastSignInAt }`,
 * with an empty identity standing in for a user the provider no longer knows.
 */
export function fullNameOf(identity: AuthIdentity | null | undefined): string {
  return identity?.name ?? "";
}

export function identityOf(
  identity: AuthIdentity | null | undefined,
): AccountIdentity {
  if (!identity) {
    return { email: "", name: "", lastSignInAt: null };
  }
  return {
    email: identity.email ?? "",
    name: identity.name ?? "",
    lastSignInAt: identity.lastSignInAt ?? null,
  };
}

export async function listAllIdentities(
  auth: AuthService,
): Promise<Map<string, AuthIdentity>> {
  return auth.listIdentities();
}

export async function findUserIdByEmail(
  auth: AuthService,
  email: string,
): Promise<string | null> {
  return auth.findUserIdByEmail(email);
}
