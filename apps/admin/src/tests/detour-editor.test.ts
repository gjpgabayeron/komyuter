import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CoordinatePair, GeoLineString } from "@komyuter/shared";
import {
  beginDetourEdit,
  beginDetourNew,
  cancelDetourEdit,
  commitDetourEdit,
  deleteDetour,
  detourEditor,
  detourMapClick,
  dispatchSession,
  moveDetourAnchor,
  resetSessionStore,
  seedSessionDocument,
  serverId,
  setDetourActive,
  setDetourLabel,
  setLoopSnapper,
  swapDetourEntryExit,
  whenDetourLoopsSettled,
  type DirectionDocument,
  type Detour,
} from "@/features/routes/workspace/editing";
import { openSession } from "@/features/routes/workspace/editing";

const LINE: [number, number][] = [
  [120.98, 14.6],
  [120.99, 14.61],
  [121.0, 14.62],
  [121.01, 14.63],
];

function existingDetour(): Detour {
  return {
    id: serverId("d1"),
    label: "Flood bypass",
    entry: [120.99, 14.61],
    exit: [121.0, 14.62],
    polyline: {
      coordinates: [
        [120.99, 14.61],
        [120.995, 14.65],
        [121.0, 14.62],
      ],
    },
    stops: [],
    commuterInstruction: "Take the detour",
    driverInstruction: null,
    isActive: true,
  };
}

function makeDocument(detours: readonly Detour[] = []): DirectionDocument {
  return {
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
    polyline: { coordinates: LINE },
    stops: [],
    detours,
    connections: [],
    restrictions: [],
  };
}

import { sessionState } from "@/features/routes/workspace/editing";

function currentSession() {
  const state = sessionState();
  return openSession(state);
}

function seed(detours: readonly Detour[] = []): void {
  resetSessionStore();
  seedSessionDocument(makeDocument(detours));
}

const identitySnap = async (
  coordinates: CoordinatePair[],
): Promise<GeoLineString> => ({
  type: "LineString",
  coordinates,
});

beforeEach(() => {
  setLoopSnapper(identitySnap);
  seed();
});

afterEach(() => {
  setLoopSnapper(null);
  resetSessionStore();
});

describe("detour editor over the editing session", () => {
  it("opens a new detour transaction with a default label and stays clean until edited", () => {
    expect(beginDetourNew()).toBe(true);
    const view = detourEditor();
    expect(view).not.toBeNull();
    expect(view).toMatchObject({
      editing: true,
      mode: "entry",
      editDetourId: null,
      label: "Detour 1",
      commuterInstruction: "",
      isActive: true,
      dirty: false,
      loopStatus: "none",
    });
    expect(currentSession()?.armedTool).toBe("placeDetourAnchor");
    expect(currentSession()?.transaction?.label).toBe("Add detour");
  });

  it("refuses an off-route split point without recording history", () => {
    beginDetourNew();
    detourMapClick([122.5, 10.7]);
    const view = detourEditor();
    expect(view?.composeError).toBe(
      "That point is too far from the route — place the split/merge node near it.",
    );
    expect(view?.entry).toBeNull();
    expect(view?.dirty).toBe(false);
    expect(currentSession()?.history).toHaveLength(1);
  });

  it("places the split, the merge and a stop, rebuilding the loop as an effect", async () => {
    beginDetourNew();
    detourMapClick([120.99, 14.61]);
    expect(detourEditor()).toMatchObject({ mode: "exit", dirty: true });
    expect(detourEditor()?.entry).toMatchObject({ index: 1 });

    detourMapClick([121.0, 14.62]);
    expect(detourEditor()).toMatchObject({ mode: "waypoint" });
    expect(detourEditor()?.loopStatus).toBe("building");
    await whenDetourLoopsSettled();
    expect(detourEditor()?.loopStatus).toBe("ready");
    expect(detourEditor()?.loop).not.toBeNull();
    expect(detourEditor()?.additionalDistanceMeters).toBeGreaterThanOrEqual(0);

    detourMapClick([120.995, 14.65]);
    const view = detourEditor();
    expect(view?.stops).toHaveLength(1);
    expect(view?.stops[0]).toMatchObject({
      name: "Stop 1",
      type: "waiting_area",
      location: [120.995, 14.65],
    });
    expect(view?.commuterInstruction).toBe("Take the detour");
    await whenDetourLoopsSettled();
    expect(detourEditor()?.loopStatus).toBe("ready");
  });

  it("falls back to a straight line with an upstream warning when snapping fails", async () => {
    setLoopSnapper(async () => {
      throw new Error("mapbox down");
    });
    beginDetourNew();
    detourMapClick([120.99, 14.61]);
    detourMapClick([121.0, 14.62]);
    await whenDetourLoopsSettled();
    const view = detourEditor();
    expect(view?.loopStatus).toBe("error");
    expect(view?.loop?.coordinates).toEqual([
      [120.99, 14.61],
      [121.0, 14.62],
    ]);
  });

  it("refuses a merge behind the split and swaps them on request", async () => {
    beginDetourNew();
    detourMapClick([120.99, 14.61]);
    detourMapClick([120.985, 14.605]);
    let view = detourEditor();
    expect(view?.mode).toBe("exit");
    expect(view?.refusal?.kind).toBe("order");

    swapDetourEntryExit();
    view = detourEditor();
    expect(view?.mode).toBe("waypoint");
    expect(view?.refusal).toBeNull();
    await whenDetourLoopsSettled();
    expect(detourEditor()?.loopStatus).toBe("ready");
  });

  it("keeps the split before the merge when an anchor is dragged", async () => {
    beginDetourNew();
    detourMapClick([120.99, 14.61]);
    detourMapClick([121.0, 14.62]);
    await whenDetourLoopsSettled();

    moveDetourAnchor("entry", [121.01, 14.63]);
    expect(detourEditor()?.composeError).toBe(
      "The split must stay before the merge on the route.",
    );

    moveDetourAnchor("entry", [120.98, 14.6]);
    expect(detourEditor()?.entry).toMatchObject({ index: 0 });
    await whenDetourLoopsSettled();
    expect(detourEditor()?.loopStatus).toBe("ready");
  });

  it("undoes and redoes edits inside the transaction and rolls back on cancel", async () => {
    beginDetourNew();
    detourMapClick([120.99, 14.61]);
    detourMapClick([121.0, 14.62]);
    await whenDetourLoopsSettled();

    dispatchSession({ type: "Undo" });
    let view = detourEditor();
    expect(view?.entry).not.toBeNull();
    expect(view?.exit).toBeNull();
    expect(view?.mode).toBe("exit");

    dispatchSession({ type: "Redo" });
    await whenDetourLoopsSettled();
    view = detourEditor();
    expect(view?.exit).not.toBeNull();
    expect(view?.mode).toBe("waypoint");

    cancelDetourEdit();
    expect(detourEditor()).toBeNull();
    const live = currentSession();
    expect(live?.transaction).toBeNull();
    expect(live?.history).toHaveLength(1);
    expect(live?.working.detours).toHaveLength(0);
  });

  it("commits a new detour into the document and closes the transaction", async () => {
    beginDetourNew();
    detourMapClick([120.99, 14.61]);
    detourMapClick([121.0, 14.62]);
    detourMapClick([120.995, 14.65]);
    await whenDetourLoopsSettled();
    setDetourLabel("Market bypass");

    commitDetourEdit();
    expect(detourEditor()).toBeNull();
    const live = currentSession();
    expect(live?.transaction).toBeNull();
    expect(live?.working.detours).toHaveLength(1);
    expect(live?.working.detours[0]).toMatchObject({
      label: "Market bypass",
      commuterInstruction: "Take the detour",
      isActive: true,
    });
    expect(live?.working.detours[0].stops).toHaveLength(1);
    expect(live?.working.detours[0].id.kind).toBe("local");
    expect(live?.selection).toEqual({
      kind: "detour",
      id: live?.working.detours[0].id,
    });
  });

  it("edits an existing detour and updates it in place on commit", async () => {
    seed([existingDetour()]);
    expect(beginDetourEdit("d1")).toBe(true);
    const view = detourEditor();
    expect(view).toMatchObject({
      mode: "waypoint",
      editDetourId: { kind: "server", value: "d1" },
      label: "Flood bypass",
      commuterInstruction: "Take the detour",
      loopStatus: "ready",
      dirty: false,
    });

    setDetourActive(false);
    expect(detourEditor()?.dirty).toBe(true);
    commitDetourEdit();
    const live = currentSession();
    expect(live?.working.detours).toHaveLength(1);
    expect(live?.working.detours[0].isActive).toBe(false);
    expect(live?.working.detours[0].label).toBe("Flood bypass");
  });

  it("refuses to commit before the loop is ready", () => {
    beginDetourNew();
    detourMapClick([120.99, 14.61]);
    detourMapClick([121.0, 14.62]);
    commitDetourEdit();
    expect(detourEditor()).not.toBeNull();
    expect(currentSession()?.working.detours).toHaveLength(0);
  });

  it("deletes a saved detour from the working and base documents", () => {
    seed([existingDetour()]);
    deleteDetour("d1");
    const live = currentSession();
    expect(live?.working.detours).toHaveLength(0);
    expect(live?.base.document.detours).toHaveLength(0);
  });

  it("drops a loop result whose keys changed while it was building", async () => {
    let resolveFirst!: (value: GeoLineString) => void;
    let call = 0;
    setLoopSnapper(
      (coordinates) =>
        new Promise<GeoLineString>((resolve) => {
          call += 1;
          if (call === 1) {
            resolveFirst = resolve;
          } else {
            resolve({ type: "LineString", coordinates });
          }
        }),
    );
    beginDetourNew();
    detourMapClick([120.99, 14.61]);
    detourMapClick([121.0, 14.62]);
    // Move the entry before the first snap answers: the first result is stale.
    moveDetourAnchor("entry", [120.985, 14.605]);
    resolveFirst({
      type: "LineString",
      coordinates: [
        [120.99, 14.61],
        [121.0, 14.62],
      ],
    });
    await whenDetourLoopsSettled();
    const view = detourEditor();
    expect(view?.loopStatus).toBe("ready");
    expect(view?.loop?.coordinates[0]).toEqual([120.985, 14.605]);
  });
});
