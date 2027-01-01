/**
 * The editing session controller — one module that owns "which editor is
 * live" across the plotting, detour, detour-preview and restriction stores:
 * the precedence (`activeEditor`), where a map click goes (`mapClickRoute`),
 * the Esc order (`escapeAction`), undo/redo routing (`undoTarget`), save
 * gating (`isSessionDirty` / `isSessionSaving`) and the transitions between
 * editors (`commands.ts`).
 */
export {
  activeEditor,
  escapeAction,
  isSessionDirty,
  isSessionSaving,
  mapClickRoute,
  readSessionSnapshot,
  redoTarget,
  undoTarget,
  type ActiveEditor,
  type EscapeAction,
  type EscapeContext,
  type MapClickRoute,
  type SessionSnapshot,
  type UndoTarget,
} from "./snapshot";
export {
  closeAllEditors,
  closeDetour,
  enterRestrictions,
  exitRestrictions,
  leaveRestrictionEditor,
  openDetourEdit,
  openDetourNew,
  redoEditing,
  requestSelectRestriction,
  resetEditingSession,
  runEscape,
  startNewRestriction,
  undoEditing,
} from "./commands";
export { useEditingSession, type EditingSession } from "./hooks";
