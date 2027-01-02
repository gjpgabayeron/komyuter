// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadDraft } from "@/lib/draft";
import { queryClient } from "@/lib/queryClient";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import {
  Probe,
  renderWorkspaceHarness,
  resetWorkspaceHarness,
  routeDetailFixture,
  seedDirtyDirection,
  workspaceMocks,
} from "./support/workspaceHarness";

const ROUTE_A = "11111111-1111-4111-8111-111111111111";
const DIRECTION_A = "22222222-2222-4222-8222-222222222222";
const USER = "user-1";
const PATH_A = `/routes/${ROUTE_A}`;

function dispatchBeforeUnload(): Event {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event;
}

function renderDirty() {
  renderWorkspaceHarness({ path: PATH_A, browser: true, children: <Probe /> });
  act(() => {
    seedDirtyDirection();
  });
}

describe("Unload and Back with a dirty draft (T10)", () => {
  beforeEach(() => {
    resetWorkspaceHarness();
    queryClient.clear();
    window.localStorage.clear();
    workspaceMocks().routeQuery.data = routeDetailFixture(3);
    window.history.replaceState(null, "", PATH_A);
  });

  afterEach(() => cleanup());

  it("asks the browser to confirm a reload while the draft is dirty", async () => {
    renderDirty();
    await waitFor(() =>
      expect(usePlottingStore.getState().draftDirty).toBe(true),
    );

    expect(dispatchBeforeUnload().defaultPrevented).toBe(true);
  });

  it("lets a clean workspace unload without a prompt", async () => {
    renderWorkspaceHarness({
      path: PATH_A,
      browser: true,
      children: <Probe />,
    });
    await waitFor(() =>
      expect(usePlottingStore.getState().routeId).toBe(ROUTE_A),
    );

    expect(dispatchBeforeUnload().defaultPrevented).toBe(false);
  });

  it("confirms a Back with a dirty draft and keeps the draft recoverable", async () => {
    renderDirty();
    await waitFor(() =>
      expect(usePlottingStore.getState().draftDirty).toBe(true),
    );

    act(() => {
      window.history.replaceState(null, "", "/routes");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    const leaveAnyway = await screen.findByRole("button", {
      name: /leave anyway/i,
    });
    expect(window.location.pathname).toBe(PATH_A);
    fireEvent.click(leaveAnyway);

    await waitFor(() => expect(window.location.pathname).toBe("/routes"));
    expect(usePlottingStore.getState().routeId).toBeNull();
    await waitFor(() =>
      expect(loadDraft(USER, ROUTE_A, DIRECTION_A)).not.toBeNull(),
    );
  });
});
