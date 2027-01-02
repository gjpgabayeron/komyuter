// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoordinatePair, GeoLineString } from "@komyuter/shared";
import { ApiError } from "@/lib/api";
import { usePlottingStore } from "@/features/routes/workspace/plotting";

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

import { useDetourSave } from "@/features/detours/useDetourSave";
import {
  beginDetourEdit,
  beginDetourNew,
  closeDetourEditor,
  detourEditor,
  detourEditorId,
  detourFromWire,
  detourMapClick,
  detourUi,
  openSession,
  resetSessionStore,
  seedSessionDocument,
  sessionState,
  setDetourCommuterInstruction,
  setDetourLabel,
  setLoopSnapper,
  whenDetourLoopsSettled,
  type Detour,
  type DirectionDocument,
} from "@/features/routes/workspace/editing";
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

function makeDocument(detours: readonly Detour[] = []): DirectionDocument {
  return {
    id: "dir-1",
    version: 3,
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

const identitySnap = async (coordinates: CoordinatePair[]) => ({
  type: "LineString" as const,
  coordinates,
});

/** A composition that validates for the create path. */
async function fillValidDraft() {
  beginDetourNew();
  detourMapClick(SPLIT);
  detourMapClick(MERGE);
  detourMapClick(WAYPOINT);
  await whenDetourLoopsSettled();
  setDetourLabel("Detour 3");
  setDetourCommuterInstruction("Ride the bypass.");
}

const lastError = () => openSession(sessionState())?.lastError ?? null;

beforeEach(() => {
  localStorage.clear();
  setLoopSnapper(identitySnap);
  usePlottingStore.setState({ directionId: "dir-1", routeId: "route-1" });
  resetSessionStore();
  seedSessionDocument(makeDocument());
  mocks.create.mockClear();
  mocks.update.mockClear();
});

afterEach(() => {
  closeDetourEditor();
  setLoopSnapper(null);
  resetSessionStore();
});

describe("detour save ownership (M-1)", () => {
  it("does not write a late create failure onto a newer editor", async () => {
    await fillValidDraft();
    const { result } = renderHook(() => useDetourSave(), { wrapper });

    const saving = result.current.saveDetour(3);
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));

    // The operator opens another detour while the create is in flight.
    act(() => {
      closeDetourEditor();
      beginDetourNew();
    });
    const newerSession = detourEditorId();

    act(() => {
      mocks.rejectCreate(
        new ApiError("NOT_FOUND", "The detour was deleted.", 404),
      );
    });
    await expect(saving).resolves.toEqual({ ok: false });

    expect(detourEditor()).not.toBeNull();
    expect(detourEditorId()).toBe(newerSession);
    expect(lastError()).toBeNull();
    expect(detourUi().deleted).toBe(false);
  });

  it("does not mark a newer editor deleted when a late edit gets a 404", async () => {
    resetSessionStore();
    seedSessionDocument(makeDocument([detourFromWire(DETOUR)]));
    beginDetourEdit("det-1");
    act(() => {
      setDetourLabel("Detour 3 renamed");
    });
    const { result } = renderHook(() => useDetourSave(), { wrapper });

    const saving = result.current.saveDetour(3);
    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));

    act(() => {
      closeDetourEditor();
      beginDetourNew();
    });
    const newerSession = detourEditorId();

    act(() => {
      mocks.rejectUpdate(
        new ApiError("NOT_FOUND", "The detour was deleted.", 404),
      );
    });
    await expect(saving).resolves.toEqual({ ok: false });

    expect(detourEditor()).not.toBeNull();
    expect(detourEditorId()).toBe(newerSession);
    expect(detourUi().deleted).toBe(false);
    expect(lastError()).toBeNull();
  });

  it("still surfaces a failure on the editor that owns the save", async () => {
    await fillValidDraft();
    const { result } = renderHook(() => useDetourSave(), { wrapper });

    const saving = result.current.saveDetour(3);
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));

    act(() => {
      mocks.rejectCreate(new ApiError("INTERNAL", "Save failed.", 500));
    });
    await expect(saving).resolves.toEqual({ ok: false });

    expect(lastError()).toBe("Save failed.");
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
      documents: () => ({
        base: {
          id: "dir-1",
          version: 3,
          routeId: "route-1",
          label: "",
          meta: {
            name: "",
            shortName: "",
            color: "",
            isActive: true,
            fareConfigId: null,
          },
          polyline: { coordinates: BASE.coordinates },
          stops: [],
          detours: [],
          connections: [],
          restrictions: [],
        },
        working: {
          id: "dir-1",
          version: 3,
          routeId: "route-1",
          label: "",
          meta: {
            name: "",
            shortName: "",
            color: "",
            isActive: true,
            fareConfigId: null,
          },
          polyline: { coordinates: BASE.coordinates },
          stops: [],
          detours: [],
          connections: [],
          restrictions: [],
        },
        pathStopIds: null,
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
    beginDetourNew();
    detourMapClick(SPLIT);
    detourMapClick(MERGE);
    await whenDetourLoopsSettled();
    // The next snap is held, so the loop stays building after the stop.
    let release!: () => void;
    setLoopSnapper(
      (coordinates) =>
        new Promise((resolve) => {
          release = () => resolve({ type: "LineString", coordinates });
        }),
    );
    detourMapClick(WAYPOINT);
    setDetourCommuterInstruction("Ride the bypass.");
    expect(detourEditor()?.loopStatus).toBe("building");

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
    expect(lastError()).toMatch(/still building/i);

    // Release the held snap so no loop task leaks into the next test.
    release();
    await whenDetourLoopsSettled();
  });

  it("advances the save cycle after a ready detour is created", async () => {
    await fillValidDraft();
    mocks.create.mockResolvedValueOnce({
      ...DETOUR,
      detour_id: "det-2",
      label: "Detour 3",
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
    // The saved detour lands in the session document with its server id.
    const session = openSession(sessionState());
    expect(
      session?.working.detours.some((detour) => detour.id.value === "det-2"),
    ).toBe(true);
  });
});
