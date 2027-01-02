// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoordinatePair, GeoLineString } from "@komyuter/shared";
import { loadDetourDraftFor } from "@/lib/draft";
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

import { useDetourSave } from "@/features/detours/useDetourSave";
import {
  beginDetourEdit,
  closeDetourEditor,
  detourEditor,
  detourFromWire,
  resetSessionStore,
  seedSessionDocument,
  setDetourLabel,
  type DirectionDocument,
} from "@/features/routes/workspace/editing";
import { persistDetourDraft } from "@/features/detours/detourDraft";
import type { DetourEntity } from "@/features/routes/routesApi";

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

function makeDocument(): DirectionDocument {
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
    detours: [detourFromWire(DETOUR)],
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

function writeDraft() {
  persistDetourDraft("user-1", "dir-1");
}

beforeEach(() => {
  localStorage.clear();
  usePlottingStore.setState({ directionId: "dir-1", routeId: "route-1" });
  resetSessionStore();
  seedSessionDocument(makeDocument());
  mocks.update.mockClear();
});

afterEach(() => {
  closeDetourEditor();
  resetSessionStore();
});

describe("detour save draft ownership (M-2)", () => {
  it("keeps a newer session's draft when an earlier save lands late", async () => {
    beginDetourEdit("det-1");
    act(() => {
      setDetourLabel("Detour 3 renamed");
    });
    const { result } = renderHook(() => useDetourSave(), { wrapper });

    const saving = result.current.saveDetour(3);
    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));

    // The operator reopens the same detour while the save is in flight. The
    // new session writes its own autosave to the same per-detour key.
    act(() => {
      closeDetourEditor();
      beginDetourEdit("det-1");
    });
    act(() => {
      setDetourLabel("Detour 3 reopened");
    });
    writeDraft();
    expect(loadDetourDraftFor("user-1", "dir-1", "det-1")).not.toBeNull();

    await act(async () => {
      mocks.resolveUpdate({
        ...DETOUR,
        label: "Detour 3 renamed",
        direction_version: 5,
      });
      await Promise.resolve();
    });

    await expect(saving).resolves.toMatchObject({ ok: true });
    expect(loadDetourDraftFor("user-1", "dir-1", "det-1")).not.toBeNull();
    const after = detourEditor();
    expect(after).not.toBeNull();
    expect(after?.editDetourId).toEqual({ kind: "server", value: "det-1" });
    expect(after?.label).toBe("Detour 3 reopened");
  });

  it("clears its own draft and closes when the save still owns the editor", async () => {
    beginDetourEdit("det-1");
    act(() => {
      setDetourLabel("Detour 3 renamed");
    });
    writeDraft();
    const { result } = renderHook(() => useDetourSave(), { wrapper });

    const saving = result.current.saveDetour(3);
    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));

    await act(async () => {
      mocks.resolveUpdate({
        direction_version: 5,
        detour_id: "det-1",
        direction_id: "dir-1",
        label: "Detour 3 renamed",
        entry: { type: "Point", coordinates: SPLIT },
        exit: { type: "Point", coordinates: MERGE },
        detour_polyline: {
          type: "LineString",
          coordinates: [SPLIT, WAYPOINT, MERGE],
        },
        commuter_instruction: "Ride the bypass.",
        driver_instruction: null,
        detour_stops: [],
        is_active: true,
      });
      await Promise.resolve();
    });

    await expect(saving).resolves.toMatchObject({ ok: true });
    expect(loadDetourDraftFor("user-1", "dir-1", "det-1")).toBeNull();
    expect(detourEditor()).toBeNull();
  });
});
