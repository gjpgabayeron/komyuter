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

const ROUTE_PATH = "/routes/11111111-1111-4111-8111-111111111111";

/**
 * WP2 red-first reproductions for the save machine: the freeze (W2), the
 * re-entrancy and transport timeout (W10), truthful failure attribution (W7)
 * and the clean-save confirmation (W11).
 */
describe("Save lifecycle (WP2)", () => {
  beforeEach(() => {
    resetWorkspaceHarness();
    workspaceMocks().routeQuery.data = routeDetailFixture();
  });

  afterEach(() => {
    cleanup();
  });

  it("does not claim a clean workspace was saved (W11)", async () => {
    renderWorkspaceHarness({ path: ROUTE_PATH });

    fireEvent.click(screen.getByTestId("save"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(workspaceMocks().replaceDirection).not.toHaveBeenCalled();
    expect(workspaceMocks().saveDirection).not.toHaveBeenCalled();
    expect(screen.getByTestId("probe").dataset.justSaved).toBe("false");
  });

  it("ignores a second Save while the first is in flight (W10)", async () => {
    const pending = deferred<unknown>();
    workspaceMocks().replaceDirection.mockReturnValue(pending.promise);
    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => seedDirtyDirection());
    expect(screen.getByTestId("probe").dataset.showSave).toBe("true");

    fireEvent.click(screen.getByTestId("save"));
    fireEvent.click(screen.getByTestId("save"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(workspaceMocks().replaceDirection).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(savedDirectionFixture());
      await pending.promise;
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId("probe").dataset.saving).toBe("false");
  });

  it("rejects a map edit made while the save is in flight (W2)", async () => {
    const pending = deferred<unknown>();
    workspaceMocks().replaceDirection.mockReturnValue(pending.promise);
    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => seedDirtyDirection());

    fireEvent.click(screen.getByTestId("save"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(usePlottingStore.getState().saving).toBe(true);

    act(() => {
      usePlottingStore.getState().addStop([121.02, 14.02]);
    });
    expect(usePlottingStore.getState().stops).toHaveLength(2);

    await act(async () => {
      pending.resolve(savedDirectionFixture());
      await pending.promise;
    });
    await act(async () => {
      await Promise.resolve();
    });

    // The response hydrated the saved pair; the mid-save stop never existed.
    expect(usePlottingStore.getState().stops).toHaveLength(2);
    expect(usePlottingStore.getState().saving).toBe(false);
    expect(usePlottingStore.getState().draftDirty).toBe(false);
  });

  it("says the direction was saved only when metadata is what failed (W7)", async () => {
    workspaceMocks().replaceDirection.mockResolvedValue(
      savedDirectionFixture(),
    );
    workspaceMocks().updateRoute.mockRejectedValue(
      new ApiError("VERSION_CONFLICT", "conflict", 409, 4),
    );
    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => {
      seedDirtyDirection();
      usePlottingStore.getState().setRouteMeta({
        name: "Route One edited",
        shortName: "R1",
        color: "#118ab2",
        isActive: true,
        fareConfigId: null,
      });
    });
    expect(screen.getByTestId("probe").dataset.showSave).toBe("true");

    fireEvent.click(screen.getByTestId("save"));
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(workspaceMocks().replaceDirection).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("probe").dataset.saveHalf).toBe("metadata");
    expect(workspaceMocks().toast.error).toHaveBeenCalledWith(
      expect.stringContaining("Your direction was saved"),
    );
  });

  it("does not claim the direction was saved when only metadata was attempted (W7)", async () => {
    workspaceMocks().updateRoute.mockRejectedValue(
      new ApiError("CONFLICT", "conflict", 409),
    );
    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => {
      usePlottingStore.getState().setRouteMeta({
        name: "Route One edited",
        shortName: "R1",
        color: "#118ab2",
        isActive: true,
        fareConfigId: null,
      });
    });
    expect(screen.getByTestId("probe").dataset.showSave).toBe("true");

    fireEvent.click(screen.getByTestId("save"));
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByTestId("probe").dataset.saveHalf).toBe("");
    expect(workspaceMocks().toast.error).toHaveBeenCalledWith(
      expect.stringContaining("Another Administrator edited this route"),
    );
  });

  it("re-bases a metadata conflict and clears the plate on the next save (RA-24)", async () => {
    const mocks = workspaceMocks();
    mocks.updateRoute.mockRejectedValueOnce(
      new ApiError("VERSION_CONFLICT", "conflict", 409, 5),
    );
    mocks.updateRoute.mockResolvedValueOnce({
      route_id: "11111111-1111-4111-8111-111111111111",
      name: "Route One edited",
      short_name: "R1",
      color: "#118ab2",
      is_active: true,
      fare_config_id: null,
      version: 6,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    mocks.replaceDirection.mockResolvedValue(savedDirectionFixture(4));
    seedDirtyDirection();

    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => {
      usePlottingStore.getState().setRouteMeta({
        name: "Route One edited",
        shortName: "R1",
        color: "#118ab2",
        isActive: true,
        fareConfigId: null,
      });
    });

    fireEvent.click(screen.getByTestId("save"));
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId("probe").dataset.saveHalf).toBe("metadata");
    expect(screen.getByTestId("probe").dataset.conflict).toBe("true");

    mocks.toast.error.mockClear();
    fireEvent.click(screen.getByTestId("save"));
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const calls = mocks.updateRoute.mock.calls.filter(
      (call) => call[0]?.base_version !== undefined,
    );
    expect(calls.at(-1)?.[0]).toMatchObject({ base_version: 5 });
    expect(screen.getByTestId("probe").dataset.saveHalf).toBe("");
    expect(screen.getByTestId("probe").dataset.conflict).toBe("false");
  });

  it("re-bases a metadata-only VERSION_CONFLICT on the next save (H2)", async () => {
    const mocks = workspaceMocks();
    mocks.updateRoute.mockRejectedValueOnce(
      new ApiError("VERSION_CONFLICT", "conflict", 409, 5),
    );
    mocks.updateRoute.mockResolvedValueOnce({
      route_id: "11111111-1111-4111-8111-111111111111",
      name: "Route One edited",
      short_name: "R1",
      color: "#118ab2",
      is_active: true,
      fare_config_id: null,
      version: 6,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    renderWorkspaceHarness({ path: ROUTE_PATH });
    act(() => {
      usePlottingStore.getState().setRouteMeta({
        name: "Route One edited",
        shortName: "R1",
        color: "#118ab2",
        isActive: true,
        fareConfigId: null,
      });
    });

    fireEvent.click(screen.getByTestId("save"));
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId("probe").dataset.conflict).toBe("true");

    fireEvent.click(screen.getByTestId("save"));
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.updateRoute.mock.calls.at(-1)?.[0]).toMatchObject({
      base_version: 5,
    });
    expect(screen.getByTestId("probe").dataset.conflict).toBe("false");
  });

  it("keeps the next route locked while an abandoned save is in flight (M-5)", async () => {
    const pending = deferred<unknown>();
    workspaceMocks().replaceDirection.mockReturnValueOnce(pending.promise);
    renderWorkspaceHarness({ path: ROUTE_PATH });

    act(() => {
      seedDirtyDirection();
    });
    fireEvent.click(screen.getByTestId("save"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(usePlottingStore.getState().saving).toBe(true);

    // Leaving mid-save opens another Route. The batch is still running and
    // `saveAll` refuses a second one, so the new Route must stay locked.
    act(() => {
      usePlottingStore
        .getState()
        .openRoute("33333333-3333-4333-8333-333333333333");
    });

    expect(usePlottingStore.getState().routeId).toBe(
      "33333333-3333-4333-8333-333333333333",
    );
    expect(usePlottingStore.getState().saving).toBe(true);
    expect(screen.getByTestId("probe").dataset.saving).toBe("true");

    await act(async () => {
      pending.resolve(savedDirectionFixture());
      await pending.promise;
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(usePlottingStore.getState().saving).toBe(false);
  });
});
