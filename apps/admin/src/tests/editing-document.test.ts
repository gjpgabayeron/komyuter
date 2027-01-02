import { describe, expect, it } from "vitest";
import { polylineDistanceMeters, type GeoLineString } from "@komyuter/shared";
import {
  canonicalDocument,
  diffDocuments,
  documentFingerprint,
  localId,
  polylineIndex,
  serverId,
  type Detour,
  type DirectionDocument,
  type Polyline,
  type Restriction,
  type RouteMeta,
  type StopLink,
} from "@/features/routes/workspace/editing";

const META: RouteMeta = {
  name: "CPU–Tagbak",
  shortName: "CPU-Tagbak",
  color: "#1B6DB2",
  isActive: true,
  fareConfigId: null,
};

const POLYLINE: Polyline = {
  coordinates: [
    [122.5, 10.7],
    [122.51, 10.71],
    [122.52, 10.7],
  ],
};

function stop(value: string, overrides: Partial<StopLink> = {}): StopLink {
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
    ...overrides,
  };
}

function restriction(
  value: string,
  overrides: Partial<Restriction> = {},
): Restriction {
  return {
    id: serverId(value),
    scope: { kind: "route" },
    fromIndex: 0,
    toIndex: 1,
    kind: "both",
    note: null,
    isActive: true,
    ...overrides,
  };
}

function detour(value: string, overrides: Partial<Detour> = {}): Detour {
  return {
    id: serverId(value),
    label: `Detour ${value}`,
    entry: [122.5, 10.7],
    exit: [122.51, 10.71],
    polyline: {
      coordinates: [
        [122.5, 10.7],
        [122.505, 10.705],
      ],
    },
    stops: [],
    commuterInstruction: "",
    driverInstruction: null,
    isActive: true,
    ...overrides,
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
    meta: META,
    polyline: POLYLINE,
    stops: [stop("s1"), stop("s2")],
    detours: [detour("d1")],
    connections: [],
    restrictions: [restriction("r1")],
    ...overrides,
  };
}

describe("polylineIndex", () => {
  it("accumulates haversine metres at every vertex and matches the shared length", () => {
    const index = polylineIndex(POLYLINE);
    expect(index.cumulativeMeters).toHaveLength(3);
    expect(index.cumulativeMeters[0]).toBe(0);
    expect(index.cumulativeMeters[1]).toBeGreaterThan(0);
    expect(index.cumulativeMeters[2]).toBeGreaterThan(
      index.cumulativeMeters[1],
    );
    expect(index.lengthMeters).toBe(index.cumulativeMeters[2]);
    const shared = polylineDistanceMeters({
      type: "LineString",
      coordinates: POLYLINE.coordinates,
    } as GeoLineString);
    expect(index.lengthMeters).toBeCloseTo(shared, 6);
  });

  it("computes the bounding box", () => {
    const index = polylineIndex(POLYLINE);
    expect(index.bbox).toEqual([122.5, 10.7, 122.52, 10.71]);
  });

  it("memoizes by object identity and recomputes for a new polyline object", () => {
    const first = polylineIndex(POLYLINE);
    expect(polylineIndex(POLYLINE)).toBe(first);
    const copy: Polyline = { coordinates: [...POLYLINE.coordinates] };
    const second = polylineIndex(copy);
    expect(second).not.toBe(first);
    expect(second.lengthMeters).toBeCloseTo(first.lengthMeters, 6);
  });

  it("handles an empty and a single-vertex polyline", () => {
    const empty = polylineIndex({ coordinates: [] });
    expect(empty.lengthMeters).toBe(0);
    expect(empty.bbox).toBeNull();
    expect(empty.cumulativeMeters).toHaveLength(0);
    const single = polylineIndex({ coordinates: [[122.5, 10.7]] });
    expect(single.lengthMeters).toBe(0);
    expect(single.bbox).toEqual([122.5, 10.7, 122.5, 10.7]);
  });
});

describe("documentFingerprint", () => {
  it("is stable for equal content in different object instances", () => {
    const a = makeDocument();
    const b = makeDocument({
      stops: [stop("s1"), stop("s2")],
      connections: [],
      restrictions: [restriction("r1")],
      detours: [detour("d1")],
      meta: { ...META },
      polyline: { coordinates: [...POLYLINE.coordinates] },
    });
    expect(canonicalDocument(a)).toBe(canonicalDocument(b));
    expect(documentFingerprint(a)).toBe(documentFingerprint(b));
    expect(documentFingerprint(a)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("ignores the direction id and the server version", () => {
    const base = makeDocument();
    expect(documentFingerprint(makeDocument({ id: "dir-2" }))).toBe(
      documentFingerprint(base),
    );
    expect(documentFingerprint(makeDocument({ version: 9 }))).toBe(
      documentFingerprint(base),
    );
  });

  it("changes when any editable content changes", () => {
    const base = documentFingerprint(makeDocument());
    expect(
      documentFingerprint(
        makeDocument({
          polyline: {
            coordinates: [
              [122.5, 10.7],
              [122.51, 10.71],
            ],
          },
        }),
      ),
    ).not.toBe(base);
    expect(
      documentFingerprint(
        makeDocument({ restrictions: [restriction("r1", { note: "peak" })] }),
      ),
    ).not.toBe(base);
    expect(
      documentFingerprint(
        makeDocument({ stops: [stop("s1", { name: "Renamed" }), stop("s2")] }),
      ),
    ).not.toBe(base);
    expect(documentFingerprint(makeDocument({ label: "Return" }))).not.toBe(
      base,
    );
    expect(
      documentFingerprint(
        makeDocument({ meta: { ...META, color: "#000000" } }),
      ),
    ).not.toBe(base);
  });
});

describe("diffDocuments", () => {
  it("reports an empty patch for equal content", () => {
    const base = makeDocument();
    const working = makeDocument({ version: 4 });
    const patch = diffDocuments(base, working);
    expect(patch.isEmpty).toBe(true);
    expect(patch.meta).toBeNull();
    expect(patch.direction).toBeNull();
    expect(patch.stops).toEqual({
      creates: [],
      updates: [],
      deletes: [],
      reordered: false,
    });
    expect(patch.detours).toEqual({ creates: [], updates: [], deletes: [] });
    expect(patch.restrictions).toEqual({
      creates: [],
      updates: [],
      deletes: [],
    });
  });

  it("diffs stops by id and reports a pure reorder", () => {
    const base = makeDocument();
    const created: StopLink = stop("local-1", { id: localId("local-1") });
    const working = makeDocument({
      stops: [stop("s2", { name: "Moved" }), stop("s1"), created],
    });
    const patch = diffDocuments(base, working);
    expect(patch.isEmpty).toBe(false);
    expect(patch.stops.creates).toEqual([created]);
    expect(patch.stops.updates).toEqual([stop("s2", { name: "Moved" })]);
    expect(patch.stops.deletes).toEqual([]);
    expect(patch.stops.reordered).toBe(true);

    const removed = diffDocuments(base, makeDocument({ stops: [stop("s1")] }));
    expect(removed.stops.deletes).toEqual([serverId("s2")]);
    expect(removed.stops.reordered).toBe(false);
  });

  it("diffs detours and restrictions by id, including scope changes", () => {
    const base = makeDocument();
    const newDetour = detour("local-d", { id: localId("local-d") });
    const working = makeDocument({
      detours: [detour("d1", { label: "Renamed" }), newDetour],
      connections: [],
      restrictions: [
        restriction("r1", {
          scope: { kind: "detour", detourId: serverId("d1") },
          note: "moved",
        }),
        restriction("local-r", { id: localId("local-r") }),
      ],
    });
    const patch = diffDocuments(base, working);
    expect(patch.detours.creates).toEqual([newDetour]);
    expect(patch.detours.updates).toEqual([detour("d1", { label: "Renamed" })]);
    expect(patch.detours.deletes).toEqual([]);
    expect(patch.restrictions.creates).toEqual([
      restriction("local-r", { id: localId("local-r") }),
    ]);
    expect(patch.restrictions.updates).toEqual([
      restriction("r1", {
        scope: { kind: "detour", detourId: serverId("d1") },
        note: "moved",
      }),
    ]);

    const dropped = diffDocuments(
      base,
      makeDocument({ detours: [], restrictions: [] }),
    );
    expect(dropped.detours.deletes).toEqual([serverId("d1")]);
    expect(dropped.restrictions.deletes).toEqual([serverId("r1")]);
  });

  it("reports meta and direction changes with from/to", () => {
    const base = makeDocument();
    const nextMeta: RouteMeta = { ...META, name: "Renamed route" };
    const nextPolyline: Polyline = {
      coordinates: [
        [122.5, 10.7],
        [122.52, 10.72],
      ],
    };
    const working = makeDocument({
      meta: nextMeta,
      label: "Return",
      polyline: nextPolyline,
    });
    const patch = diffDocuments(base, working);
    expect(patch.meta).toEqual({ from: META, to: nextMeta });
    expect(patch.direction).toEqual({
      from: {
        label: "Base",
        polyline: POLYLINE,
        stopOrder: ["server:s1", "server:s2"],
      },
      to: {
        label: "Return",
        polyline: nextPolyline,
        stopOrder: ["server:s1", "server:s2"],
      },
    });
    expect(patch.isEmpty).toBe(false);
  });
});
