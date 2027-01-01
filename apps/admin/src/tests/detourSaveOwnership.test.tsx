// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoordinatePair, GeoLineString } from "@komyuter/shared";
import { ApiError } from "@/lib/api";
import { usePlottingStore } from "@/lib/plottingStore";

interface Deferred {
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

const mocks = vi.hoisted(() => {
  const makeDeferred = (): Deferred => {
    let resolve!: (value: unknown) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<unknown>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  let lastCreate: Deferred | null = null;
  let lastUpdate: Deferred | null = null;
  return {
    create: vi.fn(() => {
      lastCreate = makeDeferred();
      return lastCreate.promise;
    }),
    update: vi.fn(() => {
      lastUpdate = makeDeferred();
      return lastUpdate.promise;
    }),
    resolveCreate: (value: unknown) => lastCreate?.resolve(value),
    rejectCreate: (error: unknown) => lastCreate?.reject(error),
    resolveUpdate: (value: unknown) => lastUpdate?.resolve(value),
    rejectUpdate: (error: unknown) => lastUpdate?.reject(error),
  };
});

vi.mock("@/features/routes/useRouteQueries", () => ({
  useCreateDetourMutation: () => ({
    mutateAsync: mocks.create,
    isPending: false,
  }),
  useUpdateDetourMutation: () => ({
    mutateAsync: mocks.update,
    isPending: false,
  }),
}));

vi.mock("@/features/auth/auth", () => ({
  useAuth: () => ({ user: { id: "user-1" } }),
}));

import {
  detourLoopKeys,
  useDetourStore,
  type DetourTarget,
} from "@/features/detours/detourStore";
import { useDetourSave } from "@/features/detours/useDetourSave";
import type { DetourEntity } from "@/features/routes/routesApi";
import {
  SaveCycle,
  type SaveCycleDeps,
} from "@/features/routes/workspace/saveCycle";

const SPLIT: CoordinatePair = [122.5, 10.6];
const WAYPOINT: CoordinatePair = [122.505, 10.605];
const MERGE: CoordinatePair = [122.52, 10.62];

const BASE: GeoLineString = {
  type: "LineString",
  coordinates: [SPLIT, [122.51, 10.61], MERGE],
};

const TARGET: DetourTarget = {
  directionId: "dir-1",
  directionLabel: "Outbound",
  routeId: "route-1",
  routeName: "Route 1",
  basePolyline: BASE,
  existingDetourCount: 2,
  existingDetourLabels: [],
  stops: [
    { stop_id: "stop-1", name: "Stop 1", location: SPLIT },
    { stop_id: "stop-2", name: "Stop 2", location: MERGE },
  ],
};

const DETOUR = {
  detour_id: "det-1",
  direction_id: "dir-1",
  label: "Detour 3",
  entry: { type: "Point", coordinates: SPLIT },
  exit: { type: "Point", coordinates: MERGE },
  detour_polyline: {
    type: "LineString",
    coordinates: [SPLIT, WAYPOINT, MERGE],
  },
  additional_distance_meters: 420,
  commuter_instruction: "Ride the bypass.",
  driver_instruction: null,
  detour_stops: [
    {
      detour_stop_id: "ds-1",
      detour_id: "det-1",
      stop_order: 0,
      name: "Detour stop",
      location: { type: "Point", coordinates: WAYPOINT },
      type: "waiting_area",
      is_guaranteed_service: false,
      landmark_hint: null,
      notes: null,
    },
  ],
  is_active: true,
} as unknown as DetourEntity;

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    QueryClientProvider,
    {
      client: new QueryClient({
        defaultOptions: { queries: { retry: false } },
      }),
    },
    children,
  );

/** A composition that validates for the create path. */
function fillValidDraft() {
  const entry = { coordinate: SPLIT, index: 0, fraction: 0, distanceMeters: 0 };
  const exit = { coordinate: MERGE, index: 2, fraction: 0, distanceMeters: 0 };
  const detourStops = [
    {
      id: "draft-stop-1",
      name: "Detour stop",
      location: WAYPOINT,
      type: "waiting_area" as const,
      is_guaranteed_service: false,
      landmark_hint: null,
      notes: null,
    },
  ];
  const loop = {
    type: "LineString" as const,
    coordinates: [SPLIT, WAYPOINT, MERGE] as CoordinatePair[],
  };
  useDetourStore.setState({
    entry,
    exit,
    detourStops,
    loop,
    loopState: {
      status: "ready",
      ...detourLoopKeys(entry, exit, detourStops),
      loop,
    },
    label: "Detour 3",
    commuterInstruction: "Ride the bypass.",
    additionalDistanceMeters: 420,
    touched: true,
  });
}

beforeEach(() => {
  localStorage.clear();
  usePlottingStore.setState({ directionId: "dir-1", routeId: "route-1" });
  useDetourStore.getState().close();
  mocks.create.mockClear();
  mocks.update.mockClear();
});

afterEach(() => {
  useDetourStore.getState().close();
});

describe("detour save ownership (M-1)", () => {
  it("does not write a late create failure onto a newer editor", async () => {
    useDetourStore.getState().openNew(TARGET);
    fillValidDraft();
    const { result } = renderHook(() => useDetourSave(), { wrapper });

    const saving = result.current.saveDetour(3);
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));

    // The operator opens another detour while the create is in flight.
    act(() => {
      useDetourStore.getState().openNew(TARGET);
    });
    const newerSession = useDetourStore.getState().draftSessionId;

    act(() => {
      mocks.rejectCreate(
        new ApiError("NOT_FOUND", "The detour was deleted.", 404),
      );
    });
    await expect(saving).resolves.toEqual({ ok: false });

    const after = useDetourStore.getState();
    expect(after.open).toBe(true);
    expect(after.draftSessionId).toBe(newerSession);
    expect(after.lastError).toBeNull();
    expect(after.deleted).toBe(false);
  });

  it("does not mark a newer editor deleted when a late edit gets a 404", async () => {
    useDetourStore.getState().openEdit(DETOUR, TARGET);
    act(() => {
      useDetourStore.getState().setLabel("Detour 3 renamed");
    });
    const { result } = renderHook(() => useDetourSave(), { wrapper });

    const saving = result.current.saveDetour(3);
    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));

    act(() => {
      useDetourStore.getState().openNew(TARGET);
    });
    const newerSession = useDetourStore.getState().draftSessionId;

    act(() => {
      mocks.rejectUpdate(
        new ApiError("NOT_FOUND", "The detour was deleted.", 404),
      );
    });
    await expect(saving).resolves.toEqual({ ok: false });

    const after = useDetourStore.getState();
    expect(after.open).toBe(true);
    expect(after.draftSessionId).toBe(newerSession);
    expect(after.deleted).toBe(false);
    expect(after.lastError).toBeNull();
  });

  it("still surfaces a failure on the editor that owns the save", async () => {
    useDetourStore.getState().openNew(TARGET);
    fillValidDraft();
    const { result } = renderHook(() => useDetourSave(), { wrapper });

    const saving = result.current.saveDetour(3);
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));

    act(() => {
      mocks.rejectCreate(new ApiError("INTERNAL", "Save failed.", 500));
    });
    await expect(saving).resolves.toEqual({ ok: false });

    expect(useDetourStore.getState().lastError).toBe("Save failed.");
  });
});

describe("save cycle detour verification", () => {
  function makeCycleWithDetour(
    saveDetour: ReturnType<typeof useDetourSave>["saveDetour"],
  ) {
    const deps = {
      store: {
        read: () => ({
          routeId: "route-1",
          directionId: "dir-1",
          routeVisit: 1,
          draftDirty: false,
          stops: [],
          connections: [],
          polyline: BASE,
          pathStopIds: null,
          routeMeta: null,
        }),
        resolvePendingSnap: async () => {},
      },
      context: () => ({
        detourOpen: true,
        restrictionDirty: false,
        routeQuery: { data: undefined },
        routes: [],
      }),
      persistDirection: vi.fn(),
      persistMetadata: vi.fn(),
      children: {
        detour: vi.fn(async (version: number) => saveDetour(version)),
        restriction: vi.fn(),
      },
      resolveConflict: vi.fn(async () => "resolved"),
      setWarnings: vi.fn(),
    } as unknown as SaveCycleDeps;
    const cycle = new SaveCycle(deps, {
      base: { version: 3 },
    } as unknown as ConstructorParameters<typeof SaveCycle>[1]);
    return { cycle, deps };
  }

  it("refuses the save cycle at the detour half when the loop is still building", async () => {
    useDetourStore.getState().openNew(TARGET);
    fillValidDraft();
    const state = useDetourStore.getState();
    useDetourStore.setState({
      loop: null,
      additionalDistanceMeters: null,
      loopState: {
        status: "building",
        ...detourLoopKeys(state.entry, state.exit, state.detourStops),
      },
    });

    const { result } = renderHook(() => useDetourSave(), { wrapper });
    const { cycle, deps } = makeCycleWithDetour((version) =>
      result.current.saveDetour(version),
    );
    let outcome!: Awaited<ReturnType<typeof cycle.save>>;
    await act(async () => {
      outcome = await cycle.save();
    });

    expect(deps.children.detour).toHaveBeenCalledWith(3);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(outcome.status).toBe("refused");
    if (outcome.status === "refused") {
      expect(outcome.reason).toBe("child-save-failed");
    }
    expect(useDetourStore.getState().lastError).toMatch(/still building/i);
  });

  it("advances the save cycle after a ready detour is created", async () => {
    useDetourStore.getState().openNew(TARGET);
    fillValidDraft();
    mocks.create.mockResolvedValueOnce({
      direction_version: 4,
      restriction_warnings: [],
    });

    const { result } = renderHook(() => useDetourSave(), { wrapper });
    const { cycle, deps } = makeCycleWithDetour((version) =>
      result.current.saveDetour(version),
    );
    let outcome!: Awaited<ReturnType<typeof cycle.save>>;
    await act(async () => {
      outcome = await cycle.save();
    });

    expect(deps.children.detour).toHaveBeenCalledWith(3);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ base_version: 3 }),
    );
    expect(outcome.status).toBe("saved");
  });
});
