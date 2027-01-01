import { clearSelection } from "@/lib/selection";
import { usePlottingStore } from "@/lib/plottingStore";
import { hideDetourPreview } from "@/features/detours/detourPreview";
import type { Restriction } from "@komyuter/shared";
import {
  beginDetourEdit,
  beginDetourNew,
  closeDetourEditor,
  detourEditorEditId,
  dispatchSession,
  enterRestrictions as enterRestrictionsEditor,
  leaveRestrictionEditor as leaveRestrictionEditorCommand,
  requestExitRestriction,
  requestSelectRestriction as requestSelectRestrictionCommand,
  requestStartNewRestriction,
  resetDetourUi,
  resetRestrictionEditor,
  resetSessionStore,
} from "@/features/routes/workspace/editing";
import {
  escapeAction,
  readSessionSnapshot,
  redoTarget,
  undoTarget,
  type EscapeAction,
  type EscapeContext,
} from "./snapshot";

/**
 * The interim editing-session commands (the session-routing layer from the
 * pre-redesign branch). The restriction and detour editors now live in the
 * editing session; these commands translate UI requests into session commands
 * and the plotting store until phase 4 migrates it.
 */

/** Leaves the restriction editor through its discard guard, then runs `after`. */
export function leaveRestrictionEditor(after?: () => void): boolean {
  return leaveRestrictionEditorCommand(after);
}

export function openDetourEdit(detourId: string): void {
  leaveRestrictionEditor(() => {
    usePlottingStore.getState().setSelection(clearSelection);
    beginDetourEdit(detourId);
  });
}

export function openDetourNew(): void {
  leaveRestrictionEditor(() => {
    usePlottingStore.getState().setSelection(clearSelection);
    beginDetourNew();
  });
}

export function closeDetour(): void {
  closeDetourEditor();
}

export function enterRestrictions(): void {
  usePlottingStore.getState().setTool("select");
  enterRestrictionsEditor(detourEditorEditId() ?? null);
}

export function exitRestrictions(): void {
  usePlottingStore.getState().setTool("select");
  requestExitRestriction();
}

export function startNewRestriction(): void {
  requestStartNewRestriction();
}

export function requestSelectRestriction(restriction: Restriction): void {
  requestSelectRestrictionCommand(restriction);
}

export function undoEditing(): void {
  const snapshot = readSessionSnapshot();
  switch (undoTarget(snapshot)) {
    case "detour":
      dispatchSession({ type: "Undo" });
      break;
    case "plotting":
      usePlottingStore.getState().undo();
      break;
    case "none":
      break;
  }
}

export function redoEditing(): void {
  const snapshot = readSessionSnapshot();
  switch (redoTarget(snapshot)) {
    case "detour":
      dispatchSession({ type: "Redo" });
      break;
    case "plotting":
      usePlottingStore.getState().redo();
      break;
    case "none":
      break;
  }
}

export function runEscape(context: EscapeContext): EscapeAction["kind"] {
  const action = escapeAction(readSessionSnapshot(), context);
  switch (action.kind) {
    case "exitRestriction":
      requestExitRestriction();
      break;
    case "clearStopSelection":
      usePlottingStore.getState().setSelection(clearSelection);
      break;
    case "closeDetour":
      closeDetourEditor();
      break;
    case "clearSearch":
      usePlottingStore.getState().clearSearchSession();
      break;
    case "clearFocus":
      usePlottingStore.getState().setFocusedRouteId(null);
      break;
    case "closeRoute":
    case "ignore":
      break;
  }
  return action.kind;
}

export function closeAllEditors(): void {
  if (detourEditorEditId() !== undefined) closeDetourEditor();
  hideDetourPreview();
  resetRestrictionEditor();
}

export function resetEditingSession(): void {
  usePlottingStore.getState().reset();
  resetDetourUi(false);
  hideDetourPreview();
  resetRestrictionEditor(true);
  resetSessionStore();
}
