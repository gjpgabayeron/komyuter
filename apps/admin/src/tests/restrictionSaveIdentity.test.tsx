// @vitest-environment jsdom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import { useRestrictionSave } from "@/features/restrictions/useRestrictionSave";
import {
  enterRestrictions,
  openSession,
  pickRestrictionVertex,
  resetRestrictionEditor,
  resetSessionStore,
  restrictionEditor,
  seedSessionDocument,
  sessionState,
  startNewRestriction,
  type DirectionDocument,
} from "@/features/routes/workspace/editing";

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

function makeDocument(id: string): DirectionDocument {
  return {
    id,
    version: 1,
    routeId: "route-1",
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

const CREATED = {
  restriction_id: "r-created",
  direction_id: "dir-1",
  detour_id: null,
  from_coord_index: 0,
  to_coord_index: 1,
  kind: "no_loading",
  note: null,
  is_active: true,
  direction_version: 4,
};

const wrapper = ({ children }: { children: React.ReactNode }) =>
  createElement(QueryClientProvider, { client: new QueryClient() }, children);

beforeEach(() => {
  usePlottingStore.setState({ directionId: "dir-1", routeId: "route-1" });
  resetSessionStore();
  resetRestrictionEditor(true);
  seedSessionDocument(makeDocument("dir-1"));
  enterRestrictions();
  startNewRestriction();
  pickRestrictionVertex(0);
  pickRestrictionVertex(1);
  mocks.create.mockClear();
  mocks.update.mockClear();
});

afterEach(() => {
  resetRestrictionEditor(true);
  resetSessionStore();
});

describe("Restriction save identity", () => {
  it("does not apply a late create onto a newer draft (RA-18)", async () => {
    const { result } = renderHook(() => useRestrictionSave(), { wrapper });
    const saving = result.current.saveRestriction(3);
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    startNewRestriction();
    mocks.resolveCreate(CREATED);
    await expect(saving).resolves.toEqual({
      ok: true,
      directionVersion: 4,
      restrictionId: "r-created",
    });
    const after = restrictionEditor();
    expect(after.selectedId).toBeNull();
    expect(after.fromIndex).toBeNull();
    expect(after.editing).toBe(true);
  });

  it("does not apply a late create onto a reopened session (epoch ownership)", async () => {
    const { result } = renderHook(() => useRestrictionSave(), { wrapper });
    const saving = result.current.saveRestriction(3);
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    // Reopen the same direction in a fresh session epoch with the same draft.
    resetSessionStore();
    seedSessionDocument(makeDocument("dir-1"));
    enterRestrictions();
    startNewRestriction();
    pickRestrictionVertex(0);
    pickRestrictionVertex(1);
    mocks.resolveCreate(CREATED);
    await expect(saving).resolves.toMatchObject({ ok: true });
    const after = openSession(sessionState());
    expect(after?.base.document.restrictions).toHaveLength(0);
    expect(after?.working.restrictions).toHaveLength(0);
  });

  it("keeps the editors closed until the write it started settles (L-15, L-16)", async () => {
    const { result } = renderHook(() => useRestrictionSave(), { wrapper });
    void result.current.saveRestriction(3);
    await vi.waitFor(() => expect(restrictionEditor().saving).toBe(true));
    act(() => {
      resetRestrictionEditor();
      usePlottingStore.setState({ directionId: "dir-2" });
    });
    expect(restrictionEditor().editing).toBe(false);
    expect(restrictionEditor().saving).toBe(true);
    mocks.resolveCreate(CREATED);
    await vi.waitFor(() => expect(restrictionEditor().saving).toBe(false));
  });
});
