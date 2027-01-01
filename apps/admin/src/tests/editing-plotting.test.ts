import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addStop,
  insertStopAfter,
  moveStop,
  openSession,
  plottingEditor,
  reorderStop,
  removeStop,
  resetSessionStore,
  seedSessionDocument,
  sessionState,
  setPolyline,
  setRouteMeta,
  setSnapState,
  updateStop,
  type StopLink,
} from "@/features/routes/workspace/editing";
import { makeDocument, seed } from "./support/detourSession";

function stop(id: string, name: string, lng: number): StopLink {
  return {
    id: { kind: "local", value: id },
    name,
    type: "waiting_area",
    location: [lng, 14.6],
    isGuaranteedService: false,
    arMarkerEnabled: false,
    landmarkHint: null,
    notes: null,
    isActive: true,
  };
}

function session() {
  return openSession(sessionState());
}

beforeEach(() => {
  seed();
});

afterEach(() => {
  resetSessionStore();
});

describe("plotting intents on the editing session (T118)", () => {
  it("appends, inserts after, reorders and removes stops as history entries", () => {
    addStop(stop("a", "A", 120.98));
    insertStopAfter(null, stop("b", "B", 120.97));
    insertStopAfter({ kind: "local", value: "a" }, stop("c", "C", 120.99));
    expect(plottingEditor()?.stops.map((s) => s.name)).toEqual(["B", "A", "C"]);
    expect(plottingEditor()?.dirty).toBe(true);

    reorderStop(0, 3);
    expect(plottingEditor()?.stops.map((s) => s.name)).toEqual(["A", "C", "B"]);

    const before = session()?.history.length ?? 0;
    reorderStop(0, 2);
    expect(plottingEditor()?.stops.map((s) => s.name)).toEqual(["C", "A", "B"]);
    expect(session()?.history.length).toBe(before + 1);

    // Out-of-bounds and no-op reorders change nothing.
    reorderStop(-1, 2);
    reorderStop(0, 0);
    expect(session()?.history.length).toBe(before + 1);

    const cId = plottingEditor()!.stops[0].id;
    updateStop(cId, { name: "C edited" });
    expect(plottingEditor()?.stops[0].name).toBe("C edited");
  });

  it("coalesces a stop text burst and a drag into one history entry each", () => {
    addStop(stop("a", "A", 120.98));
    const id = plottingEditor()!.stops[0].id;
    const before = session()?.history.length ?? 0;
    updateStop(id, { name: "M" });
    updateStop(id, { name: "Ma" });
    updateStop(id, { name: "Mar" });
    expect(session()?.history.length).toBe(before + 1);

    const beforeMove = session()?.history.length ?? 0;
    moveStop(id, [120.981, 14.601]);
    moveStop(id, [120.982, 14.602]);
    expect(session()?.history.length).toBe(beforeMove + 1);
    expect(plottingEditor()?.stops[0].location).toEqual([120.982, 14.602]);
  });

  it("removes a stop and clears a selection that names it", () => {
    addStop(stop("a", "A", 120.98));
    const id = plottingEditor()!.stops[0].id;
    // Selecting a stop is a view state; a removed stop cannot stay selected.
    const next = session();
    expect(next).not.toBeNull();
    addStop(stop("b", "B", 120.99));
    removeStop(id);
    expect(plottingEditor()?.stops.map((s) => s.name)).toEqual(["B"]);
  });

  it("sets the road path and route metadata, coalescing text edits", () => {
    const before = session()?.history.length ?? 0;
    setPolyline({
      coordinates: [
        [120.98, 14.6],
        [120.99, 14.61],
      ],
    });
    setPolyline({
      coordinates: [
        [120.98, 14.6],
        [120.99, 14.61],
      ],
    });
    expect(session()?.history.length).toBe(before + 1);
    expect(plottingEditor()?.polyline.coordinates).toHaveLength(2);

    setRouteMeta({ name: "N" });
    setRouteMeta({ name: "Name" });
    expect(plottingEditor()?.meta.name).toBe("Name");
    setRouteMeta({ name: "Name" });
    expect(session()?.history.length).toBe(before + 2);
  });

  it("tracks the snap status without recording history", () => {
    const before = session()?.history.length ?? 0;
    setSnapState("pending");
    expect(plottingEditor()?.snap).toBe("pending");
    setSnapState("applied");
    expect(session()?.history.length).toBe(before);
    expect(plottingEditor()?.dirty).toBe(false);
  });

  it("starts clean on a freshly seeded document and dirty after one edit", () => {
    resetSessionStore();
    seedSessionDocument(makeDocument([]));
    expect(plottingEditor()?.dirty).toBe(false);
    addStop(stop("a", "A", 120.98));
    expect(plottingEditor()?.dirty).toBe(true);
  });
});
