import { describe, expect, it } from "vitest";
import type { CoordinatePair, GeoLineString } from "../types/geometry";
import { coordsDistanceMeters } from "./coords";
import {
  checkDetourLoopEndpoints,
  pathCoversStops,
  pathEndpointsOnStops,
} from "./path";
import {
  DETOUR_ON_LINE_TOLERANCE_METERS,
  ENDPOINT_TOLERANCE_METERS,
  STOP_COVERAGE_TOLERANCE_METERS,
} from "./tolerances";

const R = 6_371_000;
/** A point due north of `base` at `meters` distance (meridian haversine). */
function offsetNorth(base: CoordinatePair, meters: number): CoordinatePair {
  return [base[0], base[1] + (meters * 180) / (Math.PI * R)];
}

const line = (coordinates: CoordinatePair[]): GeoLineString => ({
  type: "LineString",
  coordinates,
});

describe("pathEndpointsOnStops", () => {
  const A: CoordinatePair = [122.5, 10.6];
  const B: CoordinatePair = [122.52, 10.62];
  const path = line([A, B]);

  it("accepts a path that starts and ends on stops", () => {
    expect(pathEndpointsOnStops(path, [A, B])).toEqual({ ok: true });
  });

  it("accepts a loop ending on the start stop (FR-004)", () => {
    const loop = line([A, B, A]);
    expect(pathEndpointsOnStops(loop, [A, B])).toEqual({ ok: true });
  });

  it("rejects a path whose start is far from the first stop", () => {
    const offStart = line([[122.6, 10.7], B]);
    const result = pathEndpointsOnStops(offStart, [A, B]);
    expect(result).toMatchObject({ ok: false, reason: "start_mismatch" });
    if (!result.ok) {
      expect(result.distanceMeters).toBeCloseTo(
        coordsDistanceMeters([122.6, 10.7], A),
        6,
      );
    }
  });

  it("rejects a path whose end is far from the last and first stops", () => {
    const farEnd: CoordinatePair = [122.6, 10.7];
    const offEnd = line([A, farEnd]);
    const result = pathEndpointsOnStops(offEnd, [A, B]);
    expect(result).toMatchObject({ ok: false, reason: "end_mismatch" });
    if (!result.ok) {
      expect(result.distanceMeters).toBeCloseTo(
        Math.min(
          coordsDistanceMeters(farEnd, B),
          coordsDistanceMeters(farEnd, A),
        ),
        6,
      );
    }
  });

  it("reports insufficient_stops for fewer than 2 stops", () => {
    expect(pathEndpointsOnStops(path, [A])).toEqual({
      ok: false,
      reason: "insufficient_stops",
      distanceMeters: Number.POSITIVE_INFINITY,
    });
  });

  it("rejects an empty polyline at the start", () => {
    expect(pathEndpointsOnStops(line([]), [A, B])).toEqual({
      ok: false,
      reason: "start_mismatch",
      distanceMeters: Number.POSITIVE_INFINITY,
    });
  });

  it("accepts within the 100 m default and refuses just past it", () => {
    const inside = line([offsetNorth(A, ENDPOINT_TOLERANCE_METERS - 0.5), B]);
    expect(pathEndpointsOnStops(inside, [A, B])).toEqual({ ok: true });
    const past = line([offsetNorth(A, ENDPOINT_TOLERANCE_METERS + 0.5), B]);
    expect(pathEndpointsOnStops(past, [A, B])).toMatchObject({
      ok: false,
      reason: "start_mismatch",
    });
  });

  it("accepts a distance exactly at the tolerance and refuses just over it", () => {
    const start = offsetNorth(A, 50);
    const measured = coordsDistanceMeters(start, A);
    const offStart = line([start, B]);
    expect(pathEndpointsOnStops(offStart, [A, B], measured)).toEqual({
      ok: true,
    });
    expect(
      pathEndpointsOnStops(offStart, [A, B], measured * (1 - 1e-9)),
    ).toMatchObject({ ok: false, reason: "start_mismatch" });
  });

  it("honours an explicit tolerance", () => {
    const offStart = line([offsetNorth(A, 50), B]);
    expect(pathEndpointsOnStops(offStart, [A, B], 60)).toEqual({ ok: true });
    expect(pathEndpointsOnStops(offStart, [A, B], 40)).toMatchObject({
      ok: false,
      reason: "start_mismatch",
    });
  });
});

describe("pathCoversStops", () => {
  const A: CoordinatePair = [122.5, 10.6];
  const C: CoordinatePair = [122.51, 10.61];

  it("accepts a path that passes through every stop", () => {
    const path = line([A, [122.505, 10.605], C]);
    expect(pathCoversStops(path, [A, C])).toEqual({ ok: true });
  });

  it("reports the index and distance of the first uncovered stop", () => {
    const path = line([A, C]);
    const far: CoordinatePair = [122.9, 10.9];
    const result = pathCoversStops(path, [A, far]);
    expect(result).toMatchObject({ ok: false, stopIndex: 1 });
    if (!result.ok) {
      expect(result.distanceMeters).toBeCloseTo(
        Math.min(coordsDistanceMeters(far, A), coordsDistanceMeters(far, C)),
        6,
      );
    }
  });

  it("accepts an empty stop list", () => {
    expect(pathCoversStops(line([A, C]), [])).toEqual({ ok: true });
  });

  it("fails an empty polyline at the first stop", () => {
    expect(pathCoversStops(line([]), [A])).toEqual({
      ok: false,
      stopIndex: 0,
      distanceMeters: Number.POSITIVE_INFINITY,
    });
  });

  it("is vertex-based: a stop near the middle of a long segment still fails", () => {
    // ~2.2 km segment; the stop sits 100 m off its midpoint — within 150 m of
    // the segment, but >150 m from both vertices.
    const segment = line([
      [122.5, 10.6],
      [122.5, 10.62],
    ]);
    const mid: CoordinatePair = [122.5, 10.61];
    expect(pathCoversStops(segment, [offsetNorth(mid, 100)]).ok).toBe(false);
  });

  it("accepts within the 150 m default and refuses just past it", () => {
    const path = line([A, C]);
    const inside = offsetNorth(A, STOP_COVERAGE_TOLERANCE_METERS - 0.5);
    expect(pathCoversStops(path, [inside])).toEqual({ ok: true });
    const outside = offsetNorth(A, STOP_COVERAGE_TOLERANCE_METERS + 0.5);
    expect(pathCoversStops(path, [outside])).toMatchObject({
      ok: false,
      stopIndex: 0,
    });
  });

  it("accepts a distance exactly at the tolerance and refuses just over it", () => {
    const path = line([A, C]);
    const stop = offsetNorth(A, 50);
    const measured = coordsDistanceMeters(stop, A);
    expect(pathCoversStops(path, [stop], measured)).toEqual({ ok: true });
    expect(pathCoversStops(path, [stop], measured * (1 - 1e-9))).toMatchObject({
      ok: false,
      stopIndex: 0,
    });
  });
});

describe("checkDetourLoopEndpoints", () => {
  const entry: CoordinatePair = [122.5, 10.6];
  const exit: CoordinatePair = [122.51, 10.61];
  const loop = line([entry, [122.505, 10.62], exit]);

  it("returns null for a valid loop", () => {
    expect(checkDetourLoopEndpoints(loop, entry, exit)).toBeNull();
  });

  it("reports a start off the entry point", () => {
    const off = line([offsetNorth(entry, 40), exit]);
    const result = checkDetourLoopEndpoints(off, entry, exit);
    expect(result).toMatchObject({ reason: "start" });
    expect(result!.distanceMeters).toBeCloseTo(40, 3);
  });

  it("reports an end off the exit point", () => {
    const off = line([entry, offsetNorth(exit, 40)]);
    const result = checkDetourLoopEndpoints(off, entry, exit);
    expect(result).toMatchObject({ reason: "end" });
    expect(result!.distanceMeters).toBeCloseTo(40, 3);
  });

  it("reports a degenerate loop when entry and exit coincide within the tolerance", () => {
    const near = offsetNorth(entry, DETOUR_ON_LINE_TOLERANCE_METERS - 0.5);
    const degenerate = line([entry, near]);
    const result = checkDetourLoopEndpoints(degenerate, entry, near);
    expect(result).toMatchObject({ reason: "degenerate" });
    expect(result!.distanceMeters).toBeCloseTo(
      DETOUR_ON_LINE_TOLERANCE_METERS - 0.5,
      3,
    );
  });

  it("accepts entry and exit just past the degenerate tolerance and refuses an empty loop", () => {
    const near = offsetNorth(entry, DETOUR_ON_LINE_TOLERANCE_METERS + 0.5);
    const valid = line([entry, near]);
    expect(checkDetourLoopEndpoints(valid, entry, near)).toBeNull();
    expect(checkDetourLoopEndpoints(line([]), entry, exit)).toMatchObject({
      reason: "start",
    });
  });

  it("treats an entry/exit distance exactly at the tolerance as degenerate", () => {
    const near = offsetNorth(entry, DETOUR_ON_LINE_TOLERANCE_METERS);
    const measured = coordsDistanceMeters(entry, near);
    const loopLine = line([entry, near]);
    expect(
      checkDetourLoopEndpoints(loopLine, entry, near, measured),
    ).toMatchObject({ reason: "degenerate" });
    expect(
      checkDetourLoopEndpoints(loopLine, entry, near, measured * (1 - 1e-9)),
    ).toBeNull();
  });
});
