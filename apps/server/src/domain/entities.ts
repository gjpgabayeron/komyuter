import { and, asc, eq, inArray } from "drizzle-orm";
import type {
  Detour,
  DetourStop,
  DirectionDetail,
  DirectionSummary,
  GeoLineString,
  GeoPoint,
  Restriction,
  Stop,
} from "@komyuter/shared";
import type { Db } from "../config/db";
import {
  detourStops as detourStopsTable,
  detours as detoursTable,
  directions as directionsTable,
  restrictions as restrictionsTable,
  stops as stopsTable,
} from "../db/schema";
import { asGeoJSON } from "../db/queries";
import type { AttributionResolver } from "./attribution";

// Wire shapes are owned by @komyuter/shared (ADR-0037); these loaders return
// the shared inferred types so a server drift fails the typecheck.

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export async function loadStops(
  db: Db,
  directionId: string,
  attribution: AttributionResolver,
): Promise<Stop[]> {
  const rows = await db
    .select({
      stop_id: stopsTable.stop_id,
      direction_id: stopsTable.direction_id,
      name: stopsTable.name,
      stop_order: stopsTable.stop_order,
      type: stopsTable.type,
      location: asGeoJSON(stopsTable.location),
      is_guaranteed_service: stopsTable.is_guaranteed_service,
      ar_marker_enabled: stopsTable.ar_marker_enabled,
      landmark_hint: stopsTable.landmark_hint,
      notes: stopsTable.notes,
      is_active: stopsTable.is_active,
      created_at: stopsTable.created_at,
      updated_at: stopsTable.updated_at,
      created_by: stopsTable.created_by,
      updated_by: stopsTable.updated_by,
    })
    .from(stopsTable)
    .where(eq(stopsTable.direction_id, directionId))
    .orderBy(asc(stopsTable.stop_order));

  return rows.map((row) => ({
    ...row,
    created_by: attribution(row.created_by),
    updated_by: attribution(row.updated_by),
    location: row.location as unknown as GeoPoint,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }));
}

export async function loadDetours(
  db: Db,
  directionId: string,
  attribution: AttributionResolver,
): Promise<Detour[]> {
  const rows = await db
    .select({
      detour_id: detoursTable.detour_id,
      direction_id: detoursTable.direction_id,
      label: detoursTable.label,
      entry: asGeoJSON(detoursTable.entry),
      exit: asGeoJSON(detoursTable.exit),
      detour_polyline: asGeoJSON(detoursTable.detour_polyline),
      additional_distance_meters: detoursTable.additional_distance_meters,
      commuter_instruction: detoursTable.commuter_instruction,
      driver_instruction: detoursTable.driver_instruction,
      is_active: detoursTable.is_active,
      created_at: detoursTable.created_at,
      updated_at: detoursTable.updated_at,
      created_by: detoursTable.created_by,
      updated_by: detoursTable.updated_by,
    })
    .from(detoursTable)
    .where(eq(detoursTable.direction_id, directionId));

  const stopsByDetour = await loadDetourStopsByDetour(
    db,
    rows.map((row) => row.detour_id),
    attribution,
  );

  return rows.map((row) => ({
    ...row,
    created_by: attribution(row.created_by),
    updated_by: attribution(row.updated_by),
    entry: row.entry as unknown as GeoPoint,
    exit: row.exit as unknown as GeoPoint,
    detour_polyline: row.detour_polyline as unknown as GeoLineString,
    detour_stops: stopsByDetour.get(row.detour_id) ?? [],
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }));
}

/** A Stop of the Direction by id, whether base or detour-owned. */
export async function loadDirectionStopLocation(
  db: Db,
  directionId: string,
  stopId: string,
): Promise<GeoPoint | null> {
  const [baseStop] = await db
    .select({ location: asGeoJSON(stopsTable.location) })
    .from(stopsTable)
    .where(
      and(
        eq(stopsTable.stop_id, stopId),
        eq(stopsTable.direction_id, directionId),
      ),
    )
    .limit(1);
  if (baseStop) return baseStop.location as unknown as GeoPoint;

  const [detourStop] = await db
    .select({ location: asGeoJSON(detourStopsTable.location) })
    .from(detourStopsTable)
    .innerJoin(
      detoursTable,
      eq(detourStopsTable.detour_id, detoursTable.detour_id),
    )
    .where(
      and(
        eq(detourStopsTable.detour_stop_id, stopId),
        eq(detoursTable.direction_id, directionId),
      ),
    )
    .limit(1);
  return detourStop ? (detourStop.location as unknown as GeoPoint) : null;
}

/** Detour stops for a set of detours, grouped by detour_id in stop order. */
export async function loadDetourStopsByDetour(
  db: Db,
  detourIds: string[],
  attribution: AttributionResolver,
): Promise<Map<string, DetourStop[]>> {
  if (detourIds.length === 0) return new Map();
  const rows = await db
    .select({
      detour_stop_id: detourStopsTable.detour_stop_id,
      detour_id: detourStopsTable.detour_id,
      stop_order: detourStopsTable.stop_order,
      name: detourStopsTable.name,
      location: asGeoJSON(detourStopsTable.location),
      type: detourStopsTable.type,
      is_guaranteed_service: detourStopsTable.is_guaranteed_service,
      landmark_hint: detourStopsTable.landmark_hint,
      notes: detourStopsTable.notes,
      created_at: detourStopsTable.created_at,
      updated_at: detourStopsTable.updated_at,
      created_by: detourStopsTable.created_by,
      updated_by: detourStopsTable.updated_by,
    })
    .from(detourStopsTable)
    .where(inArray(detourStopsTable.detour_id, detourIds))
    .orderBy(detourStopsTable.stop_order);

  const grouped = new Map<string, DetourStop[]>();
  for (const row of rows) {
    const entry: DetourStop = {
      detour_stop_id: row.detour_stop_id,
      detour_id: row.detour_id,
      stop_order: row.stop_order,
      name: row.name,
      location: row.location as unknown as GeoPoint,
      type: row.type,
      is_guaranteed_service: row.is_guaranteed_service,
      landmark_hint: row.landmark_hint,
      notes: row.notes,
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
      created_by: attribution(row.created_by),
      updated_by: attribution(row.updated_by),
    };
    const list = grouped.get(row.detour_id) ?? [];
    list.push(entry);
    grouped.set(row.detour_id, list);
  }
  return grouped;
}

export async function loadRestrictions(
  db: Db,
  directionId: string,
  attribution: AttributionResolver,
): Promise<Restriction[]> {
  const rows = await db
    .select({
      restriction_id: restrictionsTable.restriction_id,
      direction_id: restrictionsTable.direction_id,
      detour_id: restrictionsTable.detour_id,
      from_coord_index: restrictionsTable.from_coord_index,
      to_coord_index: restrictionsTable.to_coord_index,
      kind: restrictionsTable.kind,
      note: restrictionsTable.note,
      is_active: restrictionsTable.is_active,
      created_at: restrictionsTable.created_at,
      updated_at: restrictionsTable.updated_at,
      created_by: restrictionsTable.created_by,
      updated_by: restrictionsTable.updated_by,
    })
    .from(restrictionsTable)
    .where(eq(restrictionsTable.direction_id, directionId));

  return rows.map((row) => ({
    ...row,
    created_by: attribution(row.created_by),
    updated_by: attribution(row.updated_by),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }));
}

export async function loadDirectionSummary(
  db: Db,
  directionId: string,
  attribution: AttributionResolver,
): Promise<DirectionSummary | null> {
  const [row] = await db
    .select({
      direction_id: directionsTable.direction_id,
      route_id: directionsTable.route_id,
      label: directionsTable.label,
      base_polyline: asGeoJSON(directionsTable.base_polyline),
      origin_stop_id: directionsTable.origin_stop_id,
      destination_stop_id: directionsTable.destination_stop_id,
      is_active: directionsTable.is_active,
      version: directionsTable.version,
      created_at: directionsTable.created_at,
      updated_at: directionsTable.updated_at,
      created_by: directionsTable.created_by,
      updated_by: directionsTable.updated_by,
    })
    .from(directionsTable)
    .where(eq(directionsTable.direction_id, directionId))
    .limit(1);

  if (!row) {
    return null;
  }
  return {
    ...row,
    created_by: attribution(row.created_by),
    updated_by: attribution(row.updated_by),
    base_polyline: row.base_polyline as unknown as GeoLineString,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

export async function loadDirectionFull(
  db: Db,
  directionId: string,
  attribution: AttributionResolver,
): Promise<DirectionDetail | null> {
  const summary = await loadDirectionSummary(db, directionId, attribution);
  if (!summary) {
    return null;
  }
  const [stops, detours, restrictions] = await Promise.all([
    loadStops(db, directionId, attribution),
    loadDetours(db, directionId, attribution),
    loadRestrictions(db, directionId, attribution),
  ]);
  return { ...summary, stops, detours, restrictions };
}
