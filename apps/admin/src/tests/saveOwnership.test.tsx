// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { ApiError } from "@/lib/api";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import {
  deferred,
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  routeDetailFixture,
  savedDirectionFixture,
  seedDirtyDirection,
  workspaceMocks,
} from "./support/workspaceHarness";

const ROUTE_A_PATH = "/routes/11111111-1111-4111-8111-111111111111";
const ROUTE_B_ID = "33333333-3333-4333-8333-333333333333";

const B_POLYLINE = {
  type: "LineString" as const,
  coordinates: [
    [122, 15],
    [122.01, 15.01],
  ] as Array<[number, number]>,
};

/** Make Route B the open, dirty-by-metadata workspace before A resolves. */
function seedRouteB(): void {
  const store = usePlottingStore.getState();
  store.openRoute(ROUTE_B_ID);
  store.setStops(
    [
      { id: "b1", name: "B one", type: "waiting_area", location: [122, 15] },
      {
        id: "b2",
        name: "B two",
        type: "waiting_area",
        location: [122.01, 15.01],
      },
    ],
    B_POLYLINE,
  );
  store.setRouteMeta({
    name: "Route B edited",
    shortName: "B",
    color: "#118ab2",
    isActive: true,
    fareConfigId: null,
  });
}

/**
 * WP4 red-first reproductions: a save that started on Route A must never
 * hydrate, clear, or write metadata into whatever Route is open when it
 * resolves.
 */
describe("Save ownership across a Route switch (WP4)", () => {
  beforeEach(() => {
    resetWorkspaceHarness();
    workspaceMocks().routeQuery.data = routeDetailFixture();
  });

  afterEach(() => {
    cleanup();
  });

  it("does not hydrate Route B with a save that started on Route A (W4)", async () => {
    const pending = deferred<unknown>();
    workspaceMocks().replaceDirection.mockReturnValue(pending.promise);
    renderWorkspaceHarness({ path: ROUTE_A_PATH });
    act(() => seedDirtyDirection());

    fireEvent.click(screen.getByTestId("save"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(workspaceMocks().replaceDirection).toHaveBeenCalledTimes(1);

    act(() => seedRouteB());
    expect(usePlottingStore.getState().routeId).toBe(ROUTE_B_ID);

    await act(async () => {
      pending.resolve(savedDirectionFixture());
      await pending.promise;
    });
    await act(async () => {
      await Promise.resolve();
    });

    const state = usePlottingStore.getState();
    expect(state.routeId).toBe(ROUTE_B_ID);
    expect(state.directionId).toBeNull();
    expect(state.stops.map((stop) => stop.id)).toEqual(["b1", "b2"]);
    expect(state.polyline?.coordinates).toEqual(B_POLYLINE.coordinates);
    expect(state.routeMeta?.name).toBe("Route B edited");
    // A's metadata step must not run against B's store or A's captured record.
    expect(workspaceMocks().updateRoute).not.toHaveBeenCalled();
    expect(workspaceMocks().toast.success).not.toHaveBeenCalled();
    expect(screen.getByTestId("probe").dataset.justSaved).toBe("false");
    expect(state.saving).toBe(false);
  });

  it("does not open a conflict resolution on Route B for A's failed save (W4)", async () => {
    const pending = deferred<unknown>();
    workspaceMocks().replaceDirection.mockReturnValue(pending.promise);
    renderWorkspaceHarness({ path: ROUTE_A_PATH });
    act(() => seedDirtyDirection());

    fireEvent.click(screen.getByTestId("save"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(workspaceMocks().replaceDirection).toHaveBeenCalledTimes(1);

    act(() => seedRouteB());

    await act(async () => {
      pending.reject(new ApiError("VERSION_CONFLICT", "conflict", 409, 9));
      await pending.promise.catch(() => undefined);
    });
    await act(async () => {
      await Promise.resolve();
    });

    // beginResolution would fetch the detail and could repaint B with A.
    expect(workspaceMocks().getRoute).not.toHaveBeenCalled();
    // The old continuation raised A's "no base to merge from" notice over B.
    expect(workspaceMocks().toast.error).not.toHaveBeenCalled();
    const state = usePlottingStore.getState();
    expect(state.routeId).toBe(ROUTE_B_ID);
    expect(state.stops.map((stop) => stop.id)).toEqual(["b1", "b2"]);
    expect(screen.getByTestId("probe").dataset.saveHalf).toBe("");
  });
});
