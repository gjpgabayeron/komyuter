import type { CoordinatePair, GeoLineString } from "../types/geometry";
import { coordsDistanceMeters, distanceToPolylineMeters } from "./coords";
import type { GeometryCheck, GeometryIssue } from "./issues";
import {
  DETOUR_ON_LINE_TOLERANCE_METERS,
  ENDPOINT_TOLERANCE_METERS,
  STOP_COVERAGE_TOLERANCE_METERS,
} from "./tolerances";

const fail = (
  code: GeometryIssue["code"],
  details: Omit<GeometryIssue, "code"> = {},
): GeometryCheck => ({ ok: false, issue: { code, ...details } });

/**
 * The plotted path must start at the first stop and end at the last stop
 * (FR-017); a loop ending on the START stop is allowed (FR-004). The order of
 * checks is the shared contract: insufficient stops, empty path, start, end.
 */
export function checkPathEndpoints(
  polyline: GeoLineString,
  stopLocations: readonly CoordinatePair[],
  toleranceMeters = ENDPOINT_TOLERANCE_METERS,
): GeometryCheck {
  if (stopLocations.length < 2) {
    return fail("PATH_INSUFFICIENT_STOPS", { toleranceMeters });
  }
  const coordinates = polyline.coordinates;
  if (coordinates.length === 0) {
    return fail("PATH_START_MISMATCH", { toleranceMeters });
  }
  const startDistance = coordsDistanceMeters(coordinates[0], stopLocations[0]);
  if (startDistance > toleranceMeters) {
    return fail("PATH_START_MISMATCH", {
      distanceMeters: startDistance,
      toleranceMeters,
    });
  }
  const end = coordinates[coordinates.length - 1];
  const endDistance = coordsDistanceMeters(
    end,
    stopLocations[stopLocations.length - 1],
  );
  const endDistanceToStart = coordsDistanceMeters(end, stopLocations[0]);
  if (endDistance > toleranceMeters && endDistanceToStart > toleranceMeters) {
    return fail("PATH_END_MISMATCH", {
      distanceMeters: Math.min(endDistance, endDistanceToStart),
      toleranceMeters,
    });
  }
  return { ok: true };
}

/**
 * Every stop must lie within `STOP_COVERAGE_TOLERANCE_METERS` of the polyline
 * path (point-to-segment distance, not nearest vertex), reported at the first
 * uncovered stop in stop order.
 */
export function checkPathCoverage(
  polyline: GeoLineString,
  stopLocations: readonly CoordinatePair[],
  toleranceMeters = STOP_COVERAGE_TOLERANCE_METERS,
): GeometryCheck {
  for (let stopIndex = 0; stopIndex < stopLocations.length; stopIndex += 1) {
    const distance = distanceToPolylineMeters(
      stopLocations[stopIndex],
      polyline.coordinates,
    );
    if (distance > toleranceMeters) {
      return fail("PATH_STOP_UNCOVERED", {
        stopIndex,
        distanceMeters: distance,
        toleranceMeters,
      });
    }
  }
  return { ok: true };
}

/** Endpoint rule then coverage rule — one shared check order for every layer. */
export function checkPathGeometry(
  polyline: GeoLineString,
  stopLocations: readonly CoordinatePair[],
  toleranceMeters = {
    endpoint: ENDPOINT_TOLERANCE_METERS,
    coverage: STOP_COVERAGE_TOLERANCE_METERS,
  },
): GeometryCheck {
  const endpoints = checkPathEndpoints(
    polyline,
    stopLocations,
    toleranceMeters.endpoint,
  );
  if (!endpoints.ok) return endpoints;
  return checkPathCoverage(polyline, stopLocations, toleranceMeters.coverage);
}

/**
 * The ordered path stop ids must exist and match the stop order the save
 * payload walks (FR-017). Used by the admin save preflight, which carries the
 * polyline's path stop ids alongside the stop list.
 */
export function checkPathStopOrder(
  stopIds: readonly string[],
  pathStopIds: readonly string[] | null | undefined,
): GeometryCheck {
  if (!pathStopIds || pathStopIds.length !== stopIds.length) {
    return fail("PATH_STOP_ORDER_MISMATCH");
  }
  for (let stopIndex = 0; stopIndex < stopIds.length; stopIndex += 1) {
    if (pathStopIds[stopIndex] !== stopIds[stopIndex]) {
      return fail("PATH_STOP_ORDER_MISMATCH", { stopIndex });
    }
  }
  return { ok: true };
}

/** A detour's entry and exit anchors must not coincide (degenerate loop). */
export function checkDetourAnchors(
  entry: CoordinatePair,
  exit: CoordinatePair,
  toleranceMeters = DETOUR_ON_LINE_TOLERANCE_METERS,
): GeometryCheck {
  const distance = coordsDistanceMeters(entry, exit);
  if (distance <= toleranceMeters) {
    return fail("DETOUR_DEGENERATE", {
      distanceMeters: distance,
      toleranceMeters,
    });
  }
  return { ok: true };
}

/** Loop start on entry, loop end on exit, then non-degenerate anchors. */
export function checkDetourLoop(
  loop: GeoLineString,
  entry: CoordinatePair,
  exit: CoordinatePair,
  toleranceMeters = DETOUR_ON_LINE_TOLERANCE_METERS,
): GeometryCheck {
  const coordinates = loop.coordinates;
  const start = coordinates[0];
  const end = coordinates[coordinates.length - 1];
  if (!start || !end) {
    return fail("DETOUR_START_MISMATCH", { toleranceMeters });
  }
  const startDistance = coordsDistanceMeters(start, entry);
  if (startDistance > toleranceMeters) {
    return fail("DETOUR_START_MISMATCH", {
      distanceMeters: startDistance,
      toleranceMeters,
    });
  }
  const endDistance = coordsDistanceMeters(end, exit);
  if (endDistance > toleranceMeters) {
    return fail("DETOUR_END_MISMATCH", {
      distanceMeters: endDistance,
      toleranceMeters,
    });
  }
  return checkDetourAnchors(entry, exit, toleranceMeters);
}

/**
 * Full detour write rule in one order: anchors on the base polyline (when the
 * base is supplied), loop start, loop end, degenerate anchors.
 */
export function checkDetourGeometry(input: {
  basePolyline?: GeoLineString;
  loop: GeoLineString;
  entry: CoordinatePair;
  exit: CoordinatePair;
  toleranceMeters?: number;
}): GeometryCheck {
  const toleranceMeters =
    input.toleranceMeters ?? DETOUR_ON_LINE_TOLERANCE_METERS;
  if (input.basePolyline) {
    const entryDistance = distanceToPolylineMeters(
      input.entry,
      input.basePolyline.coordinates,
    );
    if (entryDistance > toleranceMeters) {
      return fail("DETOUR_ENTRY_OFF_BASE", {
        distanceMeters: entryDistance,
        toleranceMeters,
      });
    }
    const exitDistance = distanceToPolylineMeters(
      input.exit,
      input.basePolyline.coordinates,
    );
    if (exitDistance > toleranceMeters) {
      return fail("DETOUR_EXIT_OFF_BASE", {
        distanceMeters: exitDistance,
        toleranceMeters,
      });
    }
  }
  return checkDetourLoop(input.loop, input.entry, input.exit, toleranceMeters);
}
