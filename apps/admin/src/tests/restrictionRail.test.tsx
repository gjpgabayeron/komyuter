// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Restriction } from "@komyuter/shared";
import { usePlottingStore } from "@/lib/plottingStore";
import { useRestrictionStore } from "@/features/restrictions/restrictionStore";

const DETOUR_ID = "det-1";

const RESTRICTION = {
  restriction_id: "r1",
  direction_id: "dir-1",
  detour_id: null,
  from_coord_index: 0,
  to_coord_index: 1,
  kind: "no_loading",
  note: null,
  is_active: true,
} as Restriction;

const mocks = vi.hoisted(() => ({
  inherited: [] as unknown[],
}));

vi.mock("@/features/routes/useRouteQueries", () => ({
  useDirectionsQuery: () => ({
    data: [
      {
        direction_id: "dir-1",
        label: "Outbound",
        version: 1,
        base_polyline: {
          type: "LineString",
          coordinates: [
            [121, 14],
            [121.01, 14.01],
            [121.02, 14.02],
          ],
        },
      },
    ],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useRestrictionsQuery: () => ({
    data: [
      {
        restriction_id: "r1",
        direction_id: "dir-1",
        detour_id: null,
        from_coord_index: 0,
        to_coord_index: 1,
        kind: "no_loading",
        note: null,
        is_active: true,
      },
      {
        restriction_id: "r2",
        direction_id: "dir-1",
        detour_id: "det-1",
        from_coord_index: 1,
        to_coord_index: 2,
        kind: "no_unloading",
        note: null,
        is_active: true,
      },
    ],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useDetoursQuery: () => ({
    data: [
      {
        detour_id: DETOUR_ID,
        direction_id: "dir-1",
        label: "Flood bypass",
        entry: [121, 14],
        exit: [121.02, 14.02],
        detour_polyline: {
          type: "LineString",
          coordinates: [
            [121, 14],
            [121.01, 14.03],
            [121.02, 14.02],
          ],
        },
        additional_distance_meters: 100,
        commuter_instruction: "Take the detour",
        driver_instruction: null,
        detour_stops: [],
        is_active: true,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/features/restrictions/inheritance", () => ({
  inheritedMainRestrictions: () => mocks.inherited,
}));

import { RestrictionList } from "@/features/restrictions/RestrictionList";

beforeEach(() => {
  mocks.inherited = [];
  usePlottingStore.setState({
    routeId: "route-1",
    directionId: "dir-1",
    draftDirty: false,
  });
  useRestrictionStore.getState().reset();
  useRestrictionStore.getState().enter(DETOUR_ID);
  useRestrictionStore.getState().startNew();
});

afterEach(() => {
  cleanup();
});

describe("Restriction rail transitions (RA-17, RA-25)", () => {
  it("asks before a row click replaces a dirty range (RA-17)", () => {
    const state = useRestrictionStore.getState();
    state.pick(0);
    state.pick(1);
    expect(useRestrictionStore.getState().dirty).toBe(true);

    render(<RestrictionList />);
    fireEvent.click(screen.getByRole("button", { name: /No unloading/i }));

    const after = useRestrictionStore.getState();
    expect(after.discardPrompt).toBe("select");
    expect(after.selectedId).toBeNull();
  });

  it("explains why an inherited row cannot be edited (RA-25)", () => {
    mocks.inherited = [RESTRICTION];
    render(<RestrictionList />);

    const row = screen.getByRole("button", { name: /No loading/i });
    expect(row.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/kept from the main route/i)).toBeTruthy();
  });
});
