// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryEntry } from "@/lib/plottingHistory";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import {
  beginDetourEdit,
  closeDetourEditor,
  confirmDiscard,
  detourEditor,
  detourFromWire,
  detourUi,
  openSession,
  pickRestrictionVertex,
  resetRestrictionEditor,
  resetSessionStore,
  restrictionEditor,
  seedSessionDocument,
  serverId,
  sessionState,
  setDetourLabel,
  startNewRestriction,
  toggleDetourVisibility,
  useDetourUiStore,
  useRestrictionUiStore,
  type Detour,
  type DirectionDocument,
} from "@/features/routes/workspace/editing";
import {
  activeEditor,
  closeAllEditors,
  enterRestrictions,
  escapeAction,
  exitRestrictions,
  isSessionDirty,
  isSessionSaving,
  mapClickRoute,
  openDetourEdit,
  openDetourNew,
  redoEditing,
  resetEditingSession,
  runEscape,
  undoTarget,
  undoEditing,
  useEditingSession,
  type SessionSnapshot,
} from "@/features/routes/workspace/plotting";

function snapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    routeId: "route-1",
    focusedRouteId: null,
    tool: "select",
    saving: false,
    draftDirty: false,
    stopSelected: false,
    searchActive: false,
    detourOpen: false,
    detourEditId: null,
    detourSaving: false,
    detourTouched: false,
    restrictionEditing: false,
    restrictionMode: "idle",
    restrictionDetourId: null,
    restrictionSaving: false,
    restrictionDirty: false,
    ...overrides,
  };
}

const noEscapeContext = {
  childDialog: false,
  formField: false,
  hasRoute: true,
  focused: false,
};

const plottingEntry: HistoryEntry = {
  kind: "snap_applied",
  previous: null,
  applied: {
    type: "LineString",
    coordinates: [
      [120.98, 14.6],
      [120.99, 14.61],
    ],
  },
  stops: [],
  previousStops: null,
};

beforeEach(() => {
  resetEditingSession();
});

describe("activeEditor precedence", () => {
  it("puts the restriction editor above the detour editor above plotting", () => {
    expect(
      activeEditor(
        snapshot({ restrictionEditing: true, detourOpen: true, routeId: "r1" }),
      ),
    ).toBe("restriction");
    expect(activeEditor(snapshot({ detourOpen: true, routeId: "r1" }))).toBe(
      "detour",
    );
    expect(activeEditor(snapshot({ routeId: "r1" }))).toBe("plotting");
    expect(activeEditor(snapshot({ routeId: null }))).toBe("none");
  });
});

describe("mapClickRoute", () => {
  it("ignores clicks while a save is in flight", () => {
    expect(mapClickRoute(snapshot({ saving: true, tool: "add" }))).toEqual({
      kind: "ignore",
    });
  });

  it("routes restriction picking to the base or detour polyline", () => {
    expect(
      mapClickRoute(
        snapshot({
          restrictionEditing: true,
          restrictionMode: "picking",
          tool: "add",
        }),
      ),
    ).toEqual({ kind: "pickRestrictionVertex", target: "base" });
    expect(
      mapClickRoute(
        snapshot({
          restrictionEditing: true,
          restrictionMode: "picking",
          tool: "add",
          restrictionDetourId: "detour-1",
        }),
      ),
    ).toEqual({ kind: "pickRestrictionVertex", target: "detour" });
  });

  it("never picks once the range is complete", () => {
    expect(
      mapClickRoute(
        snapshot({
          restrictionEditing: true,
          restrictionMode: "idle",
          tool: "add",
        }),
      ),
    ).toEqual({ kind: "restrictionNoop" });
  });

  it("sends detour clicks to the detour editor only with the Add tool", () => {
    expect(mapClickRoute(snapshot({ detourOpen: true, tool: "add" }))).toEqual({
      kind: "detourClick",
    });
    expect(
      mapClickRoute(snapshot({ detourOpen: true, tool: "select" })),
    ).toEqual({ kind: "clearSelection" });
  });

  it("routes base-route clicks by tool and does nothing without a route", () => {
    expect(mapClickRoute(snapshot({ tool: "add" }))).toEqual({
      kind: "addStop",
    });
    expect(mapClickRoute(snapshot({ tool: "select" }))).toEqual({
      kind: "clearSelection",
    });
    expect(mapClickRoute(snapshot({ routeId: null, tool: "add" }))).toEqual({
      kind: "none",
    });
  });
});

describe("escapeAction order", () => {
  it("stands down for a child dialog or a form field", () => {
    expect(
      escapeAction(snapshot({ detourOpen: true }), {
        ...noEscapeContext,
        childDialog: true,
      }),
    ).toEqual({ kind: "ignore" });
    expect(
      escapeAction(snapshot({ detourOpen: true }), {
        ...noEscapeContext,
        formField: true,
      }),
    ).toEqual({ kind: "ignore" });
  });

  it("leaves the restriction editor before anything else", () => {
    expect(
      escapeAction(
        snapshot({ restrictionEditing: true, detourOpen: true }),
        noEscapeContext,
      ),
    ).toEqual({ kind: "exitRestriction" });
  });

  it("clears a detour stop selection before closing the detour", () => {
    expect(
      escapeAction(
        snapshot({ detourOpen: true, stopSelected: true }),
        noEscapeContext,
      ),
    ).toEqual({ kind: "clearStopSelection" });
    expect(
      escapeAction(snapshot({ detourOpen: true }), noEscapeContext),
    ).toEqual({ kind: "closeDetour" });
  });

  it("closes search, then the route, then the focus plate", () => {
    expect(
      escapeAction(snapshot({ searchActive: true }), noEscapeContext),
    ).toEqual({ kind: "clearSearch" });
    expect(escapeAction(snapshot(), noEscapeContext)).toEqual({
      kind: "closeRoute",
    });
    expect(
      escapeAction(snapshot({ routeId: null }), {
        ...noEscapeContext,
        hasRoute: false,
        focused: true,
      }),
    ).toEqual({ kind: "clearFocus" });
  });
});

describe("undoTarget", () => {
  it("targets the detour editor while it is open", () => {
    expect(undoTarget(snapshot({ detourOpen: true }))).toBe("detour");
  });

  it("disables undo in Restrictions mode", () => {
    expect(
      undoTarget(snapshot({ restrictionEditing: true, detourOpen: true })),
    ).toBe("none");
  });

  it("targets plotting when a route is open and nothing else is live", () => {
    expect(undoTarget(snapshot())).toBe("plotting");
    expect(undoTarget(snapshot({ routeId: null }))).toBe("none");
  });

  it("disables undo while any store saves", () => {
    expect(undoTarget(snapshot({ saving: true }))).toBe("none");
    expect(undoTarget(snapshot({ detourOpen: true, detourSaving: true }))).toBe(
      "none",
    );
    expect(
      undoTarget(snapshot({ detourOpen: true, restrictionSaving: true })),
    ).toBe("none");
  });
});

describe("session flags", () => {
  it("is dirty from any of the four sources", () => {
    expect(isSessionDirty(snapshot())).toBe(false);
    expect(isSessionDirty(snapshot({ draftDirty: true }))).toBe(true);
    expect(isSessionDirty(snapshot({ detourTouched: true }))).toBe(true);
    expect(isSessionDirty(snapshot({ restrictionDirty: true }))).toBe(true);
    expect(isSessionDirty(snapshot(), true)).toBe(true);
  });

  it("is saving while any store saves", () => {
    expect(isSessionSaving(snapshot())).toBe(false);
    expect(isSessionSaving(snapshot({ detourSaving: true }))).toBe(true);
    expect(isSessionSaving(snapshot({ restrictionSaving: true }))).toBe(true);
  });
});

const DETOUR_ROW = {
  detour_id: "det-1",
  direction_id: "dir-1",
  label: "Flood bypass",
  entry: { type: "Point", coordinates: [120.99, 14.61] },
  exit: { type: "Point", coordinates: [121.0, 14.62] },
  detour_polyline: {
    type: "LineString",
    coordinates: [
      [120.99, 14.61],
      [120.995, 14.65],
      [121.0, 14.62],
    ],
  },
  additional_distance_meters: 120,
  commuter_instruction: "Take the detour",
  driver_instruction: null,
  detour_stops: [],
  is_active: true,
};

function seedDocument(
  restrictions: DirectionDocument["restrictions"] = [],
  detours: readonly Detour[] = [],
): void {
  seedSessionDocument({
    id: "dir-1",
    version: 1,
    routeId: "route-1",
    label: "Outbound",
    meta: {
      name: "CPU–Tagbak",
      shortName: "CPU-Tagbak",
      color: "#1B6DB2",
      isActive: true,
      fareConfigId: null,
    },
    polyline: {
      coordinates: [
        [120.98, 14.6],
        [120.99, 14.61],
        [121.0, 14.62],
      ],
    },
    stops: [],
    detours,
    connections: [],
    restrictions,
  });
}

function detourDocument(): Detour {
  return detourFromWire(DETOUR_ROW as never);
}

/** Seeds the document with one saved detour and opens it for editing. */
function openDetourEditor(): void {
  resetSessionStore();
  seedDocument([], [detourDocument()]);
  beginDetourEdit("det-1");
}

function historyIndex(): number {
  return openSession(sessionState())?.historyIndex ?? -1;
}

/** Opens Restrictions mode with a dirty new range in the editing session. */
function dirtyNewRange(detours: readonly Detour[] = []): void {
  resetRestrictionEditor(true);
  resetSessionStore();
  seedDocument([], detours);
  enterRestrictions();
  startNewRestriction();
  pickRestrictionVertex(0);
  pickRestrictionVertex(1);
}

describe("undo/redo routing across the stores (ES-1, ES-2)", () => {
  it("undoes the detour, not the hidden route draft, while the detour is open", () => {
    const plottingUndo = vi.fn();
    usePlottingStore.setState({
      routeId: "route-1",
      history: { past: [plottingEntry], future: [] },
      undo: plottingUndo,
    });
    openDetourEditor();
    setDetourLabel("Renamed");
    expect(historyIndex()).toBe(1);

    undoEditing();

    // The detour transaction owns the history while it is open.
    expect(historyIndex()).toBe(0);
    expect(plottingUndo).not.toHaveBeenCalled();
  });

  it("does nothing while the restriction editor is active", () => {
    const plottingUndo = vi.fn();
    usePlottingStore.setState({
      routeId: "route-1",
      history: { past: [plottingEntry], future: [] },
      undo: plottingUndo,
    });
    useRestrictionUiStore.setState({ active: true });

    undoEditing();

    expect(plottingUndo).not.toHaveBeenCalled();
  });

  it("does nothing while a detour save is in flight", () => {
    usePlottingStore.setState({ routeId: "route-1" });
    openDetourEditor();
    setDetourLabel("Renamed");
    useDetourUiStore.setState({ saving: true });
    const before = historyIndex();

    undoEditing();

    expect(historyIndex()).toBe(before);
  });

  it("undoes the plotting draft when no other editor is live", () => {
    const plottingUndo = vi.fn();
    usePlottingStore.setState({ routeId: "route-1", undo: plottingUndo });

    undoEditing();

    expect(plottingUndo).toHaveBeenCalledTimes(1);
  });

  it("routes redo to the same editor as undo", () => {
    const plottingRedo = vi.fn();
    usePlottingStore.setState({ routeId: "route-1", redo: plottingRedo });
    openDetourEditor();
    setDetourLabel("Renamed");
    undoEditing();
    expect(historyIndex()).toBe(0);

    redoEditing();

    expect(historyIndex()).toBe(1);
    expect(plottingRedo).not.toHaveBeenCalled();
  });
});

describe("toolbar undo readiness follows the live editor (ES-1)", () => {
  it("offers undo for the detour editor while the detour is open", () => {
    usePlottingStore.setState({
      routeId: "route-1",
      history: { past: [plottingEntry], future: [] },
    });
    openDetourEditor();
    setDetourLabel("Renamed");
    const { result } = renderHook(() => useEditingSession());
    expect(result.current.canUndo).toBe(true);

    const plottingUndo = vi.fn();
    usePlottingStore.setState({ undo: plottingUndo });
    act(() => result.current.undo());
    expect(historyIndex()).toBe(0);
    expect(plottingUndo).not.toHaveBeenCalled();
  });

  it("disables undo in Restrictions mode even with plotting history", () => {
    usePlottingStore.setState({
      routeId: "route-1",
      history: { past: [plottingEntry], future: [] },
    });
    useRestrictionUiStore.setState({ active: true });
    const { result } = renderHook(() => useEditingSession());
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
  });

  it("disables undo while a detour save is in flight", () => {
    usePlottingStore.setState({ routeId: "route-1" });
    openDetourEditor();
    setDetourLabel("Renamed");
    useDetourUiStore.setState({ saving: true });
    const { result } = renderHook(() => useEditingSession());
    expect(result.current.canUndo).toBe(false);
    expect(result.current.saving).toBe(true);
  });
});

describe("Esc in the restriction editor (ES-3)", () => {
  it("leaves a clean restriction editor instead of closing the route", () => {
    usePlottingStore.setState({ routeId: "route-1" });
    useRestrictionUiStore.setState({ active: true });

    const kind = runEscape(noEscapeContext);

    expect(kind).toBe("exitRestriction");
    expect(restrictionEditor().editing).toBe(false);
  });

  it("raises the restriction discard prompt for a dirty range", () => {
    usePlottingStore.setState({ routeId: "route-1" });
    dirtyNewRange();

    const kind = runEscape(noEscapeContext);

    expect(kind).toBe("exitRestriction");
    expect(restrictionEditor().editing).toBe(true);
    expect(restrictionEditor().discardPrompt).toBe("exit");
  });
});

describe("branch transitions guard the restriction editor (ES-5)", () => {
  it("opens a detour directly when no restriction editor is live", () => {
    usePlottingStore.setState({ routeId: "route-1" });
    resetSessionStore();
    seedDocument([], [detourDocument()]);

    openDetourEdit("det-1");

    expect(detourEditor()?.editDetourId).toEqual(serverId("det-1"));
  });

  it("asks before discarding a dirty restriction range, then opens the detour", () => {
    usePlottingStore.setState({ routeId: "route-1" });
    dirtyNewRange([detourDocument()]);

    openDetourEdit("det-1");

    expect(detourEditor()).toBeNull();
    expect(restrictionEditor().discardPrompt).toBe("exit");

    act(() => {
      confirmDiscard();
    });

    expect(restrictionEditor().editing).toBe(false);
    expect(detourEditor()?.editDetourId).toEqual(serverId("det-1"));
  });

  it("leaves a clean restriction editor and starts a new alternative", () => {
    usePlottingStore.setState({ routeId: "route-1" });
    useRestrictionUiStore.setState({ active: true });
    resetSessionStore();
    seedDocument([], [detourDocument()]);

    openDetourNew();

    expect(restrictionEditor().editing).toBe(false);
    expect(detourEditor()?.editDetourId).toBeNull();
  });

  it("refuses the transition while a restriction save is in flight", () => {
    usePlottingStore.setState({ routeId: "route-1" });
    useRestrictionUiStore.setState({ active: true, saving: true });
    resetSessionStore();
    seedDocument([], [detourDocument()]);

    openDetourEdit("det-1");

    expect(detourEditor()).toBeNull();
    expect(restrictionEditor().editing).toBe(true);
  });
});

describe("mode transitions and reset", () => {
  it("enters restrictions on the focused detour, otherwise on Main", () => {
    openDetourEditor();
    enterRestrictions();
    expect(restrictionEditor().detourId).toBe("det-1");
    expect(usePlottingStore.getState().tool).toBe("select");

    exitRestrictions();
    expect(restrictionEditor().editing).toBe(false);

    closeDetourEditor();
    enterRestrictions();
    expect(restrictionEditor().detourId).toBeNull();
  });

  it("closes every editor on a route switch", () => {
    openDetourEditor();
    useRestrictionUiStore.setState({ active: true });

    closeAllEditors();

    expect(detourEditor()).toBeNull();
    expect(restrictionEditor().editing).toBe(false);
  });

  it("clears the detour view preferences on a sign-out reset", () => {
    openDetourEditor();
    toggleDetourVisibility("detour-1");
    expect(detourUi().hiddenDetourIds).toEqual(["detour-1"]);

    resetEditingSession();

    expect(detourEditor()).toBeNull();
    expect(detourUi().hiddenDetourIds).toEqual([]);
  });
});
