// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { Link } from "react-router-dom";
import { queryClient } from "@/lib/queryClient";
import { usePlottingStore } from "@/lib/plottingStore";
import {
  Probe,
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  routeDetailFixture,
  seedDirtyDirection,
  workspaceMocks,
} from "./support/workspaceHarness";

const ROUTE_A = "11111111-1111-4111-8111-111111111111";
const PATH_A = `/routes/${ROUTE_A}`;

function renderWithLink(): void {
  renderWorkspaceHarness({
    path: PATH_A,
    browser: true,
    children: (
      <>
        <Link to="/routes" data-testid="to-overview">
          All routes
        </Link>
        <Probe />
      </>
    ),
  });
}

beforeEach(() => {
  resetWorkspaceHarness();
  queryClient.clear();
  window.localStorage.clear();
  workspaceMocks().routeQuery.data = routeDetailFixture(3);
  window.history.replaceState(null, "", "/routes");
});

afterEach(() => {
  cleanup();
});

describe("Leave-anyway navigation (RA-09)", () => {
  it("honours one confirmation instead of re-prompting on the way out", async () => {
    renderWithLink();
    act(() => seedDirtyDirection());
    await waitFor(() =>
      expect(screen.getByTestId("probe").dataset.showSave).toBe("true"),
    );

    fireEvent.click(screen.getByTestId("to-overview"));

    const leaveAnyway = await screen.findByRole("button", {
      name: /leave anyway/i,
    });
    fireEvent.click(leaveAnyway);

    await waitFor(() => {
      expect(window.location.pathname).toBe("/routes");
    });
    expect(usePlottingStore.getState().routeId).toBeNull();
    expect(screen.queryByText(/unsaved changes/i)).toBeNull();
  });
});
