import {
  checkDetourAnchors,
  polylineDistanceMeters,
  projectPointOnPolyline,
  type GeoLineString,
} from "@komyuter/shared";
import { replacedArcLengthMeters } from "@/lib/coords";
import { diffDocuments } from "../document/diff";
import { documentFingerprint } from "../document/fingerprint";
import {
  entityIdKey,
  localId,
  sameEntityId,
  type Detour,
  type DetourStop,
  type DirectionDocument,
  type EntityId,
  type LonLat,
  type Polyline,
  type Restriction,
  type RestrictionScope,
  type RouteMeta,
  type StopLink,
} from "../document/types";
import { acceptsResult, serializeSession } from "./effects";
import {
  emptyPreview,
  focusedRestriction,
  isDirty,
  isTransactionDirty,
  previewKey,
  reconcileFocus,
} from "./selectors";
import {
  DEFAULT_RESTRICTION_KIND,
  HISTORY_LIMIT,
  TEXT_COALESCE_MS,
  type DetourAnchor,
  type DetourDraft,
  type DetourLoopKeys,
  type DetourLoopState,
  type DetourStopPatch,
  type EditingSession,
  type HistoryEntry,
  type PreviewState,
  type ReduceResult,
  type RestrictionDraft,
  type SaveOutcome,
  type Selection,
  type SerializedSession,
  type SnapStatus,
  type StopPatch,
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

interface PushTarget {
  readonly document?: DirectionDocument;
  readonly preview?: PreviewState;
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
function isDocument(
  target: DirectionDocument | PushTarget,
): target is DirectionDocument {
  return "restrictions" in target;
}

function pushChange(
  session: EditingSession,
  target: DirectionDocument | PushTarget,
  options: ChangeOptions,
): { session: EditingSession; effects: readonly SessionEffect[] } {
  const selection = options.selection ?? session.selection;
  const change: PushTarget = isDocument(target) ? { document: target } : target;
  const document = change.document ?? session.working;
  const preview = change.preview ?? session.preview;
  const unchanged =
    documentFingerprint(document) === documentFingerprint(session.working) &&
    previewKey(preview) === previewKey(session.preview);
  if (unchanged) {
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
      preview,
      at: options.at,
      selection,
    };
    historyIndex = session.historyIndex;
  } else {
    history = session.history.slice(0, session.historyIndex + 1);
    history.push({
      document,
      preview,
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
    preview,
    history,
    historyIndex,
    transaction,
    selection,
    lastError: null,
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
      {
        document,
        preview: emptyPreview(),
        label: "Open document",
        at,
        selection: NONE_SELECTION,
      },
    ],
    historyIndex: 0,
    transaction: null,
    armedTool: "select",
    focused: null,
    selection: NONE_SELECTION,
    preview: emptyPreview(),
    lastError: null,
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
      startPreview: emptyPreview(),
    };
    return openResult({
      ...session,
      transaction,
      armedTool: "pickRestrictionRange",
      focused: { kind: "restriction", id: target.id },
      selection: { kind: "restriction", id: target.id },
      preview: emptyPreview(),
      lastError: null,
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
    startPreview: { ...emptyPreview(), restrictionDraft: draft },
  };
  return openResult({
    ...session,
    transaction,
    armedTool: "pickRestrictionRange",
    focused: { kind: "restriction", id: target.id },
    selection: { kind: "restriction", id: target.id },
    preview: { ...emptyPreview(), restrictionDraft: draft },
    lastError: null,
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
    preview: { ...emptyPreview(), restrictionDraft: update(draft) },
    lastError: null,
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

function normalizeIndexRange(
  fromIndex: number,
  toIndex: number,
): { fromIndex: number; toIndex: number } {
  return fromIndex <= toIndex
    ? { fromIndex, toIndex }
    : { fromIndex: toIndex, toIndex: fromIndex };
}

function upsertRestriction(
  document: DirectionDocument,
  restriction: Restriction,
): DirectionDocument {
  const exists = document.restrictions.some((candidate) =>
    sameEntityId(candidate.id, restriction.id),
  );
  return exists
    ? replaceRestriction(document, restriction)
    : {
        ...document,
        restrictions: [...document.restrictions, restriction],
      };
}

function pickRestrictionVertex(
  session: EditingSession,
  index: number,
  at: number,
): ReduceResult {
  if (!session.transaction) return openUnchanged(session);
  if (!Number.isInteger(index) || index < 0) return openUnchanged(session);
  const draft = session.preview.restrictionDraft;
  if (draft) {
    if (draft.fromIndex === null) {
      return openResult({
        ...session,
        lastError: null,
        preview: {
          ...emptyPreview(),
          restrictionDraft: { ...draft, fromIndex: index, toIndex: null },
          pendingRange: null,
        },
      });
    }
    if (draft.toIndex === null) {
      if (index === draft.fromIndex) {
        return openResult({
          ...session,
          lastError: "Pick a second, different point.",
        });
      }
      return openResult({
        ...session,
        lastError: null,
        preview: {
          ...emptyPreview(),
          restrictionDraft: {
            ...draft,
            ...normalizeIndexRange(draft.fromIndex, index),
          },
          pendingRange: null,
        },
      });
    }
    return openUnchanged(session);
  }
  const pending = session.preview.pendingRange;
  if (!pending) return openUnchanged(session);
  if (pending.fromIndex === null) {
    return openResult({
      ...session,
      lastError: null,
      preview: {
        ...emptyPreview(),
        restrictionDraft: null,
        pendingRange: { fromIndex: index, toIndex: null },
      },
    });
  }
  if (pending.toIndex === null) {
    if (index === pending.fromIndex) {
      return openResult({
        ...session,
        lastError: "Pick a second, different point.",
      });
    }
    const restriction = focusedRestriction(session);
    if (!restriction) return openUnchanged(session);
    const changed = pushChange(
      {
        ...session,
        preview: emptyPreview(),
        lastError: null,
      },
      replaceRestriction(session.working, {
        ...restriction,
        ...normalizeIndexRange(pending.fromIndex, index),
      }),
      {
        label: "Restriction range",
        at,
        coalesceKey: `${restrictionKeyPrefix(session)}:range`,
      },
    );
    return openResult(changed.session, changed.effects);
  }
  return openUnchanged(session);
}

function beginRestrictionRerange(session: EditingSession): ReduceResult {
  if (!session.transaction) return openUnchanged(session);
  if (session.preview.restrictionDraft) return openUnchanged(session);
  const restriction = focusedRestriction(session);
  if (!restriction) return openUnchanged(session);
  return openResult({
    ...session,
    armedTool: "pickRestrictionRange",
    lastError: null,
    preview: {
      ...emptyPreview(),
      pendingRange: { fromIndex: null, toIndex: null },
    },
  });
}

function moveRestrictionEndpoint(
  session: EditingSession,
  role: "from" | "to",
  index: number,
  at: number,
): ReduceResult {
  if (!session.transaction) return openUnchanged(session);
  if (!Number.isInteger(index) || index < 0) return openUnchanged(session);
  const draft = session.preview.restrictionDraft;
  if (draft) {
    const moved =
      role === "from"
        ? { ...draft, fromIndex: index }
        : { ...draft, toIndex: index };
    const next =
      moved.fromIndex !== null && moved.toIndex !== null
        ? { ...moved, ...normalizeIndexRange(moved.fromIndex, moved.toIndex) }
        : moved;
    return openResult({
      ...session,
      lastError: null,
      preview: { ...emptyPreview(), restrictionDraft: next },
    });
  }
  const pending = session.preview.pendingRange;
  if (pending) {
    const moved =
      role === "from"
        ? { ...pending, fromIndex: index }
        : { ...pending, toIndex: index };
    if (moved.fromIndex === null || moved.toIndex === null) {
      return openResult({
        ...session,
        lastError: null,
        preview: { ...emptyPreview(), pendingRange: moved },
      });
    }
    const restriction = focusedRestriction(session);
    if (!restriction) return openUnchanged(session);
    const changed = pushChange(
      {
        ...session,
        preview: emptyPreview(),
        lastError: null,
      },
      replaceRestriction(session.working, {
        ...restriction,
        ...normalizeIndexRange(moved.fromIndex, moved.toIndex),
      }),
      {
        label: "Restriction range",
        at,
        coalesceKey: `${restrictionKeyPrefix(session)}:range`,
      },
    );
    return openResult(changed.session, changed.effects);
  }
  const restriction = focusedRestriction(session);
  if (!restriction) return openUnchanged(session);
  const fromIndex = role === "from" ? index : restriction.fromIndex;
  const toIndex = role === "to" ? index : restriction.toIndex;
  const changed = pushChange(
    session,
    replaceRestriction(session.working, {
      ...restriction,
      ...normalizeIndexRange(fromIndex, toIndex),
    }),
    {
      label: "Restriction range",
      at,
      coalesceKey: `${restrictionKeyPrefix(session)}:range`,
    },
  );
  return openResult(changed.session, changed.effects);
}

function syncRestriction(
  session: EditingSession,
  restriction: Restriction,
): ReduceResult {
  const working = upsertRestriction(session.working, restriction);
  const baseDocument = upsertRestriction(session.base.document, restriction);
  if (
    documentFingerprint(working) === documentFingerprint(session.working) &&
    documentFingerprint(baseDocument) ===
      documentFingerprint(session.base.document)
  ) {
    return openUnchanged(session);
  }
  const history = session.history.slice();
  const top = history[session.historyIndex];
  if (top) history[session.historyIndex] = { ...top, document: working };
  return openResult({
    ...session,
    working,
    base: {
      document: baseDocument,
      fingerprint: documentFingerprint(baseDocument),
    },
    history,
  });
}

/**
 * Applies the saved restriction to the working and base documents, closes the
 * transaction and clears the draft. Temporary Phase 2 bridge: the save hook
 * still persists one restriction at a time, so the base moves by that one
 * entity; Phase 4 replaces this with `SaveResult(document)`.
 */
function markRestrictionSaved(
  session: EditingSession,
  restriction: Restriction,
  at: number,
): ReduceResult {
  const working = upsertRestriction(session.working, restriction);
  const baseDocument = upsertRestriction(session.base.document, restriction);
  const selection: Selection = { kind: "restriction", id: restriction.id };
  const cleared: EditingSession = {
    ...session,
    transaction: null,
    armedTool: "select",
    focused: null,
    selection,
    preview: emptyPreview(),
    lastError: null,
    save: { status: "idle" },
    base: {
      document: baseDocument,
      fingerprint: documentFingerprint(baseDocument),
    },
  };
  const changed = pushChange(cleared, working, {
    label: "Save restriction",
    at,
    selection,
  });
  return openResult(
    changed.session,
    changed.effects.length > 0
      ? changed.effects
      : [{ type: "clearDraft", documentId: session.documentId }],
  );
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
      preview: emptyPreview(),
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
    preview: emptyPreview(),
    lastError: null,
    selection,
  });
}

function cancelTransaction(session: EditingSession): ReduceResult {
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
    preview: startEntry.preview,
    lastError: null,
  };
  return openResult(next, [
    ...draftEffects(session, next),
    ...pendingLoopEffects(next),
  ]);
}

function stepHistory(session: EditingSession, delta: -1 | 1): ReduceResult {
  const floor = session.transaction ? session.transaction.startIndex : 0;
  const index = session.historyIndex + delta;
  if (index < floor || index >= session.history.length) {
    return openUnchanged(session);
  }
  const entry = session.history[index];
  // Stepping back onto the transaction's start snapshot restores the preview
  // the transaction opened with (the draft being edited), not the pre-open
  // history entry's preview — otherwise undo would close the open editor.
  const atTransactionStart =
    session.transaction !== null && index === session.transaction.startIndex;
  const next: EditingSession = {
    ...session,
    historyIndex: index,
    working: entry.document,
    preview: atTransactionStart
      ? session.transaction!.startPreview
      : entry.preview,
    selection: entry.selection,
    focused: reconcileFocus(entry.document, session.focused),
  };
  return openResult(next, [
    ...draftEffects(session, next),
    ...pendingLoopEffects(next),
  ]);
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
  return cancelTransaction(session);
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
const COMPOSE_OFF_ROUTE =
  "That point is too far from the route — place the split/merge node near it.";
const SPLIT_ORDER_ERROR = "The split must stay before the merge on the route.";
const MERGE_ORDER_ERROR = "The merge must stay after the split on the route.";
const DETOUR_CORRIDOR_METERS = 5000;

function anchorKey(anchor: DetourAnchor | null): string {
  return anchor ? `${anchor.coordinate[0]},${anchor.coordinate[1]}` : "";
}

function stopsKey(stops: readonly DetourStop[]): string {
  return stops
    .map(
      (stop) =>
        `${stop.id.kind}:${stop.id.value}@${stop.location[0]},${stop.location[1]}`,
    )
    .join("|");
}

/** The loop-effect keys for a composition (exported for tests and adapters). */
export function detourLoopKeys(
  entry: DetourAnchor | null,
  exit: DetourAnchor | null,
  stops: readonly DetourStop[],
): DetourLoopKeys {
  return loopKeys(entry, exit, stops);
}

function loopKeys(
  entry: DetourAnchor | null,
  exit: DetourAnchor | null,
  stops: readonly DetourStop[],
): DetourLoopKeys {
  return {
    entryKey: anchorKey(entry),
    exitKey: anchorKey(exit),
    stopsKey: stopsKey(stops),
  };
}

function toAnchor(projected: {
  coordinate: LonLat;
  index: number;
  fraction: number;
}): DetourAnchor {
  return {
    coordinate: projected.coordinate,
    index: projected.index,
    fraction: projected.fraction,
  };
}

function buildingLoop(
  entry: DetourAnchor,
  exit: DetourAnchor,
  stops: readonly DetourStop[],
): DetourLoopState {
  return { status: "building", ...loopKeys(entry, exit, stops) };
}

function asLine(coordinates: readonly LonLat[]): GeoLineString {
  return { type: "LineString", coordinates: [...coordinates] };
}

function loopEffects(
  session: EditingSession,
  draft: DetourDraft,
): readonly SessionEffect[] {
  if (!draft.entry || !draft.exit) return NO_EFFECTS;
  const keys = loopKeys(draft.entry, draft.exit, draft.stops);
  return [
    {
      type: "buildDetourLoop",
      documentId: session.documentId,
      detourId: draft.id,
      coordinates: [
        draft.entry.coordinate,
        ...draft.stops.map((stop) => stop.location),
        draft.exit.coordinate,
      ],
      entryKey: keys.entryKey,
      exitKey: keys.exitKey,
      stopsKey: keys.stopsKey,
    },
  ];
}

function pendingLoopEffects(session: EditingSession): readonly SessionEffect[] {
  const draft = session.preview.detourDraft;
  if (!draft || draft.loopState.status !== "building") return NO_EFFECTS;
  return loopEffects(session, draft);
}

function detourDraftOf(session: EditingSession): DetourDraft | null {
  return session.transaction ? session.preview.detourDraft : null;
}

function updateDetourPreview(
  session: EditingSession,
  draft: DetourDraft,
  options: ChangeOptions,
  withLoopEffect: boolean,
): ReduceResult {
  const preview: PreviewState = { ...session.preview, detourDraft: draft };
  const changed = pushChange(session, { preview }, options);
  const effects = withLoopEffect
    ? [...changed.effects, ...loopEffects(session, draft)]
    : changed.effects;
  return openResult(changed.session, effects);
}

function transientDetourPreview(
  session: EditingSession,
  draft: DetourDraft,
): ReduceResult {
  return openResult({
    ...session,
    preview: { ...session.preview, detourDraft: draft },
    lastError: null,
  });
}

function beginDetourEdit(
  session: EditingSession,
  target:
    | { readonly kind: "new"; readonly id: EntityId }
    | { readonly kind: "existing"; readonly id: EntityId },
): ReduceResult {
  if (session.transaction) return openUnchanged(session);
  const baseLine = session.working.polyline;
  if (target.kind === "existing") {
    const detour = session.working.detours.find((candidate) =>
      sameEntityId(candidate.id, target.id),
    );
    if (!detour) return openUnchanged(session);
    const entry = projectPointOnPolyline(
      detour.entry,
      baseLine.coordinates,
      DETOUR_CORRIDOR_METERS,
    );
    const exit = projectPointOnPolyline(
      detour.exit,
      baseLine.coordinates,
      DETOUR_CORRIDOR_METERS,
    );
    const mode = !entry ? "entry" : !exit ? "exit" : "waypoint";
    const entryAnchor = entry ? toAnchor(entry) : null;
    const exitAnchor = exit ? toAnchor(exit) : null;
    const keys = loopKeys(entryAnchor, exitAnchor, detour.stops);
    const loopState: DetourLoopState =
      mode === "waypoint"
        ? { status: "ready", ...keys, loop: detour.polyline, warning: null }
        : { status: "none" };
    const additional =
      mode === "waypoint" && entry && exit
        ? Math.round(
            Math.max(
              0,
              polylineDistanceMeters(asLine(detour.polyline.coordinates)) -
                replacedArcLengthMeters(
                  asLine(baseLine.coordinates),
                  entry,
                  exit,
                ),
            ),
          )
        : null;
    const draft: DetourDraft = {
      id: detour.id,
      editId: detour.id,
      baseline: detour,
      startIndex: session.historyIndex,
      mode,
      entry: entryAnchor,
      exit: exitAnchor,
      stops: detour.stops,
      loopState,
      label: detour.label,
      commuterInstruction: detour.commuterInstruction,
      driverInstruction: detour.driverInstruction ?? "",
      isActive: detour.isActive,
      additionalDistanceMeters: additional,
      refusal: null,
      composeError:
        mode === "waypoint"
          ? null
          : "The route moved; place the split and merge again.",
      selectedStopId: null,
    };
    const openedPreview: PreviewState = {
      ...session.preview,
      detourDraft: draft,
    };
    return openResult({
      ...session,
      transaction: {
        label: "Edit detour",
        startIndex: session.historyIndex,
        startPreview: openedPreview,
      },
      armedTool: "placeDetourAnchor",
      focused: { kind: "detour", id: detour.id },
      selection: { kind: "detour", id: detour.id },
      lastError: null,
      preview: openedPreview,
    });
  }
  const draft: DetourDraft = {
    id: target.id,
    editId: null,
    baseline: null,
    startIndex: session.historyIndex,
    mode: "entry",
    entry: null,
    exit: null,
    stops: [],
    loopState: { status: "none" },
    label: `Detour ${session.working.detours.length + 1}`,
    commuterInstruction: "",
    driverInstruction: "",
    isActive: true,
    additionalDistanceMeters: null,
    refusal: null,
    composeError: null,
    selectedStopId: null,
  };
  const openedPreview: PreviewState = {
    ...session.preview,
    detourDraft: draft,
  };
  return openResult({
    ...session,
    transaction: {
      label: "Add detour",
      startIndex: session.historyIndex,
      startPreview: openedPreview,
    },
    armedTool: "placeDetourAnchor",
    focused: { kind: "detour", id: target.id },
    selection: { kind: "detour", id: target.id },
    lastError: null,
    preview: openedPreview,
  });
}

function detourMapClick(
  session: EditingSession,
  point: LonLat,
  at: number,
): ReduceResult {
  const draft = detourDraftOf(session);
  if (!draft) return openUnchanged(session);
  const projected = projectPointOnPolyline(
    point,
    session.working.polyline.coordinates,
    DETOUR_CORRIDOR_METERS,
  );
  if (draft.mode !== "waypoint" && !projected) {
    return transientDetourPreview(session, {
      ...draft,
      composeError: COMPOSE_OFF_ROUTE,
    });
  }
  if (draft.mode === "entry") {
    if (!projected) return openUnchanged(session);
    const next: DetourDraft = {
      ...draft,
      entry: toAnchor(projected),
      mode: "exit",
      refusal: null,
      composeError: null,
      loopState: { status: "none" },
      additionalDistanceMeters: null,
    };
    return updateDetourPreview(
      session,
      next,
      { label: "Detour split", at },
      false,
    );
  }
  if (draft.mode === "exit") {
    if (!draft.entry || !projected) return openUnchanged(session);
    const exit = toAnchor(projected);
    const behind =
      projected.index < draft.entry.index ||
      (projected.index === draft.entry.index &&
        projected.fraction <= draft.entry.fraction);
    if (behind) {
      return transientDetourPreview(session, {
        ...draft,
        refusal: {
          kind: "order",
          entryIndex: draft.entry.index,
          exitIndex: projected.index,
          exitProjection: exit,
        },
        composeError: null,
      });
    }
    if (!checkDetourAnchors(draft.entry.coordinate, exit.coordinate).ok) {
      return transientDetourPreview(session, {
        ...draft,
        refusal: { kind: "degenerate" },
        composeError: null,
      });
    }
    const next: DetourDraft = {
      ...draft,
      exit,
      mode: "waypoint",
      refusal: null,
      composeError: null,
      loopState: buildingLoop(draft.entry, exit, draft.stops),
      additionalDistanceMeters: null,
    };
    return updateDetourPreview(
      session,
      next,
      { label: "Detour merge", at },
      true,
    );
  }
  const stops: DetourStop[] = [
    ...draft.stops,
    {
      id: localId(
        `detour-stop-${session.epoch}-${session.historyIndex + 1}-${draft.stops.length + 1}`,
      ),
      name: `Stop ${draft.stops.length + 1}`,
      type: "waiting_area",
      location: point,
      isGuaranteedService: false,
      landmarkHint: null,
      notes: null,
    },
  ];
  const commuterInstruction =
    draft.editId === null && draft.commuterInstruction === ""
      ? "Take the detour"
      : draft.commuterInstruction;
  const next: DetourDraft = {
    ...draft,
    stops,
    commuterInstruction,
    selectedStopId: null,
    refusal: null,
    composeError: null,
    loopState:
      draft.entry && draft.exit
        ? buildingLoop(draft.entry, draft.exit, stops)
        : draft.loopState,
    additionalDistanceMeters: null,
  };
  return updateDetourPreview(session, next, { label: "Detour stop", at }, true);
}

function swapDetourEntryExit(
  session: EditingSession,
  at: number,
): ReduceResult {
  const draft = detourDraftOf(session);
  if (!draft || draft.refusal?.kind !== "order") return openUnchanged(session);
  const entry = draft.refusal.exitProjection;
  const exit = draft.entry;
  if (!exit) return openUnchanged(session);
  const next: DetourDraft = {
    ...draft,
    entry,
    exit,
    mode: "waypoint",
    refusal: null,
    composeError: null,
    loopState: buildingLoop(entry, exit, draft.stops),
    additionalDistanceMeters: null,
  };
  return updateDetourPreview(
    session,
    next,
    { label: "Detour split and merge", at },
    true,
  );
}

function moveDetourAnchor(
  session: EditingSession,
  anchor: "entry" | "exit",
  point: LonLat,
  at: number,
): ReduceResult {
  const draft = detourDraftOf(session);
  if (!draft) return openUnchanged(session);
  const projected = projectPointOnPolyline(
    point,
    session.working.polyline.coordinates,
    DETOUR_CORRIDOR_METERS,
  );
  if (!projected) return openUnchanged(session);
  const moved = toAnchor(projected);
  if (anchor === "entry") {
    if (!draft.entry) return openUnchanged(session);
    if (
      draft.exit &&
      (moved.index > draft.exit.index ||
        (moved.index === draft.exit.index &&
          moved.fraction >= draft.exit.fraction))
    ) {
      return transientDetourPreview(session, {
        ...draft,
        composeError: SPLIT_ORDER_ERROR,
      });
    }
    if (
      draft.exit &&
      !checkDetourAnchors(moved.coordinate, draft.exit.coordinate).ok
    ) {
      return transientDetourPreview(session, {
        ...draft,
        refusal: { kind: "degenerate" },
        composeError: null,
      });
    }
    const next: DetourDraft = {
      ...draft,
      entry: moved,
      refusal: null,
      composeError: null,
      loopState: draft.exit
        ? buildingLoop(moved, draft.exit, draft.stops)
        : draft.loopState,
      additionalDistanceMeters: null,
    };
    return updateDetourPreview(
      session,
      next,
      { label: "Detour split", at, coalesceKey: "detour:anchor:entry" },
      true,
    );
  }
  if (!draft.exit) return openUnchanged(session);
  if (
    draft.entry &&
    (moved.index < draft.entry.index ||
      (moved.index === draft.entry.index &&
        moved.fraction <= draft.entry.fraction))
  ) {
    return transientDetourPreview(session, {
      ...draft,
      composeError: MERGE_ORDER_ERROR,
    });
  }
  if (
    draft.entry &&
    !checkDetourAnchors(draft.entry.coordinate, moved.coordinate).ok
  ) {
    return transientDetourPreview(session, {
      ...draft,
      refusal: { kind: "degenerate" },
      composeError: null,
    });
  }
  const next: DetourDraft = {
    ...draft,
    exit: moved,
    refusal: null,
    composeError: null,
    loopState: draft.entry
      ? buildingLoop(draft.entry, moved, draft.stops)
      : draft.loopState,
    additionalDistanceMeters: null,
  };
  return updateDetourPreview(
    session,
    next,
    { label: "Detour merge", at, coalesceKey: "detour:anchor:exit" },
    true,
  );
}

function updateDetourStop(
  session: EditingSession,
  id: EntityId,
  patch: DetourStopPatch,
  at: number,
): ReduceResult {
  const draft = detourDraftOf(session);
  if (!draft) return openUnchanged(session);
  const index = draft.stops.findIndex((stop) => sameEntityId(stop.id, id));
  if (index === -1) return openUnchanged(session);
  const stop = draft.stops[index];
  const nextStop: DetourStop = {
    ...stop,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.type !== undefined ? { type: patch.type } : {}),
    ...(patch.isGuaranteedService !== undefined
      ? { isGuaranteedService: patch.isGuaranteedService }
      : {}),
    ...(patch.landmarkHint !== undefined
      ? { landmarkHint: patch.landmarkHint }
      : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
  };
  const stops = draft.stops.map((candidate, i) =>
    i === index ? nextStop : candidate,
  );
  const textField =
    patch.name !== undefined
      ? "name"
      : patch.landmarkHint !== undefined
        ? "landmarkHint"
        : patch.notes !== undefined
          ? "notes"
          : undefined;
  const coalesceKey = textField
    ? `detour:stop:${entityIdKey(id)}:${textField}`
    : undefined;
  return updateDetourPreview(
    session,
    { ...draft, stops },
    { label: "Detour stop", at, coalesceKey },
    false,
  );
}

function moveDetourStop(
  session: EditingSession,
  id: EntityId,
  point: LonLat,
  at: number,
): ReduceResult {
  const draft = detourDraftOf(session);
  if (!draft) return openUnchanged(session);
  if (!draft.stops.some((stop) => sameEntityId(stop.id, id))) {
    return openUnchanged(session);
  }
  const stops = draft.stops.map((stop) =>
    sameEntityId(stop.id, id) ? { ...stop, location: point } : stop,
  );
  const next: DetourDraft = {
    ...draft,
    stops,
    loopState:
      draft.entry && draft.exit
        ? buildingLoop(draft.entry, draft.exit, stops)
        : draft.loopState,
  };
  return updateDetourPreview(
    session,
    next,
    {
      label: "Detour stop",
      at,
      coalesceKey: `detour:stop:${entityIdKey(id)}:move`,
    },
    true,
  );
}

function removeDetourStop(
  session: EditingSession,
  id: EntityId,
  at: number,
): ReduceResult {
  const draft = detourDraftOf(session);
  if (!draft) return openUnchanged(session);
  if (!draft.stops.some((stop) => sameEntityId(stop.id, id))) {
    return openUnchanged(session);
  }
  const stops = draft.stops.filter((stop) => !sameEntityId(stop.id, id));
  const next: DetourDraft = {
    ...draft,
    stops,
    selectedStopId:
      draft.selectedStopId && sameEntityId(draft.selectedStopId, id)
        ? null
        : draft.selectedStopId,
    loopState:
      draft.entry && draft.exit
        ? buildingLoop(draft.entry, draft.exit, stops)
        : draft.loopState,
  };
  return updateDetourPreview(session, next, { label: "Detour stop", at }, true);
}

function selectDetourStop(
  session: EditingSession,
  id: EntityId | null,
): ReduceResult {
  const draft = detourDraftOf(session);
  if (!draft) return openUnchanged(session);
  return transientDetourPreview(session, { ...draft, selectedStopId: id });
}

function setDetourText(
  session: EditingSession,
  field: "label" | "commuterInstruction" | "driverInstruction",
  value: string,
  at: number,
): ReduceResult {
  const draft = detourDraftOf(session);
  if (!draft) return openUnchanged(session);
  if (draft[field] === value) return openUnchanged(session);
  const next: DetourDraft = { ...draft, [field]: value };
  const label =
    field === "label"
      ? "Detour label"
      : field === "commuterInstruction"
        ? "Detour instruction"
        : "Driver instruction";
  const coalesceKey =
    field === "label"
      ? "detour:label"
      : field === "commuterInstruction"
        ? "detour:commuter"
        : "detour:driver";
  return updateDetourPreview(session, next, { label, at, coalesceKey }, false);
}

function setDetourActive(
  session: EditingSession,
  isActive: boolean,
  at: number,
): ReduceResult {
  const draft = detourDraftOf(session);
  if (!draft || draft.isActive === isActive) return openUnchanged(session);
  return updateDetourPreview(
    session,
    { ...draft, isActive },
    { label: "Detour active", at },
    false,
  );
}

function detourLoopBuilt(
  session: EditingSession,
  intent: Extract<SessionIntent, { type: "DetourLoopBuilt" }>,
): ReduceResult {
  if (!acceptsResult(session.epoch, { epoch: intent.epoch })) {
    return openUnchanged(session);
  }
  const draft = detourDraftOf(session);
  if (!draft || !sameEntityId(draft.id, intent.detourId)) {
    return openUnchanged(session);
  }
  const state = draft.loopState;
  if (state.status !== "building") return openUnchanged(session);
  if (
    state.entryKey !== intent.entryKey ||
    state.exitKey !== intent.exitKey ||
    state.stopsKey !== intent.stopsKey
  ) {
    return openUnchanged(session);
  }
  if (!draft.entry || !draft.exit) return openUnchanged(session);
  const loop: Polyline = { coordinates: intent.loop.coordinates };
  const additional = Math.round(
    Math.max(
      0,
      polylineDistanceMeters(asLine(loop.coordinates)) -
        replacedArcLengthMeters(
          asLine(session.working.polyline.coordinates),
          draft.entry,
          draft.exit,
        ),
    ),
  );
  const next: DetourDraft = {
    ...draft,
    loopState: {
      status: intent.warning ? "error" : "ready",
      entryKey: intent.entryKey,
      exitKey: intent.exitKey,
      stopsKey: intent.stopsKey,
      loop,
      warning: intent.warning,
    },
    additionalDistanceMeters: additional,
  };
  return transientDetourPreview(session, next);
}

function commitDetourEdit(session: EditingSession, at: number): ReduceResult {
  const transaction = session.transaction;
  const draft = detourDraftOf(session);
  if (!transaction || !draft) return openUnchanged(session);
  if (!draft.entry || !draft.exit) return openUnchanged(session);
  if (draft.loopState.status !== "ready") return openUnchanged(session);
  const label = draft.label.trim();
  if (label === "") return openUnchanged(session);
  const entity: Detour = {
    id: draft.editId ?? draft.id,
    label,
    entry: draft.entry.coordinate,
    exit: draft.exit.coordinate,
    polyline: draft.loopState.loop,
    stops: draft.stops,
    commuterInstruction: draft.commuterInstruction.trim(),
    driverInstruction: draft.driverInstruction.trim() || null,
    isActive: draft.isActive,
  };
  const exists = session.working.detours.some((candidate) =>
    sameEntityId(candidate.id, entity.id),
  );
  const working: DirectionDocument = {
    ...session.working,
    detours: exists
      ? session.working.detours.map((candidate) =>
          sameEntityId(candidate.id, entity.id) ? entity : candidate,
        )
      : [...session.working.detours, entity],
  };
  const selection: Selection = { kind: "detour", id: entity.id };
  const closed: EditingSession = {
    ...session,
    transaction: null,
    focused: null,
    armedTool: "select",
    preview: emptyPreview(),
    selection,
  };
  const changed = pushChange(
    closed,
    { document: working },
    { label: draft.editId ? "Save detour" : "Add detour", at, selection },
  );
  return openResult(changed.session, changed.effects);
}

/**
 * Applies a saved detour to the working and base documents and closes the
 * transaction. Temporary Phase 3 bridge, the mirror of `markRestrictionSaved`:
 * the save hook persists one detour at a time, so the base moves by that one
 * entity; Phase 4 replaces this with `SaveResult(document)`.
 */
function markDetourSaved(
  session: EditingSession,
  detour: Detour,
  at: number,
): ReduceResult {
  const upsert = (document: DirectionDocument): DirectionDocument => {
    const exists = document.detours.some((candidate) =>
      sameEntityId(candidate.id, detour.id),
    );
    return {
      ...document,
      detours: exists
        ? document.detours.map((candidate) =>
            sameEntityId(candidate.id, detour.id) ? detour : candidate,
          )
        : [...document.detours, detour],
    };
  };
  const working = upsert(session.working);
  const baseDocument = upsert(session.base.document);
  const selection: Selection = { kind: "detour", id: detour.id };
  const cleared: EditingSession = {
    ...session,
    transaction: null,
    armedTool: "select",
    focused: null,
    selection,
    preview: emptyPreview(),
    lastError: null,
    save: { status: "idle" },
    base: {
      document: baseDocument,
      fingerprint: documentFingerprint(baseDocument),
    },
  };
  const changed = pushChange(cleared, working, {
    label: "Save detour",
    at,
    selection,
  });
  return openResult(
    changed.session,
    changed.effects.length > 0
      ? changed.effects
      : [{ type: "clearDraft", documentId: session.documentId }],
  );
}

/**
 * Puts a restored draft into the open detour transaction (US4). The anchors
 * and mode were already re-projected against the live polyline by the caller;
 * the loop is rebuilt when the restored draft has none it can trust.
 */
function restoreDetourDraft(
  session: EditingSession,
  draft: DetourDraft,
  at: number,
): ReduceResult {
  const current = detourDraftOf(session);
  if (!current) return openUnchanged(session);
  const usable =
    draft.loopState.status === "ready" || draft.loopState.status === "error";
  const loopState: DetourLoopState = usable
    ? draft.loopState
    : draft.entry && draft.exit
      ? buildingLoop(draft.entry, draft.exit, draft.stops)
      : draft.loopState;
  const next: DetourDraft = {
    ...draft,
    startIndex: current.startIndex,
    baseline: draft.editId ? (current.baseline ?? draft.baseline) : null,
    loopState,
  };
  const result = updateDetourPreview(
    session,
    next,
    { label: "Restore detour draft", at },
    loopState.status === "building",
  );
  return result;
}

/**
 * Puts a stored draft back into the open session (Phase 4). The draft is
 * adopted only for its own document and base: a stored copy whose base moved
 * on the server is stale and is ignored, leaving the live session untouched.
 */
function restoreSessionDraft(
  session: EditingSession,
  payload: SerializedSession,
  at: number,
): ReduceResult {
  if (payload.documentId !== session.documentId) return openUnchanged(session);
  if (payload.baseFingerprint !== session.base.fingerprint) {
    return openUnchanged(session);
  }
  if (session.transaction) return openUnchanged(session);
  if (
    documentFingerprint(payload.working) ===
    documentFingerprint(session.working)
  ) {
    return openUnchanged(session);
  }
  const next: EditingSession = {
    ...session,
    working: payload.working,
    history: [
      {
        document: session.base.document,
        preview: emptyPreview(),
        label: "Open document",
        at: session.history[0]?.at ?? at,
        selection: NONE_SELECTION,
      },
      {
        document: payload.working,
        preview: payload.preview,
        label: "Restore draft",
        at,
        selection: payload.selection,
      },
    ],
    historyIndex: 1,
    selection: payload.selection,
    preview: payload.preview,
  };
  return openResult(next, NO_EFFECTS);
}

/** D6: the saved detour was deleted elsewhere; keep the composition as a new one. */
function detourKeepAsNew(session: EditingSession, at: number): ReduceResult {
  const draft = detourDraftOf(session);
  if (!draft || draft.editId === null) return openUnchanged(session);
  const editId = draft.editId;
  // The detour is gone on the server, so it leaves the document too — which
  // also frees its label for the new one (RA-19).
  const withoutDetour = (document: DirectionDocument): DirectionDocument => ({
    ...document,
    detours: document.detours.filter(
      (candidate) => !sameEntityId(candidate.id, editId),
    ),
  });
  const working = withoutDetour(session.working);
  const baseDocument = withoutDetour(session.base.document);
  const next: DetourDraft = {
    ...draft,
    id: localId(crypto.randomUUID()),
    editId: null,
    baseline: null,
  };
  const changed = pushChange(
    {
      ...session,
      working,
      base: {
        document: baseDocument,
        fingerprint: documentFingerprint(baseDocument),
      },
    },
    { preview: { ...session.preview, detourDraft: next } },
    { label: "Detour as new", at },
  );
  return openResult(changed.session, changed.effects);
}

function deleteDetour(session: EditingSession, id: EntityId): ReduceResult {
  if (session.transaction) return openUnchanged(session);
  const inWorking = session.working.detours.some((detour) =>
    sameEntityId(detour.id, id),
  );
  const inBase = session.base.document.detours.some((detour) =>
    sameEntityId(detour.id, id),
  );
  if (!inWorking && !inBase) return openUnchanged(session);
  const working: DirectionDocument = {
    ...session.working,
    detours: session.working.detours.filter(
      (detour) => !sameEntityId(detour.id, id),
    ),
  };
  const baseDocument: DirectionDocument = {
    ...session.base.document,
    detours: session.base.document.detours.filter(
      (detour) => !sameEntityId(detour.id, id),
    ),
  };
  const history = session.history.slice();
  const top = history[session.historyIndex];
  if (top) history[session.historyIndex] = { ...top, document: working };
  const selection: Selection =
    session.selection.kind === "detour" &&
    sameEntityId(session.selection.id, id)
      ? NONE_SELECTION
      : session.selection;
  const focused =
    session.focused &&
    session.focused.kind === "detour" &&
    sameEntityId(session.focused.id, id)
      ? null
      : session.focused;
  return openResult({
    ...session,
    working,
    history,
    base: {
      document: baseDocument,
      fingerprint: documentFingerprint(baseDocument),
    },
    selection,
    focused,
  });
}
// ---------------------------------------------------------------------------
// Plotting intents (Phase 4, T118): the base chain, the road path, the route
// metadata and the snap status are intents on the same session document.
// ---------------------------------------------------------------------------

function withStops(
  document: DirectionDocument,
  stops: readonly StopLink[],
): DirectionDocument {
  return { ...document, stops };
}

function addStop(
  session: EditingSession,
  stop: StopLink,
  at: number,
): ReduceResult {
  if (
    session.working.stops.some((candidate) =>
      sameEntityId(candidate.id, stop.id),
    )
  ) {
    return openUnchanged(session);
  }
  const changed = pushChange(
    session,
    withStops(session.working, [...session.working.stops, stop]),
    { label: "Add stop", at },
  );
  return openResult(changed.session, changed.effects);
}

function insertStopAfter(
  session: EditingSession,
  afterId: EntityId | null,
  stop: StopLink,
  at: number,
): ReduceResult {
  const stops = session.working.stops;
  let index = 0;
  if (afterId !== null) {
    const found = stops.findIndex((candidate) =>
      sameEntityId(candidate.id, afterId),
    );
    if (found === -1) return openUnchanged(session);
    index = found + 1;
  }
  if (stops.some((candidate) => sameEntityId(candidate.id, stop.id))) {
    return openUnchanged(session);
  }
  const next = [...stops.slice(0, index), stop, ...stops.slice(index)];
  const changed = pushChange(session, withStops(session.working, next), {
    label: "Add stop",
    at,
  });
  return openResult(changed.session, changed.effects);
}

function updateStop(
  session: EditingSession,
  id: EntityId,
  patch: StopPatch,
  at: number,
): ReduceResult {
  const index = session.working.stops.findIndex((candidate) =>
    sameEntityId(candidate.id, id),
  );
  if (index === -1) return openUnchanged(session);
  const stop = session.working.stops[index];
  const nextStop: StopLink = {
    ...stop,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.type !== undefined ? { type: patch.type } : {}),
    ...(patch.isGuaranteedService !== undefined
      ? { isGuaranteedService: patch.isGuaranteedService }
      : {}),
    ...(patch.arMarkerEnabled !== undefined
      ? { arMarkerEnabled: patch.arMarkerEnabled }
      : {}),
    ...(patch.landmarkHint !== undefined
      ? { landmarkHint: patch.landmarkHint }
      : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
    ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
  };
  const textField =
    patch.name !== undefined
      ? "name"
      : patch.landmarkHint !== undefined
        ? "landmarkHint"
        : patch.notes !== undefined
          ? "notes"
          : undefined;
  const coalesceKey = textField
    ? `stop:${entityIdKey(id)}:${textField}`
    : undefined;
  const stops = session.working.stops.map((candidate, i) =>
    i === index ? nextStop : candidate,
  );
  const changed = pushChange(session, withStops(session.working, stops), {
    label: "Stop details",
    at,
    coalesceKey,
  });
  return openResult(changed.session, changed.effects);
}

function moveStop(
  session: EditingSession,
  id: EntityId,
  location: LonLat,
  at: number,
): ReduceResult {
  const stops = session.working.stops;
  if (!stops.some((candidate) => sameEntityId(candidate.id, id))) {
    return openUnchanged(session);
  }
  const next = stops.map((candidate) =>
    sameEntityId(candidate.id, id) ? { ...candidate, location } : candidate,
  );
  const changed = pushChange(session, withStops(session.working, next), {
    label: "Move stop",
    at,
    coalesceKey: `stop:${entityIdKey(id)}:move`,
  });
  return openResult(changed.session, changed.effects);
}

function reorderStop(
  session: EditingSession,
  from: number,
  to: number,
  at: number,
): ReduceResult {
  const stops = session.working.stops;
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    from >= stops.length ||
    to < 0 ||
    to > stops.length ||
    from === to
  ) {
    return openUnchanged(session);
  }
  const next = stops.slice();
  const [moved] = next.splice(from, 1);
  // The old `reorderStop` inserted BEFORE the target row; an upward move
  // therefore shifts the destination index by one.
  const target = to > from ? to - 1 : to;
  next.splice(target, 0, moved);
  const changed = pushChange(session, withStops(session.working, next), {
    label: "Reorder stops",
    at,
  });
  return openResult(changed.session, changed.effects);
}

function removeStop(
  session: EditingSession,
  id: EntityId,
  at: number,
): ReduceResult {
  const stops = session.working.stops;
  if (!stops.some((candidate) => sameEntityId(candidate.id, id))) {
    return openUnchanged(session);
  }
  const selection: Selection =
    session.selection.kind === "stop" && sameEntityId(session.selection.id, id)
      ? NONE_SELECTION
      : session.selection;
  const focused =
    session.focused &&
    session.focused.kind === "stop" &&
    sameEntityId(session.focused.id, id)
      ? null
      : session.focused;
  const changed = pushChange(
    { ...session, focused },
    withStops(
      session.working,
      stops.filter((candidate) => !sameEntityId(candidate.id, id)),
    ),
    { label: "Remove stop", at, selection },
  );
  return openResult(changed.session, changed.effects);
}

function setPolyline(
  session: EditingSession,
  polyline: Polyline,
  at: number,
): ReduceResult {
  const current = session.working.polyline.coordinates;
  if (
    current.length === polyline.coordinates.length &&
    current.every(
      (point, index) =>
        point[0] === polyline.coordinates[index][0] &&
        point[1] === polyline.coordinates[index][1],
    )
  ) {
    return openUnchanged(session);
  }
  const changed = pushChange(
    session,
    { ...session.working, polyline },
    { label: "Route path", at, coalesceKey: "route:polyline" },
  );
  return openResult(changed.session, changed.effects);
}

function setRouteMeta(
  session: EditingSession,
  patch: Partial<RouteMeta>,
  at: number,
): ReduceResult {
  const meta = { ...session.working.meta, ...patch };
  const keys = Object.keys(patch) as (keyof RouteMeta)[];
  if (keys.every((key) => session.working.meta[key] === meta[key])) {
    return openUnchanged(session);
  }
  const field = keys[0];
  const changed = pushChange(
    session,
    { ...session.working, meta },
    {
      label: "Route details",
      at,
      coalesceKey: field ? `meta:${field}` : undefined,
    },
  );
  return openResult(changed.session, changed.effects);
}

function setSnapState(
  session: EditingSession,
  status: SnapStatus,
): ReduceResult {
  if (session.snap.status === status) return openUnchanged(session);
  return openResult({ ...session, snap: { status } });
}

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
    case "PickRestrictionVertex":
      return pickRestrictionVertex(session, intent.index, intent.at);
    case "BeginRestrictionRerange":
      return beginRestrictionRerange(session);
    case "MoveRestrictionEndpoint":
      return moveRestrictionEndpoint(
        session,
        intent.role,
        intent.index,
        intent.at,
      );
    case "SetRestrictionError":
      return openResult({ ...session, lastError: intent.message });
    case "SyncRestriction":
      return syncRestriction(session, intent.restriction);
    case "MarkRestrictionSaved":
      return markRestrictionSaved(session, intent.restriction, intent.at);
    case "CommitRestrictionEdit":
      return commitRestrictionEdit(session, intent.at);
    case "CancelRestrictionEdit":
      return cancelTransaction(session);
    case "BeginDetourEdit":
      return beginDetourEdit(session, intent.target);
    case "DetourMapClick":
      return detourMapClick(session, intent.point, intent.at);
    case "SwapDetourEntryExit":
      return swapDetourEntryExit(session, intent.at);
    case "MoveDetourAnchor":
      return moveDetourAnchor(session, intent.anchor, intent.point, intent.at);
    case "UpdateDetourStop":
      return updateDetourStop(session, intent.id, intent.patch, intent.at);
    case "MoveDetourStop":
      return moveDetourStop(session, intent.id, intent.point, intent.at);
    case "RemoveDetourStop":
      return removeDetourStop(session, intent.id, intent.at);
    case "SelectDetourStop":
      return selectDetourStop(session, intent.id);
    case "SetDetourLabel":
      return setDetourText(session, "label", intent.value, intent.at);
    case "SetDetourCommuterInstruction":
      return setDetourText(
        session,
        "commuterInstruction",
        intent.value,
        intent.at,
      );
    case "SetDetourDriverInstruction":
      return setDetourText(
        session,
        "driverInstruction",
        intent.value,
        intent.at,
      );
    case "SetDetourActive":
      return setDetourActive(session, intent.isActive, intent.at);
    case "DetourLoopBuilt":
      return detourLoopBuilt(session, intent);
    case "CommitDetourEdit":
      return commitDetourEdit(session, intent.at);
    case "CancelDetourEdit":
      return cancelTransaction(session);
    case "MarkDetourSaved":
      return markDetourSaved(session, intent.detour, intent.at);
    case "RestoreDetourDraft":
      return restoreDetourDraft(session, intent.draft, intent.at);
    case "RestoreSessionDraft":
      return restoreSessionDraft(session, intent.payload, intent.at);
    case "DetourKeepAsNew":
      return detourKeepAsNew(session, intent.at);
    case "SetSessionError":
      return openResult({ ...session, lastError: intent.message });
    case "DeleteDetour":
      return deleteDetour(session, intent.id);
    case "AddStop":
      return addStop(session, intent.stop, intent.at);
    case "InsertStopAfter":
      return insertStopAfter(session, intent.afterId, intent.stop, intent.at);
    case "UpdateStop":
      return updateStop(session, intent.id, intent.patch, intent.at);
    case "MoveStop":
      return moveStop(session, intent.id, intent.location, intent.at);
    case "ReorderStop":
      return reorderStop(session, intent.from, intent.to, intent.at);
    case "RemoveStop":
      return removeStop(session, intent.id, intent.at);
    case "SetPolyline":
      return setPolyline(session, intent.polyline, intent.at);
    case "SetRouteMeta":
      return setRouteMeta(session, intent.patch, intent.at);
    case "SetSnapState":
      return setSnapState(session, intent.status);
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
