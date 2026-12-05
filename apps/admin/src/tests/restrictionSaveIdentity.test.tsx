// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createElement } from "react";

const mocks = vi.hoisted(() => {
  let resolveCreate: ((value: unknown) => void) | null = null;
  return {
    create: vi.fn(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    ),
    update: vi.fn(),
    resolveCreate: (value: unknown) => resolveCreate?.(value),
  };
});

vi.mock("@/features/routes/useRouteQueries", () => ({
  useCreateRestrictionMutation: () => ({
    mutateAsync: mocks.create,
    isPending: false,
  }),
  useUpdateRestrictionMutation: () => ({
    mutateAsync: mocks.update,
    isPending: false,
  }),
}));

import { usePlottingStore } from "@/lib/plottingStore";
import { useRestrictionStore } from "@/features/restrictions/restrictionStore";
import { useRestrictionSave } from "@/features/restrictions/useRestrictionSave";

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QueryClientProvider, { client: new QueryClient() }, children);

beforeEach(() => {
  usePlottingStore.setState({ directionId: "dir-1", routeId: "route-1" });
  useRestrictionStore.getState().reset();
  useRestrictionStore.getState().enter();
  useRestrictionStore.getState().startNew();
  const state = useRestrictionStore.getState();
  state.pick(0);
  state.pick(1);
  mocks.create.mockClear();
  mocks.update.mockClear();
});

afterEach(() => {
  useRestrictionStore.getState().reset();
});

describe("Restriction save identity (RA-18)", () => {
  it("does not apply a late create onto a newer draft", async () => {
    const { result } = renderHook(() => useRestrictionSave(), { wrapper });

    const saving = result.current.saveRestriction(3);
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));

    // The operator starts another range while the create is in flight.
    useRestrictionStore.getState().startNew();

    mocks.resolveCreate({
      restriction_id: "r-created",
      direction_id: "dir-1",
      from_coord_index: 0,
      to_coord_index: 1,
      kind: "no_loading",
      note: null,
      is_active: true,
      direction_version: 4,
    });
    await expect(saving).resolves.toEqual({
      ok: true,
      directionVersion: 4,
      restrictionId: "r-created",
    });

    const after = useRestrictionStore.getState();
    expect(after.selectedId).toBeNull();
    expect(after.fromIndex).toBeNull();
    expect(after.editing).toBe(true);
  });
});
