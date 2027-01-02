import { describe, expect, it, vi } from "vitest";
import type { AxiosRequestConfig, AxiosResponse } from "axios";
import type { CoordinatePair, GeoLineString } from "@komyuter/shared";
import {
  directionCreatePlottedRequestSchema,
  directionReplacePlottedRequestSchema,
} from "@komyuter/shared/contracts";
import { api, ApiError, AUTH_TOKEN_KEY } from "@/lib/api";
import type { DraftBase } from "@/lib/draft";
import type {
  DraftStop,
  RouteMetaDraft,
} from "@/features/routes/workspace/plotting";
import {
  replaceDirection,
  saveDirection,
  updateRoute,
  type DirectionEntity,
  type DirectionSaveResult,
  type RouteDetail,
  type RouteSummary,
  type StopEntity,
} from "@/features/routes/routesApi";
import {
  isRouteMetaDirty,
  metaFromRoute,
  routeMetaPatch,
  SaveCycle,
  validateDirectionSave,
  type MetadataWriteRequest,
  type SaveCycleContext,
  documentsFromStore,
  type SaveCycleDeps,
  type SaveCycleStoreState,
} from "@/features/routes/workspace/saveCycle";
import type { DirectionDocument } from "@/features/routes/workspace/editing";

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
  ar_marker_enabled: false,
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
  detours: [],
  restrictions: [],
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

function contextState(
  overrides: Partial<SaveCycleContext> = {},
): SaveCycleContext {
  return {
    routeQuery: { isPending: false, isError: false, data: detail },
    routes: [summary],
    detourOpen: false,
    restrictionDirty: false,
    ...overrides,
  };
}

function makeCycle(
  options: {
    live?: SaveCycleStoreState;
    context?: SaveCycleContext;
    seed?: boolean;
    deps?: Partial<SaveCycleDeps>;
  } = {},
) {
  const live = options.live ?? storeState();
  const context = options.context ?? contextState();
  const cycleRef: { current?: SaveCycle } = {};
  const deps: SaveCycleDeps = {
    store: {
      read: vi.fn(() => live),
      resolvePendingSnap: vi.fn(async () => {}),
    },
    documents: vi.fn(() => {
      const state = cycleRef.current?.state();
      const cycleBase = state?.base
        ? { ...state.base, routeMeta: state.baseMeta ?? state.base.routeMeta }
        : base;
      return documentsFromStore(live, cycleBase, null);
    }),
    context: vi.fn(() => context),
    persistDirection: vi.fn(async () => savedResult),
    persistMetadata: vi.fn(async () => summary),
    children: {
      detour: vi.fn(async (version: number) => ({
        ok: true as const,
        directionVersion: version + 1,
      })),
      restriction: vi.fn(async (version: number) => ({
        ok: true as const,
        directionVersion: version + 1,
      })),
    },
    resolveConflict: vi.fn(async () => "resolved" as const),
    setWarnings: vi.fn(),
    ...options.deps,
  };
  const cycle = new SaveCycle(
    deps,
    options.seed === false
      ? {}
      : {
          base,
          baseMeta: meta,
          baseMetaVersion: 5,
          metaVersion: null,
          baseSeedKey: "r1/d1",
        },
  );
  cycleRef.current = cycle;
  return { cycle, deps, live, context };
}

function collectedWarnings(
  setWarnings: SaveCycleDeps["setWarnings"],
): string[] {
  let current: string[] = [];
  for (const call of vi.mocked(setWarnings).mock.calls) {
    current = call[0](current);
  }
  return current;
}

/** The axios interceptors read storage even in the node test environment. */
function installLocalStorage(): void {
  const store = new Map<string, string>();
  const storage: Storage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, String(value));
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
  globalThis.localStorage = storage;
}

function sentBody(data: unknown): unknown {
  return typeof data === "string" ? JSON.parse(data) : data;
}

async function withMockedApi<T>(
  body: unknown,
  status: number,
  run: (calls: AxiosRequestConfig[]) => Promise<T>,
): Promise<T> {
  installLocalStorage();
  localStorage.setItem(AUTH_TOKEN_KEY, "test-token");
  const originalAdapter = api.defaults.adapter;
  const calls: AxiosRequestConfig[] = [];
  api.defaults.adapter = async (config) => {
    calls.push(config);
    const response: AxiosResponse = {
      data: body,
      status,
      statusText: String(status),
      headers: {},
      config: config as never,
    };
    return response;
  };
  try {
    return await run(calls);
  } finally {
    api.defaults.adapter = originalAdapter;
    localStorage.clear();
  }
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
      expect((result.payload.stops ?? []).map((stop) => stop.stop_id)).toEqual([
        "s1",
        "s2",
      ]);
      expect(
        directionCreatePlottedRequestSchema.safeParse(result.payload).success,
      ).toBe(true);
      expect(
        directionReplacePlottedRequestSchema.safeParse({
          ...result.payload,
          base_version: 3,
        }).success,
      ).toBe(true);
    }
  });

  it("detects metadata dirt and patches only changed fields", () => {
    const edited = { ...meta, name: "New" };
    expect(isRouteMetaDirty(edited, detail)).toBe(true);
    expect(routeMetaPatch(edited, meta, detail)).toEqual({ name: "New" });
    expect(routeMetaPatch(meta, meta, detail)).toEqual({});
  });
});

describe("SaveCycle controller", () => {
  it("saves the halves in order and threads the direction version", async () => {
    const { cycle, deps } = makeCycle({
      context: contextState({ detourOpen: true, restrictionDirty: true }),
    });
    vi.mocked(deps.children.detour).mockImplementation(async (version) => ({
      ok: true,
      directionVersion: version + 1,
      warningsAdded: ["w-detour"],
    }));
    vi.mocked(deps.children.restriction).mockImplementation(
      async (version) => ({
        ok: true,
        directionVersion: version + 1,
        warningIdsCleared: ["r1"],
      }),
    );
    const outcome = await cycle.save();
    expect(deps.children.detour).toHaveBeenCalledWith(3);
    expect(deps.children.restriction).toHaveBeenCalledWith(4);
    expect(deps.persistDirection).toHaveBeenCalledWith(
      expect.objectContaining({ editingId: "d1", baseVersion: 5 }),
    );
    expect(outcome.status).toBe("saved");
    expect(outcome.applied.direction).toEqual(savedResult);
    expect(collectedWarnings(deps.setWarnings)).toEqual(["w-detour"]);
    expect(outcome.next?.base?.version).toBe(6);
    expect(outcome.next?.baseSeedKey).toBe("r1/d1");
  });

  it("saves metadata after the direction and advances the base", async () => {
    const editedMeta = { ...meta, name: "New" };
    const { cycle, deps } = makeCycle({
      live: storeState({ routeMeta: editedMeta }),
    });
    vi.mocked(deps.persistDirection).mockResolvedValue({
      ...savedResult,
      restriction_warnings: ["r-stale"],
    });
    vi.mocked(deps.persistMetadata).mockResolvedValue({
      ...summary,
      name: "New",
      version: 6,
    });
    const outcome = await cycle.save();
    expect(deps.persistMetadata).toHaveBeenCalledWith({
      patch: { name: "New" },
      baseVersion: 5,
    });
    expect(outcome.status).toBe("saved");
    expect(outcome.applied.metadata).toMatchObject({
      kind: "written",
      version: 6,
      meta: { name: "New" },
    });
    expect(outcome.next?.baseMetaVersion).toBe(6);
    expect(outcome.next?.metaVersion).toBeNull();
  });

  it("adopts the existing base direction on a create draft", async () => {
    const live = storeState({ directionId: null, draftDirty: true });
    const { cycle, deps } = makeCycle({ live, seed: false });
    const outcome = await cycle.save();
    expect(outcome.status).toBe("adopted");
    expect(outcome.applied.adoptedDirectionId).toBe("d1");
    expect(cycle.state().base?.version).toBe(3);
    expect(cycle.state().baseSeedKey).toBe("r1/d1");
    expect(deps.persistDirection).not.toHaveBeenCalled();
  });

  it("refuses a create draft while the route detail is still loading", async () => {
    const live = storeState({ directionId: null });
    const { cycle } = makeCycle({
      live,
      seed: false,
      context: contextState({
        routeQuery: { isPending: true, isError: false, data: undefined },
      }),
    });
    const outcome = await cycle.save();
    expect(outcome).toMatchObject({
      status: "refused",
      reason: "route-not-loaded",
    });
  });

  it("refuses a create draft when the base direction is deactivated", async () => {
    const live = storeState({ directionId: null });
    const { cycle } = makeCycle({
      live,
      seed: false,
      context: contextState({
        routeQuery: {
          isPending: false,
          isError: false,
          data: {
            ...detail,
            directions: [{ ...direction, is_active: false }],
          },
        },
      }),
    });
    const outcome = await cycle.save();
    expect(outcome).toMatchObject({
      status: "refused",
      reason: "base-direction-inactive",
    });
  });

  it("stops as superseded when the visit changes during an await", async () => {
    const live = storeState();
    const { cycle, deps } = makeCycle({
      live,
      context: contextState({ detourOpen: true }),
    });
    vi.mocked(deps.children.detour).mockImplementation(async (version) => {
      live.routeVisit = 2;
      return { ok: true, directionVersion: version + 1 };
    });
    const outcome = await cycle.save();
    expect(outcome.status).toBe("superseded");
    expect(deps.persistDirection).not.toHaveBeenCalled();
  });

  it("re-bases the controller base on a child conflict", async () => {
    const { cycle, deps } = makeCycle({
      context: contextState({ detourOpen: true }),
    });
    vi.mocked(deps.children.detour).mockResolvedValue({
      ok: false,
      conflictVersion: 9,
    });
    const outcome = await cycle.save();
    expect(outcome).toMatchObject({
      status: "conflict",
      reason: "child-conflict",
      child: "detour",
      currentVersion: 9,
    });
    expect(cycle.state().base?.version).toBe(9);
    expect(outcome.next?.base?.version).toBe(9);
  });

  it("records the lost version on a metadata conflict and carries the direction", async () => {
    const { cycle, deps } = makeCycle({
      live: storeState({ routeMeta: { ...meta, name: "New" } }),
    });
    vi.mocked(deps.persistMetadata).mockRejectedValue(
      new ApiError("VERSION_CONFLICT", "The route moved.", 409, 7),
    );
    const outcome = await cycle.save();
    expect(outcome).toMatchObject({
      status: "conflict",
      reason: "metadata-conflict",
      currentVersion: 7,
    });
    expect(outcome.applied.direction).toEqual(savedResult);
    expect(cycle.state().metaVersion).toBe(7);
  });

  it("carries the saved direction on a non-conflict metadata error", async () => {
    const { cycle, deps } = makeCycle({
      live: storeState({ routeMeta: { ...meta, name: "New" } }),
    });
    vi.mocked(deps.persistMetadata).mockRejectedValue(
      new Error("network down"),
    );
    const outcome = await cycle.save();
    expect(outcome).toMatchObject({
      status: "refused",
      reason: "save-failed",
      message: "network down",
    });
    expect(outcome.applied.direction).toEqual(savedResult);
  });

  it("carries the saved direction when ownership is lost on a metadata conflict", async () => {
    const live = storeState({ routeMeta: { ...meta, name: "New" } });
    const { cycle, deps } = makeCycle({ live });
    vi.mocked(deps.persistMetadata).mockImplementation(async () => {
      live.routeVisit = 2;
      throw new ApiError("CONFLICT", "The route moved.", 409);
    });
    const outcome = await cycle.save();
    expect(outcome.status).toBe("superseded");
    expect(outcome.applied.direction).toEqual(savedResult);
  });

  it("adopts the server metadata row when the local diff is empty", async () => {
    const baseMeta = { ...meta, name: "Colleague" };
    const { cycle, deps } = makeCycle({
      live: storeState({ routeMeta: baseMeta }),
    });
    cycle.update({ baseMeta });
    const outcome = await cycle.save();
    expect(deps.persistMetadata).not.toHaveBeenCalled();
    expect(outcome.status).toBe("saved");
    expect(outcome.applied.metadata).toMatchObject({
      kind: "adopted",
      meta: { name: "Old" },
    });
  });

  it("retries once at most after a clean-merge resolution", async () => {
    const holder: { current?: SaveCycle } = {};
    const { cycle, deps } = makeCycle({
      deps: {
        resolveConflict: vi.fn(async () => {
          holder.current?.update({ base: { ...base, version: 6 } });
          return "retry" as const;
        }),
      },
    });
    holder.current = cycle;
    vi.mocked(deps.persistDirection)
      .mockRejectedValueOnce(
        new ApiError("VERSION_CONFLICT", "The direction moved.", 409, 6),
      )
      .mockResolvedValue(savedResult);
    const outcome = await cycle.save();
    expect(deps.resolveConflict).toHaveBeenCalledTimes(1);
    expect(deps.persistDirection).toHaveBeenCalledTimes(2);
    expect(vi.mocked(deps.persistDirection).mock.calls[1][0].baseVersion).toBe(
      6,
    );
    expect(outcome.status).toBe("saved");
  });

  it("carries the saved direction when ownership is lost after the direction write", async () => {
    const live = storeState();
    const { cycle, deps } = makeCycle({ live });
    vi.mocked(deps.persistDirection).mockImplementation(async () => {
      live.routeVisit = 2;
      return savedResult;
    });
    const outcome = await cycle.save();
    expect(outcome.status).toBe("saved");
    expect(outcome.directionOwnershipLost).toBe(true);
    expect(outcome.applied.direction).toEqual(savedResult);
    expect(cycle.state().base?.version).toBe(3);
  });

  it("maps a missing route to a deleted outcome", async () => {
    const { cycle, deps } = makeCycle();
    vi.mocked(deps.persistDirection).mockRejectedValue(
      new ApiError("NOT_FOUND", "Gone.", 404),
    );
    const outcome = await cycle.save();
    expect(outcome.status).toBe("deleted");
    expect(outcome.deleted).toEqual({ routeExists: true, routeName: "Old" });
  });

  it("re-bases across two saves in a sequence", async () => {
    const editedMeta = { ...meta, name: "New" };
    const { cycle, deps } = makeCycle({
      live: storeState({ routeMeta: editedMeta, draftDirty: false }),
    });
    vi.mocked(deps.persistMetadata)
      .mockRejectedValueOnce(
        new ApiError("VERSION_CONFLICT", "The route moved.", 409, 7),
      )
      .mockResolvedValueOnce({
        ...summary,
        name: "New",
        version: 8,
      });
    const first = await cycle.save();
    expect(first).toMatchObject({
      status: "conflict",
      reason: "metadata-conflict",
      currentVersion: 7,
    });
    const second = await cycle.save();
    expect(second.status).toBe("saved");
    const secondCall = vi.mocked(deps.persistMetadata).mock.calls[1][0];
    expect(secondCall.baseVersion).toBe(7);
    expect(secondCall.patch).toEqual({ name: "New" });
    expect(cycle.state().metaVersion).toBeNull();
    expect(cycle.state().baseMetaVersion).toBe(8);
    expect(second.applied.metadata).toMatchObject({
      kind: "written",
      version: 8,
    });
  });

  it("maps a create response that fails the plotted contract to a generic save failure", async () => {
    await withMockedApi({ success: true, data: {} }, 201, async (calls) => {
      const live = storeState({ directionId: null });
      const { cycle } = makeCycle({
        live,
        seed: false,
        context: contextState({
          routeQuery: {
            isPending: false,
            isError: false,
            data: { ...detail, directions: [] },
          },
        }),
        deps: {
          persistDirection: (request) => saveDirection("r1", request.payload),
        },
      });
      const outcome = await cycle.save();
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe("post");
      expect(calls[0].url).toBe("/api/admin/routes/r1/directions");
      expect(sentBody(calls[0].data)).toMatchObject({
        label: "To Two",
        base_polyline: polyline,
      });
      expect(outcome).toMatchObject({
        status: "refused",
        reason: "save-failed",
      });
      expect(outcome.message).toBeTruthy();
      expect(outcome.applied.direction).toBeUndefined();
      expect(cycle.state().base).toBeNull();
      expect(cycle.state().baseSeedKey).toBeNull();
    });
  });

  it("maps a replace response that fails the plotted contract to a generic save failure", async () => {
    await withMockedApi({ success: true, data: {} }, 200, async (calls) => {
      const { cycle, deps } = makeCycle({
        deps: {
          persistDirection: vi.fn((request) =>
            replaceDirection("d1", {
              ...request.payload,
              base_version: request.baseVersion,
            }),
          ),
        },
      });
      const outcome = await cycle.save();
      expect(deps.persistDirection).toHaveBeenCalledWith(
        expect.objectContaining({ editingId: "d1", baseVersion: 3 }),
      );
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe("put");
      expect(calls[0].url).toBe("/api/admin/directions/d1");
      expect(sentBody(calls[0].data)).toMatchObject({
        label: "To Two",
        base_version: 3,
      });
      expect(outcome).toMatchObject({
        status: "refused",
        reason: "save-failed",
      });
      expect(outcome.message).toBeTruthy();
      expect(outcome.applied.direction).toBeUndefined();
      expect(cycle.state().base?.version).toBe(3);
      expect(cycle.state().baseSeedKey).toBe("r1/d1");
    });
  });

  it("refuses when a child half reports ok without clearing its diff", async () => {
    const doc: DirectionDocument = {
      id: "d1",
      version: 3,
      routeId: "r1",
      label: "To Two",
      meta,
      polyline: { coordinates: [A, B] },
      stops: [],
      detours: [],
      connections: [],
      restrictions: [],
    };
    const working: DirectionDocument = {
      ...doc,
      detours: [
        {
          id: { kind: "local", value: "det-new" },
          label: "Market bypass",
          entry: A,
          exit: B,
          polyline: { coordinates: [A, B] },
          stops: [],
          commuterInstruction: "Take the bypass",
          driverInstruction: null,
          isActive: true,
        },
      ],
    };
    const { cycle, deps } = makeCycle({
      live: storeState({ draftDirty: false }),
      context: contextState({ detourOpen: true }),
      deps: {
        documents: vi.fn(() => ({
          base: doc,
          working,
          pathStopIds: ["s1", "s2"],
        })),
      },
    });
    const outcome = await cycle.save();
    expect(outcome).toMatchObject({
      status: "refused",
      reason: "child-save-failed",
    });
    expect(deps.persistDirection).not.toHaveBeenCalled();
  });

  it("maps a metadata response that fails the route contract to a generic save failure", async () => {
    await withMockedApi({ success: true, data: {} }, 200, async (calls) => {
      const editedMeta = { ...meta, name: "New" };
      const { cycle } = makeCycle({
        live: storeState({ routeMeta: editedMeta }),
        deps: {
          persistMetadata: (request: MetadataWriteRequest) =>
            updateRoute("r1", {
              ...request.patch,
              base_version: request.baseVersion,
            }),
        },
      });
      const outcome = await cycle.save();
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe("put");
      expect(calls[0].url).toBe("/api/admin/routes/r1");
      expect(sentBody(calls[0].data)).toEqual({
        name: "New",
        base_version: 5,
      });
      expect(outcome).toMatchObject({
        status: "refused",
        reason: "save-failed",
      });
      expect(outcome.message).toBeTruthy();
      expect(outcome.applied.direction).toEqual(savedResult);
      expect(outcome.applied.metadata).toBeUndefined();
      expect(cycle.state().baseMetaVersion).toBe(5);
      expect(cycle.state().metaVersion).toBeNull();
    });
  });
});
