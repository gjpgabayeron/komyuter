import {
  coordsDistanceMeters,
  LOOP_CLOSE_TOLERANCE_METERS,
  pathEndpointsOnStops as sharedPathEndpointsOnStops,
} from "@komyuter/shared";
import type {
  CoordinatePair,
  GeoLineString,
  GeoPoint,
  PathEndpointCheck,
  StopType,
} from "@komyuter/shared";

/** Stop payload as submitted by the plotting UI (before persistence). */
export interface PlotStopInput {
  /** The server id this stop already has (ADR-0031). Absent for a stop the
   *  plotter just placed; the save then names it. */
  stop_id?: string;
  name: string;
  type: StopType;
  location: GeoPoint;
  stop_order?: number;
  is_guaranteed_service?: boolean;
  landmark_hint?: string | null;
  notes?: string | null;
}

/** Base-direction payload submitted by the plotting UI save. */
export interface PlotBaseInput {
  label: string;
  polyline: GeoLineString;
  stops: PlotStopInput[];
}

/** Return direction derived from a base direction (FR-012). */
export interface DerivedReturn {
  label: string;
  polyline: GeoLineString;
  stops: PlotStopInput[];
}

/**
 * Reverses a coordinate array as a NEW array; the input is never mutated
 * (ADR-0008: the return polyline is a separate geometry, not a view).
 */
export function reverseCoordinates(
  coordinates: readonly CoordinatePair[],
): CoordinatePair[] {
  return [...coordinates].reverse();
}

/**
 * Auto-default return label: the base direction's first stop is the return
 * direction's destination, so the label reads "To {first stop}" (FR-028).
 */
export function deriveReturnLabel(
  baseStops: readonly { name: string }[],
): string {
  return `To ${baseStops[0].name}`;
}

/**
 * Derives the return direction from a plotted base direction:
 * reversed polyline, reversed stop list (new stop objects, renumbered from 1),
 * and an auto-derived label. Never mutates the base input.
 */
export function buildDerivedReturn(base: PlotBaseInput): DerivedReturn {
  const polyline: GeoLineString = {
    type: "LineString",
    coordinates: reverseCoordinates(base.polyline.coordinates),
  };
  // Closed loop (FR-004): the base polyline ends back on its first stop, so
  // the reversed ring already starts there. Rotate the reversed stop list so
  // the SAME stop leads the return direction — otherwise the return's first
  // stop would sit at the far end of its own polyline (the return would look
  // like it starts at the terminus instead of the origin).
  const lastCoordinate =
    base.polyline.coordinates[base.polyline.coordinates.length - 1];
  const isClosed =
    base.stops.length >= 2 &&
    coordsDistanceMeters(lastCoordinate, base.stops[0].location.coordinates) <=
      LOOP_CLOSE_TOLERANCE_METERS;
  const reversed = [...base.stops].reverse();
  const rotated = [
    reversed[reversed.length - 1],
    ...reversed.slice(0, reversed.length - 1),
  ];
  // Rotating is only valid when the returned stop list still satisfies the
  // shared endpoint rule (the return polyline starts at the base's last
  // coordinate). Between the endpoint tolerance and the loop-close tolerance
  // the rotation would leave the return's first stop more than 100 m from its
  // own start, so keep the unrotated reversed stop order instead.
  const rotatedPassesEndpoints =
    isClosed &&
    sharedPathEndpointsOnStops(
      polyline,
      rotated.map((stop) => stop.location.coordinates),
    ).ok;
  const stopOrder = rotatedPassesEndpoints ? rotated : reversed;
  return {
    label: deriveReturnLabel(base.stops),
    polyline,
    stops: stopOrder.map((stop, index) => ({
      ...stop,
      location: {
        type: "Point",
        coordinates: [...stop.location.coordinates] as CoordinatePair,
      },
      stop_order: index + 1,
    })),
  };
}

export type EndpointCheckResult = PathEndpointCheck;

/**
 * Validates that the plotted path starts and ends at the first and last stops
 * within the shared endpoint tolerance (shared `pathEndpointsOnStops` rule;
 * SC-009). Stops far from the path would silently place boarding points in
 * the wrong place, so the save is rejected.
 */
export function pathEndpointsOnStops(
  polyline: GeoLineString,
  stops: readonly PlotStopInput[],
): EndpointCheckResult {
  return sharedPathEndpointsOnStops(
    polyline,
    stops.map((stop) => stop.location.coordinates),
  );
}

/**
 * Renumbers stops to 1..n in array order. Array order is the single source of
 * truth for the plotted sequence; any client-sent stop_order is normalized.
 */
export function normalizeStopOrder(
  stops: readonly PlotStopInput[],
): PlotStopInput[] {
  return stops.map((stop, index) => ({ ...stop, stop_order: index + 1 }));
}
