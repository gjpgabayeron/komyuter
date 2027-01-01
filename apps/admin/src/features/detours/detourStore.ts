import {
  checkDetourAnchors,
  checkDetourGeometry,
  polylineDistanceMeters,
  projectPointOnPolyline,
} from "@komyuter/shared";
import type {
  Attribution,
  CoordinatePair,
  GeoLineString,
  GeoPoint,
  ProjectedPoint,
  StopType,
} from "@komyuter/shared";
import { create } from "zustand";
import type {
  DetourEntity,
  DetourStopInput,
} from "@/features/routes/routesApi";
import { snapPreview } from "@/features/routes/routesApi";
import { replacedArcLengthMeters } from "@/lib/coords";

/**
 * Detour (alternative route) planning state — BRANCHING-NODE model (product
 * decision): the admin drops two free-form nodes anywhere along the main
 * route (split node = where the path diverges, merge node = where it rejoins,
 * ahead of the split), then clicks to add DETOUR STOPS along the alternative
 * path between them. Each detour stop is a REAL stop with full base-stop
 * parity (name/type/guaranteed/landmark/notes), scoped to that detour only.
 * The detour's route is split → detourStops → merge.
 *
 * Coordinate order is [lng, lat] everywhere (ADR-0013). Nodes project onto
 * the base polyline so the saved detour passes the FR-023 loop gate. The
 * additional distance is the loop length minus the exact replaced base arc
 * (FR-011).
 *
 * Separated from the plotting store: detour drafts are per-direction
 * mini-drafts. A capped past/future history powers undo/redo (FR-019), and
 * serializeDraft feeds the editor's localStorage draft (US4).
 */

export interface DetourTarget {
  directionId: string;
  directionLabel: string;
  routeId: string;
  routeName: string;
  basePolyline: GeoLineString;
  existingDetourCount: number;
  /** D7: labels already used on this Direction, so the client can refuse a duplicate before submit. */
  existingDetourLabels?: string[];
  /** Chain-ordered stops (server `stop_order`) — the flanking source. */
  stops: readonly {
    stop_id: string;
    name: string;
    location: CoordinatePair;
  }[];
}

/** A detour stop being authored — full base-stop parity, detour-scoped. */
export interface DetourStopDraft {
  /** Client-local id (list keys/history); a server id is assigned on save. */
  id: string;
  name: string;
  location: CoordinatePair;
  type: StopType;
  is_guaranteed_service: boolean;
  landmark_hint: string | null;
  notes: string | null;
  /** Read-only provenance carried from the saved detour stop (ADR-0025); a
   *  stop added in this session has none until the server observes a write. */
  created_by?: Attribution;
  updated_by?: Attribution;
}

/** Fully validated save payload — the exact server POST/PUT shape. */
export interface DetourSavePayload {
  label: string;
  entry: GeoPoint;
  exit: GeoPoint;
  detour_polyline: GeoLineString;
  additional_distance_meters: number;
  commuter_instruction: string;
  driver_instruction: string | null;
  detour_stops: DetourStopInput[];
}

/** Road-following engine for the loop (defaults to the Mapbox snap proxy). */
export type LoopSnapper = (
  coordinates: CoordinatePair[],
) => Promise<GeoLineString>;

const COMPOSE_OFF_ROUTE =
  "That point is too far from the route — place the split/merge node near it.";

/** "click-to-place" phase of the open detour editor (split → merge → path). */
export type DetourPlacementMode = "entry" | "exit" | "waypoint";

/** An invalid node pair the editor must refuse visibly (order/degenerate). */
export type DetourRefusal =
  | {
      kind: "order";
      entryIndex: number;
      exitIndex: number;
      /** The (refused) merge tap, held so the admin can swap with one action. */
      exitProjection: ProjectedPoint;
    }
  | { kind: "degenerate" };

/**
 * Explicit lifecycle of the async road-followed loop. The loop is only
 * `ready` for the exact entry/exit/stops keys it was built for; a composition
 * change moves it to `building` (loop cleared) and a snap failure to `error`.
 */
export type DetourLoopState =
  | { status: "none" }
  | { status: "building"; entryKey: string; exitKey: string; stopsKey: string }
  | {
      status: "ready";
      entryKey: string;
      exitKey: string;
      stopsKey: string;
      loop: GeoLineString;
    }
  | {
      status: "error";
      entryKey: string;
      exitKey: string;
      stopsKey: string;
      loop: GeoLineString;
    };

/** An undo/redo step: the full editable composition at one moment. */
export interface DetourSnapshot {
  mode: DetourPlacementMode;
  entry: ProjectedPoint | null;
  exit: ProjectedPoint | null;
  detourStops: DetourStopDraft[];
  loop: GeoLineString | null;
  loopState: DetourLoopState;
  label: string;
  commuterInstruction: string;
  driverInstruction: string;
  isActive: boolean;
  additionalDistanceMeters: number | null;
}

/** What survives to localStorage for a direction's in-progress detour. */
export interface DetourDraftSnapshot extends DetourSnapshot {
  target: DetourTarget;
  /** Kept so a restored draft edits the same saved detour (not a new one). */
  editDetourId: string | null;
  /** H6: the saved row being edited. Without it a restored edit falls into the
   *  create path and collides with its own label. */
  editBaseline: DetourEntity | null;
  baselineDetourCount: number;
}

const HISTORY_LIMIT = 50;

async function snapToLoop(
  coordinates: CoordinatePair[],
): Promise<GeoLineString> {
  return (await snapPreview(coordinates)).polyline;
}

let snapSeq = 0;
/** R4: distinguishes two editors opened on the same Direction (both have
 *  `editDetourId === null` when new). */
let draftSessionCounter = 0;

function coordinateKey(point: ProjectedPoint | null): string {
  return point ? `${point.coordinate[0]},${point.coordinate[1]}` : "";
}

function detourStopsKey(stops: readonly DetourStopDraft[]): string {
  return stops
    .map((stop) => `${stop.id}@${stop.location[0]},${stop.location[1]}`)
    .join("|");
}

export function detourLoopKeys(
  entry: ProjectedPoint | null,
  exit: ProjectedPoint | null,
  detourStops: readonly DetourStopDraft[],
): { entryKey: string; exitKey: string; stopsKey: string } {
  return {
    entryKey: coordinateKey(entry),
    exitKey: coordinateKey(exit),
    stopsKey: detourStopsKey(detourStops),
  };
}

export interface DetourState {
  open: boolean;
  /** Split → merge → path: which node/path phase the next click resolves. */
  mode: DetourPlacementMode;
  /** Invalid node-pair refusal (order/degenerate), with a swap affordance. */
  refusal: DetourRefusal | null;
  /** Detours the admin has hidden on the map (sidebar eye toggle). */
  hiddenDetourIds: string[];
  target: DetourTarget | null;
  /** The last map tap's projection onto the base polyline (visible snap). */
  snap: ProjectedPoint | null;
  entry: ProjectedPoint | null;
  exit: ProjectedPoint | null;
  /** Stops created by the detour tool (ordered: entry → stops → exit). */
  detourStops: DetourStopDraft[];
  /** The detour stop selected on the map (properties panel editor). */
  selectedDetourStopId: string | null;
  /** Road-followed [entry, ...detourStops, exit]; null until build is ready. */
  loop: GeoLineString | null;
  /** Ownership/status of the async loop build for the current composition. */
  loopState: DetourLoopState;
  /** Set when road following is unavailable — editor shows the fallback note. */
  mapboxWarning: string | null;
  /** Node-pair inference failure (off-route click). */
  composeError: string | null;
  label: string;
  commuterInstruction: string;
  driverInstruction: string;
  isActive: boolean;
  additionalDistanceMeters: number | null;
  /** Inline save-gate / server (SC-014) feedback, shown in the editor. */
  lastError: string | null;
  /** True while a detour save is in flight (universal Save). */
  saving: boolean;
  /** Set when an edit of a saved detour is in progress. */
  editDetourId: string | null;
  /** The saved detour being edited — diff baseline for patch saves. */
  editBaseline: DetourEntity | null;
  /** Detour count at open — save-time conflict guard (US4, SC-014). */
  baselineDetourCount: number;
  /** R4: identity of this editor session. Two new detours on one Direction
   *  share `editDetourId === null`, so a late save needs this to know whether
   *  the editor it opened is still the one on screen. */
  draftSessionId: number;
  /** True when a persisted draft for this direction awaits a restore choice. */
  draftOffer: boolean;
  /** True once the admin has actually changed the composition (drives draft
   *  persistence — a pristine open never clobbers a leftover draft). */
  touched: boolean;
  past: DetourSnapshot[];
  future: DetourSnapshot[];

  openNew: (target: DetourTarget) => void;
  openEdit: (detour: DetourEntity, target: DetourTarget) => void;
  close: () => void;
  /** Full reset (sign-out): unlike `close`, the view preferences go too. */
  reset: () => void;
  /** Branching-node flow: split (entry) → merge (exit) → detour stops. */
  handleMapClick: (click: CoordinatePair) => void;
  /** Swaps an order-refused split/merge pair (both node locks resolve). */
  swapEntryExit: () => void;
  /** Drags the split node back onto the main route (re-projected). */
  moveEntry: (location: CoordinatePair) => void;
  /** Drags the merge node back onto the main route (re-projected). */
  moveExit: (location: CoordinatePair) => void;
  /** Toggles a saved detour's map visibility (sidebar eye, display-only). */
  toggleDetourVisibility: (detourId: string) => void;
  updateDetourStop: (
    id: string,
    patch: Partial<Omit<DetourStopDraft, "id" | "location">>,
  ) => void;
  /** Moves a detour stop on the map (drag) — records history + rebuilds. */
  moveDetourStop: (id: string, location: CoordinatePair) => void;
  removeDetourStop: (id: string) => void;
  selectDetourStop: (id: string | null) => void;
  setLabel: (label: string) => void;
  setCommuterInstruction: (instruction: string) => void;
  setDriverInstruction: (instruction: string) => void;
  setActive: (isActive: boolean) => void;
  setSaving: (saving: boolean) => void;
  setLastError: (message: string | null) => void;
  /** D6: the detour this editor opened was deleted elsewhere. */
  deleted: boolean;
  /** D6: the detour this editor opened was deleted elsewhere. */
  setDeleted: (deleted: boolean) => void;
  /** D6: keep the composition and save it as a new detour instead. */
  keepAsNew: () => void;
  /** Late-binds the direction's stops once the dedicated stops query lands
   *  (the editor can open before stops load; composing needs them). */
  setTargetStops: (stops: DetourTarget["stops"]) => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  serializeDraft: () => DetourDraftSnapshot | null;
  restoreDraft: (draft: DetourDraftSnapshot) => void;
  markDraftHandled: () => void;
  offerDraft: () => void;
  validateSave: () =>
    { ok: true; payload: DetourSavePayload } | { ok: false; reason: string };
}

const IDLE_STATE = {
  open: false,
  target: null,
  snap: null,
  entry: null,
  exit: null,
  mode: "entry" as const,
  refusal: null,
  hiddenDetourIds: [],
  detourStops: [],
  selectedDetourStopId: null,
  loop: null,
  loopState: { status: "none" } as DetourLoopState,
  mapboxWarning: null,
  composeError: null,
  label: "",
  commuterInstruction: "",
  driverInstruction: "",
  isActive: true,
  additionalDistanceMeters: null,
  lastError: null,
  /** True when the saved detour this editor opened no longer exists (D6). */
  deleted: false,
  saving: false,
  editDetourId: null,
  editBaseline: null,
  baselineDetourCount: 0,
  draftSessionId: 0,
  draftOffer: false,
  touched: false,
  past: [],
  future: [],
};

/**
 * Road-follows [entry, ...detourStops, exit]. Latest-wins: a stale resolution
 * never overwrites a newer composition.
 */
async function rebuildLoop(
  set: (partial: Partial<DetourState>) => void,
  get: () => DetourState,
  snapFn: LoopSnapper,
): Promise<void> {
  const { entry, exit, detourStops, target } = get();
  if (!entry || !exit || !target) return;
  const seq = ++snapSeq;
  const keys = detourLoopKeys(entry, exit, detourStops);
  set({
    loopState: { status: "building", ...keys },
    loop: null,
    mapboxWarning: null,
    additionalDistanceMeters: null,
  });
  const coordinates = [
    entry.coordinate,
    ...detourStops.map((stop) => stop.location),
    exit.coordinate,
  ];
  const baseLength = replacedArcLengthMeters(target.basePolyline, entry, exit);
  const setFrom = (
    loop: GeoLineString,
    warning: string | null,
    status: "ready" | "error",
  ) => {
    if (seq !== snapSeq) return;
    const current = get();
    const currentKeys = detourLoopKeys(
      current.entry,
      current.exit,
      current.detourStops,
    );
    if (
      currentKeys.entryKey !== keys.entryKey ||
      currentKeys.exitKey !== keys.exitKey ||
      currentKeys.stopsKey !== keys.stopsKey
    ) {
      return;
    }
    const loopLength = polylineDistanceMeters(loop);
    set({
      loopState: { status, ...keys, loop },
      loop,
      mapboxWarning: warning,
      additionalDistanceMeters: Math.round(
        Math.max(0, loopLength - baseLength),
      ),
    });
  };
  try {
    const polyline = await snapFn(coordinates);
    setFrom(polyline, null, "ready");
  } catch {
    const fallback: GeoLineString = { type: "LineString", coordinates };
    setFrom(fallback, "upstream_error", "error");
  }
}

function toSnapshot(state: DetourState): DetourSnapshot {
  return {
    mode: state.mode,
    entry: state.entry,
    exit: state.exit,
    detourStops: state.detourStops.map((stop) => ({ ...stop })),
    loop: state.loop,
    loopState: state.loopState,
    label: state.label,
    commuterInstruction: state.commuterInstruction,
    driverInstruction: state.driverInstruction,
    isActive: state.isActive,
    additionalDistanceMeters: state.additionalDistanceMeters,
  };
}

/** D4: does the composition still equal the state the editor opened with? */
function isPristine(state: DetourState): boolean {
  const base = state.editBaseline;
  if (base) {
    return (
      state.label === base.label &&
      state.commuterInstruction === base.commuter_instruction &&
      state.driverInstruction === (base.driver_instruction ?? "") &&
      state.isActive === base.is_active &&
      state.entry?.coordinate[0] === base.entry.coordinates[0] &&
      state.entry?.coordinate[1] === base.entry.coordinates[1] &&
      state.exit?.coordinate[0] === base.exit.coordinates[0] &&
      state.exit?.coordinate[1] === base.exit.coordinates[1] &&
      JSON.stringify(state.loop?.coordinates ?? null) ===
        JSON.stringify(base.detour_polyline.coordinates) &&
      state.detourStops.length === base.detour_stops.length &&
      state.detourStops.every((stop, index) => {
        const saved = base.detour_stops[index];
        return (
          saved !== undefined &&
          stop.name === saved.name &&
          stop.type === saved.type &&
          stop.is_guaranteed_service === saved.is_guaranteed_service &&
          stop.landmark_hint === saved.landmark_hint &&
          stop.notes === saved.notes &&
          stop.location[0] === saved.location.coordinates[0] &&
          stop.location[1] === saved.location.coordinates[1]
        );
      })
    );
  }
  // A new detour: pristine until anything (text or geometry) is authored.
  return (
    state.entry === null &&
    state.exit === null &&
    state.detourStops.length === 0 &&
    state.loop === null &&
    state.label === `Detour ${state.baselineDetourCount + 1}` &&
    state.commuterInstruction.trim() === "" &&
    state.driverInstruction.trim() === "" &&
    state.isActive
  );
}

export function createDetourStore(snapFn: LoopSnapper = snapToLoop) {
  return create<DetourState>()((set, get) => {
    /** D4: the last text edit, so a burst of keystrokes is one undo step. */
    let textHistory: { key: string; at: number } | null = null;
    const TEXT_COALESCE_MS = 1000;

    /** Records the current composition onto the undo stack (before a change). */
    const recordHistory = () => {
      const state = get();
      if (!state.open) return;
      textHistory = null;
      set({
        past: [...state.past, toSnapshot(state)].slice(-HISTORY_LIMIT),
        future: [],
        touched: true,
      });
    };

    /** D4: text setters coalesce while the same field is typed continuously. */
    const recordTextHistory = (key: string) => {
      const now = Date.now();
      if (
        textHistory !== null &&
        textHistory.key === key &&
        now - textHistory.at < TEXT_COALESCE_MS
      ) {
        textHistory.at = now;
        set({ touched: true });
        return;
      }
      recordHistory();
      textHistory = { key, at: now };
    };

    return {
      ...IDLE_STATE,

      openNew: (target) => {
        snapSeq += 1;
        // M13: coalescing belongs to one editing session; a new detour's first
        // keystroke must create its own undo entry.
        textHistory = null;
        set({
          ...IDLE_STATE,
          draftSessionId: ++draftSessionCounter,
          hiddenDetourIds: get().hiddenDetourIds,
          open: true,
          target,
          baselineDetourCount: target.existingDetourCount,
          label: `Detour ${target.existingDetourCount + 1}`,
        });
      },

      openEdit: (detour, target) => {
        // RA-06: a saved alternative may only be opened against the Direction
        // that owns it; a preview from another Route must never be adopted.
        if (detour.direction_id !== target.directionId) return;
        snapSeq += 1;
        textHistory = null;
        const entry = projectPointOnPolyline(
          detour.entry.coordinates,
          target.basePolyline.coordinates,
        );
        const exit = projectPointOnPolyline(
          detour.exit.coordinates,
          target.basePolyline.coordinates,
        );
        // M20: the base geometry moved since this detour was saved. Do not
        // open a waypoint editor whose missing split/merge can never validate;
        // ask for the drifted node(s) again instead.
        const reentryMode = !entry ? "entry" : !exit ? "exit" : "waypoint";
        const detourStops = detour.detour_stops.map((stop) => ({
          id: stop.detour_stop_id,
          name: stop.name,
          location: stop.location.coordinates,
          type: stop.type,
          is_guaranteed_service: stop.is_guaranteed_service,
          landmark_hint: stop.landmark_hint,
          notes: stop.notes,
          // Carry the saved stop's Attribution so the stop editor can show it.
          created_by: stop.created_by,
          updated_by: stop.updated_by,
        }));
        set({
          ...IDLE_STATE,
          draftSessionId: ++draftSessionCounter,
          hiddenDetourIds: get().hiddenDetourIds,
          open: true,
          mode: reentryMode,
          composeError:
            reentryMode === "waypoint"
              ? null
              : "The route moved; place the split and merge again.",
          target,
          editDetourId: detour.detour_id,
          editBaseline: detour,
          baselineDetourCount: target.existingDetourCount,
          entry,
          exit,
          detourStops,
          loop: reentryMode === "waypoint" ? detour.detour_polyline : null,
          loopState:
            reentryMode === "waypoint"
              ? {
                  status: "ready",
                  ...detourLoopKeys(entry, exit, detourStops),
                  loop: detour.detour_polyline,
                }
              : { status: "none" },
          label: detour.label,
          commuterInstruction: detour.commuter_instruction,
          driverInstruction: detour.driver_instruction ?? "",
          isActive: detour.is_active,
          additionalDistanceMeters:
            reentryMode === "waypoint"
              ? detour.additional_distance_meters
              : null,
        });
      },

      close: () => {
        snapSeq += 1;
        textHistory = null;
        set({ ...IDLE_STATE, hiddenDetourIds: get().hiddenDetourIds });
      },

      reset: () => {
        snapSeq += 1;
        textHistory = null;
        set({ ...IDLE_STATE });
      },

      handleMapClick: (click) => {
        const { target, open, mode, entry } = get();
        if (!open || !target) return;

        // Node clicks sit on/near the main route (±5 km corridor); detour
        // stops between them may be anywhere (the diversion). The click is
        // projected purely to measure its position along the route.
        const snap = projectPointOnPolyline(
          click,
          target.basePolyline.coordinates,
          5000,
        );
        if (mode !== "waypoint" && !snap) {
          set({ snap: null, composeError: COMPOSE_OFF_ROUTE });
          return;
        }
        set({ snap: snap ?? null });

        if (mode === "entry") {
          // SPLIT NODE: where the alternative path diverges from the main.
          recordHistory();
          set({
            entry: snap,
            snap,
            refusal: null,
            composeError: null,
            mode: "exit",
            loop: null,
            loopState: { status: "none" },
            additionalDistanceMeters: null,
          });
          return;
        }

        if (mode === "exit") {
          if (!entry || !snap) return;
          // MERGE NODE must rejoin AHEAD of the split along the main route.
          const behind =
            snap.index < entry.index ||
            (snap.index === entry.index && snap.fraction <= entry.fraction);
          if (behind) {
            set({
              snap,
              refusal: {
                kind: "order",
                entryIndex: entry.index,
                exitIndex: snap.index,
                exitProjection: snap,
              },
              composeError: null,
            });
            return;
          }
          if (!checkDetourAnchors(entry.coordinate, snap.coordinate).ok) {
            set({ snap, refusal: { kind: "degenerate" }, composeError: null });
            return;
          }
          recordHistory();
          set({
            exit: snap,
            snap,
            refusal: null,
            composeError: null,
            mode: "waypoint",
          });
          void rebuildLoop(set, get, snapFn);
          return;
        }

        // waypoint mode: each click adds a DETOUR STOP along the alternative
        // path between split and merge (full base-stop parity, detour-scoped).
        recordHistory();
        const previous = get();
        const stop: DetourStopDraft = {
          id: crypto.randomUUID(),
          name: `Stop ${previous.detourStops.length + 1}`,
          location: click,
          type: "waiting_area",
          is_guaranteed_service: false,
          landmark_hint: null,
          notes: null,
        };
        set({
          detourStops: [...previous.detourStops, stop],
          selectedDetourStopId: null,
          composeError: null,
          refusal: null,
          // First waypoint auto-fills the rider instruction if still empty
          // (never in edit mode — saved text is sacred).
          ...(previous.editDetourId === null &&
          previous.commuterInstruction === ""
            ? { commuterInstruction: "Take the detour" }
            : {}),
        });
        void rebuildLoop(set, get, snapFn);
      },

      swapEntryExit: () => {
        const { refusal, entry } = get();
        if (refusal?.kind !== "order") return;
        const refusedExit = refusal.exitProjection;
        recordHistory();
        set({
          entry: refusedExit,
          exit: entry,
          snap: null,
          refusal: null,
          mode: "waypoint",
        });
        void rebuildLoop(set, get, snapFn);
      },

      // Dragging the nodes re-anchors them onto the main route (the FR-023
      // gate requires entry/exit ON the base polyline).
      moveEntry: (location) => {
        const { target, entry, exit } = get();
        if (!target || !entry) return;
        const projected = projectPointOnPolyline(
          location,
          target.basePolyline.coordinates,
          5000,
        );
        if (!projected) return;
        // M17: a drag is a node edit too; it must not create a pair the
        // click path would refuse.
        if (
          exit &&
          (projected.index > exit.index ||
            (projected.index === exit.index &&
              projected.fraction >= exit.fraction))
        ) {
          set({
            composeError: "The split must stay before the merge on the route.",
          });
          return;
        }
        if (
          exit &&
          !checkDetourAnchors(projected.coordinate, exit.coordinate).ok
        ) {
          set({ refusal: { kind: "degenerate" }, composeError: null });
          return;
        }
        recordHistory();
        set({ entry: projected, snap: projected, composeError: null });
        void rebuildLoop(set, get, snapFn);
      },

      moveExit: (location) => {
        const { target, entry, exit } = get();
        if (!target || !exit) return;
        const projected = projectPointOnPolyline(
          location,
          target.basePolyline.coordinates,
          5000,
        );
        if (!projected) return;
        if (
          entry &&
          (projected.index < entry.index ||
            (projected.index === entry.index &&
              projected.fraction <= entry.fraction))
        ) {
          set({
            composeError: "The merge must stay after the split on the route.",
          });
          return;
        }
        if (
          entry &&
          !checkDetourAnchors(entry.coordinate, projected.coordinate).ok
        ) {
          set({ refusal: { kind: "degenerate" }, composeError: null });
          return;
        }
        recordHistory();
        set({ exit: projected, snap: projected, composeError: null });
        void rebuildLoop(set, get, snapFn);
      },

      toggleDetourVisibility: (detourId) => {
        const { hiddenDetourIds } = get();
        set({
          hiddenDetourIds: hiddenDetourIds.includes(detourId)
            ? hiddenDetourIds.filter((id) => id !== detourId)
            : [...hiddenDetourIds, detourId],
        });
      },

      updateDetourStop: (id, patch) => {
        const { detourStops } = get();
        if (!detourStops.some((stop) => stop.id === id)) return;
        // RA-31: a typed stop field coalesces like the detour's own text, so a
        // name typed character by character is one undo step, not twenty.
        const textField = (["name", "landmark_hint", "notes"] as const).find(
          (field) => field in patch && patch[field] !== undefined,
        );
        if (textField) recordTextHistory(`stop:${id}:${textField}`);
        else recordHistory();
        set({
          detourStops: detourStops.map((stop) =>
            stop.id === id ? { ...stop, ...patch } : stop,
          ),
        });
      },

      moveDetourStop: (id, location) => {
        const { detourStops } = get();
        if (!detourStops.some((stop) => stop.id === id)) return;
        recordHistory();
        set({
          detourStops: detourStops.map((stop) =>
            stop.id === id ? { ...stop, location } : stop,
          ),
        });
        void rebuildLoop(set, get, snapFn);
      },

      removeDetourStop: (id) => {
        const { detourStops } = get();
        if (!detourStops.some((stop) => stop.id === id)) return;
        recordHistory();
        set({
          detourStops: detourStops.filter((stop) => stop.id !== id),
          selectedDetourStopId:
            get().selectedDetourStopId === id
              ? null
              : get().selectedDetourStopId,
        });
        void rebuildLoop(set, get, snapFn);
      },

      selectDetourStop: (id) => set({ selectedDetourStopId: id }),

      setLabel: (label) => {
        if (label === get().label) return;
        recordTextHistory("label");
        set({ label });
      },
      setCommuterInstruction: (commuterInstruction) => {
        if (commuterInstruction === get().commuterInstruction) return;
        recordTextHistory("commuter");
        set({ commuterInstruction });
      },
      setDriverInstruction: (driverInstruction) => {
        if (driverInstruction === get().driverInstruction) return;
        recordTextHistory("driver");
        set({ driverInstruction });
      },
      setActive: (isActive) => {
        if (isActive === get().isActive) return;
        recordHistory();
        set({ isActive });
      },
      setSaving: (saving) => set({ saving }),
      setLastError: (lastError) => set({ lastError }),
      setDeleted: (deleted) => set({ deleted }),
      keepAsNew: () =>
        set((state) => {
          // RA-19: the detour being kept is no longer saved, so its label may
          // be reused and the saved count drops by one.
          const label = state.editBaseline?.label ?? null;
          const target = state.target;
          return {
            deleted: false,
            editDetourId: null,
            editBaseline: null,
            lastError: null,
            touched: true,
            ...(target && label
              ? {
                  target: {
                    ...target,
                    existingDetourLabels: (
                      target.existingDetourLabels ?? []
                    ).filter((existing) => existing !== label),
                    existingDetourCount: Math.max(
                      0,
                      target.existingDetourCount - 1,
                    ),
                  },
                }
              : {}),
          };
        }),

      setTargetStops: (stops) => {
        const { target } = get();
        if (!target) return;
        // L-25: the Direction's stop query is the authority once it resolves.
        // A target restored from a saved detour arrives with the list it was
        // built from, so "fill only when empty" left it addressing stops that
        // may since have been renamed, moved or removed.
        const unchanged =
          target.stops.length === stops.length &&
          target.stops.every((stop, index) => {
            const next = stops[index];
            return (
              next !== undefined &&
              stop.stop_id === next.stop_id &&
              stop.name === next.name &&
              stop.location[0] === next.location[0] &&
              stop.location[1] === next.location[1]
            );
          });
        if (unchanged) return;
        set({ target: { ...target, stops } });
      },

      undo: () => {
        const { past, future } = get();
        if (past.length === 0) return;
        const previous = past[past.length - 1];
        if (!previous) return;
        snapSeq += 1;
        // M13: an undo/redo boundary ends the keystroke burst; the next edit
        // must record its own entry rather than coalesce across the boundary.
        textHistory = null;
        const merged = { ...get(), ...previous };
        set({
          past: past.slice(0, -1),
          future: [...future, toSnapshot(get())],
          ...previous,
          mapboxWarning:
            previous.loopState.status === "error" ? "upstream_error" : null,
          // D4: a snapshot never carried `touched`; derive it from the
          // composition instead, so undoing back to the opened state clears
          // the unsaved flag.
          touched: !isPristine(merged),
        });
        const restored = get();
        if (restored.loopState.status === "building") {
          if (restored.entry && restored.exit && restored.target) {
            void rebuildLoop(set, get, snapFn);
          } else {
            set({
              loop: null,
              loopState: { status: "none" },
              additionalDistanceMeters: null,
            });
          }
        }
      },

      redo: () => {
        const { past, future } = get();
        if (future.length === 0) return;
        const next = future[future.length - 1];
        if (!next) return;
        snapSeq += 1;
        textHistory = null;
        const merged = { ...get(), ...next };
        set({
          past: [...past, toSnapshot(get())],
          future: future.slice(0, -1),
          ...next,
          mapboxWarning:
            next.loopState.status === "error" ? "upstream_error" : null,
          touched: !isPristine(merged),
        });
        const restored = get();
        if (restored.loopState.status === "building") {
          if (restored.entry && restored.exit && restored.target) {
            void rebuildLoop(set, get, snapFn);
          } else {
            set({
              loop: null,
              loopState: { status: "none" },
              additionalDistanceMeters: null,
            });
          }
        }
      },

      canUndo: () => get().past.length > 0,
      canRedo: () => get().future.length > 0,

      serializeDraft: () => {
        const {
          target,
          open,
          editDetourId,
          editBaseline,
          baselineDetourCount,
        } = get();
        if (!target || !open) return null;
        return {
          target,
          editDetourId,
          editBaseline,
          baselineDetourCount,
          ...toSnapshot(get()),
        };
      },

      restoreDraft: (draft) => {
        snapSeq += 1;
        // L-14: the saved nodes were projected onto the polyline the draft was
        // composed against, and that polyline goes stale the moment the Route
        // moves (Load Latest, another admin's edit). Keep the live target when
        // it names the same Direction and project both nodes onto ITS path, so
        // a restored draft never saves a split/merge that is not on the route.
        const liveTarget = get().target;
        const target =
          liveTarget && liveTarget.directionId === draft.target.directionId
            ? liveTarget
            : draft.target;
        const base = target.basePolyline.coordinates;
        const reproject = (point: ProjectedPoint | null) =>
          point ? projectPointOnPolyline(point.coordinate, base, 5000) : null;
        const entry = reproject(draft.entry);
        const exit = reproject(draft.exit);
        const detourStops = draft.detourStops.map((stop) => ({ ...stop }));
        // A node the new path no longer reaches is dropped, and the editor
        // returns to the phase that needs it rather than reopening mid-way.
        const mode: DetourPlacementMode = !entry
          ? "entry"
          : !exit
            ? "exit"
            : "waypoint";
        const keys = detourLoopKeys(entry, exit, detourStops);
        set({
          ...IDLE_STATE,
          draftSessionId: ++draftSessionCounter,
          open: true,
          mode,
          target,
          entry,
          exit,
          detourStops,
          // A draft loop followed the old path; never present it as ready.
          loop: null,
          loopState:
            entry && exit
              ? { status: "building", ...keys }
              : { status: "none" },
          label: draft.label,
          commuterInstruction: draft.commuterInstruction,
          driverInstruction: draft.driverInstruction,
          isActive: draft.isActive ?? true,
          additionalDistanceMeters: null,
          editDetourId: draft.editDetourId,
          editBaseline: draft.editBaseline ?? null,
          baselineDetourCount: draft.baselineDetourCount,
          draftOffer: false,
          touched: true,
        });
        // The restored loop followed the old path; re-follow the current one
        // before it can be saved (the distance is derived from it).
        if (entry && exit) void rebuildLoop(set, get, snapFn);
      },

      markDraftHandled: () => set({ draftOffer: false }),
      offerDraft: () => set({ draftOffer: true }),

      validateSave: () => {
        const {
          open,
          entry,
          exit,
          detourStops,
          loopState,
          label,
          commuterInstruction,
          driverInstruction,
        } = get();
        if (!open || !get().target)
          return { ok: false, reason: "The detour editor is not open." };
        if (!entry)
          return {
            ok: false,
            reason:
              "Place the SPLIT node — click the main route where the alternative path diverges.",
          };
        if (!exit)
          return {
            ok: false,
            reason:
              "Place the MERGE node — click the main route ahead of the split where the path rejoins.",
          };
        if (detourStops.length === 0)
          return {
            ok: false,
            reason:
              "Add detour stops — click along the alternative path between the split and merge nodes.",
          };
        if (loopState.status !== "ready") {
          return {
            ok: false,
            reason:
              loopState.status === "error"
                ? "The detour path could not be built — try again when the map service is available."
                : "The detour path is still building — place the detour stop or wait a moment.",
          };
        }
        const currentKeys = detourLoopKeys(entry, exit, detourStops);
        if (
          loopState.entryKey !== currentKeys.entryKey ||
          loopState.exitKey !== currentKeys.exitKey ||
          loopState.stopsKey !== currentKeys.stopsKey ||
          loopState.loop.coordinates.length < 2
        ) {
          return {
            ok: false,
            reason:
              "The detour path is still building — place the detour stop or wait a moment.",
          };
        }
        if (!label.trim())
          return { ok: false, reason: "Give the detour a label." };

        // D7: mirror the server's placement and label checks so an invalid
        // composition is refused before it is sent, not after a full build.
        const target = get().target;
        if (target) {
          const geometry = checkDetourGeometry({
            basePolyline: target.basePolyline,
            loop: loopState.loop,
            entry: entry.coordinate,
            exit: exit.coordinate,
          });
          if (!geometry.ok) {
            switch (geometry.issue.code) {
              case "DETOUR_ENTRY_OFF_BASE":
                return {
                  ok: false,
                  reason:
                    "The SPLIT node is no longer on the main route — place it again.",
                };
              case "DETOUR_EXIT_OFF_BASE":
                return {
                  ok: false,
                  reason:
                    "The MERGE node is no longer on the main route — place it again.",
                };
              case "DETOUR_START_MISMATCH":
                return {
                  ok: false,
                  reason:
                    "The detour path does not start at the SPLIT node — rebuild the path.",
                };
              case "DETOUR_END_MISMATCH":
                return {
                  ok: false,
                  reason:
                    "The detour path does not end at the MERGE node — rebuild the path.",
                };
              default:
                return {
                  ok: false,
                  reason:
                    "The SPLIT and MERGE nodes are too close together — place them farther apart.",
                };
            }
          }
          const trimmedLabel = label.trim().toLowerCase();
          const editingLabel = get().editBaseline?.label.toLowerCase();
          const duplicate = (target.existingDetourLabels ?? []).some(
            (existing) =>
              existing.toLowerCase() === trimmedLabel &&
              existing.toLowerCase() !== editingLabel,
          );
          if (duplicate) {
            return {
              ok: false,
              reason:
                "Another alternative route on this Direction already uses that label.",
            };
          }
        }

        if (!commuterInstruction.trim())
          return {
            ok: false,
            reason: "Write the passenger-facing instruction.",
          };

        const coordinateToPoint = (p: ProjectedPoint): GeoPoint => ({
          type: "Point",
          coordinates: p.coordinate,
        });
        return {
          ok: true,
          payload: {
            label: label.trim(),
            entry: coordinateToPoint(entry),
            exit: coordinateToPoint(exit),
            detour_polyline: loopState.loop,
            additional_distance_meters: get().additionalDistanceMeters ?? 0,
            commuter_instruction: commuterInstruction.trim(),
            driver_instruction: driverInstruction.trim() || null,
            detour_stops: detourStops.map((stop) => ({
              detour_stop_id: stop.id,
              name: stop.name,
              location: {
                type: "Point" as const,
                coordinates: stop.location,
              },
              type: stop.type,
              is_guaranteed_service: stop.is_guaranteed_service,
              landmark_hint: stop.landmark_hint,
              notes: stop.notes,
            })),
          },
        };
      },
    };
  });
}

/** The app-wide singleton — feature components read this instance. */
export const useDetourStore = createDetourStore();
