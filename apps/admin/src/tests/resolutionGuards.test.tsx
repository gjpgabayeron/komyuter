// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { ApiError } from "@/lib/api";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import { queryClient } from "@/lib/queryClient";
import {
  deferred,
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  routeDetailFixture,
  seedDirtyDirection,
  workspaceMocks,
} from "./support/workspaceHarness";

const ROUTE_A = "11111111-1111-4111-8111-111111111111";
const ROUTE_B = "33333333-3333-4333-8333-333333333333";
const PATH_A = `/routes/${ROUTE_A}`;

const B_STOPS = [
  {
    id: "b1",
    name: "B One",
    type: "major_stop" as const,
    location: [121.2, 14.2] as [number, number],
  },
  {
    id: "b2",
    name: "B Two",
    type: "major_stop" as const,
    location: [121.21, 14.21] as [number, number],
  },
];
const B_POLYLINE = {
  type: "LineString" as const,
  coordinates: [
    [121.2, 14.2],
    [121.21, 14.21],
  ] as [number, number][],
};

function switchToRouteB() {
  act(() => {
    usePlottingStore.getState().openRoute(ROUTE_B);
    usePlottingStore.getState().setStops(B_STOPS, B_POLYLINE);
  });
}

beforeEach(() => {
  resetWorkspaceHarness();
  queryClient.clear();
  window.localStorage.clear();
  workspaceMocks().routeQuery.data = routeDetailFixture(3);
  workspaceMocks().routesQuery.data = [
    { route_id: ROUTE_A, name: "Route One" },
    { route_id: ROUTE_B, name: "Route B" },
  ];
});

afterEach(() => {
  cleanup();
});

describe("Ownership across an await (RA-03/RA-04/RA-05)", () => {
  it("drops a conflict resolution whose Route was left during the merge fetch (RA-03)", async () => {
    const mergeFetch = deferred<unknown>();
    const mocks = workspaceMocks();
    mocks.getRoute.mockReturnValue(mergeFetch.promise);
    mocks.replaceDirection.mockRejectedValue(
      new ApiError("VERSION_CONFLICT", "Someone else saved", 409, 5),
    );

    renderWorkspaceHarness({ path: PATH_A });
    act(() => seedDirtyDirection());
    expect(usePlottingStore.getState().directionId).toBe(
      "22222222-2222-4222-8222-222222222222",
    );
    fireEvent.click(screen.getByTestId("save"));

    await waitFor(() => expect(mocks.getRoute).toHaveBeenCalled());
    switchToRouteB();

    await act(async () => {
      mergeFetch.resolve(routeDetailFixture(5));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(mocks.replaceDirection).toHaveBeenCalledTimes(1),
    );
    const state = usePlottingStore.getState();
    expect(state.routeId).toBe(ROUTE_B);
    expect(state.directionId).toBeNull();
    expect(state.stops.map((stop) => stop.name)).toEqual(["B One", "B Two"]);
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it("does not overwrite a new Route when Load Latest resolves late (RA-04)", async () => {
    const latest = deferred<unknown>();
    const mocks = workspaceMocks();
    mocks.getRoute.mockReturnValue(latest.promise);

    renderWorkspaceHarness({ path: PATH_A });
    act(() => seedDirtyDirection());
    fireEvent.click(screen.getByTestId("load-latest"));

    const confirm = await screen.findByRole("button", {
      name: /^load latest$/i,
    });
    fireEvent.click(confirm);

    await waitFor(() => expect(mocks.getRoute).toHaveBeenCalled());
    switchToRouteB();

    await act(async () => {
      latest.resolve(routeDetailFixture(9));
      await Promise.resolve();
    });

    const state = usePlottingStore.getState();
    expect(state.routeId).toBe(ROUTE_B);
    expect(state.stops.map((stop) => stop.name)).toEqual(["B One", "B Two"]);
  });

  it("surfaces a failed Load Latest instead of rejecting (RA-04)", async () => {
    const mocks = workspaceMocks();
    mocks.getRoute.mockRejectedValue(new Error("boom"));

    renderWorkspaceHarness({ path: PATH_A });
    act(() => seedDirtyDirection());
    fireEvent.click(screen.getByTestId("load-latest"));

    const confirm = await screen.findByRole("button", {
      name: /^load latest$/i,
    });
    fireEvent.click(confirm);

    await waitFor(
      () =>
        expect(mocks.toast.error).toHaveBeenCalledWith(
          expect.stringMatching(/could not load the latest/i),
        ),
      { timeout: 4000 },
    );
    expect(usePlottingStore.getState().routeId).toBe(ROUTE_A);
  });

  it("cannot write Route B when the Route changed during a pending snap (RA-05)", async () => {
    const snap = deferred<unknown>();
    const mocks = workspaceMocks();
    mocks.snapPreview.mockReturnValue(snap.promise);

    renderWorkspaceHarness({ path: PATH_A });
    act(() => seedDirtyDirection());

    act(() => {
      usePlottingStore
        .getState()
        .updateStop("s2", { location: [121.02, 14.02] });
    });

    fireEvent.click(screen.getByTestId("save"));
    await waitFor(() => expect(mocks.snapPreview).toHaveBeenCalled());

    switchToRouteB();

    await act(async () => {
      snap.resolve({
        snapped: true,
        polyline: {
          type: "LineString",
          coordinates: [
            [121, 14],
            [121.005, 14.005],
            [121.01, 14.01],
          ],
        },
        distanceMeters: 500,
        warning: null,
      });
      await Promise.resolve();
    });

    expect(mocks.replaceDirection).not.toHaveBeenCalled();
    const state = usePlottingStore.getState();
    expect(state.routeId).toBe(ROUTE_B);
    expect(state.stops.map((stop) => stop.name)).toEqual(["B One", "B Two"]);
  });
});
