// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useReplaceDirectionMutation,
  useSaveDirectionMutation,
} from "@/features/routes/useRouteQueries";
import type {
  DirectionSaveResult,
  RouteDetail,
} from "@/features/routes/routesApi";
import { replaceDirection, saveDirection } from "@/features/routes/routesApi";
import type { GeoLineString } from "@komyuter/shared";
import { routeKeys } from "@/lib/queryKeys";

/**
 * RA-02: the branch switcher and the restriction picker read
 * `routeKeys.directions`. A save that patched only the detail/overview caches
 * left them on the previous geometry and version, so a detour write would 409
 * and a range would be chosen against the old path.
 */
vi.mock("@/features/routes/routesApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/features/routes/routesApi")>();
  return {
    ...actual,
    saveDirection: vi.fn(),
    replaceDirection: vi.fn(),
  };
});

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";
const DIRECTION_ID = "22222222-2222-4222-8222-222222222222";

function saveResult(version: number): DirectionSaveResult {
  return {
    direction_id: DIRECTION_ID,
    route_id: ROUTE_ID,
    label: "To Two",
    base_polyline: {
      type: "LineString",
      coordinates: [
        [121, 14],
        [121.01, 14.01],
      ],
    },
    origin_stop_id: "s1",
    destination_stop_id: "s2",
    is_active: true,
    version,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    created_by: { userId: "user-1", name: "Ana" },
    updated_by: { userId: "user-1", name: "Ana" },
  } as DirectionSaveResult;
}

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

describe("direction-list cache after a save (RA-02)", () => {
  beforeEach(() => {
    vi.mocked(saveDirection).mockReset();
    vi.mocked(replaceDirection).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refreshes the directions list after creating a Direction", async () => {
    vi.mocked(saveDirection).mockResolvedValue(saveResult(4));
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useSaveDirectionMutation(ROUTE_ID), {
      wrapper,
    });

    await result.current.mutateAsync({} as never);

    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: routeKeys.directions(ROUTE_ID),
      });
    });
  });

  it("refreshes the directions list after replacing a Direction", async () => {
    vi.mocked(replaceDirection).mockResolvedValue(saveResult(5));
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(
      () => useReplaceDirectionMutation(DIRECTION_ID),
      { wrapper },
    );

    await result.current.mutateAsync({} as never);

    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: routeKeys.directions(ROUTE_ID),
      });
    });
  });
});

/** A save result carrying its derived return direction, as the server answers. */
function savedWithReturn(
  version: number,
  returnVersion: number,
): DirectionSaveResult {
  const backPolyline = {
    type: "LineString",
    coordinates: [
      [121.01, 14.01],
      [121, 14],
    ],
  } as GeoLineString;
  const base = {
    ...saveResult(version),
    stops: [
      { stop_id: "s1", name: "One", type: "terminal", location: [121, 14] },
      {
        stop_id: "s2",
        name: "Two",
        type: "waiting_area",
        location: [121.01, 14.01],
      },
    ] as unknown as DirectionSaveResult["stops"],
  };
  return {
    ...base,
    return_direction: {
      ...base,
      direction_id: "33333333-3333-4333-8333-333333333333",
      label: "To One",
      base_polyline: backPolyline,
      version: returnVersion,
      stops: [
        {
          stop_id: "s2",
          name: "Two",
          type: "waiting_area",
          location: [121.01, 14.01],
        },
        { stop_id: "s1", name: "One", type: "terminal", location: [121, 14] },
      ] as unknown as DirectionSaveResult["stops"],
    },
  };
}

describe("a direction save patches the cached detail and overview (T7)", () => {
  beforeEach(() => {
    vi.mocked(saveDirection).mockReset();
    vi.mocked(replaceDirection).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes both directions, their stops, and the derived return", async () => {
    vi.mocked(saveDirection).mockResolvedValue(savedWithReturn(6, 3));
    const { client, wrapper } = setup();
    client.setQueryData(routeKeys.detail(ROUTE_ID), {
      route_id: ROUTE_ID,
      name: "One",
      directions: [],
    } as never);
    const { result } = renderHook(() => useSaveDirectionMutation(ROUTE_ID), {
      wrapper,
    });

    await result.current.mutateAsync({} as never);

    await waitFor(() => {
      const detail = client.getQueryData<RouteDetail>(
        routeKeys.detail(ROUTE_ID),
      );
      expect(detail?.directions).toHaveLength(2);
      expect(detail?.name).toBe("One");
      expect(detail?.directions[0].version).toBe(6);
      expect(detail?.directions[0].stops.map((stop) => stop.stop_id)).toEqual([
        "s1",
        "s2",
      ]);
      // The return direction is the derived one, not the base relabelled.
      expect(detail?.directions[1].label).toBe("To One");
      expect(detail?.directions[1].version).toBe(3);
      expect(detail?.directions[1].base_polyline.coordinates).toEqual([
        [121.01, 14.01],
        [121, 14],
      ]);
      expect(detail?.directions[1].stops.map((stop) => stop.stop_id)).toEqual([
        "s2",
        "s1",
      ]);
    });
  });

  it("patches the overview entry's polylines and lean stops, and only that route", async () => {
    vi.mocked(saveDirection).mockResolvedValue(savedWithReturn(6, 3));
    const { client, wrapper } = setup();
    const empty = {
      base_polyline: null,
      return_polyline: null,
      stops: [],
      color: "#111111",
      is_active: true,
    };
    client.setQueryData(routeKeys.overview, [
      { route_id: ROUTE_ID, name: "One", ...empty },
      { route_id: "other", name: "Other", ...empty },
    ] as never);
    const { result } = renderHook(() => useSaveDirectionMutation(ROUTE_ID), {
      wrapper,
    });

    await result.current.mutateAsync({} as never);

    await waitFor(() => {
      const overview = client.getQueryData<
        {
          route_id: string;
          base_polyline: unknown;
          return_polyline: unknown;
          stops: Record<string, unknown>[];
        }[]
      >(routeKeys.overview);
      expect(overview).toHaveLength(2);
      const patched = overview?.[0];
      expect(patched?.base_polyline).toEqual(
        savedWithReturn(6, 3).base_polyline,
      );
      expect(patched?.return_polyline).toEqual({
        type: "LineString",
        coordinates: [
          [121.01, 14.01],
          [121, 14],
        ],
      });
      // Lean stops: exactly the fields the overview map draws.
      expect(patched?.stops).toHaveLength(2);
      expect(Object.keys(patched?.stops[0] ?? {}).sort()).toEqual([
        "location",
        "name",
        "stop_id",
        "type",
      ]);
      expect(overview?.[1].base_polyline).toBeNull();
      expect(overview?.[1].stops).toEqual([]);
    });
  });

  it("leaves an uncached detail untouched instead of inventing one", async () => {
    vi.mocked(saveDirection).mockResolvedValue(savedWithReturn(6, 3));
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useSaveDirectionMutation(ROUTE_ID), {
      wrapper,
    });

    await result.current.mutateAsync({} as never);

    expect(client.getQueryData(routeKeys.detail(ROUTE_ID))).toBeUndefined();
  });
});
