import { describe, expect, it } from "vitest";
import type { CoordinatePair } from "@komyuter/shared";
import {
  buildDirectionWrite,
  buildSavePlan,
  chainStops,
  directionLabel,
  metaPatch,
  type DirectionDocument,
  type RouteMeta,
  type StopLink,
} from "@/features/routes/workspace/editing";
import { documentsFromStore } from "@/features/routes/workspace/saveCycle";
import type { SaveCycleStoreState } from "@/features/routes/workspace/saveCycle";

const A: CoordinatePair = [122.5, 10.7];
const B: CoordinatePair = [122.6, 10.8];

const META: RouteMeta = {
  name: "Route One",
  shortName: "R1",
  color: "#2F6F4E",
  isActive: true,
  fareConfigId: null,
};

function stop(id: string, name: string, location: CoordinatePair): StopLink {
  return {
    id: { kind: "server", value: id },
    name,
    type: "terminal",
    location,
    isGuaranteedService: false,
    arMarkerEnabled: false,
    landmarkHint: null,
    notes: null,
    isActive: true,
  };
}

function doc(overrides: Partial<DirectionDocument> = {}): DirectionDocument {
  return {
    id: "d1",
    version: 3,
    routeId: "r1",
    label: "To Two",
    meta: META,
    polyline: { coordinates: [A, B] },
    stops: [stop("s1", "One", A), stop("s2", "Two", B)],
    detours: [],
    connections: [],
    restrictions: [],
    ...overrides,
  };
}

describe("save plan (ADR-0039 §6)", () => {
  it("is empty when the working document equals the base", () => {
    const plan = buildSavePlan(doc(), doc(), ["s1", "s2"]);
    expect(plan.isEmpty).toBe(true);
    expect(plan.steps).toEqual([]);
    expect(plan.direction).toBeNull();
    expect(plan.meta).toBeNull();
  });

  it("orders the steps detour → restriction → direction → meta", () => {
    const detour = {
      id: { kind: "local" as const, value: "det-new" },
      label: "Market bypass",
      entry: A,
      exit: B,
      polyline: { coordinates: [A, B] },
      stops: [],
      commuterInstruction: "Take the bypass",
      driverInstruction: null,
      isActive: true,
    };
    const restriction = {
      id: { kind: "local" as const, value: "res-new" },
      scope: { kind: "route" as const },
      fromIndex: 0,
      toIndex: 1,
      kind: "both" as const,
      note: null,
      isActive: true,
    };
    const plan = buildSavePlan(
      doc(),
      doc({
        meta: { ...META, name: "Route Renamed" },
        polyline: { coordinates: [A, [122.55, 10.75], B] },
        detours: [detour],
        connections: [],
        restrictions: [restriction],
      }),
      ["s1", "s2"],
    );
    expect(plan.steps).toEqual(["detour", "restriction", "direction", "meta"]);
    expect(plan.hasDetourChanges).toBe(true);
    expect(plan.hasRestrictionChanges).toBe(true);
    expect(plan.hasDirectionChanges).toBe(true);
    expect(plan.hasMetaChanges).toBe(true);
    expect(plan.detours.creates).toHaveLength(1);
    expect(plan.restrictions.creates).toHaveLength(1);
    expect(plan.meta).toEqual({ name: "Route Renamed" });
  });

  it("reports a stop edit as a direction change even when the polyline did not move", () => {
    const plan = buildSavePlan(
      doc(),
      doc({
        stops: [stop("s1", "One", A), stop("s2", "Two Renamed", B)],
      }),
      ["s1", "s2"],
    );
    expect(plan.hasDirectionChanges).toBe(true);
    expect(plan.steps).toEqual(["direction"]);
    expect(plan.direction?.ok).toBe(true);
    if (plan.direction?.ok) {
      expect(plan.direction.payload.label).toBe("To Two Renamed");
    }
  });

  it("refuses the direction write with the old codes and order", () => {
    const oneStop = doc({ stops: [stop("s1", "One", A)] });
    expect(buildDirectionWrite(oneStop, null)).toEqual({
      ok: false,
      code: "too-few-stops",
    });
    const noLine = doc({ polyline: { coordinates: [] } });
    expect(buildDirectionWrite(noLine, null)).toEqual({
      ok: false,
      code: "no-polyline",
    });
    const offStart = doc({ polyline: { coordinates: [B, A] } });
    expect(buildDirectionWrite(offStart, ["s1", "s2"])).toEqual({
      ok: false,
      code: "path-start-mismatch",
    });
    const staleOrder = doc();
    expect(buildDirectionWrite(staleOrder, ["s2", "s1"])).toEqual({
      ok: false,
      code: "path-stop-order-mismatch",
    });
    expect(buildDirectionWrite(staleOrder, null)).toEqual({
      ok: false,
      code: "path-stop-order-mismatch",
    });
  });

  it("builds the direction payload from the working document", () => {
    const plan = buildSavePlan(doc(), doc(), ["s1", "s2"]);
    expect(plan.direction).toBeNull();
    const write = buildDirectionWrite(doc(), ["s1", "s2"]);
    expect(write.ok).toBe(true);
    if (write.ok) {
      expect(write.payload.label).toBe("To Two");
      expect(write.payload.base_polyline).toEqual({
        type: "LineString",
        coordinates: [A, B],
      });
      expect(write.payload.stops).toEqual([
        {
          stop_id: "s1",
          name: "One",
          type: "terminal",
          location: { type: "Point", coordinates: A },
          is_guaranteed_service: false,
          landmark_hint: null,
          notes: null,
        },
        {
          stop_id: "s2",
          name: "Two",
          type: "terminal",
          location: { type: "Point", coordinates: B },
          is_guaranteed_service: false,
          landmark_hint: null,
          notes: null,
        },
      ]);
    }
    expect(directionLabel([])).toBe("");
  });

  it("diffs only the metadata fields this save changed (ADR-0020)", () => {
    expect(metaPatch(META, META)).toEqual({});
    expect(
      metaPatch(META, { ...META, shortName: "  R-1  ", fareConfigId: "f1" }),
    ).toEqual({ short_name: "R-1", fare_config_id: "f1" });
    expect(metaPatch(META, { ...META, name: "   " })).toEqual({
      name: "Route One",
    });
  });
});

describe("documentsFromStore adapter (T119 bridge)", () => {
  const meta = {
    name: "Route One",
    shortName: "R1",
    color: "#2F6F4E",
    isActive: true,
    fareConfigId: null,
  };
  const draftStops = [
    {
      id: "s1",
      name: "One",
      type: "terminal" as const,
      location: A,
      is_guaranteed_service: false,
      landmark_hint: null,
      notes: null,
    },
    {
      id: "s2",
      name: "Two",
      type: "terminal" as const,
      location: B,
      is_guaranteed_service: false,
      landmark_hint: null,
      notes: null,
    },
  ];
  const live: SaveCycleStoreState = {
    routeId: "r1",
    directionId: "d1",
    routeVisit: 1,
    stops: draftStops,
    connections: [],
    polyline: { type: "LineString", coordinates: [A, B] },
    pathStopIds: ["s1", "s2"],
    routeMeta: meta,
    draftDirty: true,
  };
  const base = {
    version: 3,
    stops: draftStops,
    routeMeta: meta,
    polyline: { type: "LineString" as const, coordinates: [A, B] },
  };

  it("maps the plotting store and the cycle base into a document pair", () => {
    const documents = documentsFromStore(live, base, null);
    expect(documents.pathStopIds).toEqual(["s1", "s2"]);
    expect(documents.working.stops.map((s) => s.id.value)).toEqual([
      "s1",
      "s2",
    ]);
    expect(documents.working.label).toBe("To Two");
    expect(
      buildSavePlan(documents.base, documents.working, documents.pathStopIds)
        .isEmpty,
    ).toBe(true);
  });

  it("keeps a disconnected stop in the draft but not in the saved chain, and reads session detours", () => {
    const detour = {
      id: { kind: "server" as const, value: "det-1" },
      label: "Bypass",
      entry: A,
      exit: B,
      polyline: { coordinates: [A, B] },
      stops: [],
      commuterInstruction: "Ride",
      driverInstruction: null,
      isActive: true,
    };
    const documents = documentsFromStore(
      {
        ...live,
        connections: [{ id: "c1", from: "s1", to: "s2" }],
        stops: [...draftStops, { ...draftStops[1], id: "s3" }],
      },
      base,
      {
        base: { detours: [], restrictions: [] },
        working: { detours: [detour], restrictions: [] },
      },
    );
    expect(documents.working.stops.map((s) => s.id.value)).toEqual([
      "s1",
      "s2",
      "s3",
    ]);
    expect(
      chainStops(documents.working.connections, documents.working.stops).map(
        (s) => s.id.value,
      ),
    ).toEqual(["s1", "s2"]);
    const plan = buildSavePlan(
      documents.base,
      documents.working,
      documents.pathStopIds,
    );
    expect(plan.hasDetourChanges).toBe(true);
    // The added stop is still a stop change, so the save rewrites the
    // direction — with the chain only, exactly like the old save cycle.
    expect(plan.hasDirectionChanges).toBe(true);
    expect(plan.direction?.ok).toBe(true);
    if (plan.direction?.ok) {
      expect(plan.direction.payload.stops.map((s) => s.stop_id)).toEqual([
        "s1",
        "s2",
      ]);
    }
  });
});
