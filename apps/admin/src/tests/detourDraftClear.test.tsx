// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoordinatePair, GeoLineString } from "@komyuter/shared";
import { loadDetourDraftFor, saveDetourDraftFor } from "@/lib/draft";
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
  let lastUpdate: Deferred | null = null;
  return {
    update: vi.fn(() => {
      lastUpdate = makeDeferred();
      return lastUpdate.promise;
    }),
    resolveUpdate: (value: unknown) => lastUpdate?.resolve(value),
    rejectUpdate: (error: unknown) => lastUpdate?.reject(error),
  };
});

vi.mock("@/features/routes/useRouteQueries", () => ({
  useCreateDetourMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateDetourMutation: () => ({
    mutateAsync: mocks.update,
    isPending: false,
  }),
}));

vi.mock("@/features/auth/auth", () => ({
  useAuth: () => ({ user: { id: "user-1" } }),
}));

import {
  useDetourStore,
  type DetourTarget,
} from "@/features/detours/detourStore";
import { useDetourSave } from "@/features/detours/useDetourSave";
import type { DetourEntity } from "@/features/routes/routesApi";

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

function writeDraft() {
  const snapshot = useDetourStore.getState().serializeDraft();
  expect(snapshot).not.toBeNull();
  if (snapshot) saveDetourDraftFor("user-1", "dir-1", "det-1", snapshot);
}

beforeEach(() => {
  localStorage.clear();
  usePlottingStore.setState({ directionId: "dir-1", routeId: "route-1" });
  useDetourStore.getState().close();
  mocks.update.mockClear();
});

afterEach(() => {
  useDetourStore.getState().close();
});

describe("detour save draft ownership (M-2)", () => {
  it("keeps a newer session's draft when an earlier save lands late", async () => {
    useDetourStore.getState().openEdit(DETOUR, TARGET);
    act(() => {
      useDetourStore.getState().setLabel("Detour 3 renamed");
    });
    const { result } = renderHook(() => useDetourSave(), { wrapper });

    const saving = result.current.saveDetour(3);
    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));

    // The operator reopens the same detour while the save is in flight. The
    // new session writes its own autosave to the same per-detour key.
    act(() => {
      useDetourStore.getState().openEdit(DETOUR, TARGET);
    });
    act(() => {
      useDetourStore.getState().setLabel("Detour 3 reopened");
    });
    const newerSession = useDetourStore.getState().draftSessionId;
    writeDraft();
    expect(loadDetourDraftFor("user-1", "dir-1", "det-1")).not.toBeNull();

    await act(async () => {
      mocks.resolveUpdate({ direction_version: 5 });
      await Promise.resolve();
    });

    await expect(saving).resolves.toMatchObject({ ok: true });
    expect(loadDetourDraftFor("user-1", "dir-1", "det-1")).not.toBeNull();
    const after = useDetourStore.getState();
    expect(after.open).toBe(true);
    expect(after.editDetourId).toBe("det-1");
    expect(after.draftSessionId).toBe(newerSession);
  });

  it("clears its own draft and closes when the save still owns the editor", async () => {
    useDetourStore.getState().openEdit(DETOUR, TARGET);
    act(() => {
      useDetourStore.getState().setLabel("Detour 3 renamed");
    });
    writeDraft();
    const { result } = renderHook(() => useDetourSave(), { wrapper });

    const saving = result.current.saveDetour(3);
    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));

    await act(async () => {
      mocks.resolveUpdate({ direction_version: 5 });
      await Promise.resolve();
    });

    await expect(saving).resolves.toMatchObject({ ok: true });
    expect(loadDetourDraftFor("user-1", "dir-1", "det-1")).toBeNull();
    expect(useDetourStore.getState().open).toBe(false);
  });
});
