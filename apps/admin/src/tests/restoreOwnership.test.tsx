// @vitest-environment jsdom
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadDraft, saveDraft } from "@/lib/draft";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import {
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  routeDetailFixture,
  workspaceMocks,
  WorkspaceCapture,
  type CapturedWorkspace,
} from "./support/workspaceHarness";

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";
const DIRECTION_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_ROUTE_ID = "44444444-4444-4444-8444-444444444444";
const THIRD_ROUTE_ID = "55555555-5555-4555-8555-555555555555";
const USER = "user-1";
const PATH = `/routes/${ROUTE_ID}`;

let captured: CapturedWorkspace | null = null;

/** Dirty the open Route without changing its identity. */
function editOpenRoute() {
  const store = usePlottingStore.getState();
  store.setDirectionId(DIRECTION_ID);
  store.setStops(
    [
      { id: "s1", name: "One", type: "waiting_area", location: [121, 14] },
      {
        id: "s2",
        name: "Two",
        type: "waiting_area",
        location: [121.01, 14.01],
      },
    ],
    {
      type: "LineString",
      coordinates: [
        [121, 14],
        [121.005, 14.005],
        [121.01, 14.01],
      ],
    },
  );
  const version = workspaceMocks().routeQuery.data?.directions[0]?.version ?? 3;
  store.captureSavedBaseline(version);
  store.updateStop("s2", { name: "Two edited" });
}

function draft(routeId: string, directionId: string | null) {
  return {
    schemaVersion: 2 as const,
    routeId,
    directionId,
    stops: [
      {
        id: "s1",
        name: "One",
        type: "major_stop" as const,
        location: [121, 14] as [number, number],
      },
    ],
    polyline: {
      type: "LineString" as const,
      coordinates: [
        [121, 14],
        [121.01, 14.01],
      ] as [number, number][],
    },
    connections: [],
    history: { past: [], future: [] },
    routeMeta: null,
    pathStopIds: null,
    base: null,
  };
}

describe("Draft restore ownership (M-7, M-11)", () => {
  beforeEach(() => {
    resetWorkspaceHarness();
    window.localStorage.clear();
    workspaceMocks().routeQuery.data = routeDetailFixture(3);
    captured = null;
  });

  afterEach(() => cleanup());

  it("withdraws the open Route's own offer as soon as it is edited", async () => {
    saveDraft(USER, draft(ROUTE_ID, DIRECTION_ID));
    renderWorkspaceHarness({
      path: PATH,
      children: (
        <WorkspaceCapture
          onValue={(value) => {
            captured = value;
          }}
        />
      ),
    });

    act(() => {
      usePlottingStore.getState().openRoute(ROUTE_ID);
    });
    await waitFor(() => expect(captured?.draftOffers).toHaveLength(1));

    act(() => {
      editOpenRoute();
    });

    expect(captured?.draftOffers).toHaveLength(0);
  });

  it("refuses a same-route restore over unsaved edits", async () => {
    saveDraft(USER, draft(ROUTE_ID, DIRECTION_ID));
    renderWorkspaceHarness({
      path: PATH,
      children: (
        <WorkspaceCapture
          onValue={(value) => {
            captured = value;
          }}
        />
      ),
    });

    act(() => {
      usePlottingStore.getState().openRoute(ROUTE_ID);
    });
    await waitFor(() => expect(captured?.draftOffers).toHaveLength(1));
    const offer = captured!.draftOffers[0];

    act(() => {
      editOpenRoute();
    });
    act(() => {
      captured!.restoreDraft(offer);
    });

    expect(workspaceMocks().toast).toHaveBeenCalledWith(
      "Save or discard the current edits before restoring this draft.",
    );
    expect(usePlottingStore.getState().stops[1]?.name).toBe("Two edited");
    expect(loadDraft(USER, ROUTE_ID, DIRECTION_ID)).not.toBeNull();
    expect(captured?.draftRestored).toBe(false);
  });

  it("does not adopt a pending cross-route restore after another route change", async () => {
    saveDraft(USER, draft(OTHER_ROUTE_ID, null));
    renderWorkspaceHarness({
      path: PATH,
      children: (
        <WorkspaceCapture
          onValue={(value) => {
            captured = value;
          }}
        />
      ),
    });

    await waitFor(() => expect(captured?.draftOffers).toHaveLength(1));
    const offer = captured!.draftOffers[0];

    act(() => {
      captured!.restoreDraft(offer);
    });
    // The requested Route has not answered yet; leave for a third Route.
    act(() => {
      usePlottingStore.getState().openRoute(THIRD_ROUTE_ID);
    });

    workspaceMocks().routeQuery.data = {
      ...routeDetailFixture(3),
      route_id: OTHER_ROUTE_ID,
    };
    act(() => {
      usePlottingStore.setState({ saving: true });
    });
    act(() => {
      usePlottingStore.setState({ saving: false });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(usePlottingStore.getState().routeId).toBe(THIRD_ROUTE_ID);
    expect(captured?.draftRestored).toBe(false);
    expect(loadDraft(USER, OTHER_ROUTE_ID, null)).not.toBeNull();
  });
});
