// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { ApiError } from "@/lib/api";
import { usePlottingStore } from "@/lib/plottingStore";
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
});
