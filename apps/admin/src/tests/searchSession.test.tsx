// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GeocodeHit } from "@komyuter/shared";
import { usePlottingStore } from "@/lib/plottingStore";
import { SearchResultsPanel } from "@/features/routes/search/SearchResultsPanel";

const HIT: GeocodeHit = {
  id: "place-1",
  name: "City Hall",
  description: "Iloilo City",
  location: [122.56, 10.72],
};

beforeEach(() => {
  usePlottingStore.getState().reset();
});

afterEach(() => {
  cleanup();
});

describe("search session settlement (P3)", () => {
  it("ends the browsing session on a confident hit while keeping the place and its card", () => {
    const store = usePlottingStore.getState();
    store.setPoiSearch("city hall", null);
    store.setPoiCandidates([HIT]);
    store.setSearchActive(true);
    store.setPoi(HIT.location, HIT.name);
    store.setPoiSelection(HIT);

    usePlottingStore.getState().settleSearchOnPlace();

    const state = usePlottingStore.getState();
    expect(state.searchActive).toBe(false);
    expect(state.poiCandidates).toEqual([]);
    expect(state.poiStatus).toBeNull();
    // The place survives: the popup is the answer to a confident hit.
    expect(state.poiSelection).toEqual(HIT);
    expect(state.poi).toEqual(HIT.location);
    expect(state.poiLabel).toBe(HIT.name);
  });

  it("does not accept a click while the results plate is closing", () => {
    const store = usePlottingStore.getState();
    store.setPoiSearch("city hall", null);
    store.setPoiCandidates([HIT]);
    store.setSearchActive(true);

    const { container } = render(<SearchResultsPanel />);

    // Closing a session leaves the 180 ms slide-out snapshot on screen.
    act(() => {
      usePlottingStore.getState().setSearchActive(false);
    });

    const row = container.querySelector("li button");
    expect(row).not.toBeNull();
    fireEvent.click(row!);

    expect(usePlottingStore.getState().poiSelection).toBeNull();
    expect(usePlottingStore.getState().poi).toBeNull();
  });
});
