/**
 * Stable geometry issue vocabulary shared by the server write validation and
 * the admin save preflight (ADR-0028 §8, ADR-0036). Codes are transport-safe
 * and independent of user-facing copy; callers translate them into the copy
 * their layer owns.
 */
export type GeometryIssueCode =
  | "PATH_INSUFFICIENT_STOPS"
  | "PATH_START_MISMATCH"
  | "PATH_END_MISMATCH"
  | "PATH_STOP_UNCOVERED"
  | "PATH_STOP_ORDER_MISMATCH"
  | "DETOUR_ENTRY_OFF_BASE"
  | "DETOUR_EXIT_OFF_BASE"
  | "DETOUR_START_MISMATCH"
  | "DETOUR_END_MISMATCH"
  | "DETOUR_DEGENERATE";

/** Structured details for a failed geometry rule. */
export interface GeometryIssue {
  code: GeometryIssueCode;
  distanceMeters?: number;
  toleranceMeters?: number;
  stopIndex?: number;
}

/** Result of one shared geometry rule or composition of rules. */
export type GeometryCheck = { ok: true } | { ok: false; issue: GeometryIssue };
