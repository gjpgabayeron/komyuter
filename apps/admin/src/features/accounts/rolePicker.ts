import type { AccountSummary } from "@komyuter/shared";

/**
 * The Role pickers that are still in flight, keyed by Account (L-3).
 *
 * A mutation's `variables` only ever names the newest call, so two Accounts
 * moved in a row would leave the first row looking idle while its write is
 * still pending. The map is kept here instead, one entry per Account, and each
 * row reads its own answer from it.
 */
export type PendingRoles = Readonly<Record<string, string>>;

/** Record the Role an Account was just moved to. */
export function startRoleChange(
  pending: PendingRoles,
  userId: string,
  roleId: string,
): PendingRoles {
  return { ...pending, [userId]: roleId };
}

/** Forget an Account's write once it has settled, refused or confirmed. */
export function settleRoleChange(
  pending: PendingRoles,
  userId: string,
): PendingRoles {
  if (!(userId in pending)) return pending;
  const next = { ...pending };
  delete next[userId];
  return next;
}

/**
 * What the row's picker shows: the Role it is being moved to while that write
 * is pending, otherwise the Role the server last reported. Without this the
 * picker snaps back to the old Role for the length of the request and then
 * jumps, which reads as a refusal that did not happen.
 */
export function displayedRoleId(
  pending: PendingRoles,
  account: Pick<AccountSummary, "userId" | "role">,
): string {
  return pending[account.userId] ?? account.role.roleId;
}

/** Is this Account's Role write still in flight? */
export function roleChangePending(
  pending: PendingRoles,
  account: Pick<AccountSummary, "userId">,
): boolean {
  return account.userId in pending;
}

/**
 * The options a row's picker offers: the Role the Account is on, then every
 * Role it may be moved to. The current Role is first because it is what the
 * row reads until a change is pending, and a picker that omitted it would have
 * nothing selected at all.
 */
export function roleChoices(
  account: Pick<AccountSummary, "role">,
  options: readonly { roleId: string; name: string }[],
): { roleId: string; name: string }[] {
  const choices = [{ roleId: account.role.roleId, name: account.role.name }];
  for (const role of options) {
    if (choices.every((choice) => choice.roleId !== role.roleId)) {
      choices.push({ roleId: role.roleId, name: role.name });
    }
  }
  return choices;
}
