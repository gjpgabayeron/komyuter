// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  persistRestrictionDraft,
  restoreRestrictionDraft,
  restrictionDraftKey,
  takeRestrictionDraft,
} from "@/features/restrictions/restrictionDraft";
import { useRestrictionDraftPersistence } from "@/features/restrictions/useRestrictionDraftPersistence";
import { useRestrictionStore } from "@/features/restrictions/restrictionStore";

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";
const DIRECTION_ID = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  window.sessionStorage.clear();
  useRestrictionStore.getState().reset();
});

afterEach(() => {
  cleanup();
});

describe("restriction draft persistence (R2/R5)", () => {
  it("restores the edited restriction's identity, not a new range", () => {
    window.sessionStorage.setItem(
      restrictionDraftKey(ROUTE_ID, DIRECTION_ID),
      JSON.stringify({
        routeId: ROUTE_ID,
        directionId: DIRECTION_ID,
        selectedId: "restriction-existing",
        fromIndex: 2,
        toIndex: 5,
        mode: "idle",
        kind: "no_loading",
        detourId: null,
        note: "Flooded underpass",
        isActive: false,
      }),
    );

    const saved = takeRestrictionDraft(ROUTE_ID, DIRECTION_ID);
    expect(saved).not.toBeNull();
    if (!saved) return;
    restoreRestrictionDraft(saved);

    const state = useRestrictionStore.getState();
    expect(state.editing).toBe(true);
    expect(state.dirty).toBe(true);
    expect(state.selectedId).toBe("restriction-existing");
    expect(state.fromIndex).toBe(2);
    expect(state.toIndex).toBe(5);
    expect(state.isActive).toBe(false);
    expect(state.note).toBe("Flooded underpass");
    expect(
      window.sessionStorage.getItem(
        restrictionDraftKey(ROUTE_ID, DIRECTION_ID),
      ),
    ).toBeNull();
  });

  it("persists a dirty range with its selected identity", () => {
    const store = useRestrictionStore.getState();
    store.enter();
    store.select({
      restriction_id: "restriction-existing",
      direction_id: DIRECTION_ID,
      from_coord_index: 2,
      to_coord_index: 5,
      kind: "no_loading",
      note: "Flooded underpass",
      is_active: false,
      detour_id: null,
    } as never);
    useRestrictionStore.setState({ dirty: true });

    persistRestrictionDraft(ROUTE_ID, DIRECTION_ID);

    const saved = takeRestrictionDraft(ROUTE_ID, DIRECTION_ID);
    expect(saved?.selectedId).toBe("restriction-existing");
    expect(saved?.fromIndex).toBe(2);
    expect(saved?.toIndex).toBe(5);
    expect(saved?.note).toBe("Flooded underpass");
    expect(saved?.isActive).toBe(false);
  });

  it("mirrors a dirty range while the editor is still mounted", () => {
    renderHook(() => useRestrictionDraftPersistence(ROUTE_ID, DIRECTION_ID));

    act(() => {
      useRestrictionStore.setState({
        editing: true,
        dirty: true,
        selectedId: "restriction-existing",
        fromIndex: 2,
        toIndex: 4,
        mode: "idle",
        kind: "no_loading",
        isActive: true,
        note: "After the market",
      });
    });

    const saved = takeRestrictionDraft(ROUTE_ID, DIRECTION_ID);
    expect(saved?.fromIndex).toBe(2);
    expect(saved?.toIndex).toBe(4);
    expect(saved?.note).toBe("After the market");
  });

  it("restores a saved range on mount and after a remount", () => {
    window.sessionStorage.setItem(
      restrictionDraftKey(ROUTE_ID, DIRECTION_ID),
      JSON.stringify({
        routeId: ROUTE_ID,
        directionId: DIRECTION_ID,
        selectedId: null,
        fromIndex: 1,
        toIndex: 4,
        mode: "idle",
        kind: "no_loading",
        detourId: null,
        note: "Market reroute",
        isActive: true,
      }),
    );

    const first = renderHook(() =>
      useRestrictionDraftPersistence(ROUTE_ID, DIRECTION_ID),
    );
    expect(useRestrictionStore.getState().fromIndex).toBe(1);
    expect(useRestrictionStore.getState().note).toBe("Market reroute");

    first.unmount();
    // The cleanup persisted the dirty range before exiting.
    renderHook(() => useRestrictionDraftPersistence(ROUTE_ID, DIRECTION_ID));
    expect(useRestrictionStore.getState().fromIndex).toBe(1);
    expect(useRestrictionStore.getState().note).toBe("Market reroute");
    expect(useRestrictionStore.getState().dirty).toBe(true);
  });
});
