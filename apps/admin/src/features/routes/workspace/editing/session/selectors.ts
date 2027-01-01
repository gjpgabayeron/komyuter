import { documentFingerprint } from "../document/fingerprint";
import {
  sameEntityId,
  type DirectionDocument,
  type Restriction,
} from "../document/types";
import type {
  EditingSession,
  Focus,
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

/** True when the open transaction changed the document or its draft. */
export function isTransactionDirty(session: EditingSession): boolean {
  const transaction = session.transaction;
  if (!transaction) return false;
  return (
    session.historyIndex !== transaction.startIndex ||
    restrictionDraftKey(session.preview.restrictionDraft) !==
      restrictionDraftKey(transaction.startDraft)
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
