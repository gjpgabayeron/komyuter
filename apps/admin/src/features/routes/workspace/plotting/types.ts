import type {
  Attribution,
  CoordinatePair,
  GeocodeHit,
  GeoLineString,
  StopType,
} from "@komyuter/shared";
import type { Selection } from "@/lib/selection";
import type { ConflictPreview } from "@/lib/conflictPreview";
import type { Connection } from "@/lib/connections";
import type { DraftDraft } from "@/lib/draft";
import type { HistoryStack } from "@/lib/plottingHistory";

/**
 * The plotting view types (ADR-0039, T119). These are the shapes the admin UI
 * and the draft payload speak; the editing session (DirectionDocument) is the
 * source of truth and the plotting facade derives them from it.
 */

export type EditTool = "select" | "add";

/**
 * The four workspace states (canonical terms Ã¢â‚¬â€ constitution Principle IV).
 * `deriveUiState` is the pure selector that maps store/query inputs onto
 * them; components never hold a uiState of their own.
 */
export type WorkspaceUiState = "empty" | "overview" | "focus" | "edit";

/** Structural inputs the derivation reads (no store/query coupling). */
export interface UiStateInput {
  /** True once the route list query has resolved. */
  loaded: boolean;
  /** Number of loaded routes (not the array Ã¢â‚¬â€ keeps the selector pure). */
  routeCount: number;
  /** Opened route (edit state); null outside editing. */
  routeId: string | null;
  /** Route focused from the map (focus state); null otherwise. */
  focusedRouteId: string | null;
}

/**
 * The five rules of the workspace state machine:
 * 1. loaded && no routes -> empty
 * 2. a route is opened -> edit (wins over focus)
 * 3. a route is focused from the map -> focus
 * 4. otherwise -> overview
 * 5. not loaded -> overview (the empty state is never flashed)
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
  /** Per-stop-type marker visibility Ã¢â‚¬â€ every type is on by default and can be
   *  hidden individually (FR-016 product revision: per-type granular control,
   *  no surprise sub-filtering). */
  markers: Record<StopType, boolean>;
  /** Stop-name labels beneath markers (on by default). */
  markerLabels: boolean;
  /** Route path lines (committed draft + transient connecting line). */
  routes: boolean;
  /** Saved alternative-route (detour) line visibility (map layers -> markers). */
  detours: boolean;
  /** Detour STOP marker visibility (draft + saved); on by default. */
  detourStops: boolean;
  /** Detour STOP NAME label visibility; on by default. */
  detourStopLabels: boolean;
  /** Split/merge node indicator visibility (draft + saved); on by default. */
  detourNodes: boolean;
}

export const DEFAULT_LAYERS: LayerVisibility = {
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

export const EMPTY_ROUTE_META: RouteMetaDraft = {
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
 * can never be confirmed clean Ã¢â‚¬â€ the caller must keep showing Save.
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
 * group gives per-stop-type control Ã¢â‚¬â€ each type is on by default and can be
 * hidden independently, with no sub-filtering surprises.
 */
export function visibleStopsForLayers(
  stops: readonly DraftStop[],
  layers: LayerVisibility,
): DraftStop[] {
  return stops.filter((stop) => layers.markers[stop.type] !== false);
}

export {
  SNAP_DEBOUNCE_MS,
  type SnapFetcher,
} from "@/features/routes/workspace/editing";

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

/** A camera request plus its identity Ã¢â‚¬â€ consumed once by the map. */
export type PoiFocusRequest =
  | { kind: "point"; location: CoordinatePair; nonce: number }
  | { kind: "bounds"; locations: CoordinatePair[]; nonce: number };

export interface PlottingState {
  /** Route being plotted (null = no route open). */
  routeId: string | null;
  /**
   * How many times a Route has been opened. The Route id cannot tell A -> B -> A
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
  /** True while a query is in flight Ã¢â‚¬â€ the plate's loading state. */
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
   * itself Ã¢â‚¬â€ yet search has to follow the camera (proximity) and stay inside
   * what the plotter can see (scope). Null until the map has reported once.
   */
  mapViewport: MapViewport | null;
  /** Route metadata draft; null until a route's detail loads. */
  routeMeta: RouteMetaDraft | null;
  /** Consecutive-pair chain between stops (drives the from/to dropdowns). */
  connections: Connection[];
  /** True when the plotting draft has unsaved changes (drives the Save button). */
  draftDirty: boolean;
  /** True while a save is in flight Ã¢â‚¬â€ interactive actions are locked. */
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
  /** Undo/redo stacks (FR-013) Ã¢â‚¬â€ see `lib/plottingHistory.ts`. */
  history: HistoryStack;
  /** Snapshot of the last-saved draft (stops + path). Null until a route is
   *  loaded or saved Ã¢â‚¬â€ with no baseline the draft can never be confirmed clean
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
   *  request's waypoints). Save requires this to match the current stops Ã¢â‚¬â€
   *  a partial undo or a stale snap can otherwise leave a path that routes
   *  through stops that no longer exist, which endpoint checks can't see. */
  pathStopIds: string[] | null;
  /** Where the draft's stops/path came from: the overview cache (instant,
   *  lean Ã¢â‚¬â€ no directionId yet) or the authoritative detail fetch. The seed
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
  /** Ends the session and everything it published Ã¢â‚¬â€ the panel's Esc. */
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
   *  paint on edit Ã¢â‚¬â€ no network round-trip). Marks seedSource = "cache" so
   *  the detail fetch can upgrade it; only acts on a still-empty draft. */
  seedFromOverview: (payload: {
    polyline: GeoLineString | null;
    stops: DraftStop[];
  }) => void;
  /** Restores a client-side draft exactly (stops/path/chain/history). */
  restoreDraft: (payload: DraftDraft, preserveBase?: boolean) => void;
  reset: () => void;
}
