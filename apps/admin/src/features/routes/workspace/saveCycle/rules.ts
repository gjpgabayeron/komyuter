import { checkPathGeometry, checkPathStopOrder } from "@komyuter/shared";
import type { GeoLineString } from "@komyuter/shared";
import { pathFromConnections, type Connection } from "@/lib/connections";
import { ROUTE_COLORS } from "@/features/routes/routeColors";
import { toStopInput } from "@/features/routes/stopPayload";
import type {
  DraftStop,
  RouteMetaDraft,
} from "@/features/routes/workspace/plotting";
import type { CreateDirectionPayload } from "@/features/routes/routesApi";

/** The Route metadata fields the cycle reads, whatever the source shape. */
export interface RouteMetaSource {
  name: string;
  short_name: string;
  color: string | null;
  is_active: boolean;
  fare_config_id: string | null;
}

/** A partial Route update payload: only the fields this batch changed. */
export interface MetadataPatch {
  name?: string;
  short_name?: string;
  color?: string;
  is_active?: boolean;
  fare_config_id?: string | null;
}

export function isRouteMetaDirty(
  meta: RouteMetaDraft,
  route: RouteMetaSource,
): boolean {
  return (
    meta.name !== route.name ||
    meta.shortName !== route.short_name ||
    meta.color !== (route.color ?? ROUTE_COLORS[0]) ||
    meta.isActive !== route.is_active ||
    (meta.fareConfigId ?? null) !== (route.fare_config_id ?? null)
  );
}

export function metaFromRoute(route: RouteMetaSource): RouteMetaDraft {
  return {
    name: route.name,
    shortName: route.short_name,
    color: route.color ?? ROUTE_COLORS[0],
    isActive: route.is_active,
    fareConfigId: route.fare_config_id ?? null,
  };
}

/**
 * The metadata fields this batch changed relative to the persisted base.
 *
 * H-A: after a conflict the next Save re-bases to the winner's version. Sending
 * the whole draft at that version would silently overwrite fields the other
 * Administrator changed while this draft only touched *different* ones. The
 * server accepts a partial Route update, so send exactly the local diff —
 * ADR-0020's field-by-field rule. When the base is unknown, fall back to the
 * current row: only fields that differ from it are local changes.
 */
export function routeMetaPatch(
  meta: RouteMetaDraft,
  base: RouteMetaDraft | null,
  current: RouteMetaSource,
): MetadataPatch {
  const baseMeta = base ?? metaFromRoute(current);
  const patch: MetadataPatch = {};
  if (meta.name !== baseMeta.name) {
    patch.name = meta.name.trim() || current.name;
  }
  if (meta.shortName !== baseMeta.shortName) {
    patch.short_name = meta.shortName.trim() || current.short_name;
  }
  if (meta.color !== baseMeta.color) patch.color = meta.color;
  if (meta.isActive !== baseMeta.isActive) patch.is_active = meta.isActive;
  if ((meta.fareConfigId ?? null) !== (baseMeta.fareConfigId ?? null)) {
    patch.fare_config_id = meta.fareConfigId ?? null;
  }
  return patch;
}

export type DirectionRefusalCode =
  | "too-few-stops"
  | "no-polyline"
  | "path-start-mismatch"
  | "path-end-mismatch"
  | "path-covers-mismatch"
  | "path-stop-order-mismatch";

export interface DirectionValidationInput {
  stops: readonly DraftStop[];
  connections: readonly Connection[];
  polyline: GeoLineString | null;
  pathStopIds: readonly string[] | null;
}

export type DirectionValidation =
  | { ok: true; saveStops: DraftStop[]; payload: CreateDirectionPayload }
  | { ok: false; code: DirectionRefusalCode };

/** The direction-half validation rules, in the order the refusal copy assumes. */
export function validateDirectionSave(
  input: DirectionValidationInput,
): DirectionValidation {
  const { stops, connections, polyline, pathStopIds } = input;
  // The route path follows the CHAIN order (which for the default consecutive
  // chain equals placement order). Stops disconnected via the connected-from/to
  // dropdowns (None) are excluded from the save — they are no longer part of
  // the route path.
  const chain = pathFromConnections(connections, stops);
  const saveStops =
    chain.stopIds.length >= 2
      ? chain.stopIds
          .map((id) => stops.find((stop) => stop.id === id))
          .filter((stop): stop is DraftStop => stop !== undefined)
      : [...stops];

  if (saveStops.length < 2) return { ok: false, code: "too-few-stops" };
  if (!polyline) return { ok: false, code: "no-polyline" };
  const stopLocations = saveStops.map((stop) => stop.location);
  const geometry = checkPathGeometry(polyline, stopLocations);
  if (!geometry.ok) {
    switch (geometry.issue.code) {
      case "PATH_INSUFFICIENT_STOPS":
        return { ok: false, code: "too-few-stops" };
      case "PATH_START_MISMATCH":
        return { ok: false, code: "path-start-mismatch" };
      case "PATH_END_MISMATCH":
        return { ok: false, code: "path-end-mismatch" };
      default:
        return { ok: false, code: "path-covers-mismatch" };
    }
  }
  // The path must also have been derived for the CURRENT stop sequence —
  // coverage alone can't see a stale excursion through a removed stop (the
  // surviving stops still lie on the old path).
  if (
    !checkPathStopOrder(
      saveStops.map((stop) => stop.id),
      pathStopIds,
    ).ok
  ) {
    return { ok: false, code: "path-stop-order-mismatch" };
  }
  return {
    ok: true,
    saveStops,
    payload: {
      // Auto-default base label; the server derives the return label (FR-012).
      label: `To ${saveStops[saveStops.length - 1].name}`,
      base_polyline: polyline,
      stops: saveStops.map(toStopInput),
    },
  };
}
