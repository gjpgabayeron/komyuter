import {
  checkPathGeometry,
  checkPathStopOrder,
  type CoordinatePair,
} from "@komyuter/shared";
import type {
  CreateDirectionPayload,
  SaveStopPayload,
} from "@/features/routes/routesApi";
import { chainStops } from "./document/chain";
import { diffDocuments } from "./document/diff";
import type {
  Detour,
  DirectionDocument,
  DocumentPatch,
  EntityChanges,
  Restriction,
  RouteMeta,
  StopLink,
} from "./document/types";

/**
 * The save plan (ADR-0039 §6): what one Save must write, derived from
 * `diffDocuments(base, working)` instead of from the three editors' own
 * dirty flags. Pure and wire-shaped only at the payload boundary — the
 * controller executes the steps in this order: detour → restriction →
 * direction → meta.
 */
export type DirectionRefusalCode =
  | "too-few-stops"
  | "no-polyline"
  | "path-start-mismatch"
  | "path-end-mismatch"
  | "path-covers-mismatch"
  | "path-stop-order-mismatch";

export type DirectionPlan =
  | { readonly ok: true; readonly payload: CreateDirectionPayload }
  | { readonly ok: false; readonly code: DirectionRefusalCode };

/** A partial Route update: only the fields this save changed (ADR-0020). */
export interface MetadataPatch {
  name?: string;
  short_name?: string;
  color?: string;
  is_active?: boolean;
  fare_config_id?: string | null;
}

export type SavePlanStep = "detour" | "restriction" | "direction" | "meta";

export interface SavePlan {
  readonly patch: DocumentPatch;
  /** The halves with work to do, in the controller's execution order. */
  readonly steps: readonly SavePlanStep[];
  /** The direction write, or its refusal; null when nothing direction-shaped changed. */
  readonly direction: DirectionPlan | null;
  /** The metadata patch, or null when the Route metadata did not change. */
  readonly meta: MetadataPatch | null;
  readonly detours: EntityChanges<Detour>;
  readonly restrictions: EntityChanges<Restriction>;
  readonly hasDetourChanges: boolean;
  readonly hasRestrictionChanges: boolean;
  readonly hasDirectionChanges: boolean;
  readonly hasMetaChanges: boolean;
  readonly isEmpty: boolean;
}

/** The direction label the server derives for the base direction (FR-012). */
export function directionLabel(stops: readonly StopLink[]): string {
  if (stops.length === 0) return "";
  return `To ${stops[stops.length - 1].name}`;
}

function stopPayload(stop: StopLink): SaveStopPayload {
  return {
    stop_id: stop.id.value,
    name: stop.name,
    type: stop.type,
    location: { type: "Point", coordinates: stop.location },
    is_guaranteed_service: stop.isGuaranteedService,
    landmark_hint: stop.landmarkHint,
    notes: stop.notes,
  };
}

/**
 * Builds and validates the direction write from the working document. Same
 * rules and refusal order as the old `validateDirectionSave`; the stops are
 * the document's chain (main path in route order, placement order when the
 * chain is too short) and `pathStopIds` is the stop sequence the polyline was
 * snapped for.
 */
export function buildDirectionWrite(
  working: DirectionDocument,
  pathStopIds: readonly string[] | null,
): DirectionPlan {
  const stops = chainStops(working.connections, working.stops);
  if (stops.length < 2) return { ok: false, code: "too-few-stops" };
  const coordinates: readonly CoordinatePair[] = working.polyline.coordinates;
  if (coordinates.length === 0) return { ok: false, code: "no-polyline" };
  const polyline = {
    type: "LineString" as const,
    coordinates: [...coordinates],
  };
  const geometry = checkPathGeometry(
    polyline,
    stops.map((stop) => stop.location),
  );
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
  // Coverage alone cannot see a stale excursion through a removed stop: the
  // surviving stops still lie on the old path.
  if (
    !checkPathStopOrder(
      stops.map((stop) => stop.id.value),
      pathStopIds,
    ).ok
  ) {
    return { ok: false, code: "path-stop-order-mismatch" };
  }
  return {
    ok: true,
    payload: {
      label: directionLabel(stops),
      base_polyline: polyline,
      stops: stops.map(stopPayload),
    },
  };
}

/** The fields that differ between two Route metadata values (ADR-0020). */
export function metaPatch(from: RouteMeta, to: RouteMeta): MetadataPatch {
  const patch: MetadataPatch = {};
  if (to.name !== from.name) patch.name = to.name.trim() || from.name;
  if (to.shortName !== from.shortName) {
    patch.short_name = to.shortName.trim() || from.shortName;
  }
  if (to.color !== from.color) patch.color = to.color;
  if (to.isActive !== from.isActive) patch.is_active = to.isActive;
  if ((to.fareConfigId ?? null) !== (from.fareConfigId ?? null)) {
    patch.fare_config_id = to.fareConfigId ?? null;
  }
  return patch;
}

function hasEntityChanges<T>(changes: EntityChanges<T>): boolean {
  return (
    changes.creates.length > 0 ||
    changes.updates.length > 0 ||
    changes.deletes.length > 0
  );
}

export function buildSavePlan(
  base: DirectionDocument,
  working: DirectionDocument,
  pathStopIds: readonly string[] | null = null,
): SavePlan {
  const patch = diffDocuments(base, working);
  const stopsChanged =
    patch.stops.creates.length > 0 ||
    patch.stops.updates.length > 0 ||
    patch.stops.deletes.length > 0 ||
    patch.stops.reordered;
  const hasDirectionChanges = patch.direction !== null || stopsChanged;
  const direction = hasDirectionChanges
    ? buildDirectionWrite(working, pathStopIds)
    : null;
  const metaDraft = patch.meta ? metaPatch(patch.meta.from, patch.meta.to) : {};
  const meta = Object.keys(metaDraft).length > 0 ? metaDraft : null;
  const hasDetourChanges = hasEntityChanges(patch.detours);
  const hasRestrictionChanges = hasEntityChanges(patch.restrictions);
  const steps: SavePlanStep[] = [];
  if (hasDetourChanges) steps.push("detour");
  if (hasRestrictionChanges) steps.push("restriction");
  if (hasDirectionChanges) steps.push("direction");
  if (meta !== null) steps.push("meta");
  return {
    patch,
    steps,
    direction,
    meta,
    detours: patch.detours,
    restrictions: patch.restrictions,
    hasDetourChanges,
    hasRestrictionChanges,
    hasDirectionChanges,
    hasMetaChanges: meta !== null,
    isEmpty: steps.length === 0,
  };
}
