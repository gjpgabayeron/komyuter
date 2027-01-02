// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { ApiError } from "@/lib/api";
import { clearDraft, loadDraft, saveDraft } from "@/lib/draft";
import {
  beginDetourNew,
  documentFromRouteDetail,
  seedSessionDocument,
  setDetourLabel,
} from "@/features/routes/workspace/editing";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import { queryClient } from "@/lib/queryClient";
import { routeKeys } from "@/lib/queryKeys";
import type { RouteDetail, StopEntity } from "@/features/routes/routesApi";
import {
  deferred,
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  routeDetailFixture,
  savedDirectionFixture,
  seedDirtyDirection,
  workspaceMocks,
} from "./support/workspaceHarness";

const ROUTE_PATH = "/routes/11111111-1111-4111-8111-111111111111";
const ROUTE_ID = "11111111-1111-4111-8111-111111111111";
const DIRECTION_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "user-1";

const attribution = { userId: USER_ID, name: "Ana" };

function stopEntity(
  id: string,
  name: string,
  coordinates: [number, number],
  order: number,
): StopEntity {
  return {
    stop_id: id,
    direction_id: DIRECTION_ID,
    name,
    stop_order: order,
    type: "waiting_area",
    location: { type: "Point", coordinates },
    is_guaranteed_service: true,
    ar_marker_enabled: true,
    landmark_hint: null,
    notes: null,
    is_active: true,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    created_by: attribution,
    updated_by: attribution,
  };
}

/** The baseline the seed captured: "One" and "Two" on the fixture polyline. */
function baselineStops(): StopEntity[] {
  return [
    stopEntity("s1", "One", [121, 14], 1),
    stopEntity("s2", "Two", [121.01, 14.01], 2),
  ];
}

function detailWithStops(version: number, stops: StopEntity[]): RouteDetail {
  const detail = routeDetailFixture(version);
  return {
    ...detail,
    directions: [{ ...detail.directions[0], stops }],
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

/**
 * WP7 red-first reproductions for the aggregate Direction Version: a refetch
 * cannot move the base (W5), Load Latest re-bases the editor (W6), a clean
 * auto-merge continues the batch (W8), and stale restriction ranges stay
 * visible and are invalidated (W12).
 */
describe("Direction Version threading (WP7)", () => {
  beforeEach(() => {
    resetWorkspaceHarness();
    workspaceMocks().routeQuery.data = routeDetailFixture();
    queryClient.clear();
    clearDraft(USER_ID, ROUTE_ID, DIRECTION_ID);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps the frozen base when a refetch changes the cached version (W5)", async () => {
    workspaceMocks().replaceDirection.mockResolvedValue(
      savedDirectionFixture(),
    );
    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => seedDirtyDirection());

    // The detail query refreshes mid-edit: a new version lands in the cache.
    act(() => {
      workspaceMocks().routeQuery.data = routeDetailFixture(99);
      usePlottingStore
        .getState()
        .updateStop("s2", { name: "Two edited again" });
    });

    fireEvent.click(screen.getByTestId("save"));
    await flush();

    expect(workspaceMocks().replaceDirection).toHaveBeenCalledTimes(1);
    expect(workspaceMocks().replaceDirection.mock.calls[0][0]).toMatchObject({
      base_version: 3,
    });
  });

  it("re-bases the editor on Load Latest and saves the loaded version (W6)", async () => {
    const fresh = detailWithStops(5, baselineStops());
    workspaceMocks().getRoute.mockResolvedValue(fresh);
    workspaceMocks().replaceDirection.mockResolvedValue(
      savedDirectionFixture(6),
    );
    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => seedDirtyDirection());

    // A draft the dialog promises to discard.
    saveDraft(USER_ID, {
      schemaVersion: 2,
      routeId: ROUTE_ID,
      directionId: DIRECTION_ID,
      stops: usePlottingStore.getState().stops,
      polyline: usePlottingStore.getState().polyline,
      connections: usePlottingStore.getState().connections,
      history: { past: [], future: [] },
      routeMeta: null,
      pathStopIds: null,
      base: null,
    });
    expect(loadDraft(USER_ID, ROUTE_ID, DIRECTION_ID)).not.toBeNull();
    // T8: the pre-create slot must also be superseded by Load Latest.
    saveDraft(USER_ID, {
      schemaVersion: 2,
      routeId: ROUTE_ID,
      directionId: null,
      stops: usePlottingStore.getState().stops,
      polyline: usePlottingStore.getState().polyline,
      connections: usePlottingStore.getState().connections,
      history: { past: [], future: [] },
      routeMeta: null,
      pathStopIds: null,
      base: null,
    });
    expect(loadDraft(USER_ID, ROUTE_ID, null)).not.toBeNull();

    fireEvent.click(screen.getByTestId("load-latest"));
    fireEvent.click(await screen.findByText("Load latest"));
    await flush();

    expect(workspaceMocks().getRoute).toHaveBeenCalledWith(ROUTE_ID);
    expect(usePlottingStore.getState().stops.map((stop) => stop.id)).toEqual([
      "s1",
      "s2",
    ]);
    expect(loadDraft(USER_ID, ROUTE_ID, DIRECTION_ID)).toBeNull();
    expect(loadDraft(USER_ID, ROUTE_ID, null)).toBeNull();
    expect(
      queryClient.getQueryData<RouteDetail>(routeKeys.detail(ROUTE_ID))
        ?.version,
    ).toBe(5);

    // A later refetch must not move the loaded base either.
    act(() => {
      workspaceMocks().routeQuery.data = routeDetailFixture(99);
      usePlottingStore.getState().updateStop("s2", { name: "Two edited" });
    });
    fireEvent.click(screen.getByTestId("save"));
    await flush();

    expect(workspaceMocks().replaceDirection.mock.calls[0][0]).toMatchObject({
      base_version: 5,
    });
  });

  // RA-01: the seed and the version must be one tuple. A refetch that lands
  // after the seed but before the first edit must not pair its new version
  // with the old content (which would CAS over the other admin's work).
  it("keeps the seeded version when a refetch lands before the first edit (RA-01)", async () => {
    workspaceMocks().routeQuery.data = routeDetailFixture(5);
    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => {
      const store = usePlottingStore.getState();
      store.openRoute(ROUTE_ID);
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
      store.captureSavedBaseline(5);
    });
    // The background refetch lands with a much newer version...
    workspaceMocks().routeQuery.data = routeDetailFixture(99);
    // ...and only then does the first edit happen.
    act(() => usePlottingStore.getState().updateStop("s2", { name: "edited" }));
    workspaceMocks().replaceDirection.mockResolvedValue(
      savedDirectionFixture(6),
    );

    fireEvent.click(screen.getByTestId("save"));
    await flush();

    expect(workspaceMocks().replaceDirection.mock.calls[0][0]).toMatchObject({
      base_version: 5,
    });
  });

  it("continues the batch after a clean auto-merge (W8)", async () => {
    workspaceMocks().getRoute.mockResolvedValue(
      detailWithStops(5, baselineStops()),
    );
    workspaceMocks()
      .replaceDirection.mockRejectedValueOnce(
        new ApiError("VERSION_CONFLICT", "conflict", 409, 5),
      )
      .mockResolvedValueOnce(savedDirectionFixture(6));
    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => seedDirtyDirection());

    fireEvent.click(screen.getByTestId("save"));
    await flush();

    expect(workspaceMocks().replaceDirection).toHaveBeenCalledTimes(2);
    expect(workspaceMocks().replaceDirection.mock.calls[1][0]).toMatchObject({
      base_version: 5,
    });
    expect(usePlottingStore.getState().draftDirty).toBe(false);
    // W9: the merge boundary is not undoable — the pre-merge history is gone.
    expect(usePlottingStore.getState().history.past).toHaveLength(0);
  });

  it("keeps restriction warnings until dismissed and refreshes the list (W12)", async () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    workspaceMocks().replaceDirection.mockResolvedValue({
      ...savedDirectionFixture(),
      restriction_warnings: ["Restriction A"],
    });
    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => seedDirtyDirection());

    fireEvent.click(screen.getByTestId("save"));
    await flush();

    expect(screen.getByTestId("probe").dataset.restrictionWarnings).toBe("1");
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: routeKeys.restrictions(DIRECTION_ID),
    });
  });
});

/**
 * W12 needs the response's `restriction_warnings` to reach the provider even
 * when the direction was created (a null base cannot exist for a create, so
 * the replace fixture above covers the versioned path). This guards the
 * deferred shape the harness uses for other tests.
 */
function openDirtyDetour(): void {
  const document = documentFromRouteDetail(routeDetailFixture(), DIRECTION_ID);
  if (document) seedSessionDocument(document);
  beginDetourNew();
  setDetourLabel("Detour renamed");
}

describe("detour save outcome shape", () => {
  beforeEach(() => {
    resetWorkspaceHarness();
    workspaceMocks().routeQuery.data = routeDetailFixture();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("advances the version when a detour is saved before the plot", async () => {
    workspaceMocks().replaceDirection.mockResolvedValue(
      savedDirectionFixture(),
    );
    const pending = deferred<{
      ok: true;
      directionVersion: number;
    }>();
    workspaceMocks().saveDetour.mockReturnValue(pending.promise);

    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => seedDirtyDirection());

    // A dirty detour drags every save through the detour step, which must
    // hand its new version to the direction save.
    act(() => {
      openDirtyDetour();
    });
    fireEvent.click(screen.getByTestId("save"));
    await flush();

    await act(async () => {
      pending.resolve({ ok: true, directionVersion: 4 });
      await pending.promise;
    });
    await flush();

    expect(workspaceMocks().replaceDirection.mock.calls[0][0]).toMatchObject({
      base_version: 4,
    });
  });

  it("keeps a detour's stale-range warning after the route half saves (RA-10)", async () => {
    workspaceMocks().replaceDirection.mockResolvedValue(
      savedDirectionFixture(),
    );
    workspaceMocks().saveDetour.mockResolvedValue({
      ok: true,
      directionVersion: 4,
      restrictionWarnings: [
        "Restriction r1 no longer covers the same stretch. Re-range it.",
      ],
    });

    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => seedDirtyDirection());
    act(() => {
      openDirtyDetour();
    });
    fireEvent.click(screen.getByTestId("save"));
    await flush();

    expect(workspaceMocks().replaceDirection).toHaveBeenCalled();
    expect(
      screen.getByTestId("probe").getAttribute("data-restriction-warnings"),
    ).toBe("1");
  });
});
