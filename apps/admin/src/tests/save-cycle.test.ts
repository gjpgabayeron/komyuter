import { describe, expect, it, vi } from "vitest";
import type { CoordinatePair, GeoLineString } from "@komyuter/shared";
import { ApiError } from "@/lib/api";
import type { DraftBase } from "@/lib/draft";
import type { DraftStop, RouteMetaDraft } from "@/lib/plottingStore";
import type {
  DirectionEntity,
  DirectionSaveResult,
  RouteDetail,
  RouteSummary,
  StopEntity,
} from "@/features/routes/routesApi";
import {
  isRouteMetaDirty,
  metaFromRoute,
  routeMetaPatch,
  runSaveCycle,
  validateDirectionSave,
  type SaveCyclePorts,
  type SaveCycleSnapshot,
  type SaveCycleStoreState,
} from "@/features/routes/workspace/saveCycle";

const A: CoordinatePair = [122.5, 10.7];
const B: CoordinatePair = [122.6, 10.8];

const polyline: GeoLineString = { type: "LineString", coordinates: [A, B] };

const draftStops: DraftStop[] = [
  { id: "s1", name: "One", type: "terminal", location: A },
  { id: "s2", name: "Two", type: "terminal", location: B },
];

const stopEntity = (
  id: string,
  name: string,
  location: CoordinatePair,
): StopEntity => ({
  stop_id: id,
  direction_id: "d1",
  name,
  stop_order: id === "s1" ? 0 : 1,
  type: "terminal",
  location: { type: "Point", coordinates: location },
  is_guaranteed_service: false,
  landmark_hint: null,
  notes: null,
  is_active: true,
  created_at: "",
  updated_at: "",
  created_by: null,
  updated_by: null,
});

const direction: DirectionEntity = {
  direction_id: "d1",
  route_id: "r1",
  label: "To Two",
  base_polyline: polyline,
  origin_stop_id: "s1",
  destination_stop_id: "s2",
  is_active: true,
  version: 3,
  created_at: "",
  updated_at: "",
  created_by: null,
  updated_by: null,
  stops: [stopEntity("s1", "One", A), stopEntity("s2", "Two", B)],
};

const detail: RouteDetail = {
  route_id: "r1",
  name: "Old",
  short_name: "O",
  color: null,
  is_active: true,
  fare_config_id: null,
  version: 5,
  created_at: "",
  updated_at: "",
  created_by: null,
  updated_by: null,
  directions: [direction],
};

const summary: RouteSummary = {
  route_id: "r1",
  name: "Old",
  short_name: "O",
  color: null,
  is_active: true,
  fare_config_id: null,
  version: 5,
  created_at: "",
  updated_at: "",
  created_by: null,
  updated_by: null,
  direction_count: 1,
};

const savedCore: Omit<DirectionSaveResult, "return_direction"> = {
  direction_id: "d1",
  route_id: "r1",
  label: "To Two",
  base_polyline: polyline,
  origin_stop_id: "s1",
  destination_stop_id: "s2",
  is_active: true,
  version: 6,
  created_at: "",
  updated_at: "",
  created_by: null,
  updated_by: null,
  stops: [stopEntity("s1", "One", A), stopEntity("s2", "Two", B)],
  restriction_warnings: [],
};

const savedResult: DirectionSaveResult = {
  ...savedCore,
  return_direction: savedCore,
};

const meta = metaFromRoute(detail) satisfies RouteMetaDraft;

const base: DraftBase = {
  version: 3,
  stops: draftStops,
  routeMeta: meta,
  polyline,
};

function storeState(
  overrides: Partial<SaveCycleStoreState> = {},
): SaveCycleStoreState {
  return {
    routeId: "r1",
    directionId: "d1",
    routeVisit: 1,
    stops: draftStops,
    connections: [],
    polyline,
    pathStopIds: ["s1", "s2"],
    routeMeta: meta,
    draftDirty: true,
    ...overrides,
  };
}

function snapshot(
  overrides: Partial<SaveCycleSnapshot> = {},
): SaveCycleSnapshot {
  return {
    routeId: "r1",
    store: storeState(),
    routeQuery: { isPending: false, isError: false, data: detail },
    routes: [summary],
    detourOpen: false,
    restrictionDirty: false,
    base,
    baseMeta: meta,
    baseMetaVersion: 5,
    metaVersion: null,
    ...overrides,
  };
}

function makePorts(live: SaveCycleStoreState = storeState()) {
  const ports: SaveCyclePorts = {
    live: vi.fn(() => live),
    resolvePendingSnap: vi.fn(async () => {}),
    saveDetour: vi.fn(async (version: number) => ({
      ok: true as const,
      directionVersion: version + 1,
    })),
    saveRestriction: vi.fn(async (version: number) => ({
      ok: true as const,
      directionVersion: version + 1,
    })),
    saveDirection: vi.fn(async () => savedResult),
    updateMetadata: vi.fn(async () => summary),
    resolveDirectionConflict: vi.fn(async () => "resolved" as const),
    readBase: vi.fn(() => ({
      base,
      baseMeta: meta,
      baseMetaVersion: 5,
      metaVersion: null,
    })),
    warnings: {
      add: vi.fn(),
      clearId: vi.fn(),
      replace: vi.fn(),
    },
  };
  return ports;
}

describe("saveCycle rules", () => {
  it("refuses a draft with fewer than two stops", () => {
    const result = validateDirectionSave({
      stops: [draftStops[0]],
      connections: [],
      polyline,
      pathStopIds: ["s1"],
    });
    expect(result).toEqual({ ok: false, code: "too-few-stops" });
  });

  it("refuses a draft without a polyline", () => {
    const result = validateDirectionSave({
      stops: draftStops,
      connections: [],
      polyline: null,
      pathStopIds: ["s1", "s2"],
    });
    expect(result).toEqual({ ok: false, code: "no-polyline" });
  });

  it("refuses a path whose start is off the stops", () => {
    const result = validateDirectionSave({
      stops: draftStops,
      connections: [],
      polyline: { type: "LineString", coordinates: [[123, 11], A, B] },
      pathStopIds: ["s1", "s2"],
    });
    expect(result).toEqual({ ok: false, code: "path-start-mismatch" });
  });

  it("refuses a path that misses a middle stop", () => {
    const far: DraftStop = {
      id: "s3",
      name: "Far",
      type: "terminal",
      location: [125, 12],
    };
    const result = validateDirectionSave({
      stops: [draftStops[0], far, draftStops[1]],
      connections: [],
      polyline,
      pathStopIds: ["s1", "s3", "s2"],
    });
    expect(result).toEqual({ ok: false, code: "path-covers-mismatch" });
  });

  it("refuses a path derived for a different stop order", () => {
    const result = validateDirectionSave({
      stops: draftStops,
      connections: [],
      polyline,
      pathStopIds: ["s2", "s1"],
    });
    expect(result).toEqual({ ok: false, code: "path-stop-order-mismatch" });
  });

  it("builds the direction payload when the draft is valid", () => {
    const result = validateDirectionSave({
      stops: draftStops,
      connections: [],
      polyline,
      pathStopIds: ["s1", "s2"],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload.label).toBe("To Two");
      expect(result.payload.stops.map((stop) => stop.stop_id)).toEqual([
        "s1",
        "s2",
      ]);
    }
  });

  it("detects metadata dirt and patches only changed fields", () => {
    const edited = { ...meta, name: "New" };
    expect(isRouteMetaDirty(edited, detail)).toBe(true);
    expect(routeMetaPatch(edited, meta, detail)).toEqual({ name: "New" });
    expect(routeMetaPatch(meta, meta, detail)).toEqual({});
  });
});

describe("runSaveCycle", () => {
  it("saves the halves in order and threads the direction version", async () => {
    const live = storeState();
    const ports = makePorts(live);
    vi.mocked(ports.saveDetour).mockImplementation(async (version) => ({
      ok: true,
      directionVersion: version + 1,
      warningsAdded: ["w-detour"],
    }));
    vi.mocked(ports.saveRestriction).mockImplementation(async (version) => ({
      ok: true,
      directionVersion: version + 1,
      warningIdsCleared: ["r1"],
    }));
    const outcome = await runSaveCycle(
      snapshot({ detourOpen: true, restrictionDirty: true }),
      ports,
    );
    expect(ports.saveDetour).toHaveBeenCalledWith(3);
    expect(ports.saveRestriction).toHaveBeenCalledWith(4);
    expect(ports.saveDirection).toHaveBeenCalledWith(
      expect.objectContaining({ editingId: "d1", baseVersion: 5 }),
    );
    expect(outcome.kind).toBe("saved");
    expect(ports.warnings.add).toHaveBeenCalledWith(["w-detour"]);
    expect(ports.warnings.clearId).toHaveBeenCalledWith("r1");
    expect(ports.warnings.replace).toHaveBeenCalledWith([]);
  });

  it("saves metadata after the direction and reports the new base", async () => {
    const ports = makePorts();
    const editedMeta = { ...meta, name: "New" };
    vi.mocked(ports.saveDirection).mockResolvedValue({
      ...savedResult,
      restriction_warnings: ["r-stale"],
    });
    vi.mocked(ports.updateMetadata).mockResolvedValue({
      ...summary,
      name: "New",
      version: 6,
    });
    const outcome = await runSaveCycle(
      snapshot({ store: storeState({ routeMeta: editedMeta }) }),
      ports,
    );
    expect(ports.updateMetadata).toHaveBeenCalledWith({
      patch: { name: "New" },
      baseVersion: 5,
    });
    expect(ports.warnings.replace).toHaveBeenCalledWith(["r-stale"]);
    expect(outcome.kind).toBe("saved");
    if (outcome.kind === "saved") {
      expect(outcome.directionSaved).toBe(true);
      expect(outcome.metadata).toMatchObject({
        kind: "written",
        version: 6,
        meta: { name: "New" },
      });
    }
    expect(outcome.rebase).toMatchObject({
      baseSeedKey: "r1/d1",
      baseMetaVersion: 6,
      metaVersion: null,
    });
    expect(outcome.rebase?.base?.version).toBe(6);
  });

  it("adopts the existing base direction on a create draft", async () => {
    const live = storeState({ directionId: null, draftDirty: true });
    const ports = makePorts(live);
    const outcome = await runSaveCycle(
      snapshot({ store: storeState({ directionId: null }), base: null }),
      ports,
    );
    expect(outcome.kind).toBe("adopted");
    if (outcome.kind === "adopted") {
      expect(outcome.directionId).toBe("d1");
      expect(outcome.base.version).toBe(3);
      expect(outcome.baseSeedKey).toBe("r1/d1");
    }
    expect(ports.saveDirection).not.toHaveBeenCalled();
  });

  it("refuses a create draft while the route detail is still loading", async () => {
    const live = storeState({ directionId: null });
    const ports = makePorts(live);
    const outcome = await runSaveCycle(
      snapshot({
        store: storeState({ directionId: null }),
        base: null,
        routeQuery: { isPending: true, isError: false, data: undefined },
      }),
      ports,
    );
    expect(outcome).toEqual({ kind: "refused", code: "route-not-loaded" });
  });

  it("refuses a create draft when the base direction is deactivated", async () => {
    const live = storeState({ directionId: null });
    const ports = makePorts(live);
    const outcome = await runSaveCycle(
      snapshot({
        store: storeState({ directionId: null }),
        base: null,
        routeQuery: {
          isPending: false,
          isError: false,
          data: {
            ...detail,
            directions: [{ ...direction, is_active: false }],
          },
        },
      }),
      ports,
    );
    expect(outcome).toEqual({
      kind: "refused",
      code: "base-direction-inactive",
    });
  });

  it("stops as superseded when the visit changes during an await", async () => {
    const live = storeState();
    const ports = makePorts(live);
    vi.mocked(ports.saveDetour).mockImplementation(async (version) => {
      live.routeVisit = 2;
      return { ok: true, directionVersion: version + 1 };
    });
    const outcome = await runSaveCycle(snapshot({ detourOpen: true }), ports);
    expect(outcome.kind).toBe("superseded");
    expect(ports.saveDirection).not.toHaveBeenCalled();
  });

  it("re-bases the base version on a child conflict", async () => {
    const live = storeState();
    const ports = makePorts(live);
    vi.mocked(ports.saveDetour).mockResolvedValue({
      ok: false,
      conflictVersion: 9,
    });
    const outcome = await runSaveCycle(snapshot({ detourOpen: true }), ports);
    expect(outcome).toMatchObject({
      kind: "conflict",
      half: "child",
      child: "detour",
      currentVersion: 9,
    });
    expect(outcome.rebase?.base?.version).toBe(9);
  });

  it("records the lost version on a metadata conflict", async () => {
    const ports = makePorts();
    vi.mocked(ports.updateMetadata).mockRejectedValue(
      new ApiError("VERSION_CONFLICT", "The route moved.", 409, 7),
    );
    const outcome = await runSaveCycle(
      snapshot({ store: storeState({ routeMeta: { ...meta, name: "New" } }) }),
      ports,
    );
    expect(outcome).toMatchObject({
      kind: "conflict",
      half: "metadata",
      directionSaved: true,
      currentVersion: 7,
      rebase: { metaVersion: 7 },
    });
  });

  it("retries once at most after a clean-merge resolution", async () => {
    const ports = makePorts();
    const rebased: DraftBase = { ...base, version: 6 };
    vi.mocked(ports.saveDirection)
      .mockRejectedValueOnce(
        new ApiError("VERSION_CONFLICT", "The direction moved.", 409, 6),
      )
      .mockResolvedValue(savedResult);
    vi.mocked(ports.resolveDirectionConflict).mockResolvedValue("retry");
    vi.mocked(ports.readBase).mockReturnValue({
      base: rebased,
      baseMeta: meta,
      baseMetaVersion: 5,
      metaVersion: null,
    });
    const outcome = await runSaveCycle(snapshot(), ports);
    expect(ports.resolveDirectionConflict).toHaveBeenCalledTimes(1);
    expect(ports.saveDirection).toHaveBeenCalledTimes(2);
    expect(vi.mocked(ports.saveDirection).mock.calls[1][0].baseVersion).toBe(6);
    expect(outcome.kind).toBe("saved");
  });

  it("carries the saved direction on a metadata conflict", async () => {
    const ports = makePorts();
    vi.mocked(ports.updateMetadata).mockRejectedValue(
      new ApiError("VERSION_CONFLICT", "The route moved.", 409, 7),
    );
    const outcome = await runSaveCycle(
      snapshot({ store: storeState({ routeMeta: { ...meta, name: "New" } }) }),
      ports,
    );
    expect(outcome.kind).toBe("conflict");
    if (outcome.kind === "conflict") {
      expect(outcome.half).toBe("metadata");
      expect(outcome.direction).toEqual(savedResult);
    }
  });

  it("carries the saved direction on a non-conflict metadata error", async () => {
    const ports = makePorts();
    vi.mocked(ports.updateMetadata).mockRejectedValue(
      new Error("network down"),
    );
    const outcome = await runSaveCycle(
      snapshot({ store: storeState({ routeMeta: { ...meta, name: "New" } }) }),
      ports,
    );
    expect(outcome).toMatchObject({
      kind: "refused",
      code: "save-failed",
      message: "network down",
      direction: savedResult,
    });
  });

  it("carries the saved direction when ownership is lost on a metadata conflict", async () => {
    const live = storeState();
    const ports = makePorts(live);
    vi.mocked(ports.updateMetadata).mockImplementation(async () => {
      live.routeVisit = 2;
      throw new ApiError("CONFLICT", "The route moved.", 409);
    });
    const outcome = await runSaveCycle(
      snapshot({ store: storeState({ routeMeta: { ...meta, name: "New" } }) }),
      ports,
    );
    expect(outcome).toMatchObject({
      kind: "superseded",
      direction: savedResult,
    });
  });

  it("maps a missing route to a deleted outcome", async () => {
    const ports = makePorts();
    vi.mocked(ports.saveDirection).mockRejectedValue(
      new ApiError("NOT_FOUND", "Gone.", 404),
    );
    const outcome = await runSaveCycle(snapshot(), ports);
    expect(outcome).toEqual({
      kind: "deleted",
      routeExists: true,
      routeName: "Old",
    });
  });
});
