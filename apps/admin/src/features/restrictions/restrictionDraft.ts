import { useRestrictionStore } from "./restrictionStore";

/** M25/R2/R5: a dirty restriction range is not a route Draft; Back/unmount
 *  would drop it silently. Session storage keeps it for this tab and route. */
export interface SavedRestrictionDraft {
  routeId: string;
  directionId: string;
  /** R5: the saved row this range edits. Without it a restored re-range takes
   *  the create path and duplicates the restriction. */
  selectedId: string | null;
  fromIndex: number | null;
  toIndex: number | null;
  mode: "picking" | "idle";
  kind: string;
  detourId: string | null;
  note: string;
  isActive: boolean;
}

export const restrictionDraftKey = (routeId: string, directionId: string) =>
  `komyuter.restriction-draft.${routeId}.${directionId}`;

/** Reads and consumes the saved range for this Route/Direction. */
export function takeRestrictionDraft(
  routeId: string,
  directionId: string,
): SavedRestrictionDraft | null {
  try {
    const raw = window.sessionStorage.getItem(
      restrictionDraftKey(routeId, directionId),
    );
    if (!raw) return null;
    window.sessionStorage.removeItem(restrictionDraftKey(routeId, directionId));
    return JSON.parse(raw) as SavedRestrictionDraft;
  } catch {
    return null;
  }
}

/** Applies a saved range, preserving the restriction identity (R5). */
export function restoreRestrictionDraft(saved: SavedRestrictionDraft): void {
  useRestrictionStore.getState().enter();
  useRestrictionStore.setState({
    dirty: true,
    selectedId: saved.selectedId ?? null,
    fromIndex: saved.fromIndex,
    toIndex: saved.toIndex,
    mode: saved.fromIndex === null ? "picking" : saved.mode,
    kind: saved.kind as never,
    detourId: saved.detourId,
    note: saved.note,
    isActive: saved.isActive,
  });
}

/** Persists the live dirty range under the captured Route/Direction. */
export function persistRestrictionDraft(
  routeId: string,
  directionId: string,
): void {
  const state = useRestrictionStore.getState();
  if (!state.editing || !state.dirty) return;
  try {
    const saved: SavedRestrictionDraft = {
      routeId,
      directionId,
      selectedId: state.selectedId,
      fromIndex: state.fromIndex,
      toIndex: state.toIndex,
      mode: state.mode,
      kind: state.kind,
      detourId: state.detourId,
      note: state.note,
      isActive: state.isActive,
    };
    window.sessionStorage.setItem(
      restrictionDraftKey(routeId, directionId),
      JSON.stringify(saved),
    );
  } catch {
    // Session storage is best-effort; the in-app leave guard still covers
    // navigation paths that can show a dialog.
  }
}
