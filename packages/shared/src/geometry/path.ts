import type { CoordinatePair, GeoLineString } from "../types/geometry";
import { coordsDistanceMeters } from "./coords";
import {
  DETOUR_ON_LINE_TOLERANCE_METERS,
  ENDPOINT_TOLERANCE_METERS,
  STOP_COVERAGE_TOLERANCE_METERS,
} from "./tolerances";

/** Result of the endpoint-on-stops rule (FR-017, FR-004). */
export type PathEndpointCheck =
  | { ok: true }
  | {
      ok: false;
      reason: "start_mismatch" | "end_mismatch" | "insufficient_stops";
      distanceMeters: number;
    };

/**
 * The plotted path must start at the first stop and end at the last stop
 * (FR-017); a loop ending on the START stop is allowed (FR-004). Fails when
 * there are fewer than two stops (`insufficient_stops`) or the polyline is
 * empty (`start_mismatch`).
 */
export function pathEndpointsOnStops(
  polyline: GeoLineString,
  stopLocations: readonly CoordinatePair[],
  toleranceMeters = ENDPOINT_TOLERANCE_METERS,
): PathEndpointCheck {
  if (stopLocations.length < 2) {
    return {
      ok: false,
      reason: "insufficient_stops",
      distanceMeters: Number.POSITIVE_INFINITY,
    };
  }
  const coordinates = polyline.coordinates;
  if (coordinates.length === 0) {
    return {
      ok: false,
      reason: "start_mismatch",
      distanceMeters: Number.POSITIVE_INFINITY,
    };
  }
  const startDistance = coordsDistanceMeters(coordinates[0], stopLocations[0]);
  if (startDistance > toleranceMeters) {
    return {
      ok: false,
      reason: "start_mismatch",
      distanceMeters: startDistance,
    };
  }
  const end = coordinates[coordinates.length - 1];
  const endDistance = coordsDistanceMeters(
    end,
    stopLocations[stopLocations.length - 1],
  );
  const endDistanceToStart = coordsDistanceMeters(end, stopLocations[0]);
  if (endDistance > toleranceMeters && endDistanceToStart > toleranceMeters) {
    // A loop ends on the START stop, so the end may match either the last or
    // the first stop (FR-004).
    return {
      ok: false,
      reason: "end_mismatch",
      distanceMeters: Math.min(endDistance, endDistanceToStart),
    };
  }
  return { ok: true };
}

/** Result of the stop-coverage rule. */
export type PathCoverageCheck =
  { ok: true } | { ok: false; stopIndex: number; distanceMeters: number };

/**
 * Every stop must have a polyline vertex within `STOP_COVERAGE_TOLERANCE_METERS`
 * (nearest-vertex rule). A partial undo or a failed snap can leave a stale
 * polyline; save blocks on it rather than persist mismatched route data.
 */
export function pathCoversStops(
  polyline: GeoLineString,
  stopLocations: readonly CoordinatePair[],
  toleranceMeters = STOP_COVERAGE_TOLERANCE_METERS,
): PathCoverageCheck {
  for (let stopIndex = 0; stopIndex < stopLocations.length; stopIndex += 1) {
    const location = stopLocations[stopIndex];
    let nearest = Number.POSITIVE_INFINITY;
    for (const vertex of polyline.coordinates) {
      nearest = Math.min(nearest, coordsDistanceMeters(vertex, location));
    }
    if (nearest > toleranceMeters) {
      return { ok: false, stopIndex, distanceMeters: nearest };
    }
  }
  return { ok: true };
}

/** Why a detour loop failed its endpoint check (FR-023, SC-014). */
export interface DetourLoopFailure {
  reason: "start" | "end" | "degenerate";
  distanceMeters: number;
}

/**
 * A detour loop must begin on its entry point and end on its exit point
 * (within the detour on-line tolerance), and a detour must never be degenerate
 * (entry and exit coincide). Returns null when the loop is valid.
 */
export function checkDetourLoopEndpoints(
  loop: GeoLineString,
  entry: CoordinatePair,
  exit: CoordinatePair,
  toleranceMeters = DETOUR_ON_LINE_TOLERANCE_METERS,
): DetourLoopFailure | null {
  const coordinates = loop.coordinates;
  const start = coordinates[0];
  const end = coordinates[coordinates.length - 1];
  if (!start || !end) {
    return { reason: "start", distanceMeters: Number.POSITIVE_INFINITY };
  }
  const startDistance = coordsDistanceMeters(start, entry);
  if (startDistance > toleranceMeters) {
    return { reason: "start", distanceMeters: startDistance };
  }
  const endDistance = coordsDistanceMeters(end, exit);
  if (endDistance > toleranceMeters) {
    return { reason: "end", distanceMeters: endDistance };
  }
  const entryExitDistance = coordsDistanceMeters(entry, exit);
  if (entryExitDistance <= toleranceMeters) {
    return { reason: "degenerate", distanceMeters: entryExitDistance };
  }
  return null;
}
