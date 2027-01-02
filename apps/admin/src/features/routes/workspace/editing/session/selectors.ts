import { diffDocuments } from "../document/diff";
import { documentFingerprint } from "../document/fingerprint";
import {
  sameEntityId,
  type DirectionDocument,
  type Restriction,
} from "../document/types";
import type {
  DetourDraft,
  EditingSession,
  Focus,
  PreviewState,
  RestrictionDraft,
  SessionState,
} from "./types";

/** Derived questions about a session — never stored as flags. */

export function openSession(state: SessionState): EditingSession | null {
  return state.status === "open" ? state.session : null;
}

/** The single answer to "is the working copy different from the base?". */
export function isDirty(session: EditingSession): boolean {
  return documentFingerprint(session.working) !== session.base.fingerprint;
}

/**
 * Whether the Direction itself (stops, polyline, connections, label) changed,
 * ignoring Route metadata, detours and restrictions. This is what the old
 * store called `draftDirty`: a metadata-only edit must not trigger a Direction
 * write (W7/H-A).
 */
export function isDirectionDirty(session: EditingSession): boolean {
  const patch = diffDocuments(session.base.document, session.working);
  return (
    patch.direction !== null ||
    patch.stops.reordered ||
    patch.stops.creates.length > 0 ||
    patch.stops.updates.length > 0 ||
    patch.stops.deletes.length > 0
  );
}

/** Canonical key of a preview restriction draft (fixed field order). */
export function restrictionDraftKey(draft: RestrictionDraft | null): string {
  if (!draft) return "null";
  return JSON.stringify([
    draft.id.kind,
    draft.id.value,
    draft.scope.kind === "route"
      ? ["route"]
      : ["detour", draft.scope.detourId.kind, draft.scope.detourId.value],
    draft.fromIndex,
    draft.toIndex,
    draft.kind,
    draft.note,
    draft.isActive,
  ]);
}

/** Canonical key of a preview detour draft (fixed field order). */
export function detourDraftKey(draft: DetourDraft | null): string {
  if (!draft) return "null";
  return JSON.stringify([
    draft.id.kind,
    draft.id.value,
    draft.editId ? [draft.editId.kind, draft.editId.value] : null,
    draft.mode,
    draft.entry ? [draft.entry.index, draft.entry.fraction] : null,
    draft.exit ? [draft.exit.index, draft.exit.fraction] : null,
    draft.stops.map((stop) => [
      stop.id.kind,
      stop.id.value,
      stop.name,
      stop.type,
      stop.location,
      stop.isGuaranteedService,
      stop.landmarkHint,
      stop.notes,
    ]),
    draft.loopState.status,
    draft.loopState.status === "none"
      ? null
      : [
          draft.loopState.entryKey,
          draft.loopState.exitKey,
          draft.loopState.stopsKey,
        ],
    draft.label,
    draft.commuterInstruction,
    draft.driverInstruction,
    draft.isActive,
    draft.additionalDistanceMeters,
    draft.refusal ? [draft.refusal.kind] : null,
    draft.composeError,
    draft.selectedStopId
      ? [draft.selectedStopId.kind, draft.selectedStopId.value]
      : null,
  ]);
}

/** Canonical key of the whole preview (drafts + pending range). */
export function previewKey(preview: PreviewState): string {
  return JSON.stringify([
    restrictionDraftKey(preview.restrictionDraft),
    preview.pendingRange
      ? [preview.pendingRange.fromIndex, preview.pendingRange.toIndex]
      : null,
    detourDraftKey(preview.detourDraft),
  ]);
}

export function emptyPreview(): PreviewState {
  return { restrictionDraft: null, pendingRange: null, detourDraft: null };
}

/**
 * Canonical key of the detour draft's CONTENT: what the operator authored.
 * Transient preview state (a refusal, a compose error, the selected stop, the
 * loop's build status) is deliberately excluded, so a refused map tap never
 * makes a clean composition look dirty (parity with the old `isPristine`).
 */
export function detourDraftContentKey(draft: DetourDraft | null): string {
  if (!draft) return "null";
  return JSON.stringify([
    draft.editId ? [draft.editId.kind, draft.editId.value] : null,
    draft.entry ? [draft.entry.coordinate[0], draft.entry.coordinate[1]] : null,
    draft.exit ? [draft.exit.coordinate[0], draft.exit.coordinate[1]] : null,
    draft.stops.map((stop) => [
      stop.id.kind,
      stop.id.value,
      stop.name,
      stop.type,
      stop.location,
      stop.isGuaranteedService,
      stop.landmarkHint,
      stop.notes,
    ]),
    draft.label,
    draft.commuterInstruction,
    draft.driverInstruction,
    draft.isActive,
  ]);
}

/** True when the open transaction changed the document or its preview. */
export function isTransactionDirty(session: EditingSession): boolean {
  const transaction = session.transaction;
  if (!transaction) return false;
  const start = transaction.startPreview;
  return (
    session.historyIndex !== transaction.startIndex ||
    restrictionDraftKey(session.preview.restrictionDraft) !==
      restrictionDraftKey(start.restrictionDraft) ||
    detourDraftContentKey(session.preview.detourDraft) !==
      detourDraftContentKey(start.detourDraft) ||
    JSON.stringify(session.preview.pendingRange) !==
      JSON.stringify(start.pendingRange)
  );
}

export function canUndo(session: EditingSession): boolean {
  const floor = session.transaction ? session.transaction.startIndex : 0;
  return session.historyIndex > floor;
}

export function canRedo(session: EditingSession): boolean {
  return session.historyIndex < session.history.length - 1;
}

export function focusedRestriction(
  session: EditingSession,
): Restriction | null {
  const focused = session.focused;
  if (!focused || focused.kind !== "restriction") return null;
  return (
    session.working.restrictions.find((restriction) =>
      sameEntityId(restriction.id, focused.id),
    ) ?? null
  );
}

/** Clears a focus that no longer names an entity in the document. */
export function reconcileFocus(
  document: DirectionDocument,
  focus: Focus | null,
): Focus | null {
  if (!focus) return null;
  switch (focus.kind) {
    case "restriction":
      return document.restrictions.some((entity) =>
        sameEntityId(entity.id, focus.id),
      )
        ? focus
        : null;
    case "detour":
      return document.detours.some((entity) =>
        sameEntityId(entity.id, focus.id),
      )
        ? focus
        : null;
    case "stop":
      return document.stops.some((entity) => sameEntityId(entity.id, focus.id))
        ? focus
        : null;
    case "waypoint": {
      const detour = document.detours.find((entity) =>
        sameEntityId(entity.id, focus.detourId),
      );
      if (!detour) return null;
      return detour.stops.some((entity) => sameEntityId(entity.id, focus.id))
        ? focus
        : null;
    }
    case "detourAnchor":
      return document.detours.some((entity) =>
        sameEntityId(entity.id, focus.detourId),
      )
        ? focus
        : null;
    case "vertex":
      return focus.index >= 0 &&
        focus.index < document.polyline.coordinates.length
        ? focus
        : null;
  }
}
