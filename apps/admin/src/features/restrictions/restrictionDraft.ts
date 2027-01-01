import type { RestrictionKind } from "@komyuter/shared";
import {
  dispatchSession,
  localId,
  restrictionEditor,
  sameEntityId,
  serverId,
  sessionState,
  useRestrictionUiStore,
} from "@/features/routes/workspace/editing";

/**
 * Keeps a typed restriction range attached to its Route/Direction.
 *
 * The storage format is unchanged from the pre-session editor (one
 * sessionStorage slot per route + direction), but the state it reads and
 * writes is the editing session's restriction editor, not a separate store.
 */
export interface SavedRestrictionDraft {
  routeId: string;
  directionId: string;
  selectedId: string | null;
  fromIndex: number | null;
  toIndex: number | null;
  mode: "picking" | "idle";
  kind: string;
  detourId: string | null;
  note: string;
  isActive: boolean;
}

export function restrictionDraftKey(routeId: string, directionId: string) {
  return `komyuter.restriction-draft.${routeId}.${directionId}`;
}

export interface RestrictionDraftTargets {
  restrictionIds: readonly string[] | null;
  detourIds: readonly string[] | null;
}

const UNKNOWN_TARGETS: RestrictionDraftTargets = {
  restrictionIds: null,
  detourIds: null,
};

export function takeRestrictionDraft(
  routeId: string,
  directionId: string,
): SavedRestrictionDraft | null {
  const key = restrictionDraftKey(routeId, directionId);
  const raw = sessionStorage.getItem(key);
  if (!raw) return null;
  sessionStorage.removeItem(key);
  try {
    return JSON.parse(raw) as SavedRestrictionDraft;
  } catch {
    return null;
  }
}

function applyRestoredValues(saved: SavedRestrictionDraft): void {
  if (saved.fromIndex !== null && saved.toIndex !== null) {
    dispatchSession({
      type: "SetRestrictionRange",
      fromIndex: saved.fromIndex,
      toIndex: saved.toIndex,
      at: Date.now(),
    });
  } else if (saved.fromIndex !== null) {
    dispatchSession({
      type: "PickRestrictionVertex",
      index: saved.fromIndex,
      at: Date.now(),
    });
  }
  dispatchSession({
    type: "SetRestrictionKind",
    kind: saved.kind as RestrictionKind,
    at: Date.now(),
  });
  dispatchSession({
    type: "SetRestrictionNote",
    note: saved.note,
    at: Date.now(),
  });
  dispatchSession({
    type: "SetRestrictionActive",
    isActive: saved.isActive,
    at: Date.now(),
  });
}

/**
 * Restores a saved draft into the session editor. Returns false when the
 * saved draft names a Restriction or Detour that no longer exists (L-13).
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
  const state = sessionState();
  if (state.status !== "open") return false;
  const session = state.session;
  if (session.transaction) {
    dispatchSession({ type: "CancelRestrictionEdit" });
  }
  const scopeDetourId = detourGone ? null : saved.detourId;
  useRestrictionUiStore.setState({
    active: true,
    scopeDetourId,
    discardPrompt: null,
    pendingAction: null,
  });
  if (saved.selectedId !== null) {
    const id = serverId(saved.selectedId);
    const exists = session.working.restrictions.some((restriction) =>
      sameEntityId(restriction.id, id),
    );
    if (!exists) return false;
    dispatchSession({
      type: "BeginRestrictionEdit",
      target: { kind: "existing", id },
      at: Date.now(),
    });
    if (saved.fromIndex === null || saved.toIndex === null) {
      dispatchSession({ type: "BeginRestrictionRerange", at: Date.now() });
      if (saved.fromIndex !== null) {
        dispatchSession({
          type: "PickRestrictionVertex",
          index: saved.fromIndex,
          at: Date.now(),
        });
      }
    }
    applyRestoredValues(saved);
    return true;
  }
  dispatchSession({
    type: "BeginRestrictionEdit",
    target: {
      kind: "new",
      id: localId(crypto.randomUUID()),
      scope:
        scopeDetourId === null
          ? { kind: "route" }
          : { kind: "detour", detourId: serverId(scopeDetourId) },
    },
    at: Date.now(),
  });
  applyRestoredValues(saved);
  return true;
}

export function persistRestrictionDraft(
  routeId: string,
  directionId: string,
): void {
  const view = restrictionEditor();
  if (!view.editing || !view.dirty) return;
  try {
    sessionStorage.setItem(
      restrictionDraftKey(routeId, directionId),
      JSON.stringify({
        routeId,
        directionId,
        selectedId: view.selectedId,
        fromIndex: view.fromIndex,
        toIndex: view.toIndex,
        mode: view.mode,
        kind: view.kind,
        detourId: view.detourId,
        note: view.note,
        isActive: view.isActive,
      } satisfies SavedRestrictionDraft),
    );
  } catch {
    // best-effort: quota or privacy mode must not break editing
  }
}
