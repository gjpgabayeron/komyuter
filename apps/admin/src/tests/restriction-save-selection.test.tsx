// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { Restriction } from "@komyuter/shared";
import { usePlottingStore } from "@/lib/plottingStore";
import { useRestrictionStore } from "@/features/restrictions/restrictionStore";
import { useRestrictionSave } from "@/features/restrictions/useRestrictionSave";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
}));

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

const DIRECTION_ID = "22222222-2222-4222-8222-222222222222";
const attribution = { userId: "user-1", name: "Ana" };

function restriction(
  id: string,
  from: number,
  to: number,
  note: string | null = null,
): Restriction {
  return {
    restriction_id: id,
    direction_id: DIRECTION_ID,
    detour_id: null,
    from_coord_index: from,
    to_coord_index: to,
    kind: "both",
    note,
    is_active: true,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    created_by: attribution,
    updated_by: attribution,
  };
}

describe("restriction save selection ownership (R5)", () => {
  beforeEach(() => {
    usePlottingStore.getState().reset();
    usePlottingStore
      .getState()
      .openRoute("11111111-1111-4111-8111-111111111111");
    usePlottingStore.getState().setDirectionId(DIRECTION_ID);
    useRestrictionStore.getState().reset();
    mocks.create.mockReset();
    mocks.update.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("does not mark a newer selection saved when the old save lands late", async () => {
    let resolveSave!: (value: Restriction) => void;
    mocks.update.mockReturnValue(
      new Promise<Restriction>((resolve) => {
        resolveSave = resolve;
      }),
    );

    useRestrictionStore.getState().select(restriction("r1", 1, 3));
    useRestrictionStore.getState().setNote("edited r1");
    const { result } = renderHook(() => useRestrictionSave());

    let pending!: Promise<{
      ok: boolean;
      directionVersion?: number;
    }>;
    await act(async () => {
      pending = result.current.saveRestriction(7);
      // The admin moves to another range before the response lands.
      useRestrictionStore.getState().select(restriction("r2", 4, 6));
      resolveSave(restriction("r1", 1, 3, "edited r1"));
      await pending;
    });

    expect(await pending).toEqual({
      ok: true,
      directionVersion: 7,
      restrictionId: "r1",
    });
    expect(useRestrictionStore.getState().selectedId).toBe("r2");
    expect(useRestrictionStore.getState().note).toBe("");
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.update.mock.calls[0][0]).toMatchObject({
      restrictionId: "r1",
      patch: { base_version: 7 },
    });
  });
});
