import { describe, expect, it } from "vitest";
import {
  acceptsResult,
  buildScene,
  canRedo,
  canUndo,
  COMMITTED_SOURCES,
  documentFingerprint,
  isDirty,
  isTransactionDirty,
  LAYER_STACK,
  localId,
  orderedLayerIds,
  PREVIEW_SOURCES,
  reduce,
  serializeSession,
  serverId,
  sessionEpoch,
  stampEffects,
  TEXT_COALESCE_MS,
  type DirectionDocument,
  type EditingSession,
  type Restriction,
  type SessionState,
  type StopLink,
} from "@/features/routes/workspace/editing";

const POLYLINE = {
  coordinates: [
    [122.5, 10.7],
    [122.51, 10.71],
    [122.52, 10.7],
  ] as [number, number][],
};

function stop(value: string): StopLink {
  return {
    id: serverId(value),
    name: `Stop ${value}`,
    type: "major_stop",
    location: [122.5, 10.7],
    isGuaranteedService: false,
    arMarkerEnabled: false,
    landmarkHint: null,
    notes: null,
    isActive: true,
  };
}

function restriction(value: string): Restriction {
  return {
    id: serverId(value),
    scope: { kind: "route" },
    fromIndex: 0,
    toIndex: 1,
    kind: "both",
    note: null,
    isActive: true,
  };
}

function makeDocument(
  overrides: Partial<DirectionDocument> = {},
): DirectionDocument {
  return {
    id: "dir-1",
    version: 1,
    routeId: "route-1",
    label: "Base",
    meta: {
      name: "CPU–Tagbak",
      shortName: "CPU-Tagbak",
      color: "#1B6DB2",
      isActive: true,
      fareConfigId: null,
    },
    polyline: POLYLINE,
    stops: [stop("s1"), stop("s2")],
    detours: [],
    connections: [],
    restrictions: [restriction("r1")],
    ...overrides,
  };
}

const CLOSED: SessionState = { status: "closed", epoch: 0 };

function open(document: DirectionDocument = makeDocument()): SessionState {
  return reduce(CLOSED, { type: "OpenDocument", document, at: 1 }).state;
}

function sessionOf(state: SessionState): EditingSession {
  if (state.status !== "open") throw new Error("expected an open session");
  return state.session;
}

describe("session open/close and epoch", () => {
  it("opens on the document with one history entry and no flags", () => {
    const state = open();
    const session = sessionOf(state);
    expect(session.documentId).toBe("dir-1");
    expect(session.epoch).toBe(1);
    expect(session.working).toBe(session.base.document);
    expect(session.base.fingerprint).toBe(documentFingerprint(session.working));
    expect(session.history).toHaveLength(1);
    expect(session.historyIndex).toBe(0);
    expect(session.armedTool).toBe("select");
    expect(session.transaction).toBeNull();
    expect(session.focused).toBeNull();
    expect(session.save).toEqual({ status: "idle" });
    expect(isDirty(session)).toBe(false);
  });

  it("closes with a fresh epoch and ignores intents while closed", () => {
    const closed = reduce(open(), { type: "CloseDocument" });
    expect(closed.state).toEqual({ status: "closed", epoch: 2 });
    expect(closed.effects).toEqual([]);
    const undo = reduce(closed.state, { type: "Undo" });
    expect(undo.state).toBe(closed.state);
    expect(undo.effects).toEqual([]);
    const reopen = reduce(closed.state, {
      type: "OpenDocument",
      document: makeDocument(),
      at: 5,
    });
    expect(sessionEpoch(reopen.state)).toBe(3);
  });
});

describe("new restriction transaction", () => {
  const draftId = localId("r-new");

  function beginNew(state: SessionState) {
    return reduce(state, {
      type: "BeginRestrictionEdit",
      target: { kind: "new", id: draftId, scope: { kind: "route" } },
      at: 10,
    });
  }

  it("opens a clean transaction with a default draft and no effects", () => {
    const result = beginNew(open());
    expect(result.effects).toEqual([]);
    const session = sessionOf(result.state);
    expect(session.transaction).toEqual({
      label: "Add restriction",
      startIndex: 0,
      startPreview: {
        restrictionDraft: {
          id: draftId,
          scope: { kind: "route" },
          fromIndex: null,
          toIndex: null,
          kind: "both",
          note: null,
          isActive: true,
        },
        pendingRange: null,
        detourDraft: null,
      },
    });
    expect(session.armedTool).toBe("pickRestrictionRange");
    expect(session.focused).toEqual({ kind: "restriction", id: draftId });
    expect(session.preview.restrictionDraft).toEqual(
      session.transaction?.startPreview.restrictionDraft,
    );
    expect(isTransactionDirty(session)).toBe(false);
    expect(isDirty(session)).toBe(false);
  });

  it("keeps draft edits in preview (no history, no draft effect) and commits one entity", () => {
    let state = beginNew(open()).state;
    const range = reduce(state, {
      type: "SetRestrictionRange",
      fromIndex: 1,
      toIndex: 2,
      at: 20,
    });
    expect(range.effects).toEqual([]);
    state = range.state;
    expect(sessionOf(state).history).toHaveLength(1);
    expect(sessionOf(state).preview.restrictionDraft).toMatchObject({
      fromIndex: 1,
      toIndex: 2,
    });
    expect(isTransactionDirty(sessionOf(state))).toBe(true);

    state = reduce(state, {
      type: "SetRestrictionKind",
      kind: "no_loading",
      at: 30,
    }).state;
    state = reduce(state, {
      type: "SetRestrictionNote",
      note: "peak hours",
      at: 40,
    }).state;
    state = reduce(state, {
      type: "SetRestrictionActive",
      isActive: false,
      at: 50,
    }).state;
    expect(sessionOf(state).history).toHaveLength(1);

    const commit = reduce(state, { type: "CommitRestrictionEdit", at: 60 });
    state = commit.state;
    const session = sessionOf(state);
    expect(session.transaction).toBeNull();
    expect(session.armedTool).toBe("select");
    expect(session.focused).toBeNull();
    expect(session.selection).toEqual({ kind: "restriction", id: draftId });
    expect(session.preview.restrictionDraft).toBeNull();
    expect(session.history).toHaveLength(2);
    expect(session.working.restrictions).toHaveLength(2);
    expect(session.working.restrictions[1]).toEqual({
      id: draftId,
      scope: { kind: "route" },
      fromIndex: 1,
      toIndex: 2,
      kind: "no_loading",
      note: "peak hours",
      isActive: false,
    });
    expect(isDirty(session)).toBe(true);
    expect(commit.effects.map((effect) => effect.type)).toEqual([
      "persistDraft",
    ]);
    const payload = commit.effects[0];
    if (payload.type !== "persistDraft")
      throw new Error("expected persistDraft");
    expect(payload.payload.working.restrictions[1].id).toEqual(draftId);
  });

  it("refuses to commit a draft without a complete range", () => {
    const state = beginNew(open()).state;
    const commit = reduce(state, { type: "CommitRestrictionEdit", at: 20 });
    expect(commit.state).toBe(state);
    expect(commit.effects).toEqual([]);
  });

  it("cancels a clean transaction directly and prompts when dirty", () => {
    let state = beginNew(open()).state;
    const cleanEscape = reduce(state, {
      type: "Escape",
      dialogOpen: false,
      formField: false,
    });
    expect(cleanEscape.effects).toEqual([
      { type: "cancelSnap", documentId: "dir-1" },
    ]);
    expect(sessionOf(cleanEscape.state).transaction).toBeNull();
    expect(sessionOf(cleanEscape.state).preview.restrictionDraft).toBeNull();

    state = beginNew(open()).state;
    state = reduce(state, {
      type: "SetRestrictionRange",
      fromIndex: 0,
      toIndex: 1,
      at: 20,
    }).state;
    const dirtyEscape = reduce(state, {
      type: "Escape",
      dialogOpen: false,
      formField: false,
    });
    expect(dirtyEscape.state).toBe(state);
    expect(dirtyEscape.effects).toEqual([
      { type: "confirmDiscardTransaction", label: "Add restriction" },
    ]);
    const cancelled = reduce(state, { type: "CancelRestrictionEdit" });
    expect(sessionOf(cancelled.state).transaction).toBeNull();
    expect(sessionOf(cancelled.state).preview.restrictionDraft).toBeNull();
    expect(isDirty(sessionOf(cancelled.state))).toBe(false);
    expect(cancelled.effects).toEqual([
      { type: "cancelSnap", documentId: "dir-1" },
    ]);
  });
});

describe("existing restriction transaction", () => {
  const existing = serverId("r1");

  function beginExisting(state: SessionState) {
    return reduce(state, {
      type: "BeginRestrictionEdit",
      target: { kind: "existing", id: existing },
      at: 10,
    });
  }

  it("mutates the working entity through history and rolls back on cancel", () => {
    let state = beginExisting(open()).state;
    let session = sessionOf(state);
    expect(session.transaction?.label).toBe("Edit restriction");
    expect(session.preview.restrictionDraft).toBeNull();
    expect(session.focused).toEqual({ kind: "restriction", id: existing });

    const range = reduce(state, {
      type: "SetRestrictionRange",
      fromIndex: 1,
      toIndex: 2,
      at: 20,
    });
    state = range.state;
    expect(range.effects.map((effect) => effect.type)).toEqual([
      "persistDraft",
    ]);
    session = sessionOf(state);
    expect(session.working.restrictions[0]).toMatchObject({
      fromIndex: 1,
      toIndex: 2,
    });
    expect(session.history).toHaveLength(2);

    const kind = reduce(state, {
      type: "SetRestrictionKind",
      kind: "no_unloading",
      at: 30,
    });
    state = kind.state;
    expect(sessionOf(state).history).toHaveLength(3);
    expect(isTransactionDirty(sessionOf(state))).toBe(true);

    const cancel = reduce(state, { type: "CancelRestrictionEdit" });
    session = sessionOf(cancel.state);
    expect(session.transaction).toBeNull();
    expect(session.history).toHaveLength(1);
    expect(session.historyIndex).toBe(0);
    expect(session.working).toBe(session.base.document);
    expect(isDirty(session)).toBe(false);
    expect(cancel.effects).toEqual([
      { type: "clearDraft", documentId: "dir-1" },
      { type: "cancelSnap", documentId: "dir-1" },
    ]);
  });

  it("coalesces a note typing burst into one history entry", () => {
    let state = beginExisting(open()).state;
    const first = reduce(state, {
      type: "SetRestrictionNote",
      note: "a",
      at: 100,
    });
    state = first.state;
    expect(sessionOf(state).history).toHaveLength(2);
    state = reduce(state, {
      type: "SetRestrictionNote",
      note: "ab",
      at: 100 + TEXT_COALESCE_MS - 1,
    }).state;
    expect(sessionOf(state).history).toHaveLength(2);
    expect(sessionOf(state).working.restrictions[0].note).toBe("ab");
    state = reduce(state, {
      type: "SetRestrictionNote",
      note: "abc",
      at: 100 + TEXT_COALESCE_MS * 2 + 500,
    }).state;
    expect(sessionOf(state).history).toHaveLength(3);
    expect(sessionOf(state).working.restrictions[0].note).toBe("abc");
  });

  it("never coalesces into the transaction's start snapshot", () => {
    let state = beginExisting(open()).state;
    state = reduce(state, {
      type: "SetRestrictionNote",
      note: "before",
      at: 100,
    }).state;
    state = reduce(state, { type: "CommitRestrictionEdit", at: 110 }).state;
    expect(sessionOf(state).history).toHaveLength(2);
    state = beginExisting(state).state;
    state = reduce(state, {
      type: "SetRestrictionNote",
      note: "after",
      at: 150,
    }).state;
    expect(sessionOf(state).history).toHaveLength(3);
    const cancelled = reduce(state, { type: "CancelRestrictionEdit" });
    expect(sessionOf(cancelled.state).working.restrictions[0].note).toBe(
      "before",
    );
    expect(sessionOf(cancelled.state).history).toHaveLength(2);
  });

  it("commits keeping the edits and closing the transaction", () => {
    let state = beginExisting(open()).state;
    state = reduce(state, {
      type: "SetRestrictionKind",
      kind: "no_loading",
      at: 20,
    }).state;
    const commit = reduce(state, { type: "CommitRestrictionEdit", at: 30 });
    const session = sessionOf(commit.state);
    expect(session.transaction).toBeNull();
    expect(session.armedTool).toBe("select");
    expect(session.focused).toBeNull();
    expect(session.selection).toEqual({ kind: "restriction", id: existing });
    expect(session.working.restrictions[0].kind).toBe("no_loading");
    expect(session.history).toHaveLength(2);
    expect(commit.effects).toEqual([]);
  });

  it("bounds undo and redo to the transaction while it is open", () => {
    let state = beginExisting(open()).state;
    state = reduce(state, {
      type: "SetRestrictionRange",
      fromIndex: 1,
      toIndex: 2,
      at: 20,
    }).state;
    state = reduce(state, {
      type: "SetRestrictionKind",
      kind: "no_loading",
      at: 30,
    }).state;
    expect(canUndo(sessionOf(state))).toBe(true);
    state = reduce(state, { type: "Undo" }).state;
    expect(sessionOf(state).historyIndex).toBe(1);
    state = reduce(state, { type: "Undo" }).state;
    expect(sessionOf(state).historyIndex).toBe(0);
    expect(canUndo(sessionOf(state))).toBe(false);
    const blocked = reduce(state, { type: "Undo" });
    expect(blocked.state).toBe(state);
    state = reduce(state, { type: "Redo" }).state;
    expect(sessionOf(state).historyIndex).toBe(1);
    expect(canRedo(sessionOf(state))).toBe(true);
  });
});

describe("undo/redo after a commit", () => {
  it("undoes a committed new restriction back to clean and redoes it dirty", () => {
    const draftId = localId("r-new");
    let state = open();
    state = reduce(state, {
      type: "BeginRestrictionEdit",
      target: { kind: "new", id: draftId, scope: { kind: "route" } },
      at: 10,
    }).state;
    state = reduce(state, {
      type: "SetRestrictionRange",
      fromIndex: 1,
      toIndex: 2,
      at: 20,
    }).state;
    state = reduce(state, { type: "CommitRestrictionEdit", at: 30 }).state;
    expect(sessionOf(state).working.restrictions).toHaveLength(2);

    const undo = reduce(state, { type: "Undo" });
    state = undo.state;
    expect(sessionOf(state).working.restrictions).toHaveLength(1);
    expect(isDirty(sessionOf(state))).toBe(false);
    expect(undo.effects).toEqual([
      { type: "clearDraft", documentId: "dir-1" },
      { type: "cancelSnap", documentId: "dir-1" },
    ]);
    expect(canRedo(sessionOf(state))).toBe(true);

    const redo = reduce(state, { type: "Redo" });
    expect(sessionOf(redo.state).working.restrictions).toHaveLength(2);
    expect(isDirty(sessionOf(redo.state))).toBe(true);
    expect(redo.effects.map((effect) => effect.type)).toEqual([
      "persistDraft",
      "cancelSnap",
    ]);
  });
});

describe("save and ownership", () => {
  function withNewRestriction(): SessionState {
    let state = open();
    state = reduce(state, {
      type: "BeginRestrictionEdit",
      target: {
        kind: "new",
        id: localId("r-new"),
        scope: { kind: "route" },
      },
      at: 10,
    }).state;
    state = reduce(state, {
      type: "SetRestrictionRange",
      fromIndex: 1,
      toIndex: 2,
      at: 20,
    }).state;
    return reduce(state, { type: "CommitRestrictionEdit", at: 30 }).state;
  }

  it("does nothing when clean and emits one save effect with the patch", () => {
    const clean = reduce(open(), { type: "SaveRequested" });
    expect(clean.effects).toEqual([]);
    expect(sessionOf(clean.state).save).toEqual({ status: "idle" });

    const state = withNewRestriction();
    const requested = reduce(state, { type: "SaveRequested" });
    const session = sessionOf(requested.state);
    expect(session.save).toMatchObject({
      status: "saving",
      savedIndex: 1,
    });
    expect(requested.effects).toHaveLength(1);
    const save = requested.effects[0];
    if (save.type !== "save") throw new Error("expected save effect");
    expect(save.documentId).toBe("dir-1");
    expect(save.baseVersion).toBe(1);
    expect(save.patch.restrictions.creates).toHaveLength(1);
    expect(save.patch.isEmpty).toBe(false);

    const second = reduce(requested.state, { type: "SaveRequested" });
    expect(second.state).toBe(requested.state);
    expect(second.effects).toEqual([]);
  });

  it("drops a result whose epoch is not current", () => {
    const saving = reduce(withNewRestriction(), {
      type: "SaveRequested",
    }).state;
    const stale = reduce(saving, {
      type: "SaveResult",
      epoch: 0,
      outcome: { status: "saved", document: makeDocument({ version: 2 }) },
    });
    expect(stale.state).toBe(saving);
    expect(sessionOf(stale.state).save.status).toBe("saving");
  });

  it("moves the base on save, clears the draft, and keeps history for undo", () => {
    const state = withNewRestriction();
    const savedEntity = sessionOf(state).working.restrictions[1];
    const savedDocument = makeDocument({
      version: 2,
      connections: [],
      restrictions: [restriction("r1"), savedEntity],
    });
    const saving = reduce(state, { type: "SaveRequested" }).state;
    const epoch = sessionOf(saving).epoch;
    const applied = reduce(saving, {
      type: "SaveResult",
      epoch,
      outcome: { status: "saved", document: savedDocument },
    });
    const session = sessionOf(applied.state);
    expect(session.base.document).toBe(savedDocument);
    expect(session.base.fingerprint).toBe(documentFingerprint(savedDocument));
    expect(session.working).toBe(savedDocument);
    expect(session.save).toEqual({ status: "idle" });
    expect(isDirty(session)).toBe(false);
    expect(session.history).toHaveLength(2);
    expect(session.history[1].document).toBe(savedDocument);
    expect(applied.effects).toEqual([
      { type: "clearDraft", documentId: "dir-1" },
    ]);

    const undo = reduce(applied.state, { type: "Undo" });
    const undone = sessionOf(undo.state);
    expect(undone.working.restrictions).toHaveLength(1);
    expect(isDirty(undone)).toBe(true);
    expect(undo.effects.map((effect) => effect.type)).toEqual([
      "persistDraft",
      "cancelSnap",
    ]);

    const redo = reduce(undo.state, { type: "Redo" });
    const redone = sessionOf(redo.state);
    expect(isDirty(redone)).toBe(false);
    expect(redo.effects).toEqual([
      { type: "clearDraft", documentId: "dir-1" },
      { type: "cancelSnap", documentId: "dir-1" },
    ]);
  });

  it("keeps edits made while the save was in flight", () => {
    let state = withNewRestriction();
    state = reduce(state, { type: "SaveRequested" }).state;
    state = reduce(state, {
      type: "BeginRestrictionEdit",
      target: { kind: "existing", id: serverId("r1") },
      at: 40,
    }).state;
    state = reduce(state, {
      type: "SetRestrictionKind",
      kind: "no_loading",
      at: 50,
    }).state;
    state = reduce(state, { type: "CommitRestrictionEdit", at: 60 }).state;
    const savedEntity = sessionOf(state).working.restrictions[1];
    const savedDocument = makeDocument({
      version: 2,
      connections: [],
      restrictions: [restriction("r1"), savedEntity],
    });
    const applied = reduce(state, {
      type: "SaveResult",
      epoch: sessionOf(state).epoch,
      outcome: { status: "saved", document: savedDocument },
    });
    const session = sessionOf(applied.state);
    expect(session.base.document).toBe(savedDocument);
    expect(session.working).not.toBe(savedDocument);
    expect(session.working.restrictions[0].kind).toBe("no_loading");
    expect(session.history[1].document).toBe(savedDocument);
    expect(session.historyIndex).toBe(2);
    expect(isDirty(session)).toBe(true);
    expect(applied.effects.map((effect) => effect.type)).toEqual([
      "persistDraft",
    ]);
  });

  it("records a failed or conflicting save without moving the base", () => {
    const saving = reduce(withNewRestriction(), {
      type: "SaveRequested",
    }).state;
    const epoch = sessionOf(saving).epoch;
    const failed = reduce(saving, {
      type: "SaveResult",
      epoch,
      outcome: { status: "failed", reason: "offline" },
    });
    expect(sessionOf(failed.state).save).toEqual({
      status: "failed",
      reason: "offline",
    });
    expect(isDirty(sessionOf(failed.state))).toBe(true);
    const conflict = reduce(saving, {
      type: "SaveResult",
      epoch,
      outcome: { status: "conflict", conflictVersion: 3 },
    });
    expect(sessionOf(conflict.state).save).toEqual({
      status: "conflict",
      conflictVersion: 3,
    });
    expect(sessionOf(conflict.state).base.document.version).toBe(1);
  });
});

describe("effect ownership and serialization", () => {
  it("stamps the epoch and accepts only the current epoch", () => {
    const effects = stampEffects([{ type: "escapeUnhandled" }], 4);
    expect(effects).toEqual([
      { epoch: 4, effect: { type: "escapeUnhandled" } },
    ]);
    expect(acceptsResult(4, { epoch: 4 })).toBe(true);
    expect(acceptsResult(4, { epoch: 3 })).toBe(false);
    expect(sessionEpoch(CLOSED)).toBe(0);
  });

  it("serializes the working copy, base identity and open preview without history", () => {
    const session = sessionOf(open());
    const payload = serializeSession(session);
    expect(payload).toEqual({
      documentId: "dir-1",
      baseVersion: 1,
      baseFingerprint: session.base.fingerprint,
      working: session.working,
      selection: { kind: "none" },
      preview: session.preview,
      pathStopIds: session.pathStopIds,
    });
    expect("history" in payload).toBe(false);
  });
});

describe("scene contract", () => {
  it("declares the same layer ids and order as the current stack", () => {
    expect(orderedLayerIds()).toEqual([
      "route-line-connecting",
      "route-line-draft",
      "route-line-replaced",
      "detour-line",
      "detour-draft-line",
      "restriction-band",
      "restriction-band-selected",
      "restriction-line",
      "restriction-draft-band",
      "restriction-draft-line",
    ]);
    const priorities = LAYER_STACK.map((layer) => layer.priority);
    expect(new Set(priorities).size).toBe(priorities.length);
    expect([...priorities].sort((a, b) => a - b)).toEqual(priorities);
    const committed = Object.values(COMMITTED_SOURCES) as string[];
    const preview = Object.values(PREVIEW_SOURCES) as string[];
    for (const layer of LAYER_STACK) {
      if (layer.kind === "committed") {
        expect(committed).toContain(layer.source);
      } else {
        expect(preview).toContain(layer.source);
      }
    }
  });

  it("builds one source per declaration and reports reference revisions", () => {
    const view = {
      basemap: "default" as const,
      opacity: 1,
      visible: {},
      viewport: { bounds: null, zoom: 12, width: 800, height: 600 },
      hover: null,
    };
    const empty = buildScene({ session: null, view });
    expect(Object.keys(empty.committed).sort()).toEqual(
      Object.values(COMMITTED_SOURCES).sort(),
    );
    expect(Object.keys(empty.preview).sort()).toEqual(
      Object.values(PREVIEW_SOURCES).sort(),
    );
    expect(empty.committed["route-lines"].revision).toEqual([null]);
    expect(empty.committed["route-lines"].features).toEqual([]);

    const session = sessionOf(open());
    const scene = buildScene({ session, view });
    expect(scene.committed["route-lines"].revision[0]).toBe(
      session.working.polyline,
    );
    expect(scene.committed["restriction-bands"].revision).toEqual([
      session.working.restrictions,
      session.selection,
    ]);
    expect(scene.preview["pv-restriction-draft"].revision[0]).toBe(
      session.preview,
    );

    let state = open();
    state = reduce(state, {
      type: "BeginRestrictionEdit",
      target: { kind: "existing", id: serverId("r1") },
      at: 10,
    }).state;
    state = reduce(state, {
      type: "SetRestrictionKind",
      kind: "no_loading",
      at: 20,
    }).state;
    const nextScene = buildScene({ session: sessionOf(state), view });
    expect(nextScene.committed["restriction-bands"].revision[0]).not.toBe(
      scene.committed["restriction-bands"].revision[0],
    );
    expect(nextScene.committed["route-lines"].revision[0]).toBe(
      scene.committed["route-lines"].revision[0],
    );
  });
});
