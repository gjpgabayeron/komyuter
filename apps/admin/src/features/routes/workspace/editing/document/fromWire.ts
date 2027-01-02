import type {
  CoordinatePair,
  GeoLineString,
  RestrictionKind,
  StopType,
} from "@komyuter/shared";
import { chainConnections } from "./chain";
import {
  serverId,
  type Detour,
  type DetourStop,
  type DirectionDocument,
  type Restriction,
  type StopLink,
} from "./types";

/**
 * Wire → document mapping (ADR-0039).
 *
 * Structural input types so the mapper stays pure and independent of the
 * admin API module while accepting the parsed contract responses as-is.
 */

export interface WireRestriction {
  readonly restriction_id: string;
  readonly direction_id: string;
  readonly detour_id: string | null;
  readonly from_coord_index: number;
  readonly to_coord_index: number;
  readonly kind: RestrictionKind;
  readonly note: string | null;
  readonly is_active: boolean;
}

/** The API returns a point either as a bare pair or as a GeoJSON Point (the
 *  route detail and detour endpoints differ), so the mapper accepts both. */
export type WirePoint =
  | CoordinatePair
  | { readonly type: "Point"; readonly coordinates: CoordinatePair };

function pointCoordinates(point: WirePoint): CoordinatePair {
  return Array.isArray(point) ? point : point.coordinates;
}

export interface WireDetourStop {
  readonly detour_stop_id: string;
  readonly detour_id: string;
  readonly stop_order: number;
  readonly name: string;
  readonly location: WirePoint;
  readonly type: StopType;
  readonly is_guaranteed_service: boolean;
  readonly landmark_hint: string | null;
  readonly notes: string | null;
}

export interface WireDetour {
  readonly detour_id: string;
  readonly direction_id: string;
  readonly label: string;
  readonly entry: WirePoint;
  readonly exit: WirePoint;
  readonly detour_polyline: GeoLineString;
  readonly commuter_instruction: string;
  readonly driver_instruction: string | null;
  readonly detour_stops: readonly WireDetourStop[];
  readonly is_active: boolean;
}

export interface WireStop {
  readonly stop_id: string;
  readonly direction_id: string;
  readonly name: string;
  readonly stop_order: number;
  readonly type: StopType;
  readonly location: WirePoint;
  readonly is_guaranteed_service: boolean;
  readonly ar_marker_enabled: boolean;
  readonly landmark_hint: string | null;
  readonly notes: string | null;
  readonly is_active: boolean;
}

export interface WireDirectionDetail {
  readonly direction_id: string;
  readonly route_id: string;
  readonly label: string;
  readonly base_polyline: GeoLineString;
  readonly is_active: boolean;
  readonly version: number;
  readonly stops: readonly WireStop[];
  readonly detours?: readonly WireDetour[];
  readonly restrictions?: readonly WireRestriction[];
}

export interface WireRouteDetail {
  readonly route_id: string;
  readonly name: string;
  readonly short_name: string;
  readonly color: string | null;
  readonly is_active: boolean;
  readonly fare_config_id: string | null;
  readonly version: number;
  readonly directions: readonly WireDirectionDetail[];
}

export function restrictionFromWire(wire: WireRestriction): Restriction {
  return {
    id: serverId(wire.restriction_id),
    scope:
      wire.detour_id === null
        ? { kind: "route" }
        : { kind: "detour", detourId: serverId(wire.detour_id) },
    fromIndex: wire.from_coord_index,
    toIndex: wire.to_coord_index,
    kind: wire.kind,
    note: wire.note,
    isActive: wire.is_active,
  };
}

function stopFromWire(stop: WireStop): StopLink {
  return {
    id: serverId(stop.stop_id),
    name: stop.name,
    type: stop.type,
    location: pointCoordinates(stop.location),
    isGuaranteedService: stop.is_guaranteed_service ?? false,
    arMarkerEnabled: stop.ar_marker_enabled ?? false,
    landmarkHint: stop.landmark_hint ?? null,
    notes: stop.notes ?? null,
    isActive: stop.is_active ?? true,
  };
}

function detourStopFromWire(stop: WireDetourStop): DetourStop {
  return {
    id: serverId(stop.detour_stop_id),
    name: stop.name,
    type: stop.type,
    location: pointCoordinates(stop.location),
    isGuaranteedService: stop.is_guaranteed_service,
    landmarkHint: stop.landmark_hint,
    notes: stop.notes,
  };
}

export function detourFromWire(detour: WireDetour): Detour {
  return {
    id: serverId(detour.detour_id),
    label: detour.label,
    entry: pointCoordinates(detour.entry),
    exit: pointCoordinates(detour.exit),
    polyline: { coordinates: detour.detour_polyline.coordinates },
    stops: [...detour.detour_stops]
      .sort((a, b) => a.stop_order - b.stop_order)
      .map(detourStopFromWire),
    commuterInstruction: detour.commuter_instruction,
    driverInstruction: detour.driver_instruction,
    isActive: detour.is_active,
  };
}

/** The direction document for `directionId`, or `null` when not loaded. */
export function documentFromRouteDetail(
  route: WireRouteDetail,
  directionId: string,
): DirectionDocument | null {
  const direction = route.directions.find(
    (candidate) => candidate.direction_id === directionId,
  );
  if (!direction) return null;
  const polyline = { coordinates: direction.base_polyline.coordinates };
  const stops = [...direction.stops]
    .sort((a, b) => a.stop_order - b.stop_order)
    .map(stopFromWire);
  return {
    id: direction.direction_id,
    version: direction.version,
    routeId: route.route_id,
    label: direction.label ?? "",
    meta: {
      name: route.name ?? "",
      shortName: route.short_name ?? "",
      color: route.color ?? "",
      isActive: route.is_active ?? true,
      fareConfigId: route.fare_config_id ?? null,
    },
    polyline,
    stops,
    connections: chainConnections(stops, polyline),
    detours: (direction.detours ?? []).map(detourFromWire),
    restrictions: (direction.restrictions ?? []).map(restrictionFromWire),
  };
}
