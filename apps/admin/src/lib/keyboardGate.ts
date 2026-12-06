/**
 * Whether a workspace keystroke belongs to a dialog rather than the editor.
 *
 * Two kinds of plate can own the keyboard: the provider's own dialogs (leave
 * confirm, conflict resolver, deleted Direction), whose open state the hook
 * already exposes, and dialogs a child renders (route or stop delete, a menu),
 * which are only visible in the DOM. Undo and redo must stand down for both —
 * otherwise a keystroke edits the draft behind a plate the operator is reading.
 */
const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]';

export function dialogOwnsKeyboard(
  providerDialogOpen: boolean,
  scope: Document,
): boolean {
  return providerDialogOpen || scope.querySelector(DIALOG_SELECTOR) !== null;
}
