import { beforeEach, describe, expect, it } from "vitest";
import {
  beginRestrictionRerange,
  cancelDiscard,
  commitRestrictionEdit,
  confirmDiscard,
  dispatchSession,
  enterRestrictions,
  exitRestrictions,
  markRestrictionSaved,
  moveRestrictionEndpoint,
  pickRestrictionVertex,
  requestExitRestriction,
  requestSelectRestriction,
  resetRestrictionEditor,
  resetSessionStore,
  restrictionEditor,
  setRestrictionError,
  setRestrictionKind,
  setRestrictionNote,
  setRestrictionSaving,
  startNewRestriction,
  useSessionStore,
  type DirectionDocument,
  type Restriction,
  type WireRestriction,
} from "@/features/routes/workspace/editing";

const POLYLINE = {
  coordinates: [
    [122.5, 10.7],
    [122.51, 10.71],
    [122.52, 10.7],
    [122.53, 10.69],
  ] as [number, number][],
};

function restriction(value: string): Restriction {
  return {
    id: { kind: "server", value },
    scope: { kind: "route" },
    fromIndex: 0,
    toIndex: 1,
    kind: "both",
    note: null,
    isActive: true,
  };
}

function makeDocument(): DirectionDocument {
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
    stops: [],
    detours: [],
    connections: [],
    restrictions: [restriction("r1")],
  };
}

function wireRestriction(
  overrides: Partial<WireRestriction> = {},
): WireRestriction {
  return {
    restriction_id: "r1",
    direction_id: "dir-1",
    detour_id: null,
    from_coord_index: 0,
    to_coord_index: 1,
    kind: "both",
    note: null,
    is_active: true,
    ...overrides,
  };
}

function seed(): void {
  useSessionStore.setState({ session: { status: "closed", epoch: 0 } });
  dispatchSession({ type: "OpenDocument", document: makeDocument(), at: 1 });
  resetRestrictionEditor(true);
}

function openSession() {
  const state = useSessionStore.getState().session;
  if (state.status !== "open") throw new Error("expected an open session");
  return state.session;
}

beforeEach(() => {
  seed();
});

describe("restriction editor over the editing session", () => {
  it("starts a new restriction in pick mode with both as the default kind", () => {
    enterRestrictions();
    startNewRestriction();
    const view = restrictionEditor();
    expect(view.editing).toBe(true);
    expect(view.mode).toBe("picking");
    expect(view.selectedId).toBeNull();
    expect(view.fromIndex).toBeNull();
    expect(view.toIndex).toBeNull();
    expect(view.kind).toBe("both");
    expect(view.note).toBe("");
    expect(view.isActive).toBe(true);
    expect(view.dirty).toBe(false);
  });

  it("scopes a new restriction to the focused detour", () => {
    enterRestrictions("detour-1");
    startNewRestriction();
    expect(restrictionEditor().detourId).toBe("detour-1");
    const draft = openSession().preview.restrictionDraft;
    expect(draft?.scope).toEqual({
      kind: "detour",
      detourId: { kind: "server", value: "detour-1" },
    });
  });

  it("sets the start with the first pick and the end with the second", () => {
    enterRestrictions();
    startNewRestriction();
    pickRestrictionVertex(1);
    expect(restrictionEditor()).toMatchObject({
      fromIndex: 1,
      toIndex: null,
      mode: "picking",
    });
    pickRestrictionVertex(2);
    expect(restrictionEditor()).toMatchObject({
      fromIndex: 1,
      toIndex: 2,
      mode: "idle",
      dirty: true,
    });
  });

  it("sorts a backwards second pick", () => {
    enterRestrictions();
    startNewRestriction();
    pickRestrictionVertex(3);
    pickRestrictionVertex(1);
    expect(restrictionEditor()).toMatchObject({
      fromIndex: 1,
      toIndex: 3,
    });
  });

  it("ignores a third pick once the range is complete", () => {
    enterRestrictions();
    startNewRestriction();
    pickRestrictionVertex(0);
    pickRestrictionVertex(2);
    pickRestrictionVertex(1);
    expect(restrictionEditor()).toMatchObject({
      fromIndex: 0,
      toIndex: 2,
    });
  });

  it("ignores picks while no transaction is open", () => {
    enterRestrictions();
    pickRestrictionVertex(1);
    const view = restrictionEditor();
    expect(view.fromIndex).toBeNull();
    expect(view.mode).toBe("idle");
    expect(openSession().transaction).toBeNull();
  });

  it("loads a saved restriction into the editor", () => {
    requestSelectRestriction(wireRestriction());
    expect(restrictionEditor()).toMatchObject({
      editing: true,
      selectedId: "r1",
      fromIndex: 0,
      toIndex: 1,
      kind: "both",
      mode: "idle",
    });
  });

  it("keeps the selection while re-ranging and clears the old range", () => {
    requestSelectRestriction(wireRestriction());
    beginRestrictionRerange();
    const view = restrictionEditor();
    expect(view.selectedId).toBe("r1");
    expect(view.fromIndex).toBeNull();
    expect(view.toIndex).toBeNull();
    expect(view.mode).toBe("picking");
    expect(view.dirty).toBe(true);
    pickRestrictionVertex(1);
    pickRestrictionVertex(3);
    expect(restrictionEditor()).toMatchObject({
      selectedId: "r1",
      fromIndex: 1,
      toIndex: 3,
      mode: "idle",
    });
    const updated = openSession().working.restrictions[0];
    expect(updated).toMatchObject({ fromIndex: 1, toIndex: 3 });
  });

  it("does not re-range without a selection", () => {
    enterRestrictions();
    beginRestrictionRerange();
    const view = restrictionEditor();
    expect(view.mode).toBe("idle");
    expect(view.fromIndex).toBeNull();
  });

  it("resets to idle defaults", () => {
    enterRestrictions();
    startNewRestriction();
    setRestrictionSaving(true);
    resetRestrictionEditor(true);
    const view = restrictionEditor();
    expect(view.editing).toBe(false);
    expect(view.mode).toBe("idle");
    expect(view.selectedId).toBeNull();
    expect(view.kind).toBe("both");
    expect(view.note).toBe("");
    expect(view.isActive).toBe(true);
    expect(view.saving).toBe(false);
  });

  it("R1: keeps picking after the same vertex is picked twice", () => {
    enterRestrictions();
    startNewRestriction();
    pickRestrictionVertex(2);
    pickRestrictionVertex(2);
    expect(restrictionEditor()).toMatchObject({
      fromIndex: 2,
      toIndex: null,
      mode: "picking",
      lastError: "Pick a second, different point.",
    });
    pickRestrictionVertex(1);
    expect(restrictionEditor()).toMatchObject({
      fromIndex: 1,
      toIndex: 2,
      lastError: null,
    });
  });

  it("M15: keeps picking after the first draft endpoint is dragged", () => {
    enterRestrictions();
    startNewRestriction();
    moveRestrictionEndpoint("from", 2);
    expect(restrictionEditor()).toMatchObject({
      fromIndex: 2,
      toIndex: null,
      mode: "picking",
      dirty: true,
    });
    moveRestrictionEndpoint("to", 0);
    expect(restrictionEditor()).toMatchObject({
      fromIndex: 0,
      toIndex: 2,
      mode: "idle",
    });
  });

  it("R2: never begins a new range from a pick after completion", () => {
    enterRestrictions();
    startNewRestriction();
    pickRestrictionVertex(0);
    pickRestrictionVertex(2);
    pickRestrictionVertex(1);
    expect(restrictionEditor()).toMatchObject({
      fromIndex: 0,
      toIndex: 2,
    });
  });

  it("R3: asks before discarding a dirty range and can cancel", () => {
    requestSelectRestriction(wireRestriction());
    setRestrictionKind("no_loading");
    expect(requestExitRestriction()).toBe(true);
    expect(restrictionEditor()).toMatchObject({
      editing: true,
      discardPrompt: "exit",
    });
    cancelDiscard();
    expect(restrictionEditor()).toMatchObject({
      editing: true,
      discardPrompt: null,
      kind: "no_loading",
    });
    requestExitRestriction();
    confirmDiscard();
    const view = restrictionEditor();
    expect(view.editing).toBe(false);
    expect(view.discardPrompt).toBeNull();
    expect(openSession().working.restrictions[0].kind).toBe("both");
  });

  it("R3: switches a clean range without a prompt", () => {
    requestSelectRestriction(wireRestriction());
    requestExitRestriction();
    expect(restrictionEditor()).toMatchObject({
      editing: false,
      discardPrompt: null,
    });
  });

  it("L-15: keeps saving across enter and exit", () => {
    requestSelectRestriction(wireRestriction());
    setRestrictionSaving(true);
    expect(requestExitRestriction()).toBe(false);
    exitRestrictions();
    expect(restrictionEditor().editing).toBe(true);
    setRestrictionSaving(false);
    requestExitRestriction();
    expect(restrictionEditor().editing).toBe(false);
  });

  it("still resets the gate for the next Account", () => {
    setRestrictionSaving(true);
    resetRestrictionEditor(true);
    expect(restrictionEditor().saving).toBe(false);
    resetSessionStore();
    expect(useSessionStore.getState().session.status).toBe("closed");
    expect(restrictionEditor().editing).toBe(false);
  });

  it("undoes an edit inside the restriction transaction", () => {
    requestSelectRestriction(wireRestriction());
    setRestrictionKind("no_loading");
    setRestrictionNote("peak hours");
    expect(restrictionEditor().dirty).toBe(true);
    dispatchSession({ type: "Undo" });
    expect(restrictionEditor()).toMatchObject({
      kind: "no_loading",
      note: "",
    });
    dispatchSession({ type: "Undo" });
    expect(restrictionEditor()).toMatchObject({
      kind: "both",
      dirty: false,
    });
  });

  it("commits a new restriction into the document and closes the transaction", () => {
    enterRestrictions();
    startNewRestriction();
    pickRestrictionVertex(1);
    pickRestrictionVertex(2);
    commitRestrictionEdit();
    const session = openSession();
    expect(session.transaction).toBeNull();
    expect(session.working.restrictions).toHaveLength(2);
    expect(session.working.restrictions[1]).toMatchObject({
      scope: { kind: "route" },
      fromIndex: 1,
      toIndex: 2,
      kind: "both",
    });
    expect(restrictionEditor()).toMatchObject({
      editing: true,
      fromIndex: 1,
      toIndex: 2,
    });
  });

  it("applies a saved restriction to the document and clears dirty", () => {
    enterRestrictions();
    startNewRestriction();
    pickRestrictionVertex(1);
    pickRestrictionVertex(2);
    setRestrictionNote("peak");
    markRestrictionSaved(
      wireRestriction({
        restriction_id: "r-new",
        from_coord_index: 1,
        to_coord_index: 2,
        note: "peak",
      }),
    );
    const session = openSession();
    expect(session.transaction).toBeNull();
    expect(
      session.working.restrictions.some(
        (item) => item.id.kind === "server" && item.id.value === "r-new",
      ),
    ).toBe(true);
    const view = restrictionEditor();
    expect(view).toMatchObject({
      editing: true,
      selectedId: "r-new",
      dirty: false,
    });
  });

  it("clears the open transaction preview and focus when history collapses", () => {
    enterRestrictions();
    startNewRestriction();
    pickRestrictionVertex(0);
    dispatchSession({ type: "ClearHistory" });
    const session = openSession();
    expect(session.transaction).toBeNull();
    expect(session.preview.restrictionDraft).toBeNull();
    expect(session.preview.pendingRange).toBeNull();
    expect(session.focused).toBeNull();
  });

  it("adopts the direction version of the saved restriction", () => {
    enterRestrictions();
    startNewRestriction();
    pickRestrictionVertex(1);
    pickRestrictionVertex(2);
    markRestrictionSaved(
      wireRestriction({
        restriction_id: "r-versioned",
        from_coord_index: 1,
        to_coord_index: 2,
      }),
      9,
    );
    expect(openSession().base.document.version).toBe(9);
  });

  it("shows the validation error the save hook sets", () => {
    requestSelectRestriction(wireRestriction());
    setRestrictionError("Pick both restriction points on the route.");
    expect(restrictionEditor().lastError).toBe(
      "Pick both restriction points on the route.",
    );
    setRestrictionError(null);
    expect(restrictionEditor().lastError).toBeNull();
  });
});
