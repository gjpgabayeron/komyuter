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
import { usePlottingStore } from "@/features/routes/workspace/plotting";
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
        <Link to="/accounts" data-testid="to-overview">
          Accounts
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
      expect(window.location.pathname).toBe("/accounts");
    });
    expect(usePlottingStore.getState().routeId).toBeNull();
    expect(screen.queryByText(/unsaved changes/i)).toBeNull();
  });

  it("treats a dismissed prompt as Stay and keeps the editor", async () => {
    renderWithLink();
    act(() => seedDirtyDirection());
    await waitFor(() =>
      expect(screen.getByTestId("probe").dataset.showSave).toBe("true"),
    );

    fireEvent.click(screen.getByTestId("to-overview"));
    await screen.findByRole("button", { name: /leave anyway/i });

    // L-19: Esc is the same answer as Stay. The pending navigation must be
    // abandoned, not left armed behind a closed plate.
    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByText(/unsaved changes/i)).toBeNull();
    });
    expect(window.location.pathname).toBe(PATH_A);
    expect(usePlottingStore.getState().routeId).toBe(ROUTE_A);
    expect(screen.getByTestId("probe").dataset.showSave).toBe("true");

    // A second leave request must still ask: the abandoned one was not replayed.
    fireEvent.click(screen.getByTestId("to-overview"));
    const again = await screen.findByRole("button", { name: /leave anyway/i });
    fireEvent.click(again);
    await waitFor(() => {
      expect(window.location.pathname).toBe("/accounts");
    });
  });
});
