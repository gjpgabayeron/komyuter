import { clearSelection } from "@/lib/selection";
import { usePlottingStore } from "@/lib/plottingStore";
import { useDetourPreviewStore } from "@/features/detours/detourPreviewStore";
import {
  useDetourStore,
  type DetourTarget,
} from "@/features/detours/detourStore";
import type { Detour as DetourEntity, Restriction } from "@komyuter/shared";
import {
  enterRestrictions as enterRestrictionsEditor,
  leaveRestrictionEditor as leaveRestrictionEditorCommand,
  requestExitRestriction,
  requestSelectRestriction as requestSelectRestrictionCommand,
  requestStartNewRestriction,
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
 * pre-redesign branch). The restriction editor's state now lives in the
 * editing session; these commands translate UI requests into the restriction
 * editor adapter and the detour/plotting stores until phases 3–4 migrate them.
 */

/** Leaves the restriction editor through its discard guard, then runs `after`. */
export function leaveRestrictionEditor(after?: () => void): boolean {
  return leaveRestrictionEditorCommand(after);
}

export function openDetourEdit(
  detour: DetourEntity,
  target: DetourTarget,
): void {
  leaveRestrictionEditor(() => {
    usePlottingStore.getState().setSelection(clearSelection);
    useDetourStore.getState().openEdit(detour, target);
  });
}

export function openDetourNew(target: DetourTarget): void {
  leaveRestrictionEditor(() => {
    usePlottingStore.getState().setSelection(clearSelection);
    useDetourStore.getState().openNew(target);
  });
}

export function closeDetour(): void {
  useDetourStore.getState().close();
}

export function enterRestrictions(): void {
  const detour = useDetourStore.getState();
  usePlottingStore.getState().setTool("select");
  enterRestrictionsEditor(detour.open ? detour.editDetourId : null);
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
      useDetourStore.getState().undo();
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
      useDetourStore.getState().redo();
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
      useDetourStore.getState().close();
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
  if (useDetourStore.getState().open) useDetourStore.getState().close();
  useDetourPreviewStore.getState().hide();
  resetRestrictionEditor();
}

export function resetEditingSession(): void {
  usePlottingStore.getState().reset();
  useDetourStore.getState().reset();
  useDetourPreviewStore.getState().hide();
  resetRestrictionEditor(true);
  resetSessionStore();
}
