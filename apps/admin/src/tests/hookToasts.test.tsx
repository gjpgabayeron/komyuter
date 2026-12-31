// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn() },
  api: {
    createDetour: vi.fn(),
    updateDetour: vi.fn(),
    createRestriction: vi.fn(),
    updateRestriction: vi.fn(),
  },
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));

vi.mock("@/features/routes/routesApi", () => ({
  createDetour: mocks.api.createDetour,
  updateDetour: mocks.api.updateDetour,
  createRestriction: mocks.api.createRestriction,
  updateRestriction: mocks.api.updateRestriction,
}));

import {
  useCreateDetourMutation,
  useCreateRestrictionMutation,
  useUpdateDetourMutation,
  useUpdateRestrictionMutation,
} from "@/features/routes/useRouteQueries";
import { routeKeys } from "@/lib/queryKeys";

const DIRECTION = "dir-1";
let queryClient: QueryClient;

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  mocks.toast.success.mockClear();
  mocks.toast.error.mockClear();
  mocks.api.createDetour.mockResolvedValue({ detour_id: "detour-1" });
  mocks.api.updateDetour.mockResolvedValue({ detour_id: "detour-1" });
  mocks.api.createRestriction.mockResolvedValue({ restriction_id: "r-1" });
  mocks.api.updateRestriction.mockResolvedValue({ restriction_id: "r-1" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("a hook claims nothing about the result (L-24)", () => {
  it("creates a detour without announcing it", async () => {
    queryClient.setQueryData(routeKeys.detours(DIRECTION), []);
    const { result } = renderHook(() => useCreateDetourMutation(DIRECTION), {
      wrapper,
    });

    await act(async () => {
      await result.current.mutateAsync({} as never);
    });

    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(
      queryClient.getQueryState(routeKeys.detours(DIRECTION))?.isInvalidated,
    ).toBe(true);
  });

  it("updates a detour without announcing it", async () => {
    queryClient.setQueryData(routeKeys.detours(DIRECTION), []);
    const { result } = renderHook(() => useUpdateDetourMutation(DIRECTION), {
      wrapper,
    });

    await act(async () => {
      await result.current.mutateAsync({
        detourId: "detour-1",
        patch: {} as never,
      });
    });

    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(
      queryClient.getQueryState(routeKeys.detours(DIRECTION))?.isInvalidated,
    ).toBe(true);
  });

  it("creates a restriction without announcing it", async () => {
    queryClient.setQueryData(routeKeys.restrictions(DIRECTION), []);
    const { result } = renderHook(
      () => useCreateRestrictionMutation(DIRECTION),
      { wrapper },
    );

    await act(async () => {
      await result.current.mutateAsync({} as never);
    });

    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(
      queryClient.getQueryState(routeKeys.restrictions(DIRECTION))
        ?.isInvalidated,
    ).toBe(true);
  });

  it("updates a restriction without announcing it", async () => {
    queryClient.setQueryData(routeKeys.restrictions(DIRECTION), []);
    const { result } = renderHook(
      () => useUpdateRestrictionMutation(DIRECTION),
      { wrapper },
    );

    await act(async () => {
      await result.current.mutateAsync({
        restrictionId: "r-1",
        patch: {} as never,
      });
    });

    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(
      queryClient.getQueryState(routeKeys.restrictions(DIRECTION))
        ?.isInvalidated,
    ).toBe(true);
  });
});
