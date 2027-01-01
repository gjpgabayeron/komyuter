import {
  canRedo as plottingCanRedo,
  canUndo as plottingCanUndo,
} from "@/lib/plottingHistory";
import { usePlottingStore } from "@/lib/plottingStore";
import {
  canRedo as sessionCanRedo,
  canUndo as sessionCanUndo,
  openSession,
  useDetourEditor,
  useDetourUiStore,
  useRestrictionEditor,
  useSessionStore,
} from "@/features/routes/workspace/editing";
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
 * changes, and every decision comes from `snapshot.ts`. The detour editor's
 * history is the editing session's own history (Phase 3).
 */
export function useEditingSession(): EditingSession {
  const routeId = usePlottingStore((s) => s.routeId);
  const saving = usePlottingStore((s) => s.saving);
  const history = usePlottingStore((s) => s.history);
  const detour = useDetourEditor();
  const detourSaving = useDetourUiStore((s) => s.saving);
  const session = useSessionStore((s) => openSession(s.session));
  const restriction = useRestrictionEditor();
  const restrictionEditing = restriction.editing;
  const restrictionSaving = restriction.saving;
  const detourOpen = detour !== null;
  const detourInTransaction = session !== null && session.transaction !== null;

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
      ? detourInTransaction && sessionCanUndo(session)
      : editor === "plotting"
        ? plottingCanUndo(history)
        : false);
  const canRedo =
    !busy &&
    (editor === "detour"
      ? detourInTransaction && sessionCanRedo(session)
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
