import { describe, expect, it } from "vitest";
import type { GeoLineString } from "@komyuter/shared";
import { baselineMatchesServer } from "@/lib/baselineContent";

const POLYLINE: GeoLineString = {
  type: "LineString",
  coordinates: [
    [121, 14],
    [121.01, 14.01],
  ],
};

const SERVER_STOPS = [
  { stop_id: "s1", location: { coordinates: [121, 14] as [number, number] } },
  {
    stop_id: "s2",
    location: { coordinates: [121.01, 14.01] as [number, number] },
  },
];

const BASELINE_STOPS = [
  { id: "s1", location: [121, 14] as [number, number] },
  { id: "s2", location: [121.01, 14.01] as [number, number] },
];

describe("baseline content matching (L-21)", () => {
  it("matches when the ancestor is the server's stop sequence and path", () => {
    expect(
      baselineMatchesServer(
        { stops: BASELINE_STOPS, polyline: POLYLINE },
        SERVER_STOPS,
        POLYLINE,
      ),
    ).toBe(true);
  });

  it("does not match a different stop sequence", () => {
    expect(
      baselineMatchesServer(
        { stops: BASELINE_STOPS, polyline: POLYLINE },
        [{ stop_id: "s1", location: { coordinates: [121, 14] } }],
        POLYLINE,
      ),
    ).toBe(false);
  });

  it("does not match a stop that moved", () => {
    expect(
      baselineMatchesServer(
        {
          stops: [BASELINE_STOPS[0]!, { id: "s2", location: [121.5, 14.5] }],
          polyline: POLYLINE,
        },
        SERVER_STOPS,
        POLYLINE,
      ),
    ).toBe(false);
  });

  it("does not match a different path", () => {
    expect(
      baselineMatchesServer(
        { stops: BASELINE_STOPS, polyline: POLYLINE },
        SERVER_STOPS,
        {
          type: "LineString",
          coordinates: [
            [121, 14],
            [121.02, 14.02],
          ],
        },
      ),
    ).toBe(false);
  });

  it("requires both paths to be absent or identical", () => {
    expect(
      baselineMatchesServer(
        { stops: BASELINE_STOPS, polyline: null },
        SERVER_STOPS,
        null,
      ),
    ).toBe(true);
    expect(
      baselineMatchesServer(
        { stops: BASELINE_STOPS, polyline: null },
        SERVER_STOPS,
        POLYLINE,
      ),
    ).toBe(false);
  });
});
