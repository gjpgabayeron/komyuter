import {
  detourEditor,
  detourUi,
  restrictionEditor,
} from "@/features/routes/workspace/editing";
import { usePlottingStore } from "@/lib/plottingStore";

/**
 * The editing session: the live flags of the four stores that decide "which
 * editor is live". Every routing decision (map clicks, Esc, undo/redo, save
 * gating, reset) is a pure function of this snapshot — the single place the
 * precedence between the editors is written down.
 */
export interface SessionSnapshot {
  routeId: string | null;
  focusedRouteId: string | null;
  tool: "select" | "add";
  saving: boolean;
  draftDirty: boolean;
  stopSelected: boolean;
  searchActive: boolean;
  detourOpen: boolean;
  detourEditId: string | null;
  detourSaving: boolean;
  detourTouched: boolean;
  restrictionEditing: boolean;
  restrictionMode: "idle" | "picking";
  restrictionDetourId: string | null;
  restrictionSaving: boolean;
  restrictionDirty: boolean;
}

export function readSessionSnapshot(): SessionSnapshot {
  const plotting = usePlottingStore.getState();
  const detour = detourEditor();
  const detourState = detourUi();
  const restriction = restrictionEditor();
  return {
    routeId: plotting.routeId,
    focusedRouteId: plotting.focusedRouteId,
    tool: plotting.tool,
    saving: plotting.saving,
    draftDirty: plotting.draftDirty,
    stopSelected: plotting.selection.type === "stop",
    searchActive: plotting.searchActive,
    detourOpen: detour !== null,
    detourEditId: detour?.editDetourId?.value ?? null,
    detourSaving: detourState.saving,
    detourTouched: detour !== null && detour.dirty,
    restrictionEditing: restriction.editing,
    restrictionMode: restriction.mode,
    restrictionDetourId: restriction.detourId,
    restrictionSaving: restriction.saving,
    restrictionDirty: restriction.editing && restriction.dirty,
    // (view.dirty is the open transaction's dirtiness; see restrictionEditor)
  };
}

export type ActiveEditor = "restriction" | "detour" | "plotting" | "none";

type EditorFlags = Pick<
  SessionSnapshot,
  "restrictionEditing" | "detourOpen" | "routeId"
>;
type SavingFlags = Pick<
  SessionSnapshot,
  "saving" | "detourSaving" | "restrictionSaving"
>;
type UndoFlags = EditorFlags & SavingFlags;

/**
 * Which editor owns the map and the keyboard. Precedence: the restriction
 * editor sits inside whichever path is focused, the detour editor owns the map
 * while open, the plotting editor owns it while a route is open.
 */
export function activeEditor(snapshot: EditorFlags): ActiveEditor {
  if (snapshot.restrictionEditing) return "restriction";
  if (snapshot.detourOpen) return "detour";
  if (snapshot.routeId !== null) return "plotting";
  return "none";
}

export type MapClickRoute =
  | { kind: "ignore" }
  | { kind: "pickRestrictionVertex"; target: "base" | "detour" }
  | { kind: "restrictionNoop" }
  | { kind: "detourClick" }
  | { kind: "clearSelection" }
  | { kind: "addStop" }
  | { kind: "none" };

/** Where one map click goes. */
export function mapClickRoute(snapshot: SessionSnapshot): MapClickRoute {
  // W2: the save owns the draft until it answers.
  if (snapshot.saving) return { kind: "ignore" };
  if (snapshot.restrictionEditing) {
    // R2: map clicks only ever pick while the store is in `picking`.
    if (snapshot.tool === "add" && snapshot.restrictionMode === "picking") {
      return {
        kind: "pickRestrictionVertex",
        target: snapshot.restrictionDetourId === null ? "base" : "detour",
      };
    }
    return { kind: "restrictionNoop" };
  }
  if (snapshot.detourOpen) {
    if (snapshot.tool === "add") return { kind: "detourClick" };
    if (snapshot.tool === "select") return { kind: "clearSelection" };
    return { kind: "none" };
  }
  if (snapshot.routeId === null) return { kind: "none" };
  if (snapshot.tool === "select") return { kind: "clearSelection" };
  if (snapshot.tool === "add") return { kind: "addStop" };
  return { kind: "none" };
}

export type UndoTarget = "detour" | "plotting" | "none";

/**
 * Which store an undo/redo acts on. Restrictions have no history — the
 * toolbar disables undo/redo in that mode (`docs/ADMIN.md` §5.4) — and any
 * save in flight locks the draft it is committing.
 */
export function undoTarget(snapshot: UndoFlags): UndoTarget {
  if (isSessionSaving(snapshot)) return "none";
  if (snapshot.restrictionEditing) return "none";
  if (snapshot.detourOpen) return "detour";
  if (snapshot.routeId === null) return "none";
  return "plotting";
}

export function redoTarget(snapshot: UndoFlags): UndoTarget {
  return undoTarget(snapshot);
}

export interface EscapeContext {
  /** A dialog rendered by a child owns the keyboard. */
  childDialog: boolean;
  /** A form field has focus and keeps Esc for itself. */
  formField: boolean;
  hasRoute: boolean;
  focused: boolean;
}

export type EscapeAction =
  | { kind: "ignore" }
  | { kind: "exitRestriction" }
  | { kind: "clearStopSelection" }
  | { kind: "closeDetour" }
  | { kind: "clearSearch" }
  | { kind: "closeRoute" }
  | { kind: "clearFocus" };

/**
 * The Esc order: child dialog → form field → restriction editor → detour stop
 * selection → detour close → search → close route → clear focus.
 */
export function escapeAction(
  snapshot: SessionSnapshot,
  context: EscapeContext,
): EscapeAction {
  if (context.childDialog || context.formField) return { kind: "ignore" };
  if (snapshot.restrictionEditing) return { kind: "exitRestriction" };
  if (snapshot.detourOpen) {
    if (snapshot.stopSelected) return { kind: "clearStopSelection" };
    return { kind: "closeDetour" };
  }
  if (snapshot.searchActive) return { kind: "clearSearch" };
  if (context.hasRoute) return { kind: "closeRoute" };
  if (context.focused) return { kind: "clearFocus" };
  return { kind: "ignore" };
}

/** True while any of the four stores has a write in flight. */
export function isSessionSaving(snapshot: SavingFlags): boolean {
  return snapshot.saving || snapshot.detourSaving || snapshot.restrictionSaving;
}

/** True when the session holds unsaved work (route, metadata, detour or restriction). */
export function isSessionDirty(
  snapshot: Pick<
    SessionSnapshot,
    "draftDirty" | "detourTouched" | "restrictionDirty"
  >,
  metaDirty = false,
): boolean {
  return (
    snapshot.draftDirty ||
    metaDirty ||
    snapshot.detourTouched ||
    snapshot.restrictionDirty
  );
}
