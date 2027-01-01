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
import type {
  CoordinatePair,
  Detour,
  GeoLineString,
  Restriction,
  Stop,
} from "@komyuter/shared";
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
const RETURN_DIRECTION_ID = "33333333-3333-4333-8333-333333333333";
const TIMESTAMP = "2026-01-01T00:00:00.000Z";
const ATTRIBUTION = { userId: "user-1", name: "Ana" };

function makeStop(
  stopId: string,
  directionId: string,
  name: string,
  stopOrder: number,
  type: Stop["type"],
  coordinates: CoordinatePair,
): Stop {
  return {
    stop_id: stopId,
    direction_id: directionId,
    name,
    stop_order: stopOrder,
    type,
    location: { type: "Point", coordinates },
    is_guaranteed_service: true,
    ar_marker_enabled: true,
    landmark_hint: null,
    notes: null,
    is_active: true,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    created_by: ATTRIBUTION,
    updated_by: ATTRIBUTION,
  };
}

function savedWithReturn(
  version: number,
  returnVersion: number,
): DirectionSaveResult {
  const basePolyline: GeoLineString = {
    type: "LineString",
    coordinates: [
      [121, 14],
      [121.01, 14.01],
    ],
  };
  const returnPolyline: GeoLineString = {
    type: "LineString",
    coordinates: [
      [121.01, 14.01],
      [121, 14],
    ],
  };
  const base = {
    direction_id: DIRECTION_ID,
    route_id: ROUTE_ID,
    label: "To Two",
    base_polyline: basePolyline,
    origin_stop_id: "s1",
    destination_stop_id: "s2",
    is_active: true,
    version,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    created_by: ATTRIBUTION,
    updated_by: ATTRIBUTION,
    stops: [
      makeStop("s1", DIRECTION_ID, "One", 1, "terminal", [121, 14]),
      makeStop("s2", DIRECTION_ID, "Two", 2, "waiting_area", [121.01, 14.01]),
    ],
  };
  return {
    ...base,
    return_direction: {
      ...base,
      direction_id: RETURN_DIRECTION_ID,
      label: "To One",
      base_polyline: returnPolyline,
      origin_stop_id: "s2",
      destination_stop_id: "s1",
      version: returnVersion,
      stops: [
        makeStop(
          "s2",
          RETURN_DIRECTION_ID,
          "Two",
          1,
          "waiting_area",
          [121.01, 14.01],
        ),
        makeStop("s1", RETURN_DIRECTION_ID, "One", 2, "terminal", [121, 14]),
      ],
    },
    restriction_warnings: [],
  };
}

function saveResult(version: number): DirectionSaveResult {
  return savedWithReturn(version, version);
}

function makeRouteDetail(directions: RouteDetail["directions"]): RouteDetail {
  return {
    route_id: ROUTE_ID,
    name: "One",
    short_name: "One",
    color: null,
    is_active: true,
    fare_config_id: null,
    version: 1,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    created_by: ATTRIBUTION,
    updated_by: ATTRIBUTION,
    directions,
  };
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
    client.setQueryData(routeKeys.detail(ROUTE_ID), makeRouteDetail([]));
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

  it("patches the overview entry's polylines and full stops, and only that route", async () => {
    const saved = savedWithReturn(6, 3);
    vi.mocked(saveDirection).mockResolvedValue(saved);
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
      expect(patched?.base_polyline).toEqual(saved.base_polyline);
      expect(patched?.return_polyline).toEqual({
        type: "LineString",
        coordinates: [
          [121.01, 14.01],
          [121, 14],
        ],
      });
      // The overview carries the full wire Stop list, not a lean projection.
      expect(patched?.stops).toEqual(saved.stops);
      expect(overview?.[1].base_polyline).toBeNull();
      expect(overview?.[1].stops).toEqual([]);
    });
  });

  it("preserves cached detours and restrictions keyed by direction id", async () => {
    const saved = savedWithReturn(6, 3);
    vi.mocked(saveDirection).mockResolvedValue(saved);
    const detour: Detour = {
      detour_id: "44444444-4444-4444-8444-444444444444",
      direction_id: DIRECTION_ID,
      label: "Detour",
      entry: { type: "Point", coordinates: [121, 14] },
      exit: { type: "Point", coordinates: [121.01, 14.01] },
      detour_polyline: {
        type: "LineString",
        coordinates: [
          [121, 14],
          [121.005, 14.005],
          [121.01, 14.01],
        ],
      },
      additional_distance_meters: null,
      commuter_instruction: "Take the detour",
      driver_instruction: null,
      detour_stops: [],
      is_active: true,
      created_at: TIMESTAMP,
      updated_at: TIMESTAMP,
      created_by: ATTRIBUTION,
      updated_by: ATTRIBUTION,
    };
    const restriction: Restriction = {
      restriction_id: "55555555-5555-4555-8555-555555555555",
      direction_id: DIRECTION_ID,
      detour_id: null,
      from_coord_index: 0,
      to_coord_index: 1,
      kind: "no_loading",
      note: null,
      is_active: true,
      created_at: TIMESTAMP,
      updated_at: TIMESTAMP,
      created_by: ATTRIBUTION,
      updated_by: ATTRIBUTION,
    };
    const { return_direction, restriction_warnings, ...baseDirection } = saved;
    expect(restriction_warnings).toEqual([]);
    const { client, wrapper } = setup();
    client.setQueryData(
      routeKeys.detail(ROUTE_ID),
      makeRouteDetail([
        { ...baseDirection, detours: [detour], restrictions: [restriction] },
        { ...return_direction, detours: [], restrictions: [] },
      ]),
    );
    const { result } = renderHook(() => useSaveDirectionMutation(ROUTE_ID), {
      wrapper,
    });

    await result.current.mutateAsync({} as never);

    await waitFor(() => {
      const detail = client.getQueryData<RouteDetail>(
        routeKeys.detail(ROUTE_ID),
      );
      expect(detail?.directions[0].detours).toEqual([detour]);
      expect(detail?.directions[0].restrictions).toEqual([restriction]);
      expect(detail?.directions[1].detours).toEqual([]);
      expect(detail?.directions[1].restrictions).toEqual([]);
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
