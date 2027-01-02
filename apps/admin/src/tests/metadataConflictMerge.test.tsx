// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import {
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  routeDetailFixture,
  savedDirectionFixture,
  seedDirtyDirection,
  workspaceMocks,
} from "./support/workspaceHarness";

const ROUTE_PATH = "/routes/11111111-1111-4111-8111-111111111111";

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  resetWorkspaceHarness();
  workspaceMocks().routeQuery.data = routeDetailFixture(3);
});

afterEach(() => {
  cleanup();
});

describe("metadata conflict re-base (H-A)", () => {
  it("re-sends only the field this Administrator changed", async () => {
    renderWorkspaceHarness({ path: ROUTE_PATH });
    await flush();

    // A metadata-only edit: the Direction is clean, so the save batch reaches
    // the metadata half.
    act(() => {
      usePlottingStore.getState().setRouteMeta({ name: "Route One Edited" });
    });
    const probe = screen.getByTestId("probe");
    expect(probe.dataset.showSave).toBe("true");

    // The first write loses to a colleague who edited only the colour.
    workspaceMocks().updateRoute.mockRejectedValueOnce(
      new ApiError("VERSION_CONFLICT", "The route moved.", 409, 4),
    );
    fireEvent.click(screen.getByTestId("save"));
    await flush();
    expect(workspaceMocks().updateRoute).toHaveBeenCalledTimes(1);
    expect(probe.dataset.conflict).toBe("true");
    // Only a conflict after the Direction half had been saved belongs to the
    // resolver; a metadata-only conflict is re-based in place.
    expect(probe.dataset.saveHalf).toBe("");
    expect(probe.dataset.showSave).toBe("true");
    expect(probe.dataset.saving).toBe("false");

    // The conflict handler refetches: the winner's row now carries the new
    // colour, and the local name draft must survive the refetch.
    act(() => {
      workspaceMocks().routeQuery.data = {
        ...routeDetailFixture(4),
        color: "#e63946",
      };
    });
    // The mocked query hook is not reactive; nudge the provider to re-render
    // and read the refetched row.
    act(() => {
      usePlottingStore.setState({ saving: true });
    });
    act(() => {
      usePlottingStore.setState({ saving: false });
    });
    await flush();

    // The draft still holds the local name, against the winner's row.
    expect(probe.dataset.showSave).toBe("true");
    expect(probe.dataset.conflict).toBe("true");

    workspaceMocks().updateRoute.mockResolvedValueOnce({
      ...routeDetailFixture(5),
      name: "Route One Edited",
      color: "#e63946",
    });
    fireEvent.click(screen.getByTestId("save"));
    await flush();

    expect(workspaceMocks().updateRoute).toHaveBeenCalledTimes(2);
    const body = workspaceMocks().updateRoute.mock.calls[1]?.[0];
    expect(body).toMatchObject({
      base_version: 4,
      name: "Route One Edited",
    });
    expect(body).not.toHaveProperty("color");
    expect(body).not.toHaveProperty("short_name");
    expect(body).not.toHaveProperty("is_active");
    expect(body).not.toHaveProperty("fare_config_id");

    expect(probe.dataset.conflict).toBe("false");
    expect(probe.dataset.justSaved).toBe("true");
    expect(usePlottingStore.getState().routeMeta?.color).toBe("#e63946");
  });

  it("keeps the saved direction hydrated when the metadata write conflicts", async () => {
    renderWorkspaceHarness({ path: ROUTE_PATH });
    await flush();
    act(() => {
      seedDirtyDirection();
      usePlottingStore.getState().setRouteMeta({ name: "Route One Edited" });
    });
    const saved = savedDirectionFixture(4);
    workspaceMocks().replaceDirection.mockResolvedValueOnce(saved);
    workspaceMocks().updateRoute.mockRejectedValueOnce(
      new ApiError("VERSION_CONFLICT", "The route moved.", 409, 4),
    );
    fireEvent.click(screen.getByTestId("save"));
    await flush();
    expect(workspaceMocks().replaceDirection).toHaveBeenCalledTimes(1);
    const probe = screen.getByTestId("probe");
    expect(probe.dataset.conflict).toBe("true");
    expect(probe.dataset.saveHalf).toBe("metadata");
    expect(usePlottingStore.getState().stops.map((stop) => stop.name)).toEqual(
      saved.stops.map((stop) => stop.name),
    );
    expect(workspaceMocks().toast.success).toHaveBeenCalledWith(
      "Route plotted and saved.",
    );
  });
});
