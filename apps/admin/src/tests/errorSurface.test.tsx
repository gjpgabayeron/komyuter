// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  updateRoute: vi.fn(),
  deleteRoute: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { error: mocks.toastError, success: vi.fn() },
}));

vi.mock("@/features/routes/routesApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/features/routes/routesApi")>();
  return {
    ...actual,
    updateRoute: mocks.updateRoute,
    deleteRoute: mocks.deleteRoute,
  };
});

import {
  useDeleteRouteMutation,
  useUpdateRouteMutation,
} from "@/features/routes/useRouteQueries";

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/**
 * X2 — one owner per error surface. A mutation that the workspace or an
 * editor already reports must not toast as well; a mutation invoked directly
 * (no editor on screen) keeps its toast.
 */
describe("one error surface per failure (X2)", () => {
  beforeEach(() => {
    mocks.toastError.mockReset();
    mocks.updateRoute.mockReset();
    mocks.deleteRoute.mockReset();
  });

  afterEach(cleanup);

  it("does not toast from the metadata mutation the save path owns", async () => {
    mocks.updateRoute.mockRejectedValue(new Error("Route name is required"));
    const { result } = renderHook(() => useUpdateRouteMutation("route-1"), {
      wrapper,
    });

    await act(async () => {
      await result.current
        .mutateAsync({
          name: "",
          short_name: "R1",
          color: "#118ab2",
          base_version: 1,
        })
        .catch(() => undefined);
    });

    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("keeps the toast for a direct destructive mutation", async () => {
    mocks.deleteRoute.mockRejectedValue(new Error("Route changed elsewhere"));
    const { result } = renderHook(() => useDeleteRouteMutation(), { wrapper });

    await act(async () => {
      await result.current
        .mutateAsync({ routeId: "route-1", baseVersion: 2 })
        .catch(() => undefined);
    });

    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledWith("Route changed elsewhere");
  });
});
