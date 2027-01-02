import { pathFromConnections } from "@/lib/connections";
import type { DraftBase } from "@/lib/draft";
import type { DraftStop, RouteMetaDraft } from "@/lib/plottingStore";
import {
  directionLabel,
  serverId,
  type DirectionDocument,
  type RouteMeta,
  type StopLink,
} from "@/features/routes/workspace/editing";
import type { SaveCycleStoreState } from "./index";

/**
 * The document pair the save plan diffs. Temporary adapter (T119): while
 * plotting still edits the plotting store, the direction/stops/meta halves of
 * the working document are read from that store and the detour/restriction
 * halves from the editing session. Once plotting writes the session the
 * provider supplies the session's own `{ base, working }` and this module is
 * deleted with the store.
 */
export interface SavePlanDocuments {
  readonly base: DirectionDocument;
  readonly working: DirectionDocument;
  readonly pathStopIds: readonly string[] | null;
}

const EMPTY_META: RouteMeta = {
  name: "",
  shortName: "",
  color: "",
  isActive: true,
  fareConfigId: null,
};

const EMPTY_POLYLINE = { type: "LineString" as const, coordinates: [] };

function toMeta(meta: RouteMetaDraft | null): RouteMeta | null {
  if (!meta) return null;
  return {
    name: meta.name,
    shortName: meta.shortName,
    color: meta.color,
    isActive: meta.isActive,
    fareConfigId: meta.fareConfigId ?? null,
  };
}

function toStopLink(stop: DraftStop): StopLink {
  return {
    id: serverId(stop.id),
    name: stop.name,
    type: stop.type,
    location: stop.location,
    isGuaranteedService: stop.is_guaranteed_service ?? false,
    arMarkerEnabled: false,
    landmarkHint: stop.landmark_hint ?? null,
    notes: stop.notes ?? null,
    isActive: true,
  };
}

/** The stops the save writes: the connected chain when there is one. */
function chainStops(live: SaveCycleStoreState): DraftStop[] {
  const chain = pathFromConnections(live.connections, live.stops);
  if (chain.stopIds.length < 2) return [...live.stops];
  return chain.stopIds
    .map((id) => live.stops.find((stop) => stop.id === id))
    .filter((stop): stop is DraftStop => stop !== undefined);
}

export function documentsFromStore(
  live: SaveCycleStoreState,
  base: DraftBase | null,
  session: {
    readonly base: Pick<DirectionDocument, "detours" | "restrictions">;
    readonly working: Pick<DirectionDocument, "detours" | "restrictions">;
  } | null,
  /** The SaveCycle's metadata baseline (`baseMeta`), which is its own slot. */
  metaBaseline: RouteMetaDraft | null = null,
): SavePlanDocuments {
  const workingStops = chainStops(live).map(toStopLink);
  const baseStops = (base?.stops ?? live.stops).map(toStopLink);
  const baseMeta =
    toMeta(metaBaseline) ??
    toMeta(base?.routeMeta ?? null) ??
    toMeta(live.routeMeta) ??
    EMPTY_META;
  const workingMeta = toMeta(live.routeMeta) ?? baseMeta;
  const workingPolyline = live.polyline ?? base?.polyline ?? EMPTY_POLYLINE;
  const basePolyline = base?.polyline ?? EMPTY_POLYLINE;
  const working: DirectionDocument = {
    id: live.directionId ?? "new",
    version: base?.version ?? 0,
    routeId: live.routeId ?? "",
    label: directionLabel(workingStops),
    meta: workingMeta,
    polyline: { coordinates: workingPolyline.coordinates },
    stops: workingStops,
    detours: session?.working.detours ?? [],
    restrictions: session?.working.restrictions ?? [],
  };
  const baseDocument: DirectionDocument = {
    ...working,
    label: directionLabel(baseStops),
    meta: baseMeta,
    polyline: { coordinates: basePolyline.coordinates },
    stops: baseStops,
    detours: session?.base.detours ?? [],
    restrictions: session?.base.restrictions ?? [],
  };
  return { base: baseDocument, working, pathStopIds: live.pathStopIds };
}
