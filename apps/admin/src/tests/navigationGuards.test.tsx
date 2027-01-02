// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  beginDetourNew,
  detourEditor,
  documentFromRouteDetail,
  seedSessionDocument,
} from "@/features/routes/workspace/editing";
import { loadDraft } from "@/lib/draft";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import { getWorkspaceBridge } from "@/lib/workspaceBridge";
import {
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  routeDetailFixture,
  seedDirtyDirection,
  workspaceMocks,
} from "./support/workspaceHarness";

const ROUTE_A = "11111111-1111-4111-8111-111111111111";
const ROUTE_B = "33333333-3333-4333-8333-333333333333";
const DIRECTION_A = "22222222-2222-4222-8222-222222222222";
const PATH_A = `/routes/${ROUTE_A}`;

/**
 * WP8 red-first reproductions for the navigation machine: the New Route
 * bypass (N1), the drop of a pending draft on a route switch (N2), the double
 * leave confirmation (N3), the URL/store divergence (N4), focus restoration
 * (N5) and the detour that survived a route switch (D5).
 */
describe("Navigation guards (WP8)", () => {
  beforeEach(() => {
    resetWorkspaceHarness();
    window.localStorage.clear();
    workspaceMocks().routeQuery.data = routeDetailFixture();
  });

  afterEach(() => {
    cleanup();
  });

  it("asks before opening New route from a dirty edit (N1)", async () => {
    renderWorkspaceHarness({ path: PATH_A });
    act(() => seedDirtyDirection());

    fireEvent.click(screen.getByTestId("new-route"));

    expect(await screen.findByText("Leave unsaved changes?")).toBeTruthy();
    expect(
      screen.queryByText("Create a route to start plotting on the map."),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Leave" }));

    expect(
      await screen.findByText("Create a route to start plotting on the map."),
    ).toBeTruthy();
  });

  it("keeps a pending draft write when the route changes (N2)", async () => {
    renderWorkspaceHarness({ path: PATH_A });
    act(() => seedDirtyDirection());
    expect(usePlottingStore.getState().draftDirty).toBe(true);

    // Switch before the 500 ms draft debounce fires. The old clean branch
    // cancelled the writer and the edit never reached localStorage.
    act(() => usePlottingStore.getState().openRoute(ROUTE_B));

    await waitFor(
      () => expect(loadDraft("user-1", ROUTE_A, DIRECTION_A)).not.toBeNull(),
      { timeout: 2000 },
    );
  });

  it("navigates once for one leave confirmation (N3)", async () => {
    renderWorkspaceHarness({ path: PATH_A });
    act(() => seedDirtyDirection());

    act(() => getWorkspaceBridge()?.goOverview());
    expect(await screen.findByText("Leave unsaved changes?")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Leave" }));

    await waitFor(() =>
      expect(screen.getByTestId("probe").dataset.pathname).toBe("/routes"),
    );
    expect(screen.queryByText("Leave anyway")).toBeNull();
    expect(screen.queryByText("Leave unsaved changes?")).toBeNull();
  });

  it("mirrors the open route in the URL and seeds from it (N4)", async () => {
    renderWorkspaceHarness({ path: PATH_A });

    await waitFor(() =>
      expect(screen.getByTestId("probe").dataset.routeParam).toBe(ROUTE_A),
    );
    expect(usePlottingStore.getState().routeId).toBe(ROUTE_A);

    act(() => usePlottingStore.getState().openRoute(ROUTE_B));
    await waitFor(() =>
      expect(screen.getByTestId("probe").dataset.pathname).toBe(
        `/routes/${ROUTE_B}`,
      ),
    );

    act(() => usePlottingStore.getState().openRoute(null));
    await waitFor(() =>
      expect(screen.getByTestId("probe").dataset.pathname).toBe("/routes"),
    );
  });

  it("returns to the focus origin on Back and clears a deleted focus (N5)", async () => {
    workspaceMocks().routesQuery.data = [
      { route_id: ROUTE_A, name: "Route One" },
    ];
    renderWorkspaceHarness({ path: "/routes" });

    act(() => usePlottingStore.getState().setFocusedRouteId(ROUTE_A));
    act(() => usePlottingStore.getState().openRoute(ROUTE_A));
    act(() => usePlottingStore.getState().openRoute(null));

    await waitFor(() =>
      expect(usePlottingStore.getState().focusedRouteId).toBe(ROUTE_A),
    );

    act(() => usePlottingStore.getState().setFocusedRouteId(ROUTE_B));
    await waitFor(() =>
      expect(usePlottingStore.getState().focusedRouteId).toBeNull(),
    );
  });

  it("closes the detour editor when the route changes (D5)", async () => {
    renderWorkspaceHarness({ path: PATH_A });
    act(() => {
      const document = documentFromRouteDetail(
        routeDetailFixture(),
        DIRECTION_A,
      );
      if (document) seedSessionDocument(document);
      beginDetourNew();
    });
    expect(detourEditor()).not.toBeNull();

    act(() => usePlottingStore.getState().openRoute(ROUTE_B));

    await waitFor(() => expect(detourEditor()).toBeNull());
  });
});
