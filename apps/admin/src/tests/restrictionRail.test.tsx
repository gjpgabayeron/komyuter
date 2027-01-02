// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Restriction } from "@komyuter/shared";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import {
  enterRestrictions,
  pickRestrictionVertex,
  resetRestrictionEditor,
  resetSessionStore,
  restrictionEditor,
  seedSessionDocument,
  serverId,
  startNewRestriction,
  type DirectionDocument,
} from "@/features/routes/workspace/editing";
import { RestrictionList } from "@/features/restrictions/RestrictionList";

const DETOUR_ID = "det-1";

const RESTRICTION: Restriction = {
  restriction_id: "r1",
  direction_id: "dir-1",
  detour_id: null,
  from_coord_index: 0,
  to_coord_index: 1,
  kind: "no_loading",
  note: null,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  created_by: null,
  updated_by: null,
};

const DETOUR_RESTRICTION: Restriction = {
  ...RESTRICTION,
  restriction_id: "r2",
  detour_id: DETOUR_ID,
  from_coord_index: 1,
  to_coord_index: 2,
  kind: "no_unloading",
};

const DETOUR = {
  detour_id: DETOUR_ID,
  direction_id: "dir-1",
  label: "Flood bypass",
  entry: [121, 14],
  exit: [121.02, 14.02],
  detour_polyline: {
    type: "LineString" as const,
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
  created_by: null,
  updated_by: null,
};

const DIRECTION = {
  direction_id: "dir-1",
  label: "Outbound",
  version: 1,
  base_polyline: {
    type: "LineString" as const,
    coordinates: [
      [121, 14],
      [121.01, 14.01],
      [121.02, 14.02],
    ],
  },
};

const mocks = vi.hoisted(() => ({ inherited: [] as unknown[] }));

vi.mock("@/features/routes/useRouteQueries", () => ({
  useDirectionsQuery: () => ({
    data: [DIRECTION],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useRestrictionsQuery: () => ({
    data: [RESTRICTION, DETOUR_RESTRICTION],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useDetoursQuery: () => ({
    data: [DETOUR],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/features/restrictions/inheritance", () => ({
  inheritedMainRestrictions: () => mocks.inherited,
}));

function makeDocument(): DirectionDocument {
  return {
    id: "dir-1",
    version: 1,
    routeId: "route-1",
    label: "Outbound",
    meta: {
      name: "Route",
      shortName: "R",
      color: "#1B6DB2",
      isActive: true,
      fareConfigId: null,
    },
    polyline: {
      coordinates: [
        [121, 14],
        [121.01, 14.01],
        [121.02, 14.02],
      ],
    },
    stops: [],
    detours: [],
    connections: [],
    restrictions: [
      {
        id: serverId("r1"),
        scope: { kind: "route" },
        fromIndex: 0,
        toIndex: 1,
        kind: "no_loading",
        note: null,
        isActive: true,
      },
      {
        id: serverId("r2"),
        scope: { kind: "detour", detourId: serverId(DETOUR_ID) },
        fromIndex: 1,
        toIndex: 2,
        kind: "no_unloading",
        note: null,
        isActive: true,
      },
    ],
  };
}

beforeEach(() => {
  mocks.inherited = [];
  usePlottingStore.setState({
    routeId: "route-1",
    directionId: "dir-1",
    draftDirty: false,
  });
  resetRestrictionEditor(true);
  resetSessionStore();
  seedSessionDocument(makeDocument());
  enterRestrictions(DETOUR_ID);
  startNewRestriction();
  pickRestrictionVertex(0);
  pickRestrictionVertex(1);
});

afterEach(() => {
  cleanup();
});

describe("restriction rail", () => {
  it("asks before replacing a dirty range with another row (RA-17)", () => {
    expect(restrictionEditor().dirty).toBe(true);
    render(<RestrictionList />);
    fireEvent.click(screen.getByRole("button", { name: /No unloading/i }));
    const view = restrictionEditor();
    expect(view.discardPrompt).toBe("select");
    expect(view.selectedId).toBeNull();
  });

  it("does not let an inherited restriction be edited (RA-25)", () => {
    mocks.inherited = [RESTRICTION];
    render(<RestrictionList />);
    const row = screen.getByRole("button", { name: /No loading/i });
    expect(row).toHaveProperty("disabled", true);
    expect(screen.getByText(/kept from the main route/i)).toBeTruthy();
  });
});
