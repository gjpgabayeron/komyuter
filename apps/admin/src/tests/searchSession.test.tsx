// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GeocodeHit } from "@komyuter/shared";
import {
  usePlottingStore,
  type MapViewport,
} from "@/features/routes/workspace/plotting";
import { PoiSearchBar } from "@/features/routes/PoiSearchBar";
import type { SearchResponse } from "@/features/routes/geocodeApi";
import { searchPlaces } from "@/features/routes/geocodeApi";
import { SearchResultsPanel } from "@/features/routes/search/SearchResultsPanel";
import { REVEAL_DURATION_MS } from "@/features/routes/workspace/motion";

vi.mock("@/features/routes/geocodeApi", () => ({
  searchPlaces: vi.fn(),
}));

const searchPlacesMock = vi.mocked(searchPlaces);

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

describe("a search session ends with its answers (T12)", () => {
  const SECOND_HIT: GeocodeHit = {
    ...HIT,
    id: "place-2",
    name: "Public Market",
    location: [122.57, 10.73],
  };
  const PADDING = { left: 0, top: 0, right: 0, bottom: 0 };

  function viewportAt(longitude: number, latitude: number): MapViewport {
    return {
      longitude,
      latitude,
      zoom: 12,
      bounds: {
        west: longitude - 0.15,
        east: longitude + 0.15,
        south: latitude - 0.1,
        north: latitude + 0.1,
      },
      width: 800,
      height: 600,
    };
  }

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    searchPlacesMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ignores a 'Search this area' answer that lands after the session ended", async () => {
    usePlottingStore.getState().setMapViewport(viewportAt(122.5, 10.7));
    searchPlacesMock.mockResolvedValueOnce({
      results: [HIT, SECOND_HIT],
      warning: null,
    });

    const { container } = render(
      <PoiSearchBar scopePadding={PADDING} shortcutEnabled={false} />,
    );
    const input = container.querySelector<HTMLInputElement>(
      "[data-poi-search-input]",
    );
    expect(input).not.toBeNull();

    fireEvent.change(input!, { target: { value: "market" } });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Two hits are ambiguous, so the results plate (and its pins) stays open.
    expect(usePlottingStore.getState().poiCandidates).toHaveLength(2);

    // Pan far enough that "Search this area" is offered, then leave its answer
    // in flight while the session is ended.
    act(() => {
      usePlottingStore.getState().setMapViewport(viewportAt(122.62, 10.7));
    });
    const areaButton = screen.getByRole("button", {
      name: /search this area/i,
    });
    const late = deferred<SearchResponse>();
    searchPlacesMock.mockReturnValueOnce(late.promise);
    fireEvent.click(areaButton);
    fireEvent.keyDown(input!, { key: "Escape" });

    await act(async () => {
      late.resolve({ results: [SECOND_HIT], warning: null });
      await Promise.resolve();
    });

    const state = usePlottingStore.getState();
    expect(state.searchActive).toBe(false);
    expect(state.poiCandidates).toEqual([]);
    expect(state.poiStatus).toBeNull();
  });

  it("does not leave a results plate behind when a late answer lands after closing", () => {
    const store = usePlottingStore.getState();
    store.setPoiSearch("market", null);
    store.setPoiCandidates([HIT]);
    store.setSearchActive(true);

    const { container } = render(<SearchResultsPanel />);

    act(() => {
      usePlottingStore.getState().setSearchActive(false);
    });
    // The 180 ms slide-out snapshot has already been discarded.
    act(() => {
      vi.advanceTimersByTime(REVEAL_DURATION_MS + 10);
    });

    // A stale answer arrives after the session (and its snapshot) is gone.
    act(() => {
      usePlottingStore.getState().setPoiCandidates([SECOND_HIT]);
    });

    expect(container.querySelector("aside")).toBeNull();
  });
});

describe("the closing plate replays only what committed (L-4)", () => {
  it("keeps the answer that was on screen, not a load that replaced it", () => {
    vi.useFakeTimers();
    const store = usePlottingStore.getState();
    store.setPoiSearch("city hall", null);
    store.setPoiCandidates([HIT]);
    store.setSearchActive(true);

    const { container } = render(<SearchResultsPanel />);
    expect(
      screen.queryAllByRole("button", { name: /city hall/i }).length,
    ).toBeGreaterThan(0);

    // The store moves on to a fresh load; the panel must show the skeleton now
    // and, when the session closes, replay that committed state � a snapshot
    // taken during an abandoned render would instead replay the old rows.
    act(() => {
      usePlottingStore.getState().setPoiLoading(true);
      usePlottingStore.getState().setPoiCandidates([]);
    });
    act(() => {
      usePlottingStore.getState().setSearchActive(false);
    });

    expect(container.querySelector("aside")).not.toBeNull();
    expect(
      screen.queryAllByRole("button", { name: /city hall/i }),
    ).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(REVEAL_DURATION_MS + 10);
    });
    vi.useRealTimers();
  });
});
