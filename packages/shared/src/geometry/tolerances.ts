/**
 * The one set of metre tolerances shared by server validation, server derive
 * and admin save validation (ADR-0028 §8). Consumers import these names; no
 * module re-declares a tolerance literal of its own.
 */

/** Max distance (meters) allowed between a polyline endpoint and its stop. */
export const ENDPOINT_TOLERANCE_METERS = 100;

/** Max distance (meters) a detour entry/exit anchor may sit off the base
 *  polyline (and the default snap distance for a detour point projection). */
export const DETOUR_ON_LINE_TOLERANCE_METERS = 30;

/** Distance (meters) within which a polyline end / stop counts as closing a
 *  route loop (FR-004, FR-023). */
export const LOOP_CLOSE_TOLERANCE_METERS = 150;

/** Max distance (meters) from a stop to the polyline path (point-to-segment)
 *  for the polyline to "cover" that stop. */
export const STOP_COVERAGE_TOLERANCE_METERS = 150;
