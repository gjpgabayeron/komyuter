// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import {
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  routeDetailFixture,
  workspaceMocks,
} from "./support/workspaceHarness";

const ROUTE_PATH = "/routes/11111111-1111-4111-8111-111111111111";
const DIRECTION_ID = "22222222-2222-4222-8222-222222222222";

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

describe("an unknown base version is not a dead end (L-21)", () => {
  it("offers Load latest instead of only saying the route must be reloaded", async () => {
    renderWorkspaceHarness({ path: ROUTE_PATH });
    await flush();

    // A draft seeded from the cached overview: the ancestor is captured with
    // no Direction Version, so the provider freezes it as 0.
    act(() => {
      const store = usePlottingStore.getState();
      store.setDirectionId(DIRECTION_ID);
      store.setStops(
        [
          {
            id: "s1",
            name: "One",
            type: "waiting_area",
            location: [121, 14],
          },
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
            [121.01, 14.01],
          ],
        },
      );
      store.captureSavedBaseline();
      store.updateStop("s2", { name: "Two edited" });
    });

    fireEvent.click(screen.getByTestId("save"));
    await flush();

    const calls = workspaceMocks().toast.error.mock.calls;
    const last = calls[calls.length - 1];
    expect(last?.[0]).toBe("Reload the route before saving.");
    expect(last?.[1]).toMatchObject({
      action: expect.objectContaining({ label: "Load latest" }),
    });
    // Nothing was written against a version the client never read.
    expect(workspaceMocks().replaceDirection).not.toHaveBeenCalled();
  });
});
