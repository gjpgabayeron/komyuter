import {
  canRedo as plottingCanRedo,
  canUndo as plottingCanUndo,
} from "@/lib/plottingHistory";
import { usePlottingStore } from "@/lib/plottingStore";
import { useDetourStore } from "@/features/detours/detourStore";
import { useRestrictionEditor } from "@/features/routes/workspace/editing";
import { redoEditing, undoEditing } from "./commands";
import {
  activeEditor,
  isSessionSaving,
  type ActiveEditor,
  type SessionSnapshot,
} from "./snapshot";

export interface EditingSession {
  activeEditor: ActiveEditor;
  saving: boolean;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
}

/**
 * Reactive view of the editing session for components that render from it
 * (the toolbar's undo/redo readiness, the save button's disabled state). It
 * subscribes to primitives only, so it never re-renders on unrelated store
 * changes, and every decision comes from `snapshot.ts`.
 */
export function useEditingSession(): EditingSession {
  const routeId = usePlottingStore((s) => s.routeId);
  const saving = usePlottingStore((s) => s.saving);
  const history = usePlottingStore((s) => s.history);
  const detourOpen = useDetourStore((s) => s.open);
  const detourSaving = useDetourStore((s) => s.saving);
  const detourHasPast = useDetourStore((s) => s.past.length > 0);
  const detourHasFuture = useDetourStore((s) => s.future.length > 0);
  const restriction = useRestrictionEditor();
  const restrictionEditing = restriction.editing;
  const restrictionSaving = restriction.saving;

  const flags: Pick<
    SessionSnapshot,
    | "routeId"
    | "saving"
    | "detourOpen"
    | "detourSaving"
    | "restrictionEditing"
    | "restrictionSaving"
  > = {
    routeId,
    saving,
    detourOpen,
    detourSaving,
    restrictionEditing,
    restrictionSaving,
  };
  const editor = activeEditor(flags);
  const busy = isSessionSaving(flags);
  const canUndo =
    !busy &&
    (editor === "detour"
      ? detourHasPast
      : editor === "plotting"
        ? plottingCanUndo(history)
        : false);
  const canRedo =
    !busy &&
    (editor === "detour"
      ? detourHasFuture
      : editor === "plotting"
        ? plottingCanRedo(history)
        : false);

  return {
    activeEditor: editor,
    saving: busy,
    canUndo,
    canRedo,
    undo: undoEditing,
    redo: redoEditing,
  };
}
