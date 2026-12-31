// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { saveDraft } from "@/lib/draft";
import {
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  routeDetailFixture,
  workspaceMocks,
} from "./support/workspaceHarness";

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";
const DIRECTION_ID = "22222222-2222-4222-8222-222222222222";
const USER = "user-1";
const PATH = `/routes/${ROUTE_ID}`;

describe("Draft offers (R1)", () => {
  beforeEach(() => {
    resetWorkspaceHarness();
    window.localStorage.clear();
    workspaceMocks().routeQuery.data = routeDetailFixture(3);
  });

  afterEach(() => cleanup());

  it("offers the open Route's own saved draft after a clean reopen", async () => {
    saveDraft(USER, {
      schemaVersion: 2,
      routeId: ROUTE_ID,
      directionId: DIRECTION_ID,
      stops: [
        { id: "s1", name: "One", type: "major_stop", location: [121, 14] },
      ],
      polyline: {
        type: "LineString",
        coordinates: [
          [121, 14],
          [121.01, 14.01],
        ],
      },
      connections: [],
      history: { past: [], future: [] },
      routeMeta: null,
      pathStopIds: null,
      base: null,
    });

    renderWorkspaceHarness({ path: PATH });

    await waitFor(() => {
      expect(screen.getByTestId("probe").dataset.draftOffers).toBe("1");
    });
  });
});
