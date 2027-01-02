import { create } from "zustand";
import type {
  CoordinatePair,
  GeocodeHit,
  GeoLineString,
  StopType,
} from "@komyuter/shared";
import {
  bindSnapFetcher as bindRunnerFetcher,
  cancelPendingSnap as cancelRunnerSnap,
  chainConnections,
  chainStopIds,
  dispatchSession,
  documentFingerprint,
  localId,
  openSession,
  isDirectionDirty,
  isDirty,
  resolvePendingSnap as resolveRunnerSnap,
  serverId,
  sessionState,
  snapFetcherBound,
  useSessionStore,
  type DirectionDocument,
  type EntityId,
  type Polyline,
  type RouteMeta,
  type Selection as DocSelection,
  type SessionState,
  type SnapState as SessionSnapState,
  type StopConnection,
  type StopLink,
} from "@/features/routes/workspace/editing";
import type { Connection } from "@/lib/connections";
import type { DraftDraft } from "@/lib/draft";
import { clearSelection, type Selection } from "@/lib/selection";
import type { ConflictPreview } from "@/lib/conflictPreview";
import {
  DEFAULT_LAYERS,
  EMPTY_ROUTE_META,
  type DraftStop,
  type EditTool,
  type LayerVisibility,
  type MapViewport,
  type PoiCameraTarget,
  type PoiFocusRequest,
  type PoiSearchStatus,
  type PlottingState,
  type RouteMetaDraft,
  type SnapState,
  type SnapFetcher,
} from "./types";

/**
 * The plotting facade over the editing session (ADR-0039, T119).
 *
 * The session (`editing/sessionStore`) owns the direction document; this module
 * derives the old plotting-state view from it and translates every action into
 * session intents. UI-only state (tool, POI search, viewport, layers, saving)
 * lives in a small view store beside it. Nothing here writes a second copy of
 * the document.
 */

const EMPTY_META: RouteMeta = {
  name: "",
  shortName: "",
  color: EMPTY_ROUTE_META.color,
  isActive: EMPTY_ROUTE_META.isActive,
  fareConfigId: EMPTY_ROUTE_META.fareConfigId,
};

const IDLE_SNAP: SnapState = {
  status: "idle",
  polyline: null,
  distanceMeters: null,
  snapped: false,
  warning: null,
};

interface PlottingViewState {
  routeId: string | null;
  routeVisit: number;
  directionId: string | null;
  tool: EditTool;
  poi: CoordinatePair | null;
  poiLabel: string | null;
  poiSelection: GeocodeHit | null;
  poiHit: GeocodeHit | null;
  searchActive: boolean;
  poiQuery: string;
  poiStatus: PoiSearchStatus;
  poiLoading: boolean;
  poiFocus: PoiFocusRequest | null;
  poiCandidates: GeocodeHit[];
  poiHoverId: string | null;
  mapViewport: MapViewport | null;
  layers: LayerVisibility;
  editAllowed: boolean;
  focusedRouteId: string | null;
  fitCounter: number;
  seedSource: "cache" | "detail" | null;
  conflictPreview: ConflictPreview | null;
  saving: boolean;
  metaSeen: boolean;
  overrides: Partial<PlottingState>;
}

const INITIAL_VIEW: PlottingViewState = {
  routeId: null,
  routeVisit: 0,
  directionId: null,
  tool: "select",
  poi: null,
  poiLabel: null,
  poiSelection: null,
  poiHit: null,
  searchActive: false,
  poiQuery: "",
  poiStatus: null,
  poiLoading: false,
  poiFocus: null,
  poiCandidates: [],
  poiHoverId: null,
  mapViewport: null,
  layers: DEFAULT_LAYERS,
  editAllowed: true,
  focusedRouteId: null,
  fitCounter: 0,
  seedSource: null,
  conflictPreview: null,
  saving: false,
  metaSeen: false,
  overrides: {},
};

const usePlottingViewStore = create<PlottingViewState>(() => ({
  ...INITIAL_VIEW,
}));

function view(): PlottingViewState {
  return usePlottingViewStore.getState();
}

function setView(patch: Partial<PlottingViewState>): void {
  usePlottingViewStore.setState(patch);
}

// ---------------------------------------------------------------------------
// Mapping between the document model and the plotting view shapes.

function idValue(id: EntityId): string {
  return id.value;
}

/** Resolves a plain stop id to the document's entity id (server or local). */
function resolveStopId(
  working: DirectionDocument | null,
  raw: string,
): EntityId {
  if (working) {
    const found = working.stops.find((stop) => stop.id.value === raw);
    if (found) return found.id;
  }
  return localId(raw);
}

function toDraftStop(stop: StopLink): DraftStop {
  return {
    id: stop.id.value,
    name: stop.name,
    type: stop.type,
    location: stop.location,
    is_guaranteed_service: stop.isGuaranteedService,
    landmark_hint: stop.landmarkHint,
    notes: stop.notes,
  };
}

function toStopLink(
  working: DirectionDocument | null,
  draft: DraftStop,
): StopLink {
  const existing = working?.stops.find((stop) => stop.id.value === draft.id);
  return {
    id: existing?.id ?? serverId(draft.id),
    name: draft.name,
    type: draft.type,
    location: draft.location,
    isGuaranteedService: draft.is_guaranteed_service ?? false,
    arMarkerEnabled: existing?.arMarkerEnabled ?? false,
    landmarkHint: draft.landmark_hint ?? null,
    notes: draft.notes ?? null,
    isActive: existing?.isActive ?? true,
  };
}

function newStopLink(
  id: EntityId,
  name: string,
  type: StopType,
  location: CoordinatePair,
): StopLink {
  return {
    id,
    name,
    type,
    location,
    isGuaranteedService: false,
    arMarkerEnabled: false,
    landmarkHint: null,
    notes: null,
    isActive: true,
  };
}

let cachedPolylineSource: Polyline | null = null;
let cachedPolylineValue: GeoLineString | null = null;

function polylineToGeo(polyline: Polyline | null): GeoLineString | null {
  if (!polyline || polyline.coordinates.length === 0) return null;
  if (polyline === cachedPolylineSource) return cachedPolylineValue;
  cachedPolylineSource = polyline;
  cachedPolylineValue = {
    type: "LineString",
    coordinates: [...polyline.coordinates],
  };
  return cachedPolylineValue;
}

function geoToPolyline(polyline: GeoLineString | null): Polyline | null {
  if (!polyline) return null;
  return { coordinates: [...polyline.coordinates] };
}

function toOldConnections(
  connections: readonly StopConnection[],
): Connection[] {
  return connections.map((edge) => ({
    id: edge.id,
    from: edge.from.value,
    to: edge.to.value,
  }));
}

function metaToDraft(meta: RouteMeta): RouteMetaDraft {
  return {
    name: meta.name,
    shortName: meta.shortName,
    color: meta.color,
    isActive: meta.isActive,
    fareConfigId: meta.fareConfigId,
  };
}

function snapToOld(snap: SessionSnapState): SnapState {
  return {
    status: snap.status === "failed" ? "idle" : snap.status,
    polyline: polylineToGeo(snap.polyline),
    distanceMeters: snap.distanceMeters,
    snapped: snap.snapped,
    warning: snap.warning,
  };
}

function selectionToOld(selection: DocSelection): Selection {
  if (selection.kind === "stop") {
    return { type: "stop", stopId: selection.id.value };
  }
  return clearSelection;
}

function selectionToDoc(
  working: DirectionDocument | null,
  selection: Selection,
): DocSelection {
  if (selection.type === "stop") {
    return { kind: "stop", id: resolveStopId(working, selection.stopId) };
  }
  return { kind: "none" };
}

function baselineOf(
  session: NonNullable<ReturnType<typeof openSession>>,
): NonNullable<PlottingState["savedBaseline"]> | null {
  const base = session.base.document;
  const empty =
    base.stops.length === 0 &&
    base.polyline.coordinates.length === 0 &&
    base.detours.length === 0 &&
    base.restrictions.length === 0 &&
    base.version < 1 &&
    base.meta.name === "" &&
    base.meta.shortName === "" &&
    !base.meta.isActive &&
    base.meta.fareConfigId === null;
  if (empty) return null;
  const pathStopIds =
    base.polyline.coordinates.length === 0
      ? null
      : chainStopIds(base.connections, base.stops).map(idValue);
  return {
    stops: base.stops.map(toDraftStop),
    polyline: polylineToGeo(base.polyline),
    pathStopIds,
    version: base.version >= 1 ? base.version : null,
  };
}

/** Synthesizes the old HistoryStack view from the session history. */
function synthesizeHistory(
  session: NonNullable<ReturnType<typeof openSession>>,
): PlottingState["history"] {
  const { history, historyIndex } = session;
  const toEntry = (index: number) => {
    const entry = history[index];
    const previous = history[index - 1]?.document ?? null;
    const doc = entry.document;
    const label = entry.label;
    const path = polylineToGeo(doc.polyline);
    const previousPath = previous ? polylineToGeo(previous.polyline) : null;
    const stops = entry.pathStopIds ? entry.pathStopIds.map(idValue) : null;
    const previousStops = history[index - 1]?.pathStopIds
      ? (history[index - 1].pathStopIds as readonly EntityId[]).map(idValue)
      : null;
    if (label === "Place stop" || label === "Add stop") {
      const before = new Set(previous?.stops.map((s) => s.id.value) ?? []);
      const addedIndex = doc.stops.findIndex(
        (stop) => !before.has(stop.id.value),
      );
      const added =
        addedIndex >= 0
          ? doc.stops[addedIndex]
          : (doc.stops[doc.stops.length - 1] ?? null);
      return {
        kind: "stop_placed" as const,
        stop: added ? toDraftStop(added) : baselineStop(""),
        index: addedIndex >= 0 ? addedIndex : doc.stops.length - 1,
        path,
        previousPath,
        stops: stops ?? undefined,
        previousStops: previousStops ?? undefined,
      };
    }
    if (label === "Remove stop") {
      const after = new Set(doc.stops.map((s) => s.id.value));
      const removedIndex =
        previous?.stops.findIndex((stop) => !after.has(stop.id.value)) ?? -1;
      const removed = removedIndex >= 0 ? previous!.stops[removedIndex] : null;
      return {
        kind: "stop_deleted" as const,
        stop: removed ? toDraftStop(removed) : baselineStop(""),
        index: removedIndex >= 0 ? removedIndex : 0,
        edges: [],
        path,
        previousPath,
        stops: stops ?? undefined,
        previousStops: previousStops ?? undefined,
      };
    }
    if (label === "Move stop" || label === "Stop details") {
      const changedId =
        entry.selection.kind === "stop"
          ? entry.selection.id
          : (doc.stops.find((stop) => {
              const before = previous?.stops.find(
                (candidate) => candidate.id.value === stop.id.value,
              );
              return (
                !before ||
                before.location[0] !== stop.location[0] ||
                before.location[1] !== stop.location[1]
              );
            })?.id ?? null);
      if (changedId && label === "Move stop") {
        const before = previous?.stops.find(
          (candidate) => candidate.id.value === changedId.value,
        );
        const after = doc.stops.find(
          (candidate) => candidate.id.value === changedId.value,
        );
        return {
          kind: "stop_dragged" as const,
          stopId: changedId.value,
          from: before?.location ?? after?.location ?? [0, 0],
          to: after?.location ?? before?.location ?? [0, 0],
          path,
          previousPath,
          stops: stops ?? undefined,
          previousStops: previousStops ?? undefined,
        };
      }
      return {
        kind: "stop_props_changed" as const,
        stopId: changedId?.value ?? "",
        before: {},
        after: {},
        path,
        previousPath,
        stops: stops ?? undefined,
        previousStops: previousStops ?? undefined,
      };
    }
    if (label === "Snap applied") {
      return {
        kind: "snap_applied" as const,
        previous: previousPath,
        applied: path ?? { type: "LineString", coordinates: [] },
        stops: stops ?? [],
        previousStops: previousStops ?? null,
      };
    }
    return {
      kind: "stop_props_changed" as const,
      stopId: "",
      before: {},
      after: {},
      path,
      previousPath,
      stops: stops ?? undefined,
      previousStops: previousStops ?? undefined,
    };
  };
  const past = history.slice(0, historyIndex).map((_, index) => toEntry(index));
  const future = history
    .slice(historyIndex + 1)
    .map((_, offset) => toEntry(historyIndex + 1 + offset));
  return { past, future };
}

function baselineStop(id: string): DraftStop {
  return {
    id,
    name: "",
    type: "waiting_area",
    location: [0, 0],
  };
}

// ---------------------------------------------------------------------------
// Document builders.

function emptyDocument(routeId: string, id: string): DirectionDocument {
  return {
    id,
    version: 0,
    routeId,
    label: "",
    meta: EMPTY_META,
    polyline: { coordinates: [] },
    stops: [],
    connections: [],
    detours: [],
    restrictions: [],
  };
}

function workingSession() {
  return openSession(sessionState());
}

/** The shell a seeding action builds on, preserving the document's identity. */
function seedShell(): DirectionDocument {
  const session = workingSession();
  const current = view();
  if (session && session.working.routeId === (current.routeId ?? "")) {
    return session.working;
  }
  return emptyDocument(current.routeId ?? "", current.directionId ?? "new");
}

function seedDocument(patch: {
  id?: string;
  stops?: readonly StopLink[];
  connections?: readonly StopConnection[];
  polyline?: Polyline;
  meta?: RouteMeta;
  version?: number;
}): DirectionDocument {
  const shell = seedShell();
  const stops = patch.stops ?? shell.stops;
  const polyline = patch.polyline ?? shell.polyline;
  const connections =
    patch.connections ?? chainConnectionsSafe(stops, polyline);
  return {
    ...shell,
    id: patch.id ?? view().directionId ?? shell.id,
    version: patch.version ?? shell.version,
    stops,
    connections,
    polyline,
    meta: patch.meta ?? shell.meta,
  };
}

function chainConnectionsSafe(
  stops: readonly StopLink[],
  polyline: Polyline,
): StopConnection[] {
  return chainConnections(stops, polyline);
}

/** Seeds the session from a server direction document (detail load). */
export function seedServerDocument(document: DirectionDocument): void {
  const state = sessionState();
  const session = openSession(state);
  setView({ directionId: document.id, metaSeen: true, seedSource: "detail" });
  if (session) {
    if (session.documentId === document.id) {
      if (
        !isDirty(session) &&
        !session.transaction &&
        (documentFingerprint(session.base.document) !==
          documentFingerprint(document) ||
          session.base.document.version !== document.version)
      ) {
        dispatchSession({ type: "OpenDocument", document, at: Date.now() });
      }
      return;
    }
    if (isDirty(session) && session.working.routeId === document.routeId) {
      if (baseMatchesServer(session.base.document, document)) {
        dispatchSession({
          type: "AdoptServerDocument",
          document,
          at: Date.now(),
        });
      }
      // A dirty draft whose ancestor is not this server document keeps its
      // local edits and its unknown version (L-21): reopening would silently
      // discard work the operator made before the detail arrived.
      return;
    }
  }
  dispatchSession({ type: "OpenDocument", document, at: Date.now() });
}

function baseMatchesServer(
  base: DirectionDocument,
  server: DirectionDocument,
): boolean {
  if (base.stops.length !== server.stops.length) return false;
  const stopsMatch = base.stops.every((stop, index) => {
    const other = server.stops[index];
    return (
      stop.id.value === other.id.value &&
      stop.name === other.name &&
      stop.type === other.type &&
      stop.location[0] === other.location[0] &&
      stop.location[1] === other.location[1] &&
      stop.isGuaranteedService === other.isGuaranteedService &&
      stop.landmarkHint === other.landmarkHint &&
      stop.notes === other.notes
    );
  });
  if (!stopsMatch) return false;
  if (base.polyline.coordinates.length !== server.polyline.coordinates.length) {
    return false;
  }
  return base.polyline.coordinates.every((coord, index) => {
    const other = server.polyline.coordinates[index];
    return coord[0] === other[0] && coord[1] === other[1];
  });
}

// ---------------------------------------------------------------------------
// Actions.

function now(): number {
  return Date.now();
}

function poiDismissalFor(searchActive: boolean): Partial<PlottingViewState> {
  return searchActive
    ? { poiSelection: null }
    : {
        poi: null,
        poiLabel: null,
        poiSelection: null,
        poiHit: null,
        poiCandidates: [],
        poiHoverId: null,
      };
}

function guardEdit(): boolean {
  return !view().saving && view().editAllowed;
}

function requestSnapPreview(): void {
  if (view().saving) return;
  const session = workingSession();
  if (!session) return;
  if (session.working.stops.length < 2) return;
  if (!snapFetcherBound()) return;
  dispatchSession({ type: "RequestSnap", at: now() });
}

function addStop(
  location: CoordinatePair,
  name?: string,
  type: StopType = "waiting_area",
): void {
  if (!guardEdit()) return;
  const session = workingSession();
  if (!session) return;
  const stops = session.working.stops;
  const id = localId(crypto.randomUUID());
  const stop = newStopLink(
    id,
    name?.trim() || `Stop ${stops.length + 1}`,
    type,
    location,
  );
  dispatchSession({ type: "PlaceStop", stop, at: now() });
  setView(poiDismissalFor(view().searchActive));
  dispatchSession({
    type: "SetSelection",
    selection: { kind: "stop", id },
  });
  requestSnapPreview();
}

function insertStopBetween(
  anchorStopId: string,
  location: CoordinatePair,
  name?: string,
  type: StopType = "waiting_area",
): void {
  if (!guardEdit()) return;
  const session = workingSession();
  if (!session) return;
  const stops = session.working.stops;
  const anchor = stops.find((stop) => stop.id.value === anchorStopId);
  if (!anchor) return;
  const id = localId(crypto.randomUUID());
  const stop = newStopLink(
    id,
    name?.trim() || `Stop ${stops.length + 1}`,
    type,
    location,
  );
  dispatchSession({
    type: "InsertStopAfter",
    afterId: anchor.id,
    stop,
    at: now(),
  });
  setView(poiDismissalFor(view().searchActive));
  requestSnapPreview();
}

function removeStop(stopId: string): void {
  if (!guardEdit()) return;
  const session = workingSession();
  if (!session) return;
  const stop = session.working.stops.find((s) => s.id.value === stopId);
  if (!stop) return;
  dispatchSession({ type: "RemoveStop", id: stop.id, at: now() });
  requestSnapPreview();
}

function updateStop(
  stopId: string,
  patch: Partial<
    Pick<
      DraftStop,
      | "name"
      | "type"
      | "location"
      | "is_guaranteed_service"
      | "landmark_hint"
      | "notes"
    >
  >,
): void {
  if (!guardEdit()) return;
  const session = workingSession();
  if (!session) return;
  const stop = session.working.stops.find((s) => s.id.value === stopId);
  if (!stop) return;
  const { location, is_guaranteed_service, landmark_hint, ...rest } = patch;
  const stopPatch = {
    ...rest,
    ...(is_guaranteed_service !== undefined
      ? { isGuaranteedService: is_guaranteed_service }
      : {}),
    ...(landmark_hint !== undefined ? { landmarkHint: landmark_hint } : {}),
    ...(location !== undefined ? { location } : {}),
  };
  dispatchSession({
    type: "UpdateStop",
    id: stop.id,
    patch: stopPatch,
    at: now(),
  });
  if (location !== undefined) requestSnapPreview();
}

function moveStop(stopId: string, location: CoordinatePair): void {
  updateStop(stopId, { location });
}

function reorderStop(fromIndex: number, toIndex: number): void {
  if (!guardEdit()) return;
  const session = workingSession();
  if (!session) return;
  const stops = session.working.stops;
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return;
  if (fromIndex < 0 || fromIndex >= stops.length) return;
  if (toIndex < 0 || toIndex > stops.length) return;
  if (fromIndex === toIndex) return;
  dispatchSession({
    type: "ReorderStop",
    from: fromIndex,
    to: toIndex,
    at: now(),
  });
  requestSnapPreview();
}

function setStopLinks(
  stopId: string,
  patch: { from?: string | null; to?: string | null },
): void {
  if (!guardEdit()) return;
  const session = workingSession();
  if (!session) return;
  const working = session.working;
  const stop = working.stops.find((s) => s.id.value === stopId);
  if (!stop) return;
  dispatchSession({
    type: "SetStopLinks",
    id: stop.id,
    patch: {
      ...(patch.from !== undefined
        ? {
            from:
              patch.from === null ? null : resolveStopId(working, patch.from),
          }
        : {}),
      ...(patch.to !== undefined
        ? {
            to: patch.to === null ? null : resolveStopId(working, patch.to),
          }
        : {}),
    },
    at: now(),
  });
  requestSnapPreview();
}

function setStops(stops: DraftStop[], polyline?: GeoLineString | null): void {
  const session = workingSession();
  if (!session && view().routeId === null) return;
  const working = session?.working ?? null;
  const nextPolyline =
    polyline === undefined
      ? (working?.polyline ?? { coordinates: [] })
      : (geoToPolyline(polyline) ?? { coordinates: [] });
  const nextStops = stops.map((stop) => toStopLink(working, stop));
  const connections = chainConnections(nextStops, nextPolyline);
  const targetId = view().directionId;
  if (session && (targetId === null || session.documentId === targetId)) {
    // Replacing the stops is a Direction edit, not a reopen: the base
    // metadata half (and the working Route metadata) must survive it.
    dispatchSession({
      type: "ReplaceStops",
      stops: nextStops,
      connections,
      polyline: nextPolyline,
      pathStopIds:
        nextPolyline.coordinates.length === 0
          ? null
          : chainStopIds(connections, nextStops),
      at: now(),
    });
    return;
  }
  const document = seedDocument({
    stops: nextStops,
    polyline: nextPolyline,
    connections,
  });
  dispatchSession({ type: "OpenDocument", document, at: now() });
}

function setPolyline(polyline: GeoLineString | null): void {
  const session = workingSession();
  if (!session) return;
  dispatchSession({
    type: "SetPolyline",
    polyline: geoToPolyline(polyline) ?? { coordinates: [] },
    at: now(),
  });
}

function setSnap(partial: Partial<SnapState>): void {
  if (partial.status !== undefined) {
    dispatchSession({ type: "SetSnapState", status: partial.status });
  }
  if (partial.status === "idle") cancelRunnerSnap();
}

function setSelection(selection: Selection): void {
  setView(poiDismissalFor(view().searchActive));
  const session = workingSession();
  if (!session) return;
  dispatchSession({
    type: "SetSelection",
    selection: selectionToDoc(session.working, selection),
  });
}

function setRouteMeta(patch: Partial<RouteMetaDraft>): void {
  setView({ metaSeen: true });
  dispatchSession({
    type: "SetRouteMeta",
    patch: {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.shortName !== undefined ? { shortName: patch.shortName } : {}),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
      ...(patch.fareConfigId !== undefined
        ? { fareConfigId: patch.fareConfigId }
        : {}),
    },
    at: now(),
  });
}

function captureSavedBaseline(version?: number | null): void {
  const session = workingSession();
  if (!session) return;
  dispatchSession({
    type: "CaptureBaseline",
    version: version ?? null,
    at: now(),
  });
}

function adoptBaselineVersion(version: number): void {
  dispatchSession({ type: "AdoptBaseVersion", version });
}

function clearHistory(): void {
  dispatchSession({ type: "ClearHistory" });
}

function seedFromOverview(payload: {
  polyline: GeoLineString | null;
  stops: DraftStop[];
}): void {
  const current = view();
  if (current.routeId === null) return;
  const session = workingSession();
  if (session && session.working.stops.length > 0) return;
  const polyline = geoToPolyline(payload.polyline) ?? { coordinates: [] };
  const stops = payload.stops.map((stop) => toStopLink(null, stop));
  const document: DirectionDocument = {
    ...emptyDocument(current.routeId, "new"),
    stops,
    polyline,
    connections: chainConnections(stops, polyline),
  };
  setView({ seedSource: "cache" });
  dispatchSession({ type: "OpenDocument", document, at: now() });
  requestFit();
}

function restoreDraft(payload: DraftDraft, preserveBase = false): void {
  const current = view();
  const routeId = payload.routeId ?? current.routeId ?? "";
  const documentId = payload.directionId ?? "new";
  const session = workingSession();
  const preserve =
    session &&
    session.working.routeId === routeId &&
    (session.working.id === documentId || session.working.id === "new");
  const meta: RouteMeta = payload.routeMeta
    ? {
        name: payload.routeMeta.name,
        shortName: payload.routeMeta.shortName,
        color: payload.routeMeta.color,
        isActive: payload.routeMeta.isActive,
        fareConfigId: payload.routeMeta.fareConfigId ?? null,
      }
    : EMPTY_META;
  const stops = payload.stops.map((stop) =>
    toStopLink(session?.working ?? null, stop),
  );
  const polyline = geoToPolyline(payload.polyline) ?? { coordinates: [] };
  const connections: StopConnection[] = payload.connections.map((edge) => ({
    id: edge.id,
    from: resolveStopId(session?.working ?? null, edge.from),
    to: resolveStopId(session?.working ?? null, edge.to),
  }));
  const document: DirectionDocument = {
    id: documentId,
    version: payload.base?.version ?? 0,
    routeId,
    label: preserve ? session.working.label : "",
    meta,
    polyline,
    stops,
    connections,
    detours: preserve ? session.working.detours : [],
    restrictions: preserve ? session.working.restrictions : [],
  };
  const baseDocument: DirectionDocument | null = payload.base
    ? {
        id: documentId,
        version: payload.base.version,
        routeId,
        label: "",
        meta: payload.base.routeMeta
          ? {
              name: payload.base.routeMeta.name,
              shortName: payload.base.routeMeta.shortName,
              color: payload.base.routeMeta.color,
              isActive: payload.base.routeMeta.isActive,
              fareConfigId: payload.base.routeMeta.fareConfigId ?? null,
            }
          : EMPTY_META,
        polyline: geoToPolyline(payload.base.polyline) ?? { coordinates: [] },
        stops: payload.base.stops.map((stop) => toStopLink(null, stop)),
        connections: chainConnections(
          payload.base.stops.map((stop) => toStopLink(null, stop)),
          geoToPolyline(payload.base.polyline) ?? { coordinates: [] },
        ),
        detours: preserve ? session.working.detours : [],
        restrictions: preserve ? session.working.restrictions : [],
      }
    : null;
  const pathStopIds = payload.pathStopIds
    ? payload.pathStopIds.map((id) => resolveStopId(document, id))
    : null;
  setView({
    directionId: payload.directionId,
    metaSeen: payload.routeMeta !== null,
    seedSource: null,
  });
  if (!session || session.documentId !== documentId) {
    dispatchSession({ type: "OpenDocument", document, at: now() });
  }
  dispatchSession({
    type: "RestoreLegacyDraft",
    document,
    base: baseDocument,
    pathStopIds,
    preserveBase,
    at: now(),
  });
}

function openRoute(routeId: string | null): void {
  cancelRunnerSnap();
  batch(() => {
    const current = view();
    setView({
      routeId,
      routeVisit: current.routeVisit + 1,
      directionId: null,
      tool: "select",
      poi: null,
      poiLabel: null,
      poiCandidates: [],
      poiHoverId: null,
      poiSelection: null,
      poiHit: null,
      searchActive: false,
      poiQuery: "",
      poiStatus: null,
      poiLoading: false,
      focusedRouteId: null,
      seedSource: null,
      conflictPreview: null,
      poiFocus: null,
      metaSeen: false,
    });
    dispatchSession({ type: "CloseDocument" });
    if (routeId !== null) {
      dispatchSession({
        type: "OpenDocument",
        document: emptyDocument(routeId, "new"),
        at: now(),
      });
      requestFit();
    }
  });
}

function reset(): void {
  openRoute(null);
  setView({
    saving: false,
    layers: DEFAULT_LAYERS,
    fitCounter: 0,
    mapViewport: null,
    editAllowed: true,
    overrides: {},
  });
}

function requestFit(): void {
  setView({ fitCounter: view().fitCounter + 1 });
}

function addPoiAsStop(type: StopType): void {
  if (!guardEdit()) return;
  const { selection, stops } = composeCurrent();
  const { poiSelection } = view();
  if (!poiSelection) return;
  const anchorStopId =
    selection.type === "stop" &&
    stops.some((stop) => stop.id === selection.stopId)
      ? selection.stopId
      : null;
  if (anchorStopId !== null) {
    insertStopBetween(
      anchorStopId,
      poiSelection.location,
      poiSelection.name,
      type,
    );
  } else {
    addStop(poiSelection.location, poiSelection.name, type);
  }
  setView({
    poiCandidates: [],
    poiHoverId: null,
    poiSelection: null,
    poiHit: null,
    poiQuery: "",
    poiStatus: null,
    poiLoading: false,
    searchActive: false,
  });
  setView({ poi: null, poiLabel: null });
  requestPoiFocus({ kind: "point", location: poiSelection.location });
}

function requestPoiFocus(target: PoiCameraTarget): void {
  const nonce = (view().poiFocus?.nonce ?? 0) + 1;
  setView({
    poiFocus:
      target.kind === "point"
        ? { kind: "point", location: target.location, nonce }
        : { kind: "bounds", locations: target.locations, nonce },
  });
}

function composeCurrent(): {
  selection: Selection;
  stops: DraftStop[];
} {
  const session = workingSession();
  return {
    selection: session ? selectionToOld(session.selection) : clearSelection,
    stops: session ? session.working.stops.map(toDraftStop) : [],
  };
}

const actions: Pick<
  PlottingState,
  | "setConflictPreview"
  | "setRouteId"
  | "setDirectionId"
  | "setTool"
  | "setPoi"
  | "setPoiSelection"
  | "dismissPoiSelection"
  | "setSearchActive"
  | "setPoiSearch"
  | "setPoiLoading"
  | "clearSearchSession"
  | "settleSearchOnPlace"
  | "addPoiAsStop"
  | "requestPoiFocus"
  | "clearPoiFocus"
  | "setPoiCandidates"
  | "setPoiHoverId"
  | "setMapViewport"
  | "setRouteMeta"
  | "insertStopBetween"
  | "setStopLinks"
  | "setDraftDirty"
  | "setSaving"
  | "setEditAllowed"
  | "setFocusedRouteId"
  | "openRoute"
  | "requestFit"
  | "addStop"
  | "removeStop"
  | "updateStop"
  | "moveStop"
  | "reorderStop"
  | "setStops"
  | "setPolyline"
  | "setSnap"
  | "setSelection"
  | "setLayers"
  | "requestSnapPreview"
  | "resolvePendingSnap"
  | "undo"
  | "redo"
  | "clearHistory"
  | "captureSavedBaseline"
  | "adoptBaselineVersion"
  | "seedFromOverview"
  | "restoreDraft"
  | "reset"
> = {
  setConflictPreview: (conflictPreview) => setView({ conflictPreview }),
  setRouteId: (routeId) => setView({ routeId }),
  setDirectionId: (directionId) => setView({ directionId }),
  setTool: (tool) => {
    if (view().saving) return;
    setView({ tool });
  },
  setPoi: (poi, label) => {
    if (poi === null) {
      setView({
        poi: null,
        poiLabel: null,
        poiCandidates: [],
        poiHoverId: null,
        poiSelection: null,
        poiHit: null,
      });
      return;
    }
    setView({ poi, poiLabel: label?.trim() || null });
  },
  setPoiSelection: (hit) => {
    if (hit === null) {
      setView({ poiSelection: null });
      return;
    }
    setView({ poiSelection: hit, poiHit: hit });
  },
  dismissPoiSelection: () =>
    setView({
      poiSelection: null,
      poiHit: null,
      poi: null,
      poiLabel: null,
    }),
  setSearchActive: (searchActive) => setView({ searchActive }),
  setPoiSearch: (poiQuery, poiStatus) => setView({ poiQuery, poiStatus }),
  setPoiLoading: (poiLoading) => setView({ poiLoading }),
  clearSearchSession: () =>
    setView({
      poiCandidates: [],
      poiHoverId: null,
      poiSelection: null,
      poiHit: null,
      poiQuery: "",
      poiStatus: null,
      poiLoading: false,
      searchActive: false,
    }),
  settleSearchOnPlace: () =>
    setView({
      poiCandidates: [],
      poiHoverId: null,
      poiQuery: "",
      poiStatus: null,
      poiLoading: false,
      searchActive: false,
    }),
  addPoiAsStop,
  requestPoiFocus,
  clearPoiFocus: () => setView({ poiFocus: null }),
  setPoiCandidates: (poiCandidates) => setView({ poiCandidates }),
  setPoiHoverId: (poiHoverId) => setView({ poiHoverId }),
  setMapViewport: (mapViewport) => setView({ mapViewport }),
  setRouteMeta,
  insertStopBetween,
  setStopLinks,
  setDraftDirty: (dirty) => {
    if (!dirty) {
      const session = workingSession();
      if (session && isDirty(session)) captureSavedBaseline();
    }
  },
  setSaving: (saving) => setView({ saving }),
  setEditAllowed: (editAllowed) => setView({ editAllowed }),
  setFocusedRouteId: (focusedRouteId) => setView({ focusedRouteId }),
  openRoute,
  requestFit,
  addStop,
  removeStop,
  updateStop,
  moveStop,
  reorderStop,
  setStops,
  setPolyline,
  setSnap,
  setSelection,
  setLayers: (layers) => setView({ layers: { ...view().layers, ...layers } }),
  requestSnapPreview,
  resolvePendingSnap: async () => {
    await resolveRunnerSnap();
    const session = workingSession();
    return session ? snapToOld(session.snap) : IDLE_SNAP;
  },
  undo: () => {
    if (view().saving) return;
    dispatchSession({ type: "Undo" });
  },
  redo: () => {
    if (view().saving) return;
    dispatchSession({ type: "Redo" });
  },
  clearHistory,
  captureSavedBaseline,
  adoptBaselineVersion,
  seedFromOverview,
  restoreDraft,
  reset,
};

// ---------------------------------------------------------------------------
// Composition and sync.

function compose(): PlottingState {
  const state: SessionState = sessionState();
  const session = openSession(state);
  const current = view();
  const working = session?.working ?? null;
  const stops = working ? working.stops.map(toDraftStop) : [];
  const connections = working ? toOldConnections(working.connections) : [];
  const polyline = working ? polylineToGeo(working.polyline) : null;
  const routeMeta =
    working && current.metaSeen ? metaToDraft(working.meta) : null;
  const snap = session ? snapToOld(session.snap) : IDLE_SNAP;
  const selection = session
    ? selectionToOld(session.selection)
    : clearSelection;
  const pathStopIds = session?.pathStopIds
    ? session.pathStopIds.map(idValue)
    : null;
  const savedBaseline = session ? baselineOf(session) : null;
  const history = session
    ? synthesizeHistory(session)
    : { past: [], future: [] };
  const draftDirty = session ? isDirectionDirty(session) : false;
  const base: PlottingState = {
    routeId: current.routeId,
    routeVisit: current.routeVisit,
    directionId: current.directionId,
    tool: current.tool,
    poi: current.poi,
    poiLabel: current.poiLabel,
    poiSelection: current.poiSelection,
    poiHit: current.poiHit,
    searchActive: current.searchActive,
    poiQuery: current.poiQuery,
    poiStatus: current.poiStatus,
    poiLoading: current.poiLoading,
    poiFocus: current.poiFocus,
    poiCandidates: current.poiCandidates,
    poiHoverId: current.poiHoverId,
    mapViewport: current.mapViewport,
    routeMeta,
    connections,
    draftDirty,
    saving: current.saving,
    editAllowed: current.editAllowed,
    focusedRouteId: current.focusedRouteId,
    fitCounter: current.fitCounter,
    stops,
    polyline,
    snap,
    selection,
    layers: current.layers,
    history,
    savedBaseline,
    pathStopIds,
    seedSource: current.seedSource,
    conflictPreview: current.conflictPreview,
    ...actions,
  };
  return { ...base, ...current.overrides };
}

export const usePlottingStore = create<PlottingState>(() => compose());

const rawSetState = usePlottingStore.setState.bind(usePlottingStore);
const rawGetState = usePlottingStore.getState.bind(usePlottingStore);

const VIEW_KEYS = new Set<string>(Object.keys(INITIAL_VIEW));

let lastSessionState: SessionState = sessionState();
let lastView = usePlottingViewStore.getState();

let batchDepth = 0;

function sync(): void {
  if (batchDepth > 0) return;
  const nextSession = sessionState();
  const nextView = usePlottingViewStore.getState();
  if (nextSession === lastSessionState && nextView === lastView) return;
  lastSessionState = nextSession;
  lastView = nextView;
  rawSetState(compose(), true);
}

/**
 * Publishes several underlying updates (view + session) as ONE store change,
 * so subscribers never observe a half-transitioned state. `openRoute` relies
 * on this: the draft writer must see a route switch as a single slot change,
 * not as a dirty Route B followed by a clean one (N2).
 */
function batch<T>(fn: () => T): T {
  batchDepth += 1;
  try {
    return fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0) sync();
  }
}

useSessionStore.subscribe(() => sync());
usePlottingViewStore.subscribe(() => sync());

usePlottingStore.getState = (): PlottingState => {
  if (batchDepth > 0) return compose();
  sync();
  return rawGetState();
};

usePlottingStore.setState = ((
  partial:
    Partial<PlottingState> | ((state: PlottingState) => Partial<PlottingState>),
  replace?: boolean,
) => {
  const resolved =
    typeof partial === "function"
      ? partial(usePlottingStore.getState())
      : partial;
  if (replace) {
    rawSetState(resolved as PlottingState, true);
    return;
  }
  const viewPatch: Record<string, unknown> = {};
  const overridePatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(resolved)) {
    if (VIEW_KEYS.has(key) && key !== "overrides") {
      viewPatch[key] = value;
    } else if (key !== "overrides") {
      overridePatch[key] = value;
    }
  }
  if (Object.keys(overridePatch).length > 0) {
    usePlottingViewStore.setState((state) => ({
      overrides: {
        ...state.overrides,
        ...overridePatch,
      } as Partial<PlottingState>,
    }));
  }
  if (Object.keys(viewPatch).length > 0) {
    usePlottingViewStore.setState(viewPatch as Partial<PlottingViewState>);
  }
  sync();
}) as typeof usePlottingStore.setState;

/** Adopts the working metadata as the metadata baseline (load / metadata save). */
export function syncBaseMeta(): void {
  dispatchSession({ type: "SyncBaseMeta" });
}

/** The snap network seam (delegates to the session snap runner). */
export function bindSnapFetcher(fetcher: SnapFetcher | null): void {
  bindRunnerFetcher(fetcher);
}

/** Cancels a scheduled snap request without touching state. */
export function cancelPendingSnap(): void {
  cancelRunnerSnap();
}

export { seedServerDocument as seedDocumentFromServer };
