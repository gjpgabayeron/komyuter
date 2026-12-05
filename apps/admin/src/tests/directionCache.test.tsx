// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useReplaceDirectionMutation,
  useSaveDirectionMutation,
} from "@/features/routes/useRouteQueries";
import type { DirectionSaveResult } from "@/features/routes/routesApi";
import { replaceDirection, saveDirection } from "@/features/routes/routesApi";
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
