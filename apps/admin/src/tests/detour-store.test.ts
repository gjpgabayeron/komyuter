import { describe, expect, it, vi } from "vitest";
import type { CoordinatePair, GeoLineString } from "@komyuter/shared";
import {
  createDetourStore,
  detourLoopKeys,
  type DetourTarget,
  type DetourDraftSnapshot,
  type LoopSnapper,
} from "@/features/detours/detourStore";
import { detourDraftSignature } from "@/features/detours/target";
import { projectPointOnPolyline } from "@komyuter/shared";

const BASE: GeoLineString = {
  type: "LineString",
  coordinates: [
    [122.5, 10.6],
    [122.51, 10.61],
    [122.52, 10.62],
  ],
};

const STOPS = [
  {
    stop_id: "stop-1",
    name: "Stop 1",
    location: [122.5, 10.6] as CoordinatePair,
  },
  {
    stop_id: "stop-3",
    name: "Stop 3",
    location: [122.51, 10.61] as CoordinatePair,
  },
  {
    stop_id: "stop-2",
    name: "Stop 2",
    location: [122.52, 10.62] as CoordinatePair,
  },
];

const TARGET: DetourTarget = {
  directionId: "dir-1",
  directionLabel: "Outbound",
  routeId: "route-1",
  routeName: "Route 1",
  basePolyline: BASE,
  existingDetourCount: 2,
  stops: STOPS,
};

const snapMock = vi.fn(async (coordinates: CoordinatePair[]) => ({
  type: "LineString",
  coordinates,
}));
const stubSnap: LoopSnapper = snapMock as unknown as LoopSnapper;

const SPLIT = [122.5, 10.6] as CoordinatePair;
const MERGE = [122.52, 10.62] as CoordinatePair;
const WAYPOINT = [122.505, 10.605] as CoordinatePair;

const EARTH_RADIUS_METERS = 6_371_000;
function offsetNorth(base: CoordinatePair, meters: number): CoordinatePair {
  return [base[0], base[1] + (meters * 180) / (Math.PI * EARTH_RADIUS_METERS)];
}

function detourStopFixture() {
  return {
    id: "stop-a",
    name: "Detour stop",
    location: WAYPOINT,
    type: "waiting_area" as const,
    is_guaranteed_service: false,
    landmark_hint: null,
    notes: null,
  };
}

function openNewStore() {
  const store = createDetourStore(stubSnap);
  store.getState().openNew(TARGET);
  return store;
}

function readyLoopState(
  store: ReturnType<typeof openNewStore>,
  loop: GeoLineString,
) {
  const state = store.getState();
  return {
    status: "ready" as const,
    ...detourLoopKeys(state.entry, state.exit, state.detourStops),
    loop,
  };
}

/** Places split → merge → one waypoint (the core branching-node flow). */
function placeNodes(
  store: ReturnType<typeof openNewStore>,
  split: CoordinatePair = SPLIT,
  merge: CoordinatePair = MERGE,
  waypoint: CoordinatePair = WAYPOINT,
) {
  store.getState().handleMapClick(split);
  store.getState().handleMapClick(merge);
  store.getState().handleMapClick(waypoint);
}

describe("detour store — branching nodes (split → merge → path)", () => {
  it("places split first, merge second, then treats clicks as detour stops", async () => {
    const store = openNewStore();
    const get = () => store.getState();

    get().handleMapClick(SPLIT);
    expect(get().entry?.index).toBe(0);
    expect(get().mode).toBe("exit");

    get().handleMapClick(MERGE);
    expect(get().exit?.index).toBe(2);
    expect(get().mode).toBe("waypoint");

    get().handleMapClick(WAYPOINT);
    expect(get().detourStops).toHaveLength(1);
    expect(get().detourStops[0]?.location).toEqual(WAYPOINT);
    expect(get().label).toBe("Detour 3"); // count-based default
    expect(get().composeError).toBeNull();

    await vi.waitFor(() => expect(get().loop).not.toBeNull());
    expect(get().additionalDistanceMeters).not.toBeNull();
  });

  it("refuses an exit placed BEFORE the split (order) and offers a swap", () => {
    const store = openNewStore();
    const get = () => store.getState();
    get().handleMapClick(MERGE); // split at the last vertex
    get().handleMapClick(SPLIT); // merge attempt BEHIND it
    expect(get().refusal?.kind).toBe("order");
    expect(get().mode).toBe("exit");

    get().swapEntryExit();
    expect(get().entry?.index).toBe(0);
    expect(get().exit?.index).toBe(2);
    expect(get().refusal).toBeNull();
    expect(get().mode).toBe("waypoint");
  });

  it("refuses a merge within the degenerate minimum of the split", () => {
    const store = openNewStore();
    const get = () => store.getState();
    get().handleMapClick(SPLIT);
    get().handleMapClick([122.50005, 10.60005]); // ~8 m away
    expect(get().refusal?.kind).toBe("degenerate");
    expect(get().exit).toBeNull();
  });

  it("refuses an off-route SPLIT click with a recovery message", () => {
    const store = openNewStore();
    const get = () => store.getState();
    get().handleMapClick([122.9, 10.9]);
    expect(get().composeError).not.toBeNull();
    expect(get().entry).toBeNull();
  });

  it("keeps appending detour stops in waypoint mode; edited text survives", async () => {
    const store = openNewStore();
    const get = () => store.getState();
    placeNodes(store);
    await vi.waitFor(() => expect(get().loop).not.toBeNull());
    get().setLabel("My custom name");

    get().handleMapClick([122.507, 10.607]);
    expect(get().detourStops).toHaveLength(2);
    expect(get().label).toBe("My custom name");
    expect(get().entry?.index).toBe(0);
    expect(get().exit?.index).toBe(2);
  });
});

describe("detour store — save gate blocks before any HTTP (T016, SC-014)", () => {
  it("refuses to validate until split, merge, stops, and instruction exist", async () => {
    const store = openNewStore();
    const get = () => store.getState();

    let result = get().validateSave();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("SPLIT");

    get().handleMapClick(SPLIT);
    result = get().validateSave();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("MERGE");

    get().handleMapClick(MERGE);
    // No waypoints yet — the path has nothing to detour through.
    result = get().validateSave();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("detour stops");

    get().handleMapClick(WAYPOINT);
    await vi.waitFor(() => expect(get().loop).not.toBeNull());
    get().setCommuterInstruction(""); // the custom text was auto-filled
    result = get().validateSave();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("instruction");

    // The gate is pure — a refuse/reason pass never fires the snapper.
    const callsBefore = snapMock.mock.calls.length;
    result = get().validateSave();
    expect(snapMock.mock.calls).toHaveLength(callsBefore);

    get().setCommuterInstruction("Take the diversion.");
    get().setDriverInstruction("Watch for the left turn.");
    result = get().validateSave();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload.label).toBe("Detour 3");
      expect(result.payload.entry.coordinates).toEqual(SPLIT);
      expect(result.payload.exit.coordinates).toEqual(MERGE);
      expect(result.payload.detour_stops).toHaveLength(1);
      expect(result.payload.commuter_instruction).toBe("Take the diversion.");
      expect(result.payload.driver_instruction).toBe(
        "Watch for the left turn.",
      );
    }
  });

  it("auto-fills the rider instruction on the first waypoint (empty only)", async () => {
    const store = openNewStore();
    const get = () => store.getState();
    get().handleMapClick(SPLIT);
    get().handleMapClick(MERGE);
    expect(get().commuterInstruction).toBe("");
    get().handleMapClick(WAYPOINT);
    expect(get().commuterInstruction).toBe("Take the detour");
  });
});

describe("detour store — undo/redo (US4, FR-019)", () => {
  it("undoes and redoes node placement phase by phase", async () => {
    const store = openNewStore();
    const get = () => store.getState();

    get().handleMapClick(SPLIT);
    expect(get().canUndo()).toBe(true);
    get().undo();
    expect(get().entry).toBeNull();
    expect(get().mode).toBe("entry");
    expect(get().canRedo()).toBe(true);

    get().redo();
    expect(get().entry?.index).toBe(0);
    expect(get().mode).toBe("exit");
    expect(get().canRedo()).toBe(false);
  });

  it("coalesces a label edit into one step (D4)", () => {
    const store = openNewStore();
    const get = () => store.getState();

    get().setLabel("Detour 9");
    get().setLabel("Detour 8");
    expect(get().label).toBe("Detour 8");
    expect(get().past).toHaveLength(1);
    get().undo();
    expect(get().label).toBe("Detour 3"); // the seeded default
    get().redo();
    expect(get().label).toBe("Detour 8");

    // Identity writes never create history noise.
    const futureBefore = get().future.length;
    get().setLabel("Detour 8");
    expect(get().future.length).toBe(futureBefore);
  });
});

describe("detour store — marker interactions (move + select)", () => {
  it("moves a detour stop (drag) and rebuilds the loop, recorded in history", async () => {
    const store = openNewStore();
    const get = () => store.getState();
    placeNodes(store);
    await vi.waitFor(() => expect(get().loop).not.toBeNull());
    const id = get().detourStops[0]!.id;

    get().moveDetourStop(id, [122.506, 10.606]);
    expect(get().detourStops[0]?.location).toEqual([122.506, 10.606]);
    expect(get().canUndo()).toBe(true);
    await vi.waitFor(() => {
      expect(get().loop?.coordinates[1]).toEqual([122.506, 10.606]);
    });

    get().undo();
    expect(get().detourStops[0]?.location).toEqual(WAYPOINT);
  });

  it("select/deselect a detour stop, cleared by placing a new one", () => {
    const store = openNewStore();
    const get = () => store.getState();
    placeNodes(store);
    const id = get().detourStops[0]!.id;
    get().selectDetourStop(id);
    expect(get().selectedDetourStopId).toBe(id);

    get().selectDetourStop(null);
    expect(get().selectedDetourStopId).toBeNull();

    get().selectDetourStop(id);
    get().handleMapClick([122.507, 10.607]); // places another stop
    expect(get().selectedDetourStopId).toBeNull();
    expect(get().detourStops).toHaveLength(2);
  });
});

describe("detour store — draggable split/merge nodes", () => {
  it("drags the split node back onto the route (re-projected) and rebuilds", async () => {
    const store = openNewStore();
    const get = () => store.getState();
    placeNodes(store);
    await vi.waitFor(() => expect(get().loop).not.toBeNull());

    get().moveEntry([122.50003, 10.60003]); // near the route start
    expect(get().entry?.coordinate[0]).toBeGreaterThan(122.5);
    expect(get().entry?.coordinate[0]).toBeLessThan(122.51);
    expect(get().canUndo()).toBe(true);

    get().undo();
    expect(get().entry?.coordinate).toEqual(SPLIT);
  });

  it("drags the merge node and refuses an off-corridor drop", async () => {
    const store = openNewStore();
    const get = () => store.getState();
    placeNodes(store);
    await vi.waitFor(() => expect(get().loop).not.toBeNull());

    get().moveExit([122.9, 10.9]); // far off the route — ignored
    expect(get().exit?.coordinate).toEqual(MERGE);

    get().moveExit([122.5195, 10.62]);
    expect(get().exit?.coordinate[0]).toBeGreaterThan(122.51);
  });
});

describe("detour store — sidebar visibility toggles (display-only)", () => {
  it("toggles a saved detour's map visibility", () => {
    const store = openNewStore();
    const get = () => store.getState();
    expect(get().hiddenDetourIds).toEqual([]);

    get().toggleDetourVisibility("det-1");
    expect(get().hiddenDetourIds).toEqual(["det-1"]);
    get().toggleDetourVisibility("det-1");
    expect(get().hiddenDetourIds).toEqual([]);
    get().toggleDetourVisibility("det-1");
    get().toggleDetourVisibility("det-2");
    expect(get().hiddenDetourIds).toEqual(["det-1", "det-2"]);
  });
});

describe("detour store — late-bound stops (target context still supplied)", () => {
  it("binds stops into the target once they arrive, and ignores an identical list", () => {
    const store = createDetourStore(stubSnap);
    store.getState().openNew({ ...TARGET, stops: [] });
    const get = () => store.getState();
    expect(get().target?.stops).toHaveLength(0);

    get().setTargetStops(STOPS);
    expect(get().target?.stops).toHaveLength(3);

    const bound = get().target?.stops;
    get().setTargetStops(STOPS.map((stop) => ({ ...stop })));
    expect(get().target?.stops).toBe(bound);
  });

  it("replaces the stop list a restored target arrived with (L-25)", () => {
    const store = createDetourStore(stubSnap);
    // A saved detour restored from the server carries the stops it was built
    // with; the Direction has since been edited.
    store.getState().openEdit(
      {
        detour_id: "det-1",
        direction_id: TARGET.directionId,
        label: "Flood",
        entry: { type: "Point", coordinates: [122.5, 10.7] },
        exit: { type: "Point", coordinates: [122.51, 10.71] },
        detour_polyline: { type: "LineString", coordinates: [] },
        additional_distance_meters: 400,
        commuter_instruction: "",
        driver_instruction: null,
        is_active: true,
        detour_stops: [],
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
        created_by: { userId: "user-1", name: "Owner" },
        updated_by: { userId: "user-1", name: "Owner" },
      },
      TARGET,
    );
    const get = () => store.getState();
    const stale = STOPS.slice(0, 1);
    get().setTargetStops(STOPS);
    expect(get().target?.stops).toHaveLength(3);
    get().setTargetStops(stale);
    expect(get().target?.stops).toHaveLength(1);
    expect(get().target?.stops[0]?.stop_id).toBe(STOPS[0]?.stop_id);
  });
});

describe("detour store — draft persistence (US4, T031)", () => {
  it("serializes a round-trippable snapshot with mode + stops", async () => {
    const store = openNewStore();
    const get = () => store.getState();
    placeNodes(store);
    await vi.waitFor(() => expect(get().loop).not.toBeNull());

    const draft = store.getState().serializeDraft();
    expect(draft).not.toBeNull();
    if (!draft) return;
    expect(draft.target.directionId).toBe("dir-1");
    expect(draft.mode).toBe("waypoint");
    expect(draft.detourStops).toHaveLength(1);

    store.getState().close();
    const restored = createDetourStore(stubSnap);
    restored.getState().restoreDraft(draft);
    const state = restored.getState();
    expect(state.open).toBe(true);
    expect(state.mode).toBe("waypoint");
    expect(state.entry?.index).toBe(0);
    expect(state.exit?.index).toBe(2);
    expect(state.detourStops).toHaveLength(1);
    expect(state.draftOffer).toBe(false);
  });

  it("restores the edited detour baseline so save takes the update path (H6)", async () => {
    const store = openNewStore();
    placeNodes(store);
    await vi.waitFor(() => expect(store.getState().loop).not.toBeNull());
    const draft = store.getState().serializeDraft();
    expect(draft).not.toBeNull();
    if (!draft) return;
    draft.editDetourId = "det-1";
    draft.editBaseline = {
      detour_id: "det-1",
      label: draft.label,
    } as never;

    const restored = createDetourStore(stubSnap);
    restored.getState().restoreDraft(draft);

    expect(restored.getState().editBaseline?.detour_id).toBe("det-1");
    expect(restored.getState().editDetourId).toBe("det-1");
  });
});

describe("detour store — M2d detour hardening (D3, D4, D6, D7)", () => {
  it("coalesces a label burst into one undo step and clears touched at the opened state (D4)", () => {
    const store = openNewStore();
    const get = () => store.getState();
    expect(get().label).toBe("Detour 3");

    get().setLabel("Detour 3 A");
    get().setLabel("Detour 3 AB");
    get().setLabel("Detour 3 ABC");
    expect(get().past).toHaveLength(1);

    get().undo();
    expect(get().label).toBe("Detour 3");
    // Back at the composition the editor opened with: nothing to save.
    expect(get().touched).toBe(false);
  });

  it("surfaces a deleted saved detour and can keep the work as a new one (D6)", () => {
    const store = createDetourStore(stubSnap);
    const get = () => store.getState();
    get().openNew(TARGET);
    placeNodes(store);
    get().setDeleted(true);
    expect(get().deleted).toBe(true);

    get().keepAsNew();
    expect(get().deleted).toBe(false);
    expect(get().editDetourId).toBeNull();
    expect(get().editBaseline).toBeNull();
    expect(get().touched).toBe(true);
    expect(get().detourStops).toHaveLength(1);
  });

  it("refuses a split point that is no longer on the base polyline (D7)", () => {
    const store = openNewStore();
    const get = () => store.getState();
    store.setState({
      entry: { coordinate: [122.7, 10.8], index: 0 } as never,
      exit: { coordinate: MERGE, index: 2 } as never,
      detourStops: [
        {
          id: "stop-a",
          name: "Detour stop",
          location: WAYPOINT,
          type: "waiting_area",
          is_guaranteed_service: false,
          landmark_hint: null,
          notes: null,
        },
      ],
      loop: {
        type: "LineString",
        coordinates: [WAYPOINT, MERGE],
      },
      loopState: {
        status: "ready",
        entryKey: "122.7,10.8",
        exitKey: "122.52,10.62",
        stopsKey: "stop-a@122.505,10.605",
        loop: {
          type: "LineString",
          coordinates: [WAYPOINT, MERGE],
        },
      },
      label: "Flood bypass",
    });

    const result = get().validateSave();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/SPLIT node is no longer on the main route/i);
  });

  it("refuses a stale loop that does not start at the split (shared detour rule)", () => {
    const store = openNewStore();
    const get = () => store.getState();
    placeNodes(store);
    const staleLoop = {
      type: "LineString" as const,
      coordinates: [[122.51, 10.61] as CoordinatePair, WAYPOINT, MERGE],
    };
    store.setState({
      loop: staleLoop,
      loopState: readyLoopState(store, staleLoop),
      commuterInstruction: "Take the bypass.",
    });

    const result = get().validateSave();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/does not start at the SPLIT/i);
  });

  it("refuses a stale loop that does not end at the merge (shared detour rule)", () => {
    const store = openNewStore();
    const get = () => store.getState();
    placeNodes(store);
    const staleLoop = {
      type: "LineString" as const,
      coordinates: [SPLIT, WAYPOINT, [122.53, 10.63] as CoordinatePair],
    };
    store.setState({
      loop: staleLoop,
      loopState: readyLoopState(store, staleLoop),
      commuterInstruction: "Take the bypass.",
    });

    const result = get().validateSave();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/does not end at the MERGE/i);
  });

  it("refuses a degenerate split/merge pair at save (shared detour rule)", () => {
    const store = openNewStore();
    const get = () => store.getState();
    const loop = {
      type: "LineString" as const,
      coordinates: [SPLIT, WAYPOINT, SPLIT],
    };
    store.setState({
      entry: { coordinate: SPLIT, index: 0 } as never,
      exit: { coordinate: SPLIT, index: 0 } as never,
      detourStops: [detourStopFixture()],
      loop,
      loopState: {
        status: "ready",
        entryKey: "122.5,10.6",
        exitKey: "122.5,10.6",
        stopsKey: "stop-a@122.505,10.605",
        loop,
      },
      label: "Flood bypass",
      commuterInstruction: "Take the bypass.",
    });

    const result = get().validateSave();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/too close together/i);
  });

  it("aligns the placement degenerate boundary with the shared 30 m rule", () => {
    const baseCoords = [
      SPLIT,
      offsetNorth(SPLIT, 29.9),
      offsetNorth(SPLIT, 30.1),
      offsetNorth(SPLIT, 100),
    ];
    const target: DetourTarget = {
      ...TARGET,
      basePolyline: { type: "LineString", coordinates: baseCoords },
    };

    const withinStore = createDetourStore(stubSnap);
    withinStore.getState().openNew(target);
    withinStore.getState().handleMapClick(SPLIT);
    withinStore.getState().handleMapClick(offsetNorth(SPLIT, 29.9));
    expect(withinStore.getState().refusal?.kind).toBe("degenerate");
    expect(withinStore.getState().exit).toBeNull();

    const beyondStore = createDetourStore(stubSnap);
    beyondStore.getState().openNew(target);
    beyondStore.getState().handleMapClick(SPLIT);
    beyondStore.getState().handleMapClick(offsetNorth(SPLIT, 30.1));
    expect(beyondStore.getState().refusal).toBeNull();
    expect(beyondStore.getState().exit?.coordinate).toEqual(
      offsetNorth(SPLIT, 30.1),
    );
  });

  it("refuses a label another detour on the Direction already uses (D7)", () => {
    const store = createDetourStore(stubSnap);
    store
      .getState()
      .openNew({ ...TARGET, existingDetourLabels: ["Flood bypass"] });
    const get = () => store.getState();
    store.setState({
      entry: { coordinate: SPLIT, index: 0 } as never,
      exit: { coordinate: MERGE, index: 2 } as never,
      detourStops: [
        {
          id: "stop-a",
          name: "Detour stop",
          location: WAYPOINT,
          type: "waiting_area",
          is_guaranteed_service: false,
          landmark_hint: null,
          notes: null,
        },
      ],
      loop: { type: "LineString", coordinates: [SPLIT, WAYPOINT, MERGE] },
      loopState: {
        status: "ready",
        entryKey: "122.5,10.6",
        exitKey: "122.52,10.62",
        stopsKey: "stop-a@122.505,10.605",
        loop: { type: "LineString", coordinates: [SPLIT, WAYPOINT, MERGE] },
      },
      label: "Flood bypass",
      commuterInstruction: "Take the bypass.",
    });

    const result = get().validateSave();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/already uses that label/i);
  });
});

describe("detour draft signature (D3)", () => {
  const base = {
    directionId: "dir-1",
    editDetourId: null,
    entry: null,
    exit: null,
    loop: null,
    label: "Detour 3",
    commuterInstruction: "",
    driverInstruction: "",
    isActive: true,
    additionalDistanceMeters: null,
    detourStops: [
      {
        id: "stop-a",
        name: "Waiting area",
        location: [122.5, 10.6] as const,
        type: "waiting_area",
        is_guaranteed_service: false,
        landmark_hint: null,
        notes: null,
      },
    ],
  };

  it("changes when a detour stop is renamed or annotated", () => {
    const original = detourDraftSignature(base);
    expect(
      detourDraftSignature({
        ...base,
        detourStops: [{ ...base.detourStops[0]!, name: "Corner" }],
      }),
    ).not.toBe(original);
    expect(
      detourDraftSignature({
        ...base,
        detourStops: [{ ...base.detourStops[0]!, notes: "Under the tree" }],
      }),
    ).not.toBe(original);
  });

  it("does not change for a render-only difference", () => {
    expect(detourDraftSignature(base)).toBe(detourDraftSignature({ ...base }));
  });
});

describe("detour store — M2d re-audit (RA-19, RA-31)", () => {
  it("frees the deleted detour's own label when the work is kept as new (RA-19)", () => {
    const store = createDetourStore(stubSnap);
    store
      .getState()
      .openNew({ ...TARGET, existingDetourLabels: ["Flood bypass"] });
    const get = () => store.getState();
    get().setDeleted(true);
    store.setState({
      editDetourId: "det-1",
      editBaseline: {
        detour_id: "det-1",
        label: "Flood bypass",
      } as never,
      label: "Flood bypass",
    });

    get().keepAsNew();

    expect(get().target?.existingDetourLabels).toEqual([]);
    expect(get().detourStops).toHaveLength(0);
  });

  it("coalesces a typed detour-stop text into one undo step (RA-31)", () => {
    const store = openNewStore();
    const get = () => store.getState();
    placeNodes(store);
    const stopId = get().detourStops[0]!.id;
    const before = get().past.length;

    get().updateDetourStop(stopId, { name: "Corner" });
    get().updateDetourStop(stopId, { name: "Corner Store" });
    get().updateDetourStop(stopId, { name: "Corner Store A" });

    expect(get().past).toHaveLength(before + 1);
  });

  it("starts a fresh text history after opening another detour (M13)", () => {
    const store = openNewStore();
    const get = () => store.getState();
    get().setLabel("First session");
    get().openNew({ ...TARGET, existingDetourCount: 1 });
    get().setLabel("Second session");

    expect(get().past).toHaveLength(1);
  });

  it("gives two new detours distinct session identities (R4)", () => {
    const store = openNewStore();
    const first = store.getState().draftSessionId;
    store.getState().openNew({ ...TARGET, existingDetourCount: 1 });
    const second = store.getState().draftSessionId;

    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first);
  });
});

describe("restoring a detour draft onto a moved route (L-14)", () => {
  // The same corridor, re-drawn: the draft was composed against BASE, the
  // editor is now open on this path.
  const MOVED: GeoLineString = {
    type: "LineString",
    coordinates: [
      [122.5, 10.6],
      [122.515, 10.615],
      [122.52, 10.62],
    ],
  };
  const movedTarget: DetourTarget = { ...TARGET, basePolyline: MOVED };

  function draft() {
    return {
      target: TARGET,
      mode: "waypoint" as const,
      // Indices that only make sense on BASE; a restore must not trust them.
      entry: {
        coordinate: [122.5, 10.6] as CoordinatePair,
        index: 7,
        fraction: 0.9,
        distanceMeters: 12,
      },
      exit: {
        coordinate: [122.52, 10.62] as CoordinatePair,
        index: 9,
        fraction: 0.1,
        distanceMeters: 8,
      },
      detourStops: [],
      loop: {
        type: "LineString",
        coordinates: [
          [122.5, 10.6],
          [122.52, 10.62],
        ],
      } as GeoLineString,
      loopState: {
        status: "none",
      },
      label: "Bridge closed",
      commuterInstruction: "Take the footbridge",
      driverInstruction: "Turn right at the plaza",
      isActive: true,
      additionalDistanceMeters: 420,
      editDetourId: null,
      editBaseline: null,
      baselineDetourCount: 2,
    } as DetourDraftSnapshot;
  }

  it("projects the restored nodes onto the route the editor is open on", () => {
    const store = createDetourStore(stubSnap);
    store.getState().openNew(movedTarget);
    store.getState().restoreDraft(draft());

    const state = store.getState();
    expect(state.target?.basePolyline).toEqual(MOVED);
    expect(state.entry).toEqual(
      projectPointOnPolyline([122.5, 10.6], MOVED.coordinates, 5000),
    );
    expect(state.exit).toEqual(
      projectPointOnPolyline([122.52, 10.62], MOVED.coordinates, 5000),
    );
    expect(state.entry?.index).not.toBe(7);
    expect(state.exit?.index).not.toBe(9);
    expect(state.mode).toBe("waypoint");
    expect(state.touched).toBe(true);
    expect(state.label).toBe("Bridge closed");
  });

  it("drops a node the new path no longer reaches and returns to its phase", async () => {
    const store = createDetourStore(stubSnap);
    store.getState().openNew(movedTarget);
    const gone = draft();
    // A split left behind when the route was re-drawn 50 km away.
    gone.entry = {
      coordinate: [121.0, 14.0] as CoordinatePair,
      index: 0,
      fraction: 0,
      distanceMeters: 0,
    };
    store.getState().restoreDraft(gone);

    const state = store.getState();
    expect(state.entry).toBeNull();
    expect(state.exit).not.toBeNull();
    expect(state.mode).toBe("entry");
    expect(state.loop).toBeNull();
    expect(state.additionalDistanceMeters).toBeNull();
    await Promise.resolve();
    // The dropped node is never snapped into a loop on its own.
    expect(store.getState().loop).toBeNull();
  });
});

describe("detour store - explicit loop-build state", () => {
  it("refuses to save while a loop build is pending and clears the old loop", () => {
    let resolveSnap!: (line: GeoLineString) => void;
    const store = createDetourStore(
      () =>
        new Promise<GeoLineString>((resolve) => {
          resolveSnap = resolve;
        }),
    );
    store.getState().openNew(TARGET);
    store.getState().handleMapClick(SPLIT);
    store.getState().handleMapClick(MERGE);
    store.getState().handleMapClick(WAYPOINT);

    const state = store.getState();
    expect(state.loopState.status).toBe("building");
    expect(state.loop).toBeNull();
    const pending = state.validateSave();
    expect(pending.ok).toBe(false);
    if (!pending.ok) expect(pending.reason).toMatch(/still building/i);
    resolveSnap({ type: "LineString", coordinates: [SPLIT, WAYPOINT, MERGE] });
  });

  it("refuses to save after the loop build fails", async () => {
    const store = createDetourStore(async () => {
      throw new Error("snap unavailable");
    });
    store.getState().openNew(TARGET);
    store.getState().handleMapClick(SPLIT);
    store.getState().handleMapClick(MERGE);
    store.getState().handleMapClick(WAYPOINT);
    await vi.waitFor(() =>
      expect(store.getState().loopState.status).toBe("error"),
    );

    expect(store.getState().mapboxWarning).toBe("upstream_error");
    const result = store.getState().validateSave();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/could not be built/i);
  });

  it("restores a draft as building and ignores the draft's stale loop", async () => {
    const seed = openNewStore();
    placeNodes(seed);
    await vi.waitFor(() => expect(seed.getState().loop).not.toBeNull());
    seed.getState().setLabel("Restored detour");
    seed.getState().setCommuterInstruction("Take the detour");
    const savedDraft = seed.getState().serializeDraft();
    expect(savedDraft?.loop).not.toBeNull();

    let resolveSnap!: (line: GeoLineString) => void;
    const restored = createDetourStore(
      () =>
        new Promise<GeoLineString>((resolve) => {
          resolveSnap = resolve;
        }),
    );
    restored.getState().openNew(TARGET);
    restored.getState().restoreDraft(savedDraft!);

    const state = restored.getState();
    expect(state.loop).toBeNull();
    expect(state.loopState.status).toBe("building");
    expect(state.additionalDistanceMeters).toBeNull();
    const pending = state.validateSave();
    expect(pending.ok).toBe(false);
    if (!pending.ok) expect(pending.reason).toMatch(/still building/i);

    resolveSnap(savedDraft!.loop!);
    await vi.waitFor(() =>
      expect(restored.getState().loopState.status).toBe("ready"),
    );
    const ready = restored.getState().validateSave();
    expect(ready.ok).toBe(true);
  });

  it("clears the saved loop when the moved route needs node reentry", () => {
    const store = openNewStore();
    store.getState().openEdit(
      {
        detour_id: "det-1",
        direction_id: TARGET.directionId,
        label: "Flood",
        entry: { type: "Point", coordinates: [122.5, 10.7] },
        exit: { type: "Point", coordinates: [122.51, 10.71] },
        detour_polyline: { type: "LineString", coordinates: [] },
        additional_distance_meters: 400,
        commuter_instruction: "",
        driver_instruction: null,
        is_active: true,
        detour_stops: [],
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
        created_by: { userId: "user-1", name: "Owner" },
        updated_by: { userId: "user-1", name: "Owner" },
      },
      TARGET,
    );

    const state = store.getState();
    expect(state.entry).toBeNull();
    expect(state.exit).toBeNull();
    expect(state.mode).toBe("entry");
    expect(state.loop).toBeNull();
    expect(state.loopState.status).toBe("none");
    expect(state.additionalDistanceMeters).toBeNull();
    expect(state.composeError).toMatch(/route moved/i);
  });

  it("rebuilds a restored building snapshot after undo instead of leaving save stuck", async () => {
    const resolvers: ((line: GeoLineString) => void)[] = [];
    const store = createDetourStore(
      () =>
        new Promise<GeoLineString>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    store.getState().openNew(TARGET);
    store.getState().handleMapClick(SPLIT);
    store.getState().handleMapClick(MERGE);
    store.getState().handleMapClick(WAYPOINT);
    const stopId = store.getState().detourStops[0]!.id;
    store.getState().moveDetourStop(stopId, [122.505, 10.606]);
    expect(store.getState().loopState.status).toBe("building");

    const pendingBeforeUndo = resolvers.length;
    store.getState().undo();

    const restored = store.getState();
    expect(restored.loopState.status).toBe("building");
    expect(resolvers.length).toBe(pendingBeforeUndo + 1);
    expect(restored.detourStops).toHaveLength(1);
    expect(restored.detourStops[0]!.location).toEqual(WAYPOINT);

    resolvers[resolvers.length - 1]!({
      type: "LineString",
      coordinates: [SPLIT, WAYPOINT, MERGE],
    });
    await vi.waitFor(() =>
      expect(store.getState().loopState.status).toBe("ready"),
    );
    expect(store.getState().loop).not.toBeNull();
    expect(store.getState().additionalDistanceMeters).not.toBeNull();
    expect(store.getState().validateSave().ok).toBe(true);

    const pendingBeforeRedo = resolvers.length;
    store.getState().redo();
    const redone = store.getState();
    expect(redone.loopState.status).toBe("building");
    expect(resolvers.length).toBe(pendingBeforeRedo + 1);
    expect(redone.detourStops[0]!.location).toEqual([122.505, 10.606]);

    resolvers[resolvers.length - 1]!({
      type: "LineString",
      coordinates: [SPLIT, [122.505, 10.606], MERGE],
    });
    await vi.waitFor(() =>
      expect(store.getState().loopState.status).toBe("ready"),
    );
    expect(store.getState().validateSave().ok).toBe(true);
  });

  it("restores the warning together with loop-state snapshots on undo and redo", async () => {
    const calls: {
      resolve: (line: GeoLineString) => void;
      reject: (error: Error) => void;
    }[] = [];
    const store = createDetourStore(
      () =>
        new Promise<GeoLineString>((resolve, reject) => {
          calls.push({ resolve, reject });
        }),
    );
    store.getState().openNew(TARGET);
    store.getState().handleMapClick(SPLIT);
    store.getState().handleMapClick(MERGE);
    expect(calls).toHaveLength(1);
    calls[0]!.resolve({ type: "LineString", coordinates: [SPLIT, MERGE] });
    await vi.waitFor(() =>
      expect(store.getState().loopState.status).toBe("ready"),
    );

    store.getState().handleMapClick(WAYPOINT);
    expect(calls).toHaveLength(2);
    calls[1]!.reject(new Error("snap failed"));
    await vi.waitFor(() => {
      expect(store.getState().loopState.status).toBe("error");
      expect(store.getState().mapboxWarning).toBe("upstream_error");
    });

    store.getState().undo();
    expect(store.getState().loopState.status).toBe("ready");
    expect(store.getState().loop).not.toBeNull();
    expect(store.getState().mapboxWarning).toBeNull();

    store.getState().redo();
    expect(store.getState().loopState.status).toBe("error");
    expect(store.getState().mapboxWarning).toBe("upstream_error");
  });
});
