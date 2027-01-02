import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GeoLineString } from "@komyuter/shared";
import {
  beginDetourEdit,
  beginDetourNew,
  closeDetourEditor,
  detourDraft,
  detourEditor,
  detourMapClick,
  openSession,
  resetSessionStore,
  seedSessionDocument,
  serializeSession,
  sessionState,
  setDetourCommuterInstruction,
  setDetourLabel,
  setLoopSnapper,
  validateDetourDraft,
  whenDetourLoopsSettled,
  type DirectionDocument,
  type Detour,
  serverId,
} from "@/features/routes/workspace/editing";
import { restoreDetourSessionDraft } from "@/features/detours/detourDraft";

const BASE: GeoLineString = {
  type: "LineString",
  coordinates: [
    [122.5, 10.6],
    [122.51, 10.61],
    [122.52, 10.62],
  ],
};

const SPLIT = [122.5, 10.6] as [number, number];
const MERGE = [122.52, 10.62] as [number, number];
const WAYPOINT = [122.505, 10.605] as [number, number];

/** Snake path — lengthens each leg slightly vs the base line. */
const extendedSnap = vi.fn(
  async (coordinates: [number, number][]): Promise<GeoLineString> => ({
    type: "LineString",
    coordinates: coordinates.flatMap((pair, index) =>
      index === 0 || index === coordinates.length - 1
        ? [pair]
        : [[pair[0] - 0.0009, pair[1] + 0.0009], pair],
    ),
  }),
);

const echoSnap = vi.fn(
  async (coordinates: [number, number][]): Promise<GeoLineString> => ({
    type: "LineString",
    coordinates,
  }),
);

function savedDetour(): Detour {
  return {
    id: serverId("det-1"),
    label: "Detour 1",
    entry: [122.5, 10.6],
    exit: [122.52, 10.62],
    polyline: {
      coordinates: [
        [122.5, 10.6],
        [122.505, 10.605],
        [122.52, 10.62],
      ],
    },
    stops: [
      {
        id: serverId("dstp-1"),
        name: "Market detour stop",
        location: [122.505, 10.605],
        type: "waiting_area",
        isGuaranteedService: false,
        landmarkHint: null,
        notes: null,
      },
    ],
    commuterInstruction: "Take the diversion.",
    driverInstruction: null,
    isActive: true,
  };
}

function makeDocument(detours: readonly Detour[]): DirectionDocument {
  return {
    id: "dir-1",
    version: 1,
    routeId: "route-1",
    label: "Outbound",
    meta: {
      name: "Route 1",
      shortName: "R1",
      color: "#1B6DB2",
      isActive: true,
      fareConfigId: null,
    },
    polyline: { coordinates: BASE.coordinates },
    stops: [],
    detours,
    connections: [],
    restrictions: [],
  };
}

function seed(detours: readonly Detour[] = []): void {
  resetSessionStore();
  seedSessionDocument(makeDocument(detours));
}

const options = () => {
  const session = openSession(sessionState());
  return {
    basePolyline: session?.working.polyline ?? { coordinates: [] },
    existingLabels: session?.working.detours.map((d) => d.label) ?? [],
  };
};

beforeEach(() => {
  setLoopSnapper(echoSnap);
  seed();
});

afterEach(() => {
  setLoopSnapper(null);
  resetSessionStore();
});

/** Composes split → merge → one waypoint through the session commands. */
async function placed(count = 0) {
  const detours = Array.from({ length: count }, (_, index) => ({
    ...savedDetour(),
    id: serverId(`seed-${index}`),
    label: `Seed ${index + 1}`,
  }));
  seed(detours);
  beginDetourNew();
  detourMapClick(SPLIT);
  detourMapClick(MERGE);
  detourMapClick(WAYPOINT);
  await whenDetourLoopsSettled();
  return detourEditor();
}

describe("detour describe — labels (US2, FR-008)", () => {
  it("auto-generates labels in creation order", async () => {
    expect((await placed(0))?.label).toBe("Detour 1");
    expect((await placed(4))?.label).toBe("Detour 5");
  });

  it("blocks saves with a message that names the missing field", async () => {
    await placed();
    setDetourLabel("");
    let result = validateDetourDraft(detourDraft(), options());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("label");

    setDetourLabel("Detour 1");
    setDetourCommuterInstruction("");
    result = validateDetourDraft(detourDraft(), options());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("instruction");
  });
});

describe("detour describe — additional distance (FR-011)", () => {
  it("is the loop length minus the replaced arc, recomputed as waypoints grow", async () => {
    setLoopSnapper(extendedSnap);
    seed();
    beginDetourNew();
    detourMapClick(SPLIT);
    detourMapClick(MERGE);
    detourMapClick(WAYPOINT);
    await vi.waitFor(() =>
      expect(detourEditor()?.additionalDistanceMeters).not.toBeNull(),
    );
    const first = detourEditor()?.additionalDistanceMeters as number;
    expect(first).toBeGreaterThan(0);

    // A farther waypoint lengthens the road-followed loop → extra grows.
    detourMapClick([122.515, 10.62]);
    await vi.waitFor(() => {
      expect((detourEditor()?.additionalDistanceMeters as number) > first).toBe(
        true,
      );
    });
  });
});

describe("detour edit — prefilled composition (US3, FR-013)", () => {
  it("hydrates nodes, stops, and fields into the waypoint phase", async () => {
    seed([savedDetour()]);
    expect(beginDetourEdit("det-1")).toBe(true);
    const view = detourEditor();
    expect(view).toMatchObject({
      mode: "waypoint",
      editDetourId: { kind: "server", value: "det-1" },
      label: "Detour 1",
      loopStatus: "ready",
    });
    expect(view?.entry?.index).toBe(0);
    expect(view?.exit?.index).toBe(2);
    expect(view?.stops).toHaveLength(1);
    expect(view?.stops[0]?.name).toBe("Market detour stop");
    expect(view?.loop?.coordinates).toHaveLength(3);

    const result = validateDetourDraft(detourDraft(), options());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload.detour_polyline.coordinates).toEqual([
        [122.5, 10.6],
        [122.505, 10.605],
        [122.52, 10.62],
      ]);
      expect(result.payload.detour_stops).toHaveLength(1);
    }
  });

  it("a waypoint click in edit mode appends a stop but never stomps the saved text", async () => {
    seed([savedDetour()]);
    beginDetourEdit("det-1");
    detourMapClick([122.507, 10.607]);
    const view = detourEditor();
    expect(view?.stops).toHaveLength(2);
    expect(view?.label).toBe("Detour 1"); // saved text survives
    expect(view?.commuterInstruction).toBe("Take the diversion.");
  });
});

describe("detour draft persistence (US4, T031)", () => {
  it("round-trips the session serialization back into a detour transaction", async () => {
    const placedView = await placed();
    expect(placedView?.mode).toBe("waypoint");
    expect(placedView?.stops).toHaveLength(1);

    const session = openSession(sessionState());
    expect(session).not.toBeNull();
    const payload = JSON.parse(JSON.stringify(serializeSession(session!)));

    closeDetourEditor();
    resetSessionStore();
    seedSessionDocument(makeDocument([]));

    expect(restoreDetourSessionDraft(payload)).toBe(true);
    const state = detourEditor();
    expect(state).not.toBeNull();
    expect(state?.mode).toBe("waypoint");
    expect(state?.entry?.index).toBe(0);
    expect(state?.exit?.index).toBe(2);
    expect(state?.stops).toHaveLength(1);
    expect(state?.dirty).toBe(true);
  });

  it("refuses a draft whose base has moved since it was stored", async () => {
    await placed();
    const session = openSession(sessionState());
    const payload = {
      ...JSON.parse(JSON.stringify(serializeSession(session!))),
      baseFingerprint: "stale",
    };
    closeDetourEditor();
    resetSessionStore();
    seedSessionDocument(makeDocument([]));
    expect(restoreDetourSessionDraft(payload)).toBe(false);
    expect(detourEditor()).toBeNull();
  });
});
