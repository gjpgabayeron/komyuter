// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  persistRestrictionDraft,
  restoreRestrictionDraft,
  restrictionDraftKey,
  takeRestrictionDraft,
} from "@/features/restrictions/restrictionDraft";
import { useRestrictionDraftPersistence } from "@/features/restrictions/useRestrictionDraftPersistence";
import {
  enterRestrictions,
  pickRestrictionVertex,
  resetRestrictionEditor,
  resetSessionStore,
  restrictionEditor,
  seedSessionDocument,
  selectRestriction,
  serverId,
  setRestrictionActive,
  setRestrictionKind,
  setRestrictionNote,
  startNewRestriction,
  type DirectionDocument,
  type WireRestriction,
} from "@/features/routes/workspace/editing";
import { routeKeys } from "@/lib/queryKeys";

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";
const DIRECTION_ID = "22222222-2222-4222-8222-222222222222";

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

function makeDocument(restrictions: DirectionDocument["restrictions"]) {
  return {
    id: DIRECTION_ID,
    version: 1,
    routeId: ROUTE_ID,
    label: "Outbound",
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
      ] as [number, number][],
    },
    stops: [],
    detours: [],
    connections: [],
    restrictions,
  } satisfies DirectionDocument;
}

const EXISTING = {
  id: serverId("restriction-existing"),
  scope: { kind: "route" as const },
  fromIndex: 0,
  toIndex: 1,
  kind: "both" as const,
  note: null,
  isActive: true,
};

function wire(overrides: Partial<WireRestriction> = {}): WireRestriction {
  return {
    restriction_id: "restriction-existing",
    direction_id: DIRECTION_ID,
    detour_id: null,
    from_coord_index: 2,
    to_coord_index: 5,
    kind: "no_loading",
    note: "Flooded underpass",
    is_active: true,
    ...overrides,
  };
}

function saveDraft(draft: Record<string, unknown>) {
  sessionStorage.setItem(
    restrictionDraftKey(ROUTE_ID, DIRECTION_ID),
    JSON.stringify({
      routeId: ROUTE_ID,
      directionId: DIRECTION_ID,
      selectedId: null,
      fromIndex: null,
      toIndex: null,
      mode: "idle",
      kind: "both",
      detourId: null,
      note: "",
      isActive: true,
      ...draft,
    }),
  );
}

beforeEach(() => {
  sessionStorage.clear();
  resetRestrictionEditor(true);
  resetSessionStore();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
});

describe("restriction draft persistence (R2/R5)", () => {
  it("restores the edited restriction's identity, not a new range", () => {
    seedSessionDocument(makeDocument([EXISTING]));
    saveDraft({
      selectedId: "restriction-existing",
      fromIndex: 2,
      toIndex: 5,
      kind: "no_loading",
      note: "Flooded underpass",
      isActive: false,
    });
    const saved = takeRestrictionDraft(ROUTE_ID, DIRECTION_ID);
    expect(saved).not.toBeNull();
    expect(restoreRestrictionDraft(saved!)).toBe(true);
    const view = restrictionEditor();
    expect(view.editing).toBe(true);
    expect(view.dirty).toBe(true);
    expect(view.selectedId).toBe("restriction-existing");
    expect(view.fromIndex).toBe(2);
    expect(view.toIndex).toBe(5);
    expect(view.isActive).toBe(false);
    expect(view.note).toBe("Flooded underpass");
    expect(
      sessionStorage.getItem(restrictionDraftKey(ROUTE_ID, DIRECTION_ID)),
    ).toBeNull();
  });

  it("persists a dirty range with its selected identity", () => {
    seedSessionDocument(makeDocument([EXISTING]));
    enterRestrictions();
    selectRestriction(wire());
    setRestrictionActive(false);
    expect(restrictionEditor().dirty).toBe(true);
    persistRestrictionDraft(ROUTE_ID, DIRECTION_ID);
    const saved = takeRestrictionDraft(ROUTE_ID, DIRECTION_ID);
    expect(saved?.selectedId).toBe("restriction-existing");
    expect(saved?.fromIndex).toBe(2);
    expect(saved?.toIndex).toBe(5);
    expect(saved?.note).toBe("Flooded underpass");
    expect(saved?.isActive).toBe(false);
  });

  it("mirrors a dirty range while the editor is still mounted", () => {
    seedSessionDocument(makeDocument([]));
    renderHook(() => useRestrictionDraftPersistence(ROUTE_ID, DIRECTION_ID), {
      wrapper,
    });
    act(() => {
      enterRestrictions();
      startNewRestriction();
      pickRestrictionVertex(2);
      pickRestrictionVertex(4);
      setRestrictionKind("no_loading");
      setRestrictionNote("After the market");
    });
    const saved = takeRestrictionDraft(ROUTE_ID, DIRECTION_ID);
    expect(saved?.fromIndex).toBe(2);
    expect(saved?.toIndex).toBe(4);
    expect(saved?.note).toBe("After the market");
  });

  it("restores a saved range on mount and after a remount", () => {
    seedSessionDocument(makeDocument([]));
    saveDraft({
      fromIndex: 1,
      toIndex: 4,
      kind: "no_loading",
      note: "Market reroute",
    });
    const first = renderHook(
      () => useRestrictionDraftPersistence(ROUTE_ID, DIRECTION_ID),
      { wrapper },
    );
    expect(restrictionEditor().fromIndex).toBe(1);
    expect(restrictionEditor().note).toBe("Market reroute");
    first.unmount();

    renderHook(() => useRestrictionDraftPersistence(ROUTE_ID, DIRECTION_ID), {
      wrapper,
    });
    const view = restrictionEditor();
    expect(view.fromIndex).toBe(1);
    expect(view.toIndex).toBe(4);
    expect(view.note).toBe("Market reroute");
    expect(view.dirty).toBe(true);
  });

  it("discards a saved range whose restriction is gone (L-13)", () => {
    seedSessionDocument(makeDocument([EXISTING]));
    saveDraft({
      selectedId: "restriction-deleted",
      fromIndex: 1,
      toIndex: 4,
      kind: "no_loading",
      note: "Gone with the row",
    });
    queryClient.setQueryData(routeKeys.restrictions(DIRECTION_ID), [
      { restriction_id: "restriction-other" },
    ]);
    renderHook(() => useRestrictionDraftPersistence(ROUTE_ID, DIRECTION_ID), {
      wrapper,
    });
    const view = restrictionEditor();
    expect(view.editing).toBe(false);
    expect(view.dirty).toBe(false);
    expect(
      sessionStorage.getItem(restrictionDraftKey(ROUTE_ID, DIRECTION_ID)),
    ).toBeNull();
  });

  it("keeps the range but drops a detour the cached list no longer has (L-13)", () => {
    seedSessionDocument(makeDocument([]));
    saveDraft({
      fromIndex: 2,
      toIndex: 5,
      kind: "no_loading",
      detourId: "detour-deleted",
      note: "Reroute removed",
    });
    queryClient.setQueryData(routeKeys.restrictions(DIRECTION_ID), []);
    queryClient.setQueryData(routeKeys.detours(DIRECTION_ID), [
      { detour_id: "detour-kept" },
    ]);
    renderHook(() => useRestrictionDraftPersistence(ROUTE_ID, DIRECTION_ID), {
      wrapper,
    });
    const view = restrictionEditor();
    expect(view.editing).toBe(true);
    expect(view.fromIndex).toBe(2);
    expect(view.toIndex).toBe(5);
    expect(view.note).toBe("Reroute removed");
    expect(view.detourId).toBeNull();
  });
});
