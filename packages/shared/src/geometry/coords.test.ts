import { describe, expect, it } from "vitest";
import type { CoordinatePair, GeoLineString } from "../types/geometry";
import {
  coordsDistanceMeters,
  distanceToPolylineMeters,
  distanceToSegment,
  polylineDistanceMeters,
  projectPointOnPolyline,
} from "./coords";
import { DETOUR_ON_LINE_TOLERANCE_METERS } from "./tolerances";

const R = 6_371_000;
/** A point due north of `base` at `meters` distance (meridian haversine). */
function offsetNorth(base: CoordinatePair, meters: number): CoordinatePair {
  return [base[0], base[1] + (meters * 180) / (Math.PI * R)];
}

describe("coordsDistanceMeters", () => {
  it("is 0 for identical points", () => {
    expect(coordsDistanceMeters([122.5, 10.6], [122.5, 10.6])).toBe(0);
  });

  it("approximates a 0.001° latitude step (~111 m)", () => {
    const d = coordsDistanceMeters([122.5, 10.6], [122.5, 10.601]);
    expect(d).toBeGreaterThan(100);
    expect(d).toBeLessThan(130);
  });

  it("is symmetric", () => {
    const a: CoordinatePair = [122.5, 10.6];
    const b: CoordinatePair = [122.52, 10.62];
    expect(coordsDistanceMeters(a, b)).toBeCloseTo(coordsDistanceMeters(b, a));
  });
});

describe("polylineDistanceMeters", () => {
  it("sums consecutive haversine segment lengths", () => {
    const line: GeoLineString = {
      type: "LineString",
      coordinates: [
        [122.5, 10.6],
        [122.5, 10.601],
        [122.5, 10.602],
      ],
    };
    const total = polylineDistanceMeters(line);
    expect(total).toBeGreaterThan(200);
    expect(total).toBeLessThan(260);
  });

  it("is 0 for a degenerate line", () => {
    expect(
      polylineDistanceMeters({
        type: "LineString",
        coordinates: [[122.5, 10.6]],
      }),
    ).toBe(0);
  });
});

describe("distanceToSegment", () => {
  const a: CoordinatePair = [122.5, 10.6];
  const b: CoordinatePair = [122.51, 10.6];

  it("projects a point onto the middle of a segment", () => {
    const point = offsetNorth([122.505, 10.6], 20);
    const result = distanceToSegment(point, a, b);
    expect(result.fraction).toBeCloseTo(0.5, 6);
    expect(result.distanceMeters).toBeCloseTo(20, 3);
    expect(result.coordinate[0]).toBeCloseTo(122.505, 9);
    expect(result.coordinate[1]).toBeCloseTo(10.6, 9);
  });

  it("clamps to the start vertex for a point behind the segment", () => {
    const point = offsetNorth([122.49, 10.6], 0);
    const result = distanceToSegment(point, a, b);
    expect(result.fraction).toBe(0);
    expect(result.coordinate).toEqual(a);
    expect(result.distanceMeters).toBeCloseTo(
      coordsDistanceMeters(point, a),
      6,
    );
  });

  it("clamps to the end vertex for a point past the segment", () => {
    const point: CoordinatePair = [122.52, 10.6];
    const result = distanceToSegment(point, a, b);
    expect(result.fraction).toBe(1);
    expect(result.coordinate).toEqual(b);
    expect(result.distanceMeters).toBeCloseTo(
      coordsDistanceMeters(point, b),
      6,
    );
  });

  it("handles a zero-length segment", () => {
    const point = offsetNorth(a, 10);
    const result = distanceToSegment(point, a, a);
    expect(result.fraction).toBe(0);
    expect(result.coordinate).toEqual(a);
    expect(result.distanceMeters).toBeCloseTo(10, 3);
  });
});

describe("distanceToPolylineMeters", () => {
  const line: CoordinatePair[] = [
    [122.5, 10.6],
    [122.51, 10.6],
    [122.51, 10.61],
  ];

  it("is 0 for a point on the line", () => {
    expect(distanceToPolylineMeters([122.505, 10.6], line)).toBe(0);
  });

  it("returns the minimum over the segments", () => {
    const point = offsetNorth([122.505, 10.6], 20);
    expect(distanceToPolylineMeters(point, line)).toBeCloseTo(20, 3);
  });

  it("returns Infinity for a line with fewer than two coordinates", () => {
    expect(distanceToPolylineMeters([122.5, 10.6], [])).toBe(
      Number.POSITIVE_INFINITY,
    );
    expect(distanceToPolylineMeters([122.5, 10.6], [[122.5, 10.6]])).toBe(
      Number.POSITIVE_INFINITY,
    );
  });
});

describe("projectPointOnPolyline (detour snap)", () => {
  const line: CoordinatePair[] = [
    [122.5, 10.6],
    [122.51, 10.61],
    [122.52, 10.62],
  ];

  it("snaps a click near the line to the nearest segment", () => {
    const a = line[0];
    const b = line[1];
    const mid: CoordinatePair = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    const click: CoordinatePair = [
      mid[0] - (dy / len) * 0.00009,
      mid[1] + (dx / len) * 0.00009,
    ];
    const result = projectPointOnPolyline(click, line);
    expect(result).not.toBeNull();
    expect(result!.index).toBe(0);
    expect(result!.distanceMeters).toBeGreaterThan(0);
    expect(result!.distanceMeters).toBeLessThan(
      DETOUR_ON_LINE_TOLERANCE_METERS,
    );
    expect(result!.coordinate[0]).toBeGreaterThan(122.5);
    expect(result!.coordinate[0]).toBeLessThan(122.51);
    expect(result!.coordinate[0]).toBeCloseTo(mid[0], 2);
    expect(result!.fraction).toBeGreaterThan(0.3);
    expect(result!.fraction).toBeLessThan(0.7);
  });

  it("returns null for a click far from the polyline", () => {
    expect(projectPointOnPolyline([122.9, 10.9], line)).toBeNull();
  });

  it("returns distance 0 for an exact vertex hit and reports the vertex index", () => {
    const result = projectPointOnPolyline([122.51, 10.61], line);
    expect(result!.distanceMeters).toBe(0);
    // A vertex-exact snap belongs to the segment STARTING at that vertex so
    // the replaced base arc begins exactly there (no off-by-one over-count).
    expect(result!.index).toBe(1);
  });

  it("reports the terminal vertex with fraction 1", () => {
    const result = projectPointOnPolyline([122.52, 10.62], line);
    expect(result).not.toBeNull();
    expect(result!.index).toBe(2);
    expect(result!.fraction).toBe(1);
    expect(result!.distanceMeters).toBe(0);
  });

  it("reports the leading vertex index of the snapped segment with its fraction", () => {
    // Exact midpoint of segment 1; strictly nearest to it (segment 0 clamps).
    const result = projectPointOnPolyline([122.515, 10.615], line);
    expect(result).not.toBeNull();
    expect(result!.index).toBe(1);
    expect(result!.fraction).toBeCloseTo(0.5, 6);
    expect(result!.distanceMeters).toBe(0);
  });

  it("returns null for an empty polyline", () => {
    expect(projectPointOnPolyline([122.5, 10.6], [])).toBeNull();
  });

  it("snaps within the 30 m default and refuses just past it", () => {
    const base: CoordinatePair = [122.5, 10.6];
    const east: CoordinatePair = [122.51, 10.6];
    const mid: CoordinatePair = [122.505, 10.6];
    const inside = projectPointOnPolyline(
      offsetNorth(mid, DETOUR_ON_LINE_TOLERANCE_METERS - 0.5),
      [base, east],
    );
    expect(inside).not.toBeNull();
    expect(inside!.distanceMeters).toBeCloseTo(
      DETOUR_ON_LINE_TOLERANCE_METERS - 0.5,
      3,
    );
    expect(
      projectPointOnPolyline(
        offsetNorth(mid, DETOUR_ON_LINE_TOLERANCE_METERS + 0.5),
        [base, east],
      ),
    ).toBeNull();
  });

  it("snaps when the click is within the custom max distance", () => {
    const result = projectPointOnPolyline([122.51, 10.615], line, 600);
    expect(result).not.toBeNull();
  });
});
