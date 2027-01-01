import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GeoLineString } from "@komyuter/shared";
import type { DetourEntity } from "@/features/routes/routesApi";
import {
  beginDetourNew,
  detourEditor,
  detourFromWire,
  detourMapClick,
  resetSessionStore,
  setLoopSnapper,
  whenDetourLoopsSettled,
} from "@/features/routes/workspace/editing";
import { identitySnap, seed } from "./support/detourSession";

/**
 * Attribution on detours (ADR-0025, ticket #46). The document model carries no
 * attribution (it is not part of what an administrator edits); the panels read
 * the saved detour row from the detours query — looked up by the draft's edit
 * id — and render the server's `{ userId, name } | null` from it. The pure
 * seam here is `detourFromWire`: it must map the saved row to a document
 * detour that keeps the identity the panel joins on, and a newly added draft
 * stop must carry no attribution at all.
 */

const BASE: GeoLineString = {
  type: "LineString",
  coordinates: [
    [122.5, 10.6],
    [122.51, 10.61],
    [122.52, 10.62],
  ],
};

const CREATOR = { userId: "user-owner", name: "Ada Reyes" };
const LAST_WRITER = { userId: "user-plotter", name: "Ben Cruz" };

/** A saved detour as the server returns it, with Attribution on the detour and
 *  on each detour stop (the wire shape from ADR-0025 §5). */
function savedDetour(): DetourEntity {
  return {
    detour_id: "detour-1",
    direction_id: "dir-1",
    label: "Market diversion",
    entry: { type: "Point", coordinates: [122.5, 10.6] },
    exit: { type: "Point", coordinates: [122.52, 10.62] },
    detour_polyline: BASE,
    additional_distance_meters: 120,
    commuter_instruction: "Turn left at the market",
    driver_instruction: null,
    detour_stops: [
      {
        detour_stop_id: "dstop-1",
        detour_id: "detour-1",
        stop_order: 0,
        name: "Market",
        location: { type: "Point", coordinates: [122.51, 10.61] },
        type: "waiting_area",
        is_guaranteed_service: false,
        landmark_hint: null,
        notes: null,
        created_at: "2026-10-31T00:00:00.000Z",
        updated_at: "2026-10-31T00:00:00.000Z",
        created_by: CREATOR,
        updated_by: LAST_WRITER,
      },
      {
        detour_stop_id: "dstop-2",
        detour_id: "detour-1",
        stop_order: 1,
        name: "Old stop",
        location: { type: "Point", coordinates: [122.515, 10.615] },
        type: "waiting_area",
        is_guaranteed_service: false,
        landmark_hint: null,
        notes: null,
        created_at: "2026-10-31T00:00:00.000Z",
        updated_at: "2026-10-31T00:00:00.000Z",
        // A stop written before the columns existed.
        created_by: null,
        updated_by: null,
      },
    ],
    is_active: true,
    created_at: "2026-10-31T00:00:00.000Z",
    updated_at: "2026-10-31T00:00:00.000Z",
    created_by: CREATOR,
    updated_by: LAST_WRITER,
  };
}

beforeEach(() => {
  setLoopSnapper(identitySnap);
  seed();
});

afterEach(() => {
  setLoopSnapper(null);
  resetSessionStore();
});

describe("detour attribution (ticket #46)", () => {
  it("maps the saved row to a document detour the panel can join on", () => {
    const saved = savedDetour();
    const detour = detourFromWire(saved);
    expect(detour.id).toEqual({ kind: "server", value: "detour-1" });
    expect(detour.stops.map((stop) => stop.id.value)).toEqual([
      "dstop-1",
      "dstop-2",
    ]);
    // The panels look the saved row up by that id and read the attribution
    // from the row itself (ADR-0025).
    const row = [saved].find(
      (candidate) => candidate.detour_id === detour.id.value,
    );
    expect(row?.created_by).toEqual(CREATOR);
    expect(row?.updated_by).toEqual(LAST_WRITER);
  });

  it("keeps each saved detour stop's attribution on its row, null when unrecorded", () => {
    const saved = savedDetour();
    detourFromWire(saved);
    const [first, second] = saved.detour_stops;
    expect(first.created_by).toEqual(CREATOR);
    expect(first.updated_by).toEqual(LAST_WRITER);
    // The stop written before the columns existed reads null, not an invented actor.
    expect(second.created_by).toBeNull();
    expect(second.updated_by).toBeNull();
  });

  it("leaves a newly added draft detour stop unattributed", async () => {
    beginDetourNew();
    detourMapClick([120.99, 14.61]);
    detourMapClick([121.0, 14.62]);
    detourMapClick([120.995, 14.65]);
    await whenDetourLoopsSettled();
    const [added] = detourEditor()?.stops ?? [];
    expect(added).toBeDefined();
    // The document stop has no attribution fields: the server has not
    // observed a write for it yet.
    expect("created_by" in added).toBe(false);
    expect("updated_by" in added).toBe(false);
  });
});
