// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import { useRestrictionSave } from "@/features/restrictions/useRestrictionSave";
import {
  resetRestrictionEditor,
  resetSessionStore,
  restrictionEditor,
  seedSessionDocument,
  selectRestriction,
  setRestrictionNote,
  type DirectionDocument,
  type WireRestriction,
} from "@/features/routes/workspace/editing";

const mocks = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn() }));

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

function restriction(
  id: string,
  from: number,
  to: number,
  note: string | null = null,
): WireRestriction {
  return {
    restriction_id: id,
    direction_id: DIRECTION_ID,
    detour_id: null,
    from_coord_index: from,
    to_coord_index: to,
    kind: "both",
    note,
    is_active: true,
  };
}

function makeDocument(): DirectionDocument {
  return {
    id: DIRECTION_ID,
    version: 1,
    routeId: "11111111-1111-4111-8111-111111111111",
    label: "Base",
    meta: {
      name: "CPU–Tagbak",
      shortName: "CPU-Tagbak",
      color: "#1B6DB2",
      isActive: true,
      fareConfigId: null,
    },
    polyline: {
      coordinates: [
        [122.5, 10.7],
        [122.51, 10.71],
        [122.52, 10.7],
      ],
    },
    stops: [],
    detours: [],
    connections: [],
    restrictions: [],
  };
}

beforeEach(() => {
  usePlottingStore.getState().reset();
  usePlottingStore.getState().openRoute("11111111-1111-4111-8111-111111111111");
  usePlottingStore.getState().setDirectionId(DIRECTION_ID);
  resetSessionStore();
  resetRestrictionEditor(true);
  seedSessionDocument(makeDocument());
  mocks.create.mockReset();
  mocks.update.mockReset();
});

afterEach(() => {
  resetRestrictionEditor(true);
  resetSessionStore();
});

describe("Restriction save selection", () => {
  it("does not mark a newer draft saved when the old save lands late (R5)", async () => {
    let resolveSave!: (value: WireRestriction) => void;
    mocks.update.mockReturnValue(
      new Promise<WireRestriction>((resolve) => {
        resolveSave = resolve;
      }),
    );
    selectRestriction(restriction("r1", 1, 3));
    setRestrictionNote("edited r1");
    const { result } = renderHook(() => useRestrictionSave());
    let pending!: ReturnType<typeof result.current.saveRestriction>;
    await act(async () => {
      pending = result.current.saveRestriction(7);
      setRestrictionNote("newer edit");
      resolveSave(restriction("r1", 1, 3, "edited r1"));
      await pending;
    });
    await expect(pending).resolves.toEqual({
      ok: true,
      directionVersion: 7,
      restrictionId: "r1",
    });
    const after = restrictionEditor();
    expect(after.selectedId).toBe("r1");
    expect(after.note).toBe("newer edit");
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.update.mock.calls[0][0]).toMatchObject({
      restrictionId: "r1",
      patch: { base_version: 7 },
    });
  });
});
