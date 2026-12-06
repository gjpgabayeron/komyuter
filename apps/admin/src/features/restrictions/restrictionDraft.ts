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

/**
 * What the server currently holds, for validating a restored range. `null`
 * means "not known yet" and validates nothing: a range must not be thrown away
 * merely because the lists have not loaded.
 */
export interface RestrictionDraftTargets {
  restrictionIds: readonly string[] | null;
  detourIds: readonly string[] | null;
}

const UNKNOWN_TARGETS: RestrictionDraftTargets = {
  restrictionIds: null,
  detourIds: null,
};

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

/**
 * Applies a saved range, preserving the restriction identity (R5).
 *
 * L-13: the range outlives the rows it names. If the Restriction it edits has
 * since been deleted, the range edits nothing and must not be restored — it
 * would take the create path and duplicate the very range that was removed.
 * A deleted Detour only costs the link, so the range survives without it.
 *
 * Returns false when nothing was restored.
 */
export function restoreRestrictionDraft(
  saved: SavedRestrictionDraft,
  targets: RestrictionDraftTargets = UNKNOWN_TARGETS,
): boolean {
  if (
    saved.selectedId !== null &&
    targets.restrictionIds !== null &&
    !targets.restrictionIds.includes(saved.selectedId)
  ) {
    return false;
  }
  const detourGone =
    saved.detourId !== null &&
    targets.detourIds !== null &&
    !targets.detourIds.includes(saved.detourId);
  useRestrictionStore.getState().enter();
  useRestrictionStore.setState({
    dirty: true,
    selectedId: saved.selectedId ?? null,
    fromIndex: saved.fromIndex,
    toIndex: saved.toIndex,
    mode: saved.fromIndex === null ? "picking" : saved.mode,
    kind: saved.kind as never,
    detourId: detourGone ? null : saved.detourId,
    note: saved.note,
    isActive: saved.isActive,
  });
  return true;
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
