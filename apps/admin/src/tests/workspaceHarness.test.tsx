// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import {
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  workspaceMocks,
} from "./support/workspaceHarness";

/**
 * WP0b smoke test: proves the jsdom + Testing Library harness can mount the
 * real Route Workspace provider with its outside dependencies stubbed, and
 * that it exposes the derived view state described in `docs/ADMIN.md` Â§5.2.
 */
describe("Route Workspace provider harness (WP0b)", () => {
  beforeEach(() => {
    resetWorkspaceHarness();
  });

  afterEach(() => {
    cleanup();
  });

  it("mounts the provider and reports the empty workspace", () => {
    renderWorkspaceHarness();

    const probe = screen.getByTestId("probe");
    expect(probe.dataset.uiState).toBe("empty");
    expect(probe.dataset.hasRoute).toBe("false");
    expect(probe.dataset.showSave).toBe("false");
    expect(probe.dataset.saving).toBe("false");
  });

  it("opens the overview once a route list is available", () => {
    workspaceMocks().routesQuery.data = [
      { route_id: "route-1", name: "Route 1" },
    ];

    renderWorkspaceHarness();

    expect(screen.getByTestId("probe").dataset.uiState).toBe("overview");
  });

  it("is read-only when the Account holds no ROUTES_EDIT", () => {
    workspaceMocks().authUser.permissions = [];
    workspaceMocks().routesQuery.data = [
      { route_id: "route-1", name: "Route 1" },
    ];

    renderWorkspaceHarness();

    expect(screen.getByTestId("probe").dataset.showSave).toBe("false");
  });
});
