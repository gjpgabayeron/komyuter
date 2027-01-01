import { projectPointOnPolyline } from "@komyuter/shared";
import {
  beginDetourEdit,
  beginDetourNew,
  detourEditor,
  openSession,
  restoreDetourDraft,
  sameEntityId,
  serializeSession,
  sessionState,
  type DetourAnchor,
  type DetourDraft,
  type SerializedSession,
} from "@/features/routes/workspace/editing";
import {
  clearDetourDraft,
  clearDetourDraftFor,
  loadDetourDraft,
  loadDetourDraftFor,
  saveDetourDraft,
  saveDetourDraftFor,
} from "@/lib/draft";

/**
 * Detour draft persistence (US4) on the editing session.
 *
 * The payload is the session serialization — the working document, its base
 * identity, the selection and the open preview (the detour draft being
 * composed) — stored in the same per-Account, per-Direction slot as before
 * (24 h TTL, a saved detour gets its own slot so switching cannot overwrite
 * it). Restore re-projects the anchors onto the live polyline before putting
 * the draft back into a fresh transaction, so a moved route cannot strand a
 * split or merge node off the base line (L-14).
 */

const CORRIDOR_METERS = 5000;

function draftKey(
  userId: string,
  directionId: string,
  editDetourId: string | null,
) {
  return { userId, directionId, editDetourId };
}

export function saveDetourSessionDraft(
  userId: string,
  directionId: string,
  editDetourId: string | null,
  payload: SerializedSession,
): void {
  const key = draftKey(userId, directionId, editDetourId);
  if (key.editDetourId) {
    saveDetourDraftFor(userId, directionId, key.editDetourId, payload);
  } else {
    saveDetourDraft(userId, directionId, payload);
  }
}

export function loadDetourSessionDraft(
  userId: string,
  directionId: string,
  editDetourId: string | null,
): SerializedSession | null {
  if (!userId) return null;
  return editDetourId
    ? loadDetourDraftFor<SerializedSession>(userId, directionId, editDetourId)
    : loadDetourDraft<SerializedSession>(userId, directionId);
}

export function clearDetourSessionDraft(
  userId: string,
  directionId: string,
  editDetourId: string | null,
): void {
  if (!userId) return;
  if (editDetourId) {
    clearDetourDraftFor(userId, directionId, editDetourId);
  } else {
    clearDetourDraft(userId, directionId);
  }
}

/** Mirrors the live session into the draft slot while a detour is dirty. */
export function persistDetourDraft(userId: string, directionId: string): void {
  const view = detourEditor();
  if (!view || !view.dirty || !userId) return;
  const session = openSession(sessionState());
  if (!session) return;
  saveDetourSessionDraft(
    userId,
    directionId,
    view.editDetourId?.value ?? null,
    serializeSession(session),
  );
}

function reproject(
  anchor: DetourAnchor | null,
  line: readonly [number, number][],
): DetourAnchor | null {
  if (!anchor) return null;
  const projected = projectPointOnPolyline(
    anchor.coordinate,
    line,
    CORRIDOR_METERS,
  );
  return projected
    ? {
        coordinate: projected.coordinate,
        index: projected.index,
        fraction: projected.fraction,
      }
    : null;
}

function restoredDraft(
  saved: DetourDraft,
  line: readonly [number, number][],
): DetourDraft {
  const entry = reproject(saved.entry, line);
  const exit = reproject(saved.exit, line);
  const mode = !entry ? "entry" : !exit ? "exit" : "waypoint";
  return { ...saved, entry, exit, mode };
}

/**
 * Puts a stored draft back into the session. False when the draft no longer
 * applies: no open document, another document, or a different base (the
 * server moved while the draft was stored).
 */
export function restoreDetourSessionDraft(saved: SerializedSession): boolean {
  const state = sessionState();
  const session = openSession(state);
  if (!session) return false;
  if (saved.documentId !== session.documentId) return false;
  if (saved.baseFingerprint !== session.base.fingerprint) return false;
  const stored = saved.preview.detourDraft;
  if (!stored) return false;
  const editId = stored.editId;
  if (
    editId &&
    !session.working.detours.some((d) => sameEntityId(d.id, editId))
  ) {
    return false;
  }
  const open = session.transaction
    ? detourEditor() !== null
    : editId
      ? beginDetourEdit(editId.value)
      : beginDetourNew();
  if (!open) return false;
  const live = openSession(sessionState());
  if (!live) return false;
  const draft = restoredDraft(stored, live.working.polyline.coordinates);
  if (draft.stops.some((stop) => stop.location.length !== 2)) return false;
  restoreDetourDraft(draft);
  return true;
}

/** Drops a stored draft without restoring it. */
export function discardDetourSessionDraft(
  userId: string,
  directionId: string,
  editDetourId: string | null,
): void {
  clearDetourSessionDraft(userId, directionId, editDetourId);
}
