import { create } from "zustand";
import type {
  Attribution,
  CoordinatePair,
  GeocodeHit,
  GeoLineString,
  SnappedPath,
  StopType,
} from "@komyuter/shared";
import type { Selection } from "./selection";
import type { ConflictPreview } from "./conflictPreview";
import { clearSelection } from "./selection";
import {
  connectionsFromStops,
  edgeId,
  pathFromConnections,
  setStopLink,
  type Connection,
} from "./connections";
import {
  LOOP_CLOSE_TOLERANCE_METERS,
  coordsDistanceMeters,
} from "@komyuter/shared";
import { inferDetourFlanks, polylineClosesOn } from "./coords";
import type { DraftDraft } from "./draft";
import {
  capHistory,
  coalesceDragEntry,
  coalescePropsEntry,
  emptyHistory,
  pushHistory,
  redoChanges,
  undoChanges,
  type HistoryEntry,
  type HistoryStack,
  type StopPropsPatch,
} from "./plottingHistory";

/** Edit-mode pointer tool: Select (click/drag existing stops) or Add (click
 *  the map to insert new stops). */
export type EditTool = "select" | "add";

/**
 * The four workspace states (canonical terms â€” constitution Principle IV).
 * `deriveUiState` is the pure selector that maps store/query inputs onto
 * them; components never hold a uiState of their own.
 */
export type WorkspaceUiState = "empty" | "overview" | "focus" | "edit";

/** Structural inputs the derivation reads (no store/query coupling). */
export interface UiStateInput {
  /** True once the route list query has resolved. */
  loaded: boolean;
  /** Number of loaded routes (not the array â€” keeps the selector pure). */
  routeCount: number;
  /** Opened route (edit state); null outside editing. */
  routeId: string | null;
  /** Route focused from the map (focus state); null otherwise. */
  focusedRouteId: string | null;
}

/**
 * The five rules of the workspace state machine:
 * 1. loaded && no routes â†’ empty
 * 2. a route is opened â†’ edit (wins over focus)
 * 3. a route is focused from the map â†’ focus
 * 4. otherwise â†’ overview
 * 5. not loaded â†’ overview (the empty state is never flashed)
 */
export function deriveUiState(s: UiStateInput): WorkspaceUiState {
  if (s.loaded && s.routeCount === 0) return "empty";
  if (s.routeId !== null) return "edit";
  if (s.focusedRouteId !== null) return "focus";
  return "overview";
}

/** Editable route-level metadata draft (persisted via PUT /routes/:routeId). */
export interface RouteMetaDraft {
  name: string;
  shortName: string;
  color: string;
  isActive: boolean;
  fareConfigId: string | null;
}

/** An in-progress stop in the plotting draft (not yet persisted). */
export interface DraftStop {
  id: string;
  name: string;
  type: StopType;
  location: CoordinatePair;
  is_guaranteed_service?: boolean;
  landmark_hint?: string | null;
  notes?: string | null;
  /** Attribution as the server reported it when this stop was loaded (ADR-0025).
   *  Read-only provenance: absent for a stop added in this session, which has
   *  no recorded writer yet. */
  created_by?: Attribution;
  updated_by?: Attribution;
}

export type SnapStatus = "idle" | "pending" | "applied";

export interface SnapState {
  status: SnapStatus;
  polyline: GeoLineString | null;
  distanceMeters: number | null;
  snapped: boolean;
  warning: string | null;
}

/** Basemap style choices (Default / Minimalist / 3D). */
export type BaseMapStyle = "default" | "minimalist" | "3d";

export interface LayerVisibility {
  /** Whether the basemap is visible at all. */
  base: boolean;
  /** Which basemap style is active. */
  baseStyle: BaseMapStyle;
  /** Basemap opacity, 0 (fully transparent) to 1 (opaque). */
  baseOpacity: number;
  /** Per-stop-type marker visibility â€” every type is on by default and can be
   *  hidden individually (FR-016 product revision: per-type granular control,
   *  no surprise sub-filtering). */
  markers: Record<StopType, boolean>;
  /** Stop-name labels beneath markers (on by default). */
  markerLabels: boolean;
  /** Route path lines (committed draft + transient connecting line). */
  routes: boolean;
  /** Saved alternative-route (detour) line visibility (map layers â†’ markers). */
  detours: boolean;
  /** Detour STOP marker visibility (draft + saved); on by default. */
  detourStops: boolean;
  /** Detour STOP NAME label visibility; on by default. */
  detourStopLabels: boolean;
  /** Split/merge node indicator visibility (draft + saved); on by default. */
  detourNodes: boolean;
}

const DEFAULT_LAYERS: LayerVisibility = {
  base: true,
  baseStyle: "default",
  baseOpacity: 1,
  markers: {
    terminal: true,
    major_stop: true,
    waiting_area: true,
  },
  markerLabels: true,
  routes: true,
  detours: true,
  detourStops: true,
  detourStopLabels: true,
  detourNodes: true,
};

const EMPTY_ROUTE_META: RouteMetaDraft = {
  name: "",
  shortName: "",
  color: "#1B6DB2",
  isActive: false,
  fareConfigId: null,
};

/** Reorders a stop from one index to another, keeping every other stop in
 *  place. `to` is the target row's index (the moved stop lands at that
 *  position, pushing the rest around it). */
export function reorderStops<T>(
  stops: readonly T[],
  from: number,
  to: number,
): T[] {
  if (from === to) return [...stops];
  const next = [...stops];
  const [moved] = next.splice(from, 1);
  next.splice(to > from ? to - 1 : to, 0, moved);
  return next;
}

/** Ordered-id equality with a distinct "unknown" (`null`) state. */
function sameStopIds(
  a: readonly string[] | null,
  b: readonly string[] | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * True when the draft (ordered stops + committed path) is value-identical to
 * the last-saved baseline. Used to hide the Save button the moment undo/redo
 * (or any edit) brings the draft fully back to the saved state (save-visibility
 * integration with the undo/redo stack). With no baseline (`null`) the draft
 * can never be confirmed clean â€” the caller must keep showing Save.
 */
export function draftMatchesBaseline(
  stops: readonly DraftStop[],
  polyline: GeoLineString | null,
  pathStopIds: readonly string[] | null,
  baseline: {
    stops: readonly DraftStop[];
    polyline: GeoLineString | null;
    pathStopIds: readonly string[] | null;
  } | null,
): boolean {
  if (!baseline) return false;
  // The association between the committed path and the chain it was derived
  // for. A chain rewire nulls the live association and asks for a re-snap; when
  // that snap never lands the OLD road path is kept on purpose, so comparing
  // values alone would read clean while the chain no longer matches the path.
  if (!sameStopIds(pathStopIds, baseline.pathStopIds)) return false;
  if (stops.length !== baseline.stops.length) return false;
  const stopsMatch = stops.every((stop, i) => {
    const base = baseline.stops[i];
    return (
      stop.id === base.id &&
      stop.name === base.name &&
      stop.type === base.type &&
      stop.location[0] === base.location[0] &&
      stop.location[1] === base.location[1] &&
      (stop.is_guaranteed_service ?? false) ===
        (base.is_guaranteed_service ?? false) &&
      (stop.landmark_hint ?? null) === (base.landmark_hint ?? null) &&
      (stop.notes ?? null) === (base.notes ?? null)
    );
  });
  if (!stopsMatch) return false;
  const basePolyline = baseline.polyline;
  if (polyline === null || basePolyline === null) {
    return polyline === basePolyline;
  }
  if (polyline.coordinates.length !== basePolyline.coordinates.length) {
    return false;
  }
  return polyline.coordinates.every((coord, i) => {
    const base = basePolyline.coordinates[i];
    return coord[0] === base[0] && coord[1] === base[1];
  });
}

/**
 * Stops visible under the current layer configuration (FR-016): the Markers
 * group gives per-stop-type control â€” each type is on by default and can be
 * hidden independently, with no sub-filtering surprises.
 */
export function visibleStopsForLayers(
  stops: readonly DraftStop[],
  layers: LayerVisibility,
): DraftStop[] {
  return stops.filter((stop) => layers.markers[stop.type] !== false);
}

/** Debounce window between the last stop placement and the snap request. */
export const SNAP_DEBOUNCE_MS = 300;

export type SnapFetcher = (
  coordinates: CoordinatePair[],
) => Promise<SnappedPath>;

// Module-scope orchestration state (deliberately outside the store: timers and
// the fetcher must survive store resets and are not part of persisted state).
let snapFetcher: SnapFetcher | null = null;
let snapTimer: ReturnType<typeof setTimeout> | null = null;
let snapGeneration = 0;
/** The history entry of the most recent stop edit that triggered a snap
 *  request. When its auto-commit lands, the snapped path MERGES into this
 *  entry (undo reverts the edit AND the path in one step) instead of pushing
 *  a separate snap_applied entry. Cleared by edits that don't own a snap. */
let lastEditEntry: HistoryEntry | null = null;

/** Binds the snap network call (wired once by the plotting surface). */
export function bindSnapFetcher(fetcher: SnapFetcher | null): void {
  snapFetcher = fetcher;
}

/** Cancels a scheduled (debounced) snap request without touching state. */
export function cancelPendingSnap(): void {
  if (snapTimer) {
    clearTimeout(snapTimer);
    snapTimer = null;
  }
}

/** What the map should frame after a search: one place, or every candidate. */
export type PoiCameraTarget =
  | { kind: "point"; location: CoordinatePair }
  | { kind: "bounds"; locations: CoordinatePair[] };

/** Visible map rectangle in `[lng, lat]` terms. */
export interface ViewportBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Why the current search returned no rows, if it returned none. */
export type PoiSearchStatus =
  | "no_token"
  | "upstream_error"
  | "request_failed"
  | "out_of_area"
  | "no_results"
  | null;

/** The camera as the store sees it: centre, zoom and what is on screen. */
export interface MapViewport {
  longitude: number;
  latitude: number;
  zoom: number;
  bounds: ViewportBounds;
  /** CSS size of the full-bleed canvas, so pixel insets can be turned into
   *  geographic bounds for the visible-region search scope. */
  width: number;
  height: number;
}

/** A camera request plus its identity â€” consumed once by the map. */
export type PoiFocusRequest =
  | { kind: "point"; location: CoordinatePair; nonce: number }
  | { kind: "bounds"; locations: CoordinatePair[]; nonce: number };

/**
 * What a stop-side change â€” a map click, a stop selection, a stop placement â€” may
 * clear on the search surface.
 *
 * During a search session the picked marker, its label and the candidate pins all
 * survive: such a click only closes the popup card, because the searched place is
 * still the answer. With no session running they are cleared, as they always were.
 */
function poiDismissalFor(searchActive: boolean) {
  return searchActive
    ? { poiSelection: null }
    : {
        poi: null,
        poiLabel: null,
        poiSelection: null,
        poiHit: null,
        poiCandidates: [] as GeocodeHit[],
        poiHoverId: null as string | null,
      };
}

export interface PlottingState {
  /** Route being plotted (null = no route open). */
  routeId: string | null;
  /**
   * How many times a Route has been opened. The Route id cannot tell A → B → A
   * from staying on A, so an in-flight save captures this counter and refuses
   * to write once it has moved. It lives here rather than in a component ref so
   * it advances inside `openRoute` itself: an effect would only notice after
   * the render that batched both changes together.
   */
  routeVisit: number;
  /** Existing base direction being edited (null = a new direction will be POSTed). */
  directionId: string | null;
  /** Edit-mode pointer tool (Select vs Add). */
  tool: EditTool;
  /** Temporary POI search marker; cleared on any other map interaction. */
  poi: CoordinatePair | null;
  /** The name shown on the picked marker (falls back to "Place"). */
  poiLabel: string | null;
  /** Candidate whose popup is open (a searched place, not yet a stop). */
  poiSelection: GeocodeHit | null;
  /**
   * The place the search resolved to, kept while its popup is closed.
   *
   * `poiSelection` is "the card is open"; this is "this is the place". Keeping
   * them apart is what lets the marker stay on the map after a click outside and
   * still be clicked again to reopen its card.
   */
  poiHit: GeocodeHit | null;
  /**
   * True while the search pill holds focus or a query.
   *
   * Transient UI mode, deliberately NOT a fifth `WorkspaceUiState`: the shell
   * reads it to hide properties and show the results plate, while
   * `deriveUiState` keeps its documented four states untouched.
   */
  searchActive: boolean;
  /** The query the current candidates answer (shown in the results plate). */
  poiQuery: string;
  /** Why that search has no rows, when it has none. */
  poiStatus: PoiSearchStatus;
  /** True while a query is in flight â€” the plate's loading state. */
  poiLoading: boolean;
  /**
   * One-shot camera request from the search pill: frame one place, or frame the
   * whole candidate set. The pill renders in the chrome slot *outside* `<Map>`,
   * where `useMap()` resolves to nothing, so it cannot move the camera itself;
   * it asks, and a controller inside the map consumes this and clears it.
   */
  poiFocus: PoiFocusRequest | null;
  /** Candidate hits behind the dropdown, mirrored as dots on the map. */
  poiCandidates: GeocodeHit[];
  /** Candidate the pointer (or keyboard) is on, if any. */
  poiHoverId: string | null;
  /**
   * Where the camera currently is, published by `RouteMap` on move-end.
   *
   * The pill renders in the chrome, outside `<Map>`, so it cannot read the map
   * itself â€” yet search has to follow the camera (proximity) and stay inside
   * what the plotter can see (scope). Null until the map has reported once.
   */
  mapViewport: MapViewport | null;
  /** Route metadata draft; null until a route's detail loads. */
  routeMeta: RouteMetaDraft | null;
  /** Consecutive-pair chain between stops (drives the from/to dropdowns). */
  connections: Connection[];
  /** True when the plotting draft has unsaved changes (drives the Save button). */
  draftDirty: boolean;
  /** True while a save is in flight â€” interactive actions are locked. */
  saving: boolean;
  /**
   * May this Account change the draft at all? Set from the workspace's
   * capability answer (L-6); the store refuses the actions that would
   * otherwise create work a read-only Account cannot save.
   */
  editAllowed: boolean;
  /** Route focused in overview mode (clicked on the map); null otherwise. */
  focusedRouteId: string | null;
  /** Incremented whenever the map should reframe to the whole route. */
  fitCounter: number;
  /** Ordered draft stops (placement order = stop_order). */
  stops: DraftStop[];
  /** Committed draft path (what gets saved); null until a path exists. */
  polyline: GeoLineString | null;
  snap: SnapState;
  selection: Selection;
  layers: LayerVisibility;
  /** Undo/redo stacks (FR-013) â€” see `lib/plottingHistory.ts`. */
  history: HistoryStack;
  /** Snapshot of the last-saved draft (stops + path). Null until a route is
   *  loaded or saved â€” with no baseline the draft can never be confirmed clean
   *  (the save button stays visible). */
  savedBaseline: {
    stops: DraftStop[];
    polyline: GeoLineString | null;
    /** The stop association the path was committed with. Part of the tuple so
     *  a rewire (which nulls the live association) can never read clean just
     *  because the old road geometry still equals the baseline value. */
    pathStopIds: string[] | null;
    /** RA-01: the Direction Version the baseline content was read at. It is
     *  part of the tuple, so a refetch cannot pair new content with an old
     *  version or the reverse. */
    version: number | null;
  } | null;
  /** Ordered stop ids the committed `polyline` was derived for (the snap
   *  request's waypoints). Save requires this to match the current stops â€”
   *  a partial undo or a stale snap can otherwise leave a path that routes
   *  through stops that no longer exist, which endpoint checks can't see. */
  pathStopIds: string[] | null;
  /** Where the draft's stops/path came from: the overview cache (instant,
   *  lean â€” no directionId yet) or the authoritative detail fetch. The seed
   *  effect upgrades a pristine cache seed once the detail lands; null =
   *  nothing loaded yet (or a fresh new route). */
  seedSource: "cache" | "detail" | null;
  /** The map preview of an open Save Conflict (ADR-0020 amendment). Visual
   *  only: never part of the Draft, the save payload or the merge. */
  conflictPreview: ConflictPreview | null;
  setConflictPreview: (preview: ConflictPreview | null) => void;

  setRouteId: (routeId: string | null) => void;
  setDirectionId: (directionId: string | null) => void;
  setTool: (tool: EditTool) => void;
  /** Places/clears the temporary POI search marker ([lng, lat]). */
  setPoi: (location: CoordinatePair | null, label?: string) => void;
  /** Opens (hit) or closes (null) the popup for a searched place. */
  setPoiSelection: (hit: GeocodeHit | null) => void;
  /** Closes the popup **and** its marker, without touching the results. */
  dismissPoiSelection: () => void;
  /** Enters/leaves the transient search mode. */
  setSearchActive: (active: boolean) => void;
  /** Publishes the query and the reason a search came back empty. */
  setPoiSearch: (query: string, status: PoiSearchStatus) => void;
  /** Marks the query as in flight (the plate's loading state). */
  setPoiLoading: (loading: boolean) => void;
  /** Ends the session and everything it published â€” the panel's Esc. */
  clearSearchSession: () => void;
  /**
   * Ends the browsing session but keeps the chosen place and its popup: a
   * confident hit is the answer, so the results plate has nothing to add.
   */
  settleSearchOnPlace: () => void;
  /**
   * Turns the selected POI into a stop: after the current selection when there
   * is one, otherwise appended. Ends the search session and frames the result.
   */
  addPoiAsStop: (type: StopType) => void;
  /** Asks the map (which owns the instance) to frame a place or a candidate set. */
  requestPoiFocus: (target: PoiCameraTarget) => void;
  /** Clears a consumed focus request so it never replays on re-render. */
  clearPoiFocus: () => void;
  /** Publishes the current candidate set; an empty array clears the map dots. */
  setPoiCandidates: (candidates: GeocodeHit[]) => void;
  /** Highlights one candidate on the map, mirroring list hover. */
  setPoiHoverId: (id: string | null) => void;
  /** Records where the camera is, so search can follow it. */
  setMapViewport: (viewport: MapViewport) => void;
  /** Merges a patch into the route metadata draft. */
  setRouteMeta: (patch: Partial<RouteMetaDraft>) => void;
  /** Inserts a stop directly after another stop (sequence auto-reorders). */
  insertStopBetween: (
    anchorStopId: string,
    location: CoordinatePair,
    name?: string,
    type?: StopType,
  ) => void;
  /** Forces the stop's chain neighbours via the property dropdowns. */
  setStopLinks: (
    stopId: string,
    patch: { from?: string | null; to?: string | null },
  ) => void;
  /** Marks the plotting draft as having unsaved changes. */
  setDraftDirty: (dirty: boolean) => void;
  /** Locks/unlocks interactions while a save is in flight. */
  setSaving: (saving: boolean) => void;
  /** Records whether this Account may change the draft (L-6). */
  setEditAllowed: (editAllowed: boolean) => void;
  /** Focuses/clears a route in overview mode. */
  setFocusedRouteId: (routeId: string | null) => void;
  /** Opens a route for viewing (default), clearing any draft edits. */
  openRoute: (routeId: string | null) => void;
  /** Asks the map to fit the whole route into view. */
  requestFit: () => void;
  addStop: (location: CoordinatePair, name?: string, type?: StopType) => void;
  removeStop: (stopId: string) => void;
  /** Merges a patch into a draft stop; a changed location re-requests the snap preview. */
  updateStop: (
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
  ) => void;
  moveStop: (stopId: string, location: CoordinatePair) => void;
  /** Reorders the stop list (drag & drop); re-requests the snap preview. */
  reorderStop: (fromIndex: number, toIndex: number) => void;
  setStops: (stops: DraftStop[], polyline?: GeoLineString | null) => void;
  setPolyline: (polyline: GeoLineString | null) => void;
  setSnap: (snap: Partial<SnapState>) => void;
  setSelection: (selection: Selection) => void;
  setLayers: (layers: Partial<LayerVisibility>) => void;
  /** Debounced road-following request for the placed stops; a road-snapped
   *  response is auto-committed to the draft (FR-008/FR-009). */
  requestSnapPreview: () => void;
  /** Settles a scheduled/in-flight snap before another placement or save (edge case). */
  resolvePendingSnap: () => Promise<SnapState>;
  /** Undo the most recent draft edit (stop placed/deleted/dragged, snap applied). */
  undo: () => void;
  /** Re-apply the most recently undone edit. */
  redo: () => void;
  /** Empties both stacks (called after a successful save). */
  clearHistory: () => void;
  /** Records the current draft as the saved baseline (after load/save).
   *  `version` is the Direction Version that content was read at; pass it
   *  whenever it is known so the baseline stays one coherent tuple (RA-01). */
  captureSavedBaseline: (version?: number | null) => void;
  /** L-21: gives a baseline captured without one its Direction Version. The
   *  content and the dirty flag stay as they are, so a draft edited before the
   *  detail arrived can still be saved against the ancestor it was built on. */
  adoptBaselineVersion: (version: number) => void;
  /** Seeds an empty draft from the cached overview payload (Phase 2: instant
   *  paint on edit â€” no network round-trip). Marks seedSource = "cache" so
   *  the detail fetch can upgrade it; only acts on a still-empty draft. */
  seedFromOverview: (payload: {
    polyline: GeoLineString | null;
    stops: DraftStop[];
  }) => void;
  /** Restores a client-side draft exactly (stops/path/chain/history). */
  restoreDraft: (payload: DraftDraft) => void;
  reset: () => void;
}

export const usePlottingStore = create<PlottingState>((set, get) => {
  // The in-flight snap promise (if any), so a save can await the commit.
  let inFlightSnap: Promise<void> | null = null;

  /** Runs one snap request for `generation`; auto-commits on success. */
  const runSnapRequest = (generation: number): Promise<void> => {
    const current = get();
    set({
      snap: {
        status: "pending",
        polyline: null,
        distanceMeters: null,
        snapped: false,
        warning: null,
      },
    });
    // The road path follows the CHAIN order (which for the default
    // consecutive chain equals placement order). Custom chains from the
    // connected-from/to dropdowns re-route the path; stops disconnected
    // (None) drop off the snapped path. Loop closure re-appends the start
    // when the chain is closed, the last stop sits near the first, or the
    // committed path already closes.
    const chain = pathFromConnections(current.connections, current.stops);
    // A corrupt/legacy draft (localStorage) can carry a connection endpoint
    // that no longer exists in `stops` â€” never throw on the lookup below;
    // drop unknown ids and fall back to placement order if the chain shrinks
    // below two stops.
    const chainIds =
      chain.stopIds.length >= 2
        ? chain.stopIds.filter((id) =>
            current.stops.some((stop) => stop.id === id),
          )
        : [];
    // The chain is unusable when it is too short OR the corrupt-draft filter
    // dropped it below two stops â€” fall back to placement order either way.
    const waypointIds =
      chainIds.length >= 2 ? chainIds : current.stops.map((stop) => stop.id);
    const coordinates = waypointIds
      .map((id) => current.stops.find((stop) => stop.id === id)?.location)
      .filter((loc): loc is [number, number] => loc !== undefined);
    const first = coordinates[0];
    const last = coordinates[coordinates.length - 1];
    // Loop closure re-appends the start ONLY when the chain itself is closed,
    // the committed path still loops AND is trusted (pathStopIds is nulled by
    // disconnects â€” a stale looping polyline must NOT re-close a loop the
    // admin just opened), or the admin just PLACED a stop near the first
    // (placement intent). A connection edit (None/rewire) never re-closes:
    // the chain is the source of truth after a disconnect.
    const trustedClosed =
      current.pathStopIds !== null &&
      first !== undefined &&
      polylineClosesOn(current.polyline, first);
    const closingIntent =
      lastEditEntry !== null &&
      lastEditEntry.kind === "stop_placed" &&
      last !== undefined &&
      first !== undefined &&
      coordsDistanceMeters(last, first) <= LOOP_CLOSE_TOLERANCE_METERS;
    if (
      coordinates.length >= 3 &&
      (chain.closed || trustedClosed || closingIntent)
    ) {
      coordinates.push(coordinates[0]);
    }
    const promise = snapFetcher!(coordinates)
      .then((result) => {
        if (generation !== snapGeneration) return; // superseded by a newer request
        if (result.snapped && result.polyline) {
          // Auto-commit: a road-snapped path becomes the draft immediately
          // (no Apply step). It MERGES into the history entry of the stop
          // edit that triggered the request, so ONE undo reverts the whole
          // edit (stop AND path) to the exact previous state. A commit that
          // matches the current path is a no-op (no entry, no re-set).
          const { polyline, history, pathStopIds } = get();
          const snapStopIds = waypointIds;
          const samePath =
            polyline !== null &&
            pathStopIds !== null &&
            pathStopIds.length === snapStopIds.length &&
            pathStopIds.every((id, i) => id === snapStopIds[i]) &&
            polyline.coordinates.length ===
              result.polyline.coordinates.length &&
            polyline.coordinates.every((coord, i) => {
              const base = result.polyline!.coordinates[i];
              return coord[0] === base[0] && coord[1] === base[1];
            });
          const lastEntry = history.past[history.past.length - 1];
          const mergeable =
            !samePath &&
            lastEditEntry !== null &&
            lastEntry === lastEditEntry &&
            (lastEntry.kind === "stop_placed" ||
              lastEntry.kind === "stop_deleted" ||
              lastEntry.kind === "stop_dragged" ||
              lastEntry.kind === "stop_props_changed") &&
            lastEntry.path === undefined;
          // M-9: a snap can restore the baseline (drag away and back); only a
          // real content change is dirty.
          const nextPolyline = samePath ? polyline : result.polyline;
          set({
            polyline: nextPolyline,
            pathStopIds: snapStopIds,
            draftDirty: !draftMatchesBaseline(
              get().stops,
              nextPolyline,
              snapStopIds,
              get().savedBaseline,
            ),
            history: samePath
              ? history
              : mergeable
                ? {
                    past: [
                      ...history.past.slice(0, -1),
                      {
                        ...lastEntry,
                        path: result.polyline,
                        // Edits that already capture their pre-edit path or
                        // association (connection dropdowns) keep them;
                        // others take the commit-time values (which equal
                        // the pre-edit ones for stop edits). `undefined`
                        // falls back; an explicit `null` is preserved.
                        previousPath:
                          lastEntry.previousPath !== undefined
                            ? lastEntry.previousPath
                            : polyline,
                        stops: snapStopIds,
                        previousStops: lastEntry.previousStops ?? pathStopIds,
                      },
                    ],
                    future: [],
                  }
                : pushHistory(history, {
                    kind: "snap_applied",
                    previous: polyline,
                    applied: result.polyline,
                    stops: snapStopIds,
                    previousStops: pathStopIds,
                  }),
            snap: {
              status: "applied",
              polyline: result.polyline,
              distanceMeters: result.distanceMeters,
              snapped: true,
              warning: null,
            },
          });
          if (mergeable) lastEditEntry = null; // the entry consumed the merge
          return;
        }
        // Straight-line fallback (no token / upstream error): warn but
        // NEVER commit it as route data (FR-009).
        set({
          snap: {
            status: "idle",
            polyline: null,
            distanceMeters: null,
            snapped: false,
            warning: result.warning,
          },
        });
      })
      .catch(() => {
        if (generation !== snapGeneration) return;
        set({
          snap: {
            status: "idle",
            polyline: null,
            distanceMeters: null,
            snapped: false,
            warning: "upstream_error",
          },
        });
      });

    inFlightSnap = promise;
    void promise.then(
      () => {
        if (inFlightSnap === promise) inFlightSnap = null;
      },
      () => {
        if (inFlightSnap === promise) inFlightSnap = null;
      },
    );
    return promise;
  };

  return {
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
    routeMeta: null,
    connections: [],
    draftDirty: false,
    saving: false,
    // Until the workspace says otherwise the editing surface is whole; the map
    // sets this from the Account's capability answer as soon as it mounts.
    editAllowed: true,
    focusedRouteId: null,
    fitCounter: 0,
    stops: [],
    polyline: null,
    snap: {
      status: "idle",
      polyline: null,
      distanceMeters: null,
      snapped: false,
      warning: null,
    },
    selection: clearSelection,
    layers: DEFAULT_LAYERS,
    history: emptyHistory(),
    savedBaseline: null,
    pathStopIds: null,
    seedSource: null,
    conflictPreview: null,

    setRouteId: (routeId) => set({ routeId }),
    setDirectionId: (directionId) => set({ directionId }),
    setConflictPreview: (conflictPreview) => set({ conflictPreview }),
    setTool: (tool) => {
      if (get().saving) return;
      set({ tool });
    },
    setPoi: (poi, label) =>
      // Clearing the marker also drops the candidate dots: the search that
      // produced them is over.
      set(
        poi === null
          ? {
              poi: null,
              poiLabel: null,
              poiCandidates: [],
              poiHoverId: null,
              poiSelection: null,
              poiHit: null,
            }
          : // The label is what the marker shows instead of a generic "Place".
            { poi, poiLabel: (label ?? "").trim() || null },
      ),
    setPoiCandidates: (poiCandidates) => set({ poiCandidates }),
    setPoiHoverId: (poiHoverId) => set({ poiHoverId }),
    // Remember the place even when only the card closes: the marker stays
    // clickable, and clicking it reopens this exact hit.
    setPoiSelection: (poiSelection) =>
      set(
        poiSelection
          ? { poiSelection, poiHit: poiSelection }
          : { poiSelection },
      ),
    dismissPoiSelection: () =>
      // The card and its marker are one thing: closing the popup has to take the
      // marker with it, or an orphan pin stays on the map. The candidate pins and
      // the results list are untouched â€” the session is still open.
      set({ poiSelection: null, poiHit: null, poi: null, poiLabel: null }),
    setSearchActive: (searchActive) => set({ searchActive }),
    setPoiSearch: (poiQuery, poiStatus) => set({ poiQuery, poiStatus }),
    setPoiLoading: (poiLoading) => set({ poiLoading }),
    clearSearchSession: () =>
      set({
        poiCandidates: [],
        poiHoverId: null,
        poiSelection: null,
        poiHit: null,
        poiQuery: "",
        poiStatus: null,
        poiLoading: false,
        searchActive: false,
      }),
    // P3: a confident hit is the answer, not a browsing session. Ending the
    // session here (rather than clearing it) keeps the place, its marker and its
    // popup, so Properties comes back and the chrome cannot disagree with what
    // the map is showing.
    settleSearchOnPlace: () =>
      set({
        poiCandidates: [],
        poiHoverId: null,
        poiQuery: "",
        poiStatus: null,
        poiLoading: false,
        searchActive: false,
      }),
    addPoiAsStop: (type) => {
      // L-6: the popup hides the control for a read-only Account, but the store
      // is where the work would actually happen. A refused press must leave no
      // phantom stop and must not close the search the Account is browsing.
      if (!get().editAllowed || get().saving) return;
      const { poiSelection, selection, stops } = get();
      if (!poiSelection) return;
      const anchorStopId =
        selection.type === "stop" &&
        stops.some((stop) => stop.id === selection.stopId)
          ? selection.stopId
          : null;
      const existing = new Set(stops.map((stop) => stop.id));
      // Insertion keeps the chain order the plotter already built; appending is
      // the honest fallback when nothing is selected.
      if (anchorStopId !== null) {
        get().insertStopBetween(
          anchorStopId,
          poiSelection.location,
          poiSelection.name,
          type,
        );
      } else {
        get().addStop(poiSelection.location, poiSelection.name, type);
      }
      const placed = poiSelection.location;
      const placedStop = get().stops.find((stop) => !existing.has(stop.id));
      if (placedStop) {
        // `addStop` appends without selecting, so the selection is set here:
        // whichever path ran, the plotter lands on the stop just created.
        get().setSelection({ type: "stop", stopId: placedStop.id });
      }
      // The search is over the moment the place becomes route furniture: the
      // plotter is now editing the new stop, not browsing places.
      get().clearSearchSession();
      get().setPoi(null);
      get().requestPoiFocus({ kind: "point", location: placed });
    },
    setMapViewport: (mapViewport) => set({ mapViewport }),
    requestPoiFocus: (target) =>
      set((state) => {
        // `nonce` makes two picks of the same place two distinct requests, so
        // the map moves again instead of ignoring an unchanged object.
        const nonce = (state.poiFocus?.nonce ?? 0) + 1;
        return {
          poiFocus:
            target.kind === "point"
              ? { kind: "point", location: target.location, nonce }
              : { kind: "bounds", locations: target.locations, nonce },
        };
      }),
    clearPoiFocus: () => set({ poiFocus: null }),
    setRouteMeta: (patch) =>
      // Initialize-or-merge: the first patch after opening a route creates the
      // draft from the loaded route; later patches update it in place.
      set((state) => ({
        routeMeta: { ...(state.routeMeta ?? EMPTY_ROUTE_META), ...patch },
      })),
    setDraftDirty: (draftDirty) => set({ draftDirty }),
    setSaving: (saving) => set({ saving }),
    setEditAllowed: (editAllowed) => set({ editAllowed }),
    setFocusedRouteId: (focusedRouteId) => set({ focusedRouteId }),

    openRoute: (routeId) => {
      // No request from the previous route may land on this one.
      cancelPendingSnap();
      snapGeneration += 1;
      lastEditEntry = null;
      set((state) => ({
        routeId,
        routeVisit: state.routeVisit + 1,
        directionId: null,
        stops: [],
        polyline: null,
        snap: {
          status: "idle",
          polyline: null,
          distanceMeters: null,
          snapped: false,
          warning: null,
        },
        selection: clearSelection,
        tool: "select",
        poi: null,
        poiLabel: null,
        poiCandidates: [],
        poiHoverId: null,
        poiSelection: null,
        poiHit: null,
        // A search session belongs to the route being edited: switching routes
        // must never leave another route's query, status or rows on screen.
        searchActive: false,
        poiQuery: "",
        poiStatus: null,
        poiLoading: false,
        routeMeta: null,
        connections: [],
        draftDirty: false,
        // A save already in flight keeps the next Route locked: `saveAll`
        // refuses a second batch through `saveInFlightRef`, so reporting
        // `saving: false` here would leave Save looking available but inert
        // until the old batch settles.
        saving: get().saving,
        focusedRouteId: null,
        seedSource: null,
        history: emptyHistory(),
        savedBaseline: null,
        pathStopIds: null,
        conflictPreview: null,
        poiFocus: null,
      }));
      if (routeId !== null) {
        get().requestFit();
      }
    },

    // Stop property dropdowns: force the predecessor ('connected from') and/or
    // successor ('connected to') via the chain-aware setStopLink â€” edges are
    // replaced, never toggled, and the draft polyline re-derives immediately.
    setStopLinks: (stopId, patch) => {
      if (get().saving || !get().editAllowed) return;
      const { connections, stops, polyline, pathStopIds } = get();
      // A stale id must not mint chain edges to a stop that is not in the
      // draft (SM-005).
      if (!stops.some((stop) => stop.id === stopId)) return;
      // Capture the pre-edit chain and path/association â€” the undo entry
      // restores them exactly (including a truthful pathStopIds so a restored
      // road path never false-blocks the save guard).
      const connectionsBefore = connections.map((c) => ({ ...c }));
      const previousPath = polyline;
      const previousStops = pathStopIds;
      let next = connections;
      const applySide = (side: "from" | "to", otherId: string | null) => {
        const path = pathFromConnections(next, stops);
        const index = path.stopIds.indexOf(stopId);
        const last = path.stopIds.length - 1;
        // Closed loops (FR-004) wrap around: the first stop's predecessor is the
        // last stop and vice versa, so the dropdowns stay in sync with the loop.
        const closed = path.closed && path.stopIds.length >= 3;
        const currentFrom =
          closed && index === 0
            ? path.stopIds[last]
            : index > 0
              ? path.stopIds[index - 1]
              : // 2-cycle fallback: the chain walk needs >=3 stops to report a
                // closure, so a 2-stop loop looks "open" here. Edge lookup
                // still finds the reverse edge so "Connected from = None"
                // clears it instead of being a silent no-op. Side-matched:
                // only the INCOMING edge counts as the "from" neighbor.
                (next.find((e) => e.to === stopId)?.from ?? null);
        const currentTo =
          closed && index === last
            ? path.stopIds[0]
            : index >= 0 && index < last
              ? path.stopIds[index + 1]
              : // 2-cycle fallback (side-matched: only the OUTGOING edge
                // counts as the "to" neighbor â€” the incoming edge belongs to
                // the stop's "from" side).
                (next.find((e) => e.from === stopId)?.to ?? null);
        next = setStopLink(next, stopId, side, otherId, currentFrom, currentTo);
      };
      if (patch.from !== undefined) applySide("from", patch.from);
      if (patch.to !== undefined) applySide("to", patch.to);
      // A re-selection of the current value is a no-op â€” skip the history entry,
      // the association nulling, and the re-snap.
      const changed =
        next.length !== connections.length ||
        next.some((edge, i) => edge.id !== connections[i]?.id);
      if (!changed) return;
      const connectionsAfter = next.map((c) => ({ ...c }));
      // Structural edit: update the chain, but NEVER replace the committed
      // road-snapped path with the straight derived line. The association is
      // nulled (the old path no longer matches the new chain) and a re-snap is
      // requested so the road path re-derives for the new chain; if the snap
      // fails, the previous road geometry is preserved instead of degrading to
      // straight lines (loop/None bug). The undo entry keeps the pre-edit road
      // path, so one undo restores it exactly.
      set((state) => ({
        connections: next,
        pathStopIds: null,
        draftDirty: true,
        history: pushHistory(state.history, {
          kind: "stop_props_changed",
          stopId,
          before: {},
          after: {},
          connectionsBefore,
          connectionsAfter,
          previousPath,
          previousStops,
        }),
      }));
      // This edit owns the next snap result (merges into this entry).
      lastEditEntry = get().history.past[get().history.past.length - 1] ?? null;
      // Always re-derive the road path for the new chain â€” including after a
      // disconnection (None), where the old code cancelled the snap and left
      // the straight line behind.
      get().requestSnapPreview();
    },

    // Insert a stop directly after an existing one (e.g. between two stops of
    // the route). The stop sequence auto-reorders, the chain is re-linked, and
    // the new stop becomes the selection so it can be dragged into place.
    insertStopBetween: (
      anchorStopId,
      location,
      name,
      type = "waiting_area",
    ) => {
      if (get().saving || !get().editAllowed) return;
      const { stops } = get();
      const index = stops.findIndex((s) => s.id === anchorStopId);
      if (index === -1) return;
      const stopId = crypto.randomUUID();
      const stop: DraftStop = {
        id: stopId,
        name:
          (name?.trim() || `Stop ${stops.length + 1}`) ??
          `Stop ${stops.length + 1}`,
        // Defaults to the map-click type, so existing callers are unchanged; a
        // search result passes the type chosen in its popup.
        type,
        location,
      };
      const nextStops = [
        ...stops.slice(0, index + 1),
        stop,
        ...stops.slice(index + 1),
      ];
      // Single-mode plotting: the chain is always the consecutive stop pairs.
      const nextConnections = connectionsFromStops(nextStops, get().polyline);
      const derived = pathFromConnections(nextConnections, nextStops);
      set((state) => ({
        stops: nextStops,
        connections: nextConnections,
        polyline: get().polyline ?? derived.polyline,
        selection: { type: "stop", stopId },
        ...poiDismissalFor(get().searchActive),
        draftDirty: true,
        // An inserted stop is a placement â€” undoable (FR-013).
        history: pushHistory(state.history, {
          kind: "stop_placed",
          stop,
          index: index + 1,
          // Capture the chain exactly like addStop/removeStop: this action
          // rebuilds consecutive pairs, so without the capture undo would
          // relink consecutive and a custom chain would be lost for good.
          connectionsBefore: state.connections,
          connectionsAfter: nextConnections,
        }),
      }));
      cancelPendingSnap();
      // This edit owns the next snap result (merges into its entry).
      lastEditEntry = get().history.past[get().history.past.length - 1] ?? null;
      get().requestSnapPreview();
    },

    requestFit: () => set((state) => ({ fitCounter: state.fitCounter + 1 })),

    addStop: (location, name, type = "waiting_area") => {
      if (get().saving || !get().editAllowed) return;
      set((state) => {
        const stop: DraftStop = {
          id: crypto.randomUUID(),
          // Auto-default name "Stop N" in placement order (FR-028), editable later.
          name:
            name && name.trim().length > 0
              ? name.trim()
              : `Stop ${state.stops.length + 1}`,
          type,
          location,
        };
        // MID-ROUTE INSERTION (product decision): a placement between two
        // existing stops slots the new stop into the chain BETWEEN them
        // (before â†’ new â†’ after), replacing the former direct pair â€” the same
        // loop-aware flanking the detour tool uses. Two cases deliberately
        // keep the append path: the LOOP-CLOSE heuristic (a stop placed near
        // the chain's FIRST stop means "close the route back to start") and
        // placements beyond the route's ends (no flanking pair).
        const chain = pathFromConnections(state.connections, state.stops);
        const closesLoop =
          chain.stopIds.length >= 2 &&
          coordsDistanceMeters(
            location,
            state.stops.find((s) => s.id === chain.stopIds[0])?.location ??
              state.stops[0]?.location ??
              location,
          ) <= LOOP_CLOSE_TOLERANCE_METERS;
        let insertIndex = state.stops.length;
        if (!closesLoop && state.polyline && state.stops.length >= 2) {
          const flanks = inferDetourFlanks(
            state.polyline,
            state.stops.map((s) => ({
              stop_id: s.id,
              name: s.name,
              location: s.location,
            })),
            location,
          );
          if (flanks.ok) {
            const beforeIdx = state.stops.findIndex(
              (s) => s.id === flanks.before.stop_id,
            );
            const afterIdx = state.stops.findIndex(
              (s) => s.id === flanks.after.stop_id,
            );
            if (beforeIdx !== -1 && afterIdx !== -1) {
              // Loop wrap (last â†’ first neighbours): the pair straddles the
              // closure â€” inserting after the chain's LAST member lands the
              // new stop between them on the loop.
              insertIndex =
                afterIdx < beforeIdx ? state.stops.length : beforeIdx + 1;
            }
          }
        }
        const midRoute = insertIndex < state.stops.length;
        const nextStops = [
          ...state.stops.slice(0, insertIndex),
          stop,
          ...state.stops.slice(insertIndex),
        ];
        // Preserve the existing chain when appending at the end: append the
        // new stop after the chain's LAST stop (breaking + re-closing the
        // loop edge for closed routes) instead of rebuilding consecutive
        // pairs â€” a rebuild would silently wipe a custom connected-from/to
        // chain (the "values revert on the next edit" bug).
        // The chain's last stop â€” or, before the first edge exists (first two
        // placements), the placement-order last stop so the first link is made.
        const lastId =
          chain.stopIds.length >= 2
            ? chain.stopIds[chain.stopIds.length - 1]
            : state.stops[state.stops.length - 1]?.id;
        const firstId = chain.stopIds[0];
        let connections = state.connections;
        if (midRoute) {
          // Explicit mid-route insertion: rebuild consecutive pairs (single-
          // mode plotting â€” the chain IS the consecutive stop pairs).
          connections = connectionsFromStops(nextStops, state.polyline);
        } else if (lastId) {
          const closing = connections.find(
            (c) => c.from === lastId && c.to === firstId,
          );
          if (closing) {
            connections = connections.filter((c) => c.id !== closing.id);
          }
          connections = [
            ...connections,
            { id: edgeId(lastId, stop.id), from: lastId, to: stop.id },
          ];
          if (closing && firstId) {
            connections = [
              ...connections,
              { id: edgeId(stop.id, firstId), from: stop.id, to: firstId },
            ];
          }
        }
        return {
          stops: nextStops,
          connections,
          ...poiDismissalFor(get().searchActive),
          draftDirty: true,
          // Undoable edit (FR-013): stop_placed (undo restores the exact
          // pre-append chain).
          history: pushHistory(state.history, {
            kind: "stop_placed",
            stop,
            index: insertIndex,
            connectionsBefore: state.connections,
            connectionsAfter: connections,
          }),
        };
      });
      // This edit owns the next snap result â€” it merges into this entry.
      lastEditEntry = get().history.past[get().history.past.length - 1] ?? null;
      if (get().stops.length >= 2) {
        get().requestSnapPreview();
      }
    },
    removeStop: (stopId) => {
      if (get().saving || !get().editAllowed) return;
      const removedStop = get().stops.find((stop) => stop.id === stopId);
      // Removing a stop that is not in the draft changes nothing: it must
      // not dirty the draft or kill a pending snap (SM-005).
      if (!removedStop) return;
      set((state) => {
        const nextStops = state.stops.filter((stop) => stop.id !== stopId);
        const removed = removedStop;
        // Preserve the existing chain: drop the removed stop's edges and
        // reconnect its predecessorâ†’successor (skip it) instead of rebuilding
        // consecutive pairs â€” a rebuild would wipe a custom connected-from/to
        // chain. End removals leave an open chain (the re-snap re-derives);
        // middle removals keep the closure edge intact.
        const chain = pathFromConnections(state.connections, state.stops);
        const index = chain.stopIds.indexOf(stopId);
        const prevId = index > 0 ? chain.stopIds[index - 1] : null;
        // In a closed chain the last stop's successor is the FIRST stop â€”
        // removing the last stop re-closes prevâ†’first (matches the old
        // consecutive rebuild; keeps chain and path loop-consistent).
        const nextId =
          index >= 0 && index < chain.stopIds.length - 1
            ? chain.stopIds[index + 1]
            : chain.closed && index === chain.stopIds.length - 1
              ? chain.stopIds[0]
              : null;
        let connections = state.connections.filter(
          (c) => c.from !== stopId && c.to !== stopId,
        );
        if (prevId && nextId) {
          connections = [
            ...connections,
            { id: edgeId(prevId, nextId), from: prevId, to: nextId },
          ];
        }
        return {
          stops: nextStops,
          connections,
          selection:
            state.selection.type === "stop" && state.selection.stopId === stopId
              ? clearSelection
              : state.selection,
          draftDirty: true,
          // Undoable edit (FR-013): stop_deleted (undo restores the exact
          // pre-removal chain).
          history: removed
            ? pushHistory(state.history, {
                kind: "stop_deleted",
                stop: removed,
                index: state.stops.indexOf(removed),
                edges: state.connections.filter(
                  (c) => c.from === stopId || c.to === stopId,
                ),
                connectionsBefore: state.connections,
                connectionsAfter: connections,
              })
            : state.history,
        };
      });
      // A stale preview no longer matches the new stop sequence.
      cancelPendingSnap();
      set({
        snap: {
          status: "idle",
          polyline: null,
          distanceMeters: null,
          snapped: false,
          warning: null,
        },
      });
      // This edit owns the next snap result (merges into its entry).
      lastEditEntry = removedStop
        ? (get().history.past[get().history.past.length - 1] ?? null)
        : null;
      // The re-established road path follows the new stop sequence.
      get().requestSnapPreview();
    },
    updateStop: (stopId, patch) => {
      if (get().saving || !get().editAllowed) return;
      const previous = get().stops.find((stop) => stop.id === stopId);
      // A stale id changes nothing: no phantom history entry with undefined
      // `before` values and no phantom dirty flag (SM-005).
      if (!previous) return;
      const { location, ...props } = patch;
      // Capture the OLD values of the changed non-location attributes so the
      // undo entry can restore them exactly.
      const propsBefore = {} as StopPropsPatch;
      for (const key of Object.keys(props) as (keyof StopPropsPatch)[]) {
        (propsBefore as Record<string, unknown>)[key] = previous?.[key];
      }
      const hasProps = Object.keys(propsBefore).length > 0;
      const dragged = Boolean(
        location &&
        previous &&
        (previous.location[0] !== location[0] ||
          previous.location[1] !== location[1]),
      );
      // A patch that changes nothing (empty, or the same location) is a
      // no-op: it must not dirty a clean draft or re-request the snap.
      if (!hasProps && !dragged) return;
      set((state) => {
        let history = state.history;
        // Property edits are coalesced per stop (per-keystroke inputs must not
        // flood the stack); location edits coalesce too (coordinate inputs).
        if (hasProps) {
          history = coalescePropsEntry(history, {
            kind: "stop_props_changed",
            stopId,
            before: propsBefore,
            after: props as StopPropsPatch,
          });
        }
        if (dragged) {
          history = coalesceDragEntry(history, {
            kind: "stop_dragged",
            stopId,
            from: previous!.location,
            to: location!,
          });
        }
        return {
          stops: state.stops.map((stop) =>
            stop.id === stopId ? { ...stop, ...patch } : stop,
          ),
          draftDirty: true,
          history,
        };
      });
      // This edit owns the next snap result (merges into its entry). A
      // name/type/notes-only edit leaves any pending merge target alone â€” it
      // neither pushes history nor triggers a snap.
      if (dragged) {
        lastEditEntry =
          get().history.past[get().history.past.length - 1] ?? null;
      }
      if (patch.location) {
        get().requestSnapPreview();
      }
    },
    moveStop: (stopId, location) => get().updateStop(stopId, { location }),
    reorderStop: (fromIndex, toIndex) => {
      if (get().saving || !get().editAllowed) return;
      const stops = get().stops;
      // Out-of-range indices (toIndex may equal stops.length - the
      // insert-before-the-end-row move) must never reach the splice:
      // reorderStops would insert `undefined` as a stop.
      if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return;
      if (fromIndex < 0 || fromIndex >= stops.length) return;
      if (toIndex < 0 || toIndex > stops.length) return;
      if (fromIndex === toIndex) return;
      const nextStops = reorderStops(stops, fromIndex, toIndex);
      // Insert-before-itself moves (e.g. (0, 1)) leave the order unchanged:
      // a no-op must not dirty the draft, rewrite the chain, or re-snap.
      if (nextStops.every((stop, i) => stop.id === stops[i].id)) return;
      const { connections, polyline } = get();
      // Keep the chain in sync with the new placement order ONLY when it
      // currently IS the consecutive pairs of the old order. Rebuilding
      // unconditionally would silently destroy a custom chain the plotter
      // rewired via the connected-from/to dropdowns, and reorder carries
      // no history entry to restore it from (order stays outside the
      // history model by design, see plottingHistory.ts).
      const consecutive = connectionsFromStops(stops, polyline);
      const isConsecutive =
        connections.length === consecutive.length &&
        connections.every(
          (c, i) =>
            c.from === consecutive[i].from && c.to === consecutive[i].to,
        );
      set({
        stops: nextStops,
        connections: isConsecutive
          ? connectionsFromStops(nextStops, polyline)
          : connections,
        draftDirty: true,
      });
      // Reorder has no history entry â€” its snap result stays a plain
      // snap_applied entry, never merged.
      lastEditEntry = null;
      get().requestSnapPreview();
    },
    setStops: (stops, polyline?: GeoLineString | null) => {
      // M-10: a bulk replacement must invalidate a snap requested for the old
      // stops; otherwise its debounced answer can commit onto the new draft.
      cancelPendingSnap();
      snapGeneration += 1;
      set((state) => ({
        stops,
        // The provided path IS the draft: when a caller loads a saved route
        // with its polyline, the committed line must render immediately â€”
        // never wait for a separate setPolyline call (which is how an edit
        // view could show no line until a preview re-triggers a draw).
        polyline: polyline === undefined ? state.polyline : polyline,
        // Seed the chain from the loaded path (consecutive pairs); a loop route
        // (FR-004) closes the chain when its polyline ends on the first stop.
        connections: connectionsFromStops(stops, polyline),
        // A loaded path was derived for these stops.
        pathStopIds:
          polyline === undefined ? state.pathStopIds : stops.map((s) => s.id),
      }));
    },
    setPolyline: (polyline) => set({ polyline }),
    setSnap: (snap) => set((state) => ({ snap: { ...state.snap, ...snap } })),
    // A map click closes the popup card. During a search session it leaves the
    // picked marker, its label and the pins alone (`poiDismissalFor`): clicking
    // outside the input is not "stop searching", and not "forget the place".
    setSelection: (selection) =>
      set({ selection, ...poiDismissalFor(get().searchActive) }),
    setLayers: (layers) =>
      set((state) => ({ layers: { ...state.layers, ...layers } })),

    requestSnapPreview: () => {
      const { stops } = get();
      // Bump BEFORE the early returns: any edit that calls this invalidates an
      // in-flight fetch, even when no new request can fire (e.g. removing the
      // second-to-last stop) â€” a stale response must never auto-commit.
      snapGeneration += 1;
      if (stops.length < 2 || !snapFetcher) return;
      if (snapTimer) {
        clearTimeout(snapTimer);
        snapTimer = null;
      }
      const generation = snapGeneration;
      snapTimer = setTimeout(() => {
        snapTimer = null;
        void runSnapRequest(generation);
      }, SNAP_DEBOUNCE_MS);
    },

    resolvePendingSnap: async () => {
      // A pending (debounced) request is fired NOW and awaited so the save sees
      // the road path + association the edit produced â€” cancelling it (as the
      // old code did) left the draft out of sync and blocked the save. An
      // in-flight request is settled by the generation guard (and, being
      // road-snapped, already auto-committed); awaiting it waits for that commit.
      if (snapTimer) {
        clearTimeout(snapTimer);
        snapTimer = null;
        await runSnapRequest(snapGeneration);
      } else if (inFlightSnap) {
        await inFlightSnap;
      }
      return get().snap;
    },

    undo: () => {
      if (get().saving) return;
      const state = get();
      const entry = state.history.past[state.history.past.length - 1];
      if (!entry) return;
      lastEditEntry = null; // undoing orphans any pending merge target
      const selection = state.selection;
      const next = undoChanges(entry, {
        stops: state.stops,
        connections: state.connections,
        polyline: state.polyline,
      });
      // A pending snap refers to the pre-undo stop set â€” invalidate it (bump
      // the generation so an in-flight fetch can't auto-commit a stale path).
      // The restored entries carry the exact path, so no re-request is needed
      // (re-requesting would auto-commit and re-feed the history stack).
      cancelPendingSnap();
      snapGeneration += 1;
      // A snap (or merged edit) undo restores the path AND the stop set it was
      // derived for (its predecessor's association), so a stale path can't pass
      // the save guard; other entries leave the association alone. `undefined`
      // (old-format entries) falls back to the current value; an explicit `null`
      // (first commit, no prior path) stays truthful.
      const nextPathStopIds =
        entry.kind === "snap_applied" || entry.previousStops !== undefined
          ? entry.previousStops === undefined
            ? state.pathStopIds
            : entry.previousStops
          : state.pathStopIds;
      set({
        ...next,
        // Undo that lands exactly on the saved baseline clears the unsaved
        // state (save button hides); otherwise the draft stays dirty.
        draftDirty: !draftMatchesBaseline(
          next.stops,
          next.polyline,
          nextPathStopIds,
          get().savedBaseline,
        ),
        selection:
          selection.type === "stop" &&
          !next.stops.some((s) => s.id === selection.stopId)
            ? clearSelection
            : selection,
        history: {
          past: state.history.past.slice(0, -1),
          future: [...state.history.future, entry],
        },
        // A snap (or merged edit) undo restores the path AND the stop set it
        // was derived for (its predecessor's association), so a stale path
        // can't pass the save guard; other entries leave the association alone.
        // `undefined` (old-format entries) falls back to the current value;
        // an explicit `null` (first commit, no prior path) stays truthful.
        pathStopIds: nextPathStopIds,
        snap: {
          status: "idle",
          polyline: null,
          distanceMeters: null,
          snapped: false,
          warning: null,
        },
      });
    },
    redo: () => {
      if (get().saving) return;
      const state = get();
      const entry = state.history.future[state.history.future.length - 1];
      if (!entry) return;
      lastEditEntry = null;
      const selection = state.selection;
      const next = redoChanges(entry, {
        stops: state.stops,
        connections: state.connections,
        polyline: state.polyline,
      });
      cancelPendingSnap();
      snapGeneration += 1;
      // Same association rule as undo: a redo that restores a path restores the
      // stop set it was derived for, so an unassociated path never reads clean.
      const nextPathStopIds =
        entry.kind === "snap_applied" || entry.stops !== undefined
          ? (entry.stops ?? state.pathStopIds)
          : state.pathStopIds;
      set({
        ...next,
        draftDirty: !draftMatchesBaseline(
          next.stops,
          next.polyline,
          nextPathStopIds,
          get().savedBaseline,
        ),
        selection:
          selection.type === "stop" &&
          !next.stops.some((s) => s.id === selection.stopId)
            ? clearSelection
            : selection,
        history: {
          past: [...state.history.past, entry],
          future: state.history.future.slice(0, -1),
        },
        pathStopIds: nextPathStopIds,
        snap: {
          status: "idle",
          polyline: null,
          distanceMeters: null,
          snapped: false,
          warning: null,
        },
      });
    },
    clearHistory: () => set({ history: emptyHistory() }),

    captureSavedBaseline: (version = null) => {
      const { stops, polyline, pathStopIds } = get();
      set({
        savedBaseline: {
          version,
          stops: stops.map((stop) => ({
            ...stop,
            location: [stop.location[0], stop.location[1]] as [number, number],
          })),
          pathStopIds: pathStopIds ? [...pathStopIds] : null,
          polyline: polyline
            ? {
                type: "LineString",
                coordinates: polyline.coordinates.map((c) => [c[0], c[1]]) as [
                  number,
                  number,
                ][],
              }
            : null,
        },
        draftDirty: false,
      });
    },

    adoptBaselineVersion: (version) => {
      const { savedBaseline } = get();
      if (!savedBaseline || (savedBaseline.version ?? 0) >= 1) return;
      set({ savedBaseline: { ...savedBaseline, version } });
    },

    seedFromOverview: (payload) => {
      const { routeId, stops } = get();
      if (routeId === null || stops.length > 0) return; // only seeds an empty draft
      set({ seedSource: "cache", draftDirty: false });
      // setStops carries the polyline (seeding the chain + pathStopIds too),
      // so the committed line renders IMMEDIATELY â€” the blank frame between
      // overview and edit is gone (the detail fetch upgrades this later).
      get().setStops(payload.stops, payload.polyline);
      get().captureSavedBaseline();
      get().requestFit();
    },

    restoreDraft: (payload) => {
      cancelPendingSnap();
      snapGeneration += 1;
      lastEditEntry = null;
      // The stored draft can be a mid-snap RACE snapshot: the connections are
      // already rewired but the polyline/pathStopIds still describe the path
      // from BEFORE the edit (the debounced writer can fire between the edit
      // and the auto-commit). Only trust the association when it matches the
      // chain derived from the restored connections; otherwise re-derive it.
      const restoredChain = pathFromConnections(
        payload.connections,
        payload.stops,
      );
      const restoredChainIds = restoredChain.stopIds;
      const associationValid =
        payload.pathStopIds !== null &&
        payload.pathStopIds.length === restoredChainIds.length &&
        payload.pathStopIds.every((id, i) => id === restoredChainIds[i]);
      set({
        stops: payload.stops,
        polyline: payload.polyline,
        connections: payload.connections,
        // M-12: a draft written before the cap could carry an oversized stack;
        // trim it so the next autosave does not re-serialize it whole.
        history: capHistory(payload.history ?? emptyHistory()),
        routeMeta: payload.routeMeta ?? null,
        directionId: payload.directionId,
        draftDirty: true,
        // The pathâ†”stop association must match the restored chain. A race
        // snapshot (rewired chain + stale path) or a legacy draft without
        // pathStopIds is NOT trusted â€” leave it null so the save guard blocks,
        // then re-derive it via the snap below.
        pathStopIds: associationValid ? payload.pathStopIds : null,
        // A restored draft has no known saved baseline â€” it is all unsaved work.
        savedBaseline: null,
        selection: clearSelection,
        poi: null,
        poiCandidates: [],
        poiHoverId: null,
        poiSelection: null,
        snap: {
          status: "idle",
          polyline: null,
          distanceMeters: null,
          snapped: false,
          warning: null,
        },
      });
      // Re-snap so the auto-commit re-derives a truthful polyline + pathStopIds
      // for the restored chain (and unblocks Save) â€” a no-op for a consistent
      // draft whose path is already committed.
      if (get().polyline !== null && get().pathStopIds === null) {
        get().requestSnapPreview();
      }
    },

    reset: () => {
      cancelPendingSnap();
      snapGeneration += 1;
      lastEditEntry = null;
      set((state) => ({
        routeId: null,
        routeVisit: state.routeVisit + 1,
        directionId: null,
        tool: "select",
        poi: null,
        poiCandidates: [],
        poiHoverId: null,
        poiSelection: null,
        poiHit: null,
        // Leaving the search session behind would strand the shell in a search
        // state with no query and no results.
        poiLabel: null,
        poiQuery: "",
        poiStatus: null,
        poiLoading: false,
        searchActive: false,
        routeMeta: null,
        connections: [],
        draftDirty: false,
        saving: false,
        focusedRouteId: null,
        fitCounter: 0,
        stops: [],
        polyline: null,
        snap: {
          status: "idle",
          polyline: null,
          distanceMeters: null,
          snapped: false,
          warning: null,
        },
        selection: clearSelection,
        layers: DEFAULT_LAYERS,
        history: emptyHistory(),
        savedBaseline: null,
        pathStopIds: null,
        seedSource: null,
        conflictPreview: null,
        poiFocus: null,
        mapViewport: null,
      }));
    },
  };
});
