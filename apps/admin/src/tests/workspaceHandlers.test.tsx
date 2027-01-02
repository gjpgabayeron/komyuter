// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearDraft, loadDraft, saveDraft } from "@/lib/draft";
import { ApiError } from "@/lib/api";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import {
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  routeDetailFixture,
  savedDirectionFixture,
  seedDirtyDirection,
  deferred,
  workspaceMocks,
  Probe,
  WorkspaceCapture,
  type CapturedWorkspace,
} from "./support/workspaceHarness";

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";
const DIRECTION_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_ROUTE_ID = "44444444-4444-4444-8444-444444444444";
const USER = "user-1";
const PATH = `/routes/${ROUTE_ID}`;

let captured: CapturedWorkspace | null = null;

function draft(
  routeId: string,
  directionId: string | null,
  name = "Restored One",
) {
  return {
    schemaVersion: 2 as const,
    routeId,
    directionId,
    stops: [
      {
        id: "s1",
        name,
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

function captureHarness() {
  renderWorkspaceHarness({
    path: PATH,
    children: (
      <>
        <Probe />
        <WorkspaceCapture
          onValue={(value) => {
            captured = value;
          }}
        />
      </>
    ),
  });
}

describe("Workspace handlers (T9)", () => {
  beforeEach(() => {
    resetWorkspaceHarness();
    window.localStorage.clear();
    workspaceMocks().routeQuery.data = routeDetailFixture(3);
    captured = null;
  });

  afterEach(() => cleanup());

  it("restores a stored draft onto the route it was asked about", async () => {
    saveDraft(USER, draft(ROUTE_ID, DIRECTION_ID));
    captureHarness();

    act(() => {
      usePlottingStore.getState().openRoute(ROUTE_ID);
    });
    await waitFor(() => expect(captured?.draftOffers).toHaveLength(1));

    act(() => {
      captured!.restoreDraft(captured!.draftOffers[0]);
    });

    await waitFor(() =>
      expect(usePlottingStore.getState().stops[0]?.name).toBe("Restored One"),
    );
    expect(loadDraft(USER, ROUTE_ID, DIRECTION_ID)).toBeNull();
    expect(captured?.draftOffers).toHaveLength(0);
  });

  it("leaves the live draft alone when the stored draft has already gone", async () => {
    saveDraft(USER, draft(ROUTE_ID, DIRECTION_ID));
    captureHarness();

    act(() => {
      usePlottingStore.getState().openRoute(ROUTE_ID);
    });
    await waitFor(() => expect(captured?.draftOffers).toHaveLength(1));
    const offer = captured!.draftOffers[0];
    const before = usePlottingStore.getState().stops.map((stop) => stop.name);

    act(() => {
      clearDraft(USER, ROUTE_ID, DIRECTION_ID);
      captured!.restoreDraft(offer);
    });

    await waitFor(() => expect(captured?.draftOffers).toHaveLength(0));
    expect(usePlottingStore.getState().stops.map((stop) => stop.name)).toEqual(
      before,
    );
  });

  it("discards a stored draft without touching the open route", async () => {
    saveDraft(USER, draft(OTHER_ROUTE_ID, null));
    captureHarness();

    act(() => {
      usePlottingStore.getState().openRoute(ROUTE_ID);
    });
    await waitFor(() => expect(captured?.draftOffers).toHaveLength(1));

    act(() => {
      captured!.discardDraft(captured!.draftOffers[0]);
    });

    await waitFor(() => expect(captured?.draftOffers).toHaveLength(0));
    expect(loadDraft(USER, OTHER_ROUTE_ID, null)).toBeNull();
    expect(usePlottingStore.getState().routeId).toBe(ROUTE_ID);
  });

  it("reports a route deleted at save time and keeps the draft until dismissed", async () => {
    workspaceMocks().replaceDirection.mockRejectedValueOnce(
      new ApiError("NOT_FOUND", "Route not found", 404),
    );
    workspaceMocks().routesQuery.data = [
      { route_id: ROUTE_ID, name: "Route One" },
    ];
    captureHarness();

    act(() => {
      seedDirtyDirection();
    });
    const before = usePlottingStore.getState().stops.map((stop) => stop.name);
    fireEvent.click(screen.getByTestId("save"));

    expect(await screen.findByText(/gone from the dataset/i)).not.toBeNull();
    expect(
      screen.getByText(/another administrator deleted this direction/i),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /keep my draft/i }));

    await waitFor(() =>
      expect(screen.queryByText(/gone from the dataset/i)).toBeNull(),
    );
    expect(usePlottingStore.getState().stops.map((stop) => stop.name)).toEqual(
      before,
    );
    expect(screen.getByTestId("probe").dataset.showSave).toBe("true");
  });

  it("applies a conflict-free merge and leaves it unsaved for review", async () => {
    const mocks = workspaceMocks();
    const fresh = routeDetailFixture(5);
    fresh.directions[0].stops = [
      {
        stop_id: "s1",
        direction_id: DIRECTION_ID,
        name: "One renamed",
        stop_order: 1,
        type: "waiting_area",
        location: { type: "Point", coordinates: [121, 14] },
        is_guaranteed_service: true,
        landmark_hint: null,
        notes: null,
        created_by: { userId: "user-2", name: "Bea" },
        updated_by: { userId: "user-2", name: "Bea" },
      },
      {
        stop_id: "s2",
        direction_id: DIRECTION_ID,
        name: "Two",
        stop_order: 2,
        type: "waiting_area",
        location: { type: "Point", coordinates: [121.01, 14.01] },
        is_guaranteed_service: true,
        landmark_hint: null,
        notes: null,
        created_by: { userId: "user-2", name: "Bea" },
        updated_by: { userId: "user-2", name: "Bea" },
      },
    ] as never;
    mocks.getRoute.mockResolvedValue(fresh);
    const retry = deferred<unknown>();
    mocks.replaceDirection
      .mockRejectedValueOnce(
        new ApiError("VERSION_CONFLICT", "Someone else saved", 409, 5),
      )
      .mockReturnValue(retry.promise);

    captureHarness();

    act(() => {
      seedDirtyDirection();
    });
    fireEvent.click(screen.getByTestId("save"));

    await waitFor(() =>
      expect(
        usePlottingStore.getState().stops.map((stop) => stop.name),
      ).toEqual(["One renamed", "Two edited"]),
    );
    expect(mocks.replaceDirection).toHaveBeenCalledTimes(2);
    expect(mocks.toast.success).toHaveBeenCalledWith(
      expect.stringContaining("Merged"),
    );
    // The merged result is a Draft, not a save: the retry is still in flight.
    expect(usePlottingStore.getState().draftDirty).toBe(true);

    await act(async () => {
      retry.resolve(savedDirectionFixture(6));
      await Promise.resolve();
    });
  });
});
