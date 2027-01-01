import { clearSelection } from "@/lib/selection";
import { usePlottingStore } from "@/lib/plottingStore";
import { useDetourPreviewStore } from "@/features/detours/detourPreviewStore";
import {
  useDetourStore,
  type DetourTarget,
} from "@/features/detours/detourStore";
import type { DetourEntity } from "@/features/routes/routesApi";
import type { Restriction } from "@komyuter/shared";
import { useRestrictionStore } from "@/features/restrictions/restrictionStore";
import {
  escapeAction,
  readSessionSnapshot,
  redoTarget,
  undoTarget,
  type EscapeAction,
  type EscapeContext,
} from "./snapshot";

/**
 * The store transitions of the editing session. Nothing here decides
 * precedence — that is `snapshot.ts` — these are the only places a consumer
 * crosses from one editor to another.
 */

/**
 * Leaves the restriction editor through its own guard (`requestExit`): a
 * dirty range raises the discard prompt and `after` runs once the operator
 * confirms. Returns false when the transition was refused (a restriction save
 * is in flight), so a caller can keep the session where it is.
 */
export function leaveRestrictionEditor(after?: () => void): boolean {
  const restriction = useRestrictionStore.getState();
  if (!restriction.editing) {
    after?.();
    return true;
  }
  if (restriction.saving) return false;
  restriction.requestExit(after);
  return true;
}

/** Opens a saved alternative for editing, leaving the restriction editor first. */
export function openDetourEdit(
  detour: DetourEntity,
  target: DetourTarget,
): void {
  leaveRestrictionEditor(() => {
    usePlottingStore.getState().setSelection(clearSelection);
    useDetourStore.getState().openEdit(detour, target);
  });
}

/** Starts a new alternative route, leaving the restriction editor first. */
export function openDetourNew(target: DetourTarget): void {
  leaveRestrictionEditor(() => {
    usePlottingStore.getState().setSelection(clearSelection);
    useDetourStore.getState().openNew(target);
  });
}

export function closeDetour(): void {
  useDetourStore.getState().close();
}

/** Enters Restrictions mode for the focused path (the detour being edited, or Main). */
export function enterRestrictions(): void {
  const detour = useDetourStore.getState();
  usePlottingStore.getState().setTool("select");
  useRestrictionStore
    .getState()
    .enter(detour.open ? detour.editDetourId : null);
}

/** Leaves Restrictions mode through the discard guard. */
export function exitRestrictions(): void {
  usePlottingStore.getState().setTool("select");
  useRestrictionStore.getState().requestExit();
}

export function startNewRestriction(): void {
  useRestrictionStore.getState().requestStartNew();
}

export function requestSelectRestriction(restriction: Restriction): void {
  useRestrictionStore.getState().requestSelect(restriction);
}

/** Undoes one step of whichever editor is live; a no-op when none can undo. */
export function undoEditing(): void {
  switch (undoTarget(readSessionSnapshot())) {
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
  switch (redoTarget(readSessionSnapshot())) {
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

/**
 * Runs the Esc order. Returns the action taken; `closeRoute` is returned to
 * the page because the leave confirmation lives in the provider.
 */
export function runEscape(context: EscapeContext): EscapeAction["kind"] {
  const action = escapeAction(readSessionSnapshot(), context);
  switch (action.kind) {
    case "exitRestriction":
      useRestrictionStore.getState().requestExit();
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

/** Closes every editor that belongs to the Route being left (route switch). */
export function closeAllEditors(): void {
  if (useDetourStore.getState().open) useDetourStore.getState().close();
  // RA-06: a preview pins one saved alternative; it cannot outlive its Route.
  useDetourPreviewStore.getState().hide();
  useRestrictionStore.getState().exit();
}

/** Full session reset (sign-out): every store and every view preference. */
export function resetEditingSession(): void {
  usePlottingStore.getState().reset();
  useDetourStore.getState().reset();
  useDetourPreviewStore.getState().hide();
  useRestrictionStore.getState().reset();
}
