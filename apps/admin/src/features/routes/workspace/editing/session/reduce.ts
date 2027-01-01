import { diffDocuments } from "../document/diff";
import { documentFingerprint } from "../document/fingerprint";
import {
  entityIdKey,
  sameEntityId,
  type DirectionDocument,
  type EntityId,
  type Restriction,
  type RestrictionScope,
} from "../document/types";
import { acceptsResult, serializeSession } from "./effects";
import {
  focusedRestriction,
  isDirty,
  isTransactionDirty,
  reconcileFocus,
} from "./selectors";
import {
  DEFAULT_RESTRICTION_KIND,
  HISTORY_LIMIT,
  TEXT_COALESCE_MS,
  type EditingSession,
  type HistoryEntry,
  type ReduceResult,
  type RestrictionDraft,
  type SaveOutcome,
  type Selection,
  type SessionEffect,
  type SessionIntent,
  type SessionState,
  type Transaction,
} from "./types";

/**
 * The editing session reducer (ADR-0039).
 *
 * `reduce(state, intent)` is pure: it returns the next state plus data
 * effects. Phase 0 covers the restriction editor (existing and new) — the
 * detour and plotting intents join in phases 3 and 4. The reducer owns every
 * precedence decision (transaction bounds, undo/redo, Escape, save gating,
 * epoch ownership) so no consumer keeps its own chain.
 */

const NO_EFFECTS: readonly SessionEffect[] = [];
const NONE_SELECTION: Selection = { kind: "none" };

function openResult(
  session: EditingSession,
  effects: readonly SessionEffect[] = NO_EFFECTS,
): ReduceResult {
  return { state: { status: "open", session }, effects };
}

function openUnchanged(session: EditingSession): ReduceResult {
  return openResult(session);
}

function draftEffects(
  prev: EditingSession,
  next: EditingSession,
): readonly SessionEffect[] {
  if (documentFingerprint(prev.working) === documentFingerprint(next.working)) {
    return NO_EFFECTS;
  }
  return isDirty(next)
    ? [
        {
          type: "persistDraft",
          documentId: next.documentId,
          payload: serializeSession(next),
        },
      ]
    : [{ type: "clearDraft", documentId: next.documentId }];
}

interface ChangeOptions {
  readonly label: string;
  readonly at: number;
  readonly coalesceKey?: string;
  readonly selection?: Selection;
}

/**
 * Records a document change as one history entry (or coalesces it into the
 * top entry for the same key within `TEXT_COALESCE_MS`), trims the history to
 * `HISTORY_LIMIT` and keeps an open transaction's start index aligned with
 * the trim. Never coalesces into the transaction's start snapshot, so cancel
 * can always roll back to it.
 */
function pushChange(
  session: EditingSession,
  document: DirectionDocument,
  options: ChangeOptions,
): { session: EditingSession; effects: readonly SessionEffect[] } {
  const selection = options.selection ?? session.selection;
  if (documentFingerprint(document) === documentFingerprint(session.working)) {
    return {
      session:
        selection === session.selection ? session : { ...session, selection },
      effects: NO_EFFECTS,
    };
  }
  const top = session.history[session.historyIndex];
  const floor = session.transaction ? session.transaction.startIndex : -1;
  const canCoalesce =
    options.coalesceKey !== undefined &&
    top !== undefined &&
    top.coalesceKey === options.coalesceKey &&
    session.historyIndex > floor &&
    options.at - top.at <= TEXT_COALESCE_MS;
  let history: HistoryEntry[];
  let historyIndex: number;
  let transaction = session.transaction;
  if (canCoalesce) {
    history = session.history.slice();
    history[session.historyIndex] = {
      ...top,
      document,
      at: options.at,
      selection,
    };
    historyIndex = session.historyIndex;
  } else {
    history = session.history.slice(0, session.historyIndex + 1);
    history.push({
      document,
      label: options.label,
      coalesceKey: options.coalesceKey,
      at: options.at,
      selection,
    });
    let dropped = 0;
    if (history.length > HISTORY_LIMIT) {
      dropped = history.length - HISTORY_LIMIT;
      history = history.slice(dropped);
    }
    historyIndex = history.length - 1;
    if (dropped > 0 && transaction) {
      transaction = {
        ...transaction,
        startIndex: Math.max(0, transaction.startIndex - dropped),
      };
    }
  }
  const next: EditingSession = {
    ...session,
    working: document,
    history,
    historyIndex,
    transaction,
    selection,
  };
  return { session: next, effects: draftEffects(session, next) };
}

function replaceRestriction(
  document: DirectionDocument,
  restriction: Restriction,
): DirectionDocument {
  return {
    ...document,
    restrictions: document.restrictions.map((candidate) =>
      sameEntityId(candidate.id, restriction.id) ? restriction : candidate,
    ),
  };
}

function openDocument(
  state: SessionState,
  document: DirectionDocument,
  at: number,
): ReduceResult {
  const epoch =
    (state.status === "closed" ? state.epoch : state.session.epoch) + 1;
  const session: EditingSession = {
    documentId: document.id,
    epoch,
    base: { document, fingerprint: documentFingerprint(document) },
    working: document,
    history: [
      { document, label: "Open document", at, selection: NONE_SELECTION },
    ],
    historyIndex: 0,
    transaction: null,
    armedTool: "select",
    focused: null,
    selection: NONE_SELECTION,
    preview: { restrictionDraft: null },
    snap: { status: "idle" },
    save: { status: "idle" },
  };
  return openResult(session);
}

function beginRestrictionEdit(
  session: EditingSession,
  target:
    | { readonly kind: "existing"; readonly id: EntityId }
    | {
        readonly kind: "new";
        readonly id: EntityId;
        readonly scope: RestrictionScope;
      },
): ReduceResult {
  if (session.transaction) return openUnchanged(session);
  if (target.kind === "existing") {
    const exists = session.working.restrictions.some((restriction) =>
      sameEntityId(restriction.id, target.id),
    );
    if (!exists) return openUnchanged(session);
    const transaction: Transaction = {
      label: "Edit restriction",
      startIndex: session.historyIndex,
      startDraft: null,
    };
    return openResult({
      ...session,
      transaction,
      armedTool: "pickRestrictionRange",
      focused: { kind: "restriction", id: target.id },
      selection: { kind: "restriction", id: target.id },
      preview: { restrictionDraft: null },
    });
  }
  const draft: RestrictionDraft = {
    id: target.id,
    scope: target.scope,
    fromIndex: null,
    toIndex: null,
    kind: DEFAULT_RESTRICTION_KIND,
    note: null,
    isActive: true,
  };
  const transaction: Transaction = {
    label: "Add restriction",
    startIndex: session.historyIndex,
    startDraft: draft,
  };
  return openResult({
    ...session,
    transaction,
    armedTool: "pickRestrictionRange",
    focused: { kind: "restriction", id: target.id },
    selection: { kind: "restriction", id: target.id },
    preview: { restrictionDraft: draft },
  });
}

function updateRestrictionDraft(
  session: EditingSession,
  update: (draft: RestrictionDraft) => RestrictionDraft,
): ReduceResult {
  const draft = session.preview.restrictionDraft;
  if (!draft) return openUnchanged(session);
  return openResult({
    ...session,
    preview: { restrictionDraft: update(draft) },
  });
}

function mutateFocusedRestriction(
  session: EditingSession,
  update: (restriction: Restriction) => Restriction,
  options: ChangeOptions,
): ReduceResult {
  if (!session.transaction) return openUnchanged(session);
  const restriction = focusedRestriction(session);
  if (!restriction) return openUnchanged(session);
  const nextDocument = replaceRestriction(session.working, update(restriction));
  const changed = pushChange(session, nextDocument, options);
  return openResult(changed.session, changed.effects);
}

function setRestrictionRange(
  session: EditingSession,
  fromIndex: number,
  toIndex: number,
  at: number,
): ReduceResult {
  if (!session.transaction) return openUnchanged(session);
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0
  ) {
    return openUnchanged(session);
  }
  if (session.preview.restrictionDraft) {
    return updateRestrictionDraft(session, (draft) => ({
      ...draft,
      fromIndex,
      toIndex,
    }));
  }
  return mutateFocusedRestriction(
    session,
    (restriction) => ({ ...restriction, fromIndex, toIndex }),
    {
      label: "Restriction range",
      at,
      coalesceKey: `${restrictionKeyPrefix(session)}:range`,
    },
  );
}

function restrictionKeyPrefix(session: EditingSession): string {
  const focused = session.focused;
  if (!focused || focused.kind !== "restriction") return "restriction";
  return `restriction:${entityIdKey(focused.id)}`;
}

function commitRestrictionEdit(
  session: EditingSession,
  at: number,
): ReduceResult {
  const transaction = session.transaction;
  if (!transaction) return openUnchanged(session);
  const draft = session.preview.restrictionDraft;
  if (draft) {
    if (draft.fromIndex === null || draft.toIndex === null) {
      return openUnchanged(session);
    }
    const entity: Restriction = {
      id: draft.id,
      scope: draft.scope,
      fromIndex: draft.fromIndex,
      toIndex: draft.toIndex,
      kind: draft.kind,
      note: draft.note,
      isActive: draft.isActive,
    };
    const nextDocument: DirectionDocument = {
      ...session.working,
      restrictions: [...session.working.restrictions, entity],
    };
    const selection: Selection = { kind: "restriction", id: entity.id };
    const closed: EditingSession = {
      ...session,
      transaction: null,
      focused: null,
      armedTool: "select",
      preview: { restrictionDraft: null },
      selection,
    };
    const changed = pushChange(closed, nextDocument, {
      label: "Add restriction",
      at,
      selection,
    });
    return openResult(changed.session, changed.effects);
  }
  const restriction = focusedRestriction(session);
  const selection: Selection = restriction
    ? { kind: "restriction", id: restriction.id }
    : NONE_SELECTION;
  return openResult({
    ...session,
    transaction: null,
    focused: null,
    armedTool: "select",
    preview: { restrictionDraft: null },
    selection,
  });
}

function cancelRestrictionEdit(session: EditingSession): ReduceResult {
  const transaction = session.transaction;
  if (!transaction) return openUnchanged(session);
  const startEntry = session.history[transaction.startIndex];
  const history = session.history.slice(0, transaction.startIndex + 1);
  const next: EditingSession = {
    ...session,
    working: startEntry.document,
    history,
    historyIndex: transaction.startIndex,
    transaction: null,
    armedTool: "select",
    focused: null,
    selection: NONE_SELECTION,
    preview: { restrictionDraft: null },
  };
  return openResult(next, draftEffects(session, next));
}

function stepHistory(session: EditingSession, delta: -1 | 1): ReduceResult {
  const floor = session.transaction ? session.transaction.startIndex : 0;
  const index = session.historyIndex + delta;
  if (index < floor || index >= session.history.length) {
    return openUnchanged(session);
  }
  const entry = session.history[index];
  const next: EditingSession = {
    ...session,
    historyIndex: index,
    working: entry.document,
    selection: entry.selection,
    focused: reconcileFocus(entry.document, session.focused),
  };
  return openResult(next, draftEffects(session, next));
}

function escape(
  session: EditingSession,
  dialogOpen: boolean,
  formField: boolean,
): ReduceResult {
  if (dialogOpen || formField) return openUnchanged(session);
  if (!session.transaction) {
    return openResult(session, [{ type: "escapeUnhandled" }]);
  }
  if (isTransactionDirty(session)) {
    return openResult(session, [
      { type: "confirmDiscardTransaction", label: session.transaction.label },
    ]);
  }
  return cancelRestrictionEdit(session);
}

function saveRequested(session: EditingSession): ReduceResult {
  if (session.save.status === "saving") return openUnchanged(session);
  const patch = diffDocuments(session.base.document, session.working);
  if (patch.isEmpty) return openUnchanged(session);
  const next: EditingSession = {
    ...session,
    save: {
      status: "saving",
      step: "start",
      savedIndex: session.historyIndex,
      savedFingerprint: documentFingerprint(session.working),
    },
  };
  return openResult(next, [
    {
      type: "save",
      documentId: session.documentId,
      patch,
      baseVersion: session.base.document.version,
    },
  ]);
}

function saveResult(
  session: EditingSession,
  epoch: number,
  outcome: SaveOutcome,
): ReduceResult {
  if (!acceptsResult(session.epoch, { epoch })) return openUnchanged(session);
  if (session.save.status !== "saving") return openUnchanged(session);
  const saving = session.save;
  if (outcome.status === "failed") {
    return openResult({
      ...session,
      save: { status: "failed", reason: outcome.reason },
    });
  }
  if (outcome.status === "conflict") {
    return openResult({
      ...session,
      save: { status: "conflict", conflictVersion: outcome.conflictVersion },
    });
  }
  const savedDocument = outcome.document;
  const history = session.history.slice();
  const savedEntry = history[saving.savedIndex];
  if (savedEntry) {
    history[saving.savedIndex] = { ...savedEntry, document: savedDocument };
  }
  const working =
    session.historyIndex === saving.savedIndex
      ? savedDocument
      : session.working;
  const next: EditingSession = {
    ...session,
    base: {
      document: savedDocument,
      fingerprint: documentFingerprint(savedDocument),
    },
    working,
    history,
    save: { status: "idle" },
  };
  // The base moved: a clean session clears its draft even though the working
  // content did not change; edits made while saving stay dirty and persist.
  const effects: SessionEffect[] = isDirty(next)
    ? [
        {
          type: "persistDraft",
          documentId: next.documentId,
          payload: serializeSession(next),
        },
      ]
    : [{ type: "clearDraft", documentId: next.documentId }];
  return openResult(next, effects);
}

/**
 * `reduce` keeps the state reference stable for a no-op: when the intent did
 * not change the session, the input state is returned as-is (so callers can
 * compare references, and React selectors do not re-render).
 */
export function reduce(
  state: SessionState,
  intent: SessionIntent,
): ReduceResult {
  const result = dispatch(state, intent);
  if (
    state.status === "open" &&
    result.state.status === "open" &&
    result.state.session === state.session
  ) {
    return { state, effects: result.effects };
  }
  return result;
}

function dispatch(state: SessionState, intent: SessionIntent): ReduceResult {
  if (intent.type === "OpenDocument") {
    return openDocument(state, intent.document, intent.at);
  }
  if (intent.type === "CloseDocument") {
    if (state.status === "closed") return { state, effects: NO_EFFECTS };
    return {
      state: { status: "closed", epoch: state.session.epoch + 1 },
      effects: NO_EFFECTS,
    };
  }
  if (state.status === "closed") return { state, effects: NO_EFFECTS };
  const session = state.session;
  switch (intent.type) {
    case "BeginRestrictionEdit":
      return beginRestrictionEdit(session, intent.target);
    case "SetRestrictionRange":
      return setRestrictionRange(
        session,
        intent.fromIndex,
        intent.toIndex,
        intent.at,
      );
    case "SetRestrictionKind":
      if (session.preview.restrictionDraft) {
        return updateRestrictionDraft(session, (draft) => ({
          ...draft,
          kind: intent.kind,
        }));
      }
      return mutateFocusedRestriction(
        session,
        (restriction) => ({ ...restriction, kind: intent.kind }),
        {
          label: "Restriction kind",
          at: intent.at,
          coalesceKey: `${restrictionKeyPrefix(session)}:kind`,
        },
      );
    case "SetRestrictionNote":
      if (session.preview.restrictionDraft) {
        return updateRestrictionDraft(session, (draft) => ({
          ...draft,
          note: intent.note,
        }));
      }
      return mutateFocusedRestriction(
        session,
        (restriction) => ({ ...restriction, note: intent.note }),
        {
          label: "Restriction note",
          at: intent.at,
          coalesceKey: `${restrictionKeyPrefix(session)}:note`,
        },
      );
    case "SetRestrictionActive":
      if (session.preview.restrictionDraft) {
        return updateRestrictionDraft(session, (draft) => ({
          ...draft,
          isActive: intent.isActive,
        }));
      }
      return mutateFocusedRestriction(
        session,
        (restriction) => ({ ...restriction, isActive: intent.isActive }),
        {
          label: "Restriction active",
          at: intent.at,
          coalesceKey: `${restrictionKeyPrefix(session)}:active`,
        },
      );
    case "CommitRestrictionEdit":
      return commitRestrictionEdit(session, intent.at);
    case "CancelRestrictionEdit":
      return cancelRestrictionEdit(session);
    case "Undo":
      return stepHistory(session, -1);
    case "Redo":
      return stepHistory(session, 1);
    case "Escape":
      return escape(session, intent.dialogOpen, intent.formField);
    case "SaveRequested":
      return saveRequested(session);
    case "SaveResult":
      return saveResult(session, intent.epoch, intent.outcome);
  }
}
