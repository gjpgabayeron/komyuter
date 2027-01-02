// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { loadDraft, saveDraft } from "@/lib/draft";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import type { DraftStop } from "@/features/routes/workspace/plotting";
import {
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  routeDetailFixture,
  savedDirectionFixture,
  workspaceMocks,
} from "./support/workspaceHarness";

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";
const DIRECTION_ID = "22222222-2222-4222-8222-222222222222";
const PATH = `/routes/${ROUTE_ID}`;
const USER = "user-1";

const POLYLINE = {
  type: "LineString" as const,
  coordinates: [
    [121, 14],
    [121.005, 14.005],
    [121.01, 14.01],
  ] as [number, number][],
};

const STOPS: DraftStop[] = [
  { id: "s1", name: "One", type: "major_stop", location: [121, 14] },
  { id: "s2", name: "Two", type: "major_stop", location: [121.01, 14.01] },
];

function draftPayload(routeId: string) {
  return {
    schemaVersion: 2,
    routeId,
    directionId: null,
    stops: STOPS,
    polyline: POLYLINE,
    connections: [],
    history: { past: [], future: [] },
    routeMeta: null,
    pathStopIds: null,
    base: null,
  };
}

function seedNewDirectionDraft() {
  act(() => {
    const store = usePlottingStore.getState();
    store.openRoute(ROUTE_ID);
    store.setStops(STOPS, POLYLINE);
    store.captureSavedBaseline(1);
    store.updateStop("s2", { name: "Two edited" });
  });
}

beforeEach(() => {
  resetWorkspaceHarness();
  window.localStorage.clear();
  const mocks = workspaceMocks();
  mocks.routesQuery.data = [{ route_id: ROUTE_ID, name: "Route One" }];
});

afterEach(() => {
  cleanup();
});

describe("Create-direction draft (RA-33) and W1 refusal (RA-34)", () => {
  it("clears the create slot once a create succeeds (RA-33)", async () => {
    const mocks = workspaceMocks();
    mocks.routeQuery.data = {
      ...routeDetailFixture(1),
      directions: [],
    };
    renderWorkspaceHarness({ path: PATH });

    seedNewDirectionDraft();
    saveDraft(USER, draftPayload(ROUTE_ID));
    expect(loadDraft(USER, ROUTE_ID, null)).not.toBeNull();

    mocks.saveDirection.mockResolvedValue(savedDirectionFixture(2));
    fireEvent.click(screen.getByTestId("save"));

    await waitFor(() => expect(mocks.saveDirection).toHaveBeenCalled());
    await waitFor(() => expect(loadDraft(USER, ROUTE_ID, null)).toBeNull());
  });

  it("attaches a cache-seeded draft to the existing Direction (RA-34)", async () => {
    const mocks = workspaceMocks();
    mocks.routeQuery.data = routeDetailFixture(3);
    renderWorkspaceHarness({ path: PATH });

    seedNewDirectionDraft();
    saveDraft(USER, draftPayload(ROUTE_ID));
    expect(usePlottingStore.getState().directionId).toBeNull();

    fireEvent.click(screen.getByTestId("save"));

    await waitFor(() =>
      expect(usePlottingStore.getState().directionId).toBe(DIRECTION_ID),
    );
    expect(mocks.replaceDirection).not.toHaveBeenCalled();
    expect(mocks.toast.message).toHaveBeenCalledWith(
      expect.stringMatching(/already has a direction/i),
    );
    expect(loadDraft(USER, ROUTE_ID, null)).toBeNull();

    mocks.replaceDirection.mockResolvedValue(savedDirectionFixture(4));
    fireEvent.click(screen.getByTestId("save"));

    await waitFor(() => expect(mocks.replaceDirection).toHaveBeenCalled());
    expect(mocks.replaceDirection.mock.calls[0][0]).toMatchObject({
      base_version: 3,
    });
  });

  it("does not adopt the derived return when the base is deactivated (H9)", async () => {
    const mocks = workspaceMocks();
    const detail = routeDetailFixture(3);
    const base = detail.directions[0];
    mocks.routeQuery.data = {
      ...detail,
      directions: [
        { ...base, is_active: false },
        {
          ...base,
          direction_id: "33333333-3333-4333-8333-333333333333",
          is_active: true,
        },
      ],
    };
    renderWorkspaceHarness({ path: PATH });

    seedNewDirectionDraft();
    fireEvent.click(screen.getByTestId("save"));

    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/base direction is deactivated/i),
      ),
    );
    expect(usePlottingStore.getState().directionId).toBeNull();
    expect(mocks.replaceDirection).not.toHaveBeenCalled();
  });
});
