/**
 * Why the last session ended (S7).
 *
 * One value instead of two booleans: simultaneous `401` and
 * `ACCOUNT_DEACTIVATED` events can no longer leave the screen claiming both
 * (or neither — the old flags overwrote each other, last write winning).
 */
export type EndReason = "none" | "expired" | "revoked";
