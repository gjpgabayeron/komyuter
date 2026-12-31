import { describe, expect, it } from "vitest";
import type { CoordinatePair, GeoLineString } from "../types/geometry";
import { coordsDistanceMeters, distanceToPolylineMeters } from "./coords";
import {
  checkDetourAnchors,
  checkDetourGeometry,
  checkDetourLoop,
  checkPathCoverage,
  checkPathEndpoints,
  checkPathGeometry,
  checkPathStopOrder,
} from "./path";
import {
  DETOUR_PARITY_FIXTURES,
  PATH_PARITY_FIXTURES,
} from "./parity-fixtures";
import {
  DETOUR_ON_LINE_TOLERANCE_METERS,
  ENDPOINT_TOLERANCE_METERS,
  STOP_COVERAGE_TOLERANCE_METERS,
} from "./tolerances";

const R = 6_371_000;
const offsetNorth = (base: CoordinatePair, meters: number): CoordinatePair => [
  base[0],
  base[1] + (meters * 180) / (Math.PI * R),
];
const line = (coordinates: CoordinatePair[]): GeoLineString => ({
  type: "LineString",
  coordinates,
});

const A: CoordinatePair = [122.5, 10.6];
const MID: CoordinatePair = [122.505, 10.605];
const B: CoordinatePair = [122.51, 10.61];
const FAR: CoordinatePair = [123.0, 11.0];

const issueCode = (
  result: ReturnType<typeof checkPathEndpoints>,
): string | null => (result.ok ? null : result.issue.code);

describe("checkPathEndpoints", () => {
  it("accepts a path that starts and ends on the stop pair", () => {
    expect(checkPathEndpoints(line([A, MID, B]), [A, B]).ok).toBe(true);
  });

  it("accepts a loop that ends on the first stop", () => {
    expect(checkPathEndpoints(line([A, MID, A]), [A, MID]).ok).toBe(true);
  });

  it("reports the start distance when the path starts far from the first stop", () => {
    const start = offsetNorth(A, 150);
    const result = checkPathEndpoints(line([start, B]), [A, B]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issue.code).toBe("PATH_START_MISMATCH");
      expect(result.issue.distanceMeters).toBeCloseTo(
        coordsDistanceMeters(start, A),
        6,
      );
      expect(result.issue.toleranceMeters).toBe(ENDPOINT_TOLERANCE_METERS);
    }
  });

  it("reports the nearer of the last and first stop when the end is far", () => {
    const end = offsetNorth(B, 300);
    const result = checkPathEndpoints(line([A, end]), [A, B]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issue.code).toBe("PATH_END_MISMATCH");
      expect(result.issue.distanceMeters).toBeCloseTo(
        Math.min(coordsDistanceMeters(end, B), coordsDistanceMeters(end, A)),
        6,
      );
    }
  });

  it("rejects fewer than two stops with the structured issue", () => {
    const result = checkPathEndpoints(line([A, B]), [A]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issue.code).toBe("PATH_INSUFFICIENT_STOPS");
      expect(result.issue.toleranceMeters).toBe(ENDPOINT_TOLERANCE_METERS);
    }
  });

  it("rejects an empty polyline as a start mismatch", () => {
    const result = checkPathEndpoints(line([]), [A, B]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issue.code).toBe("PATH_START_MISMATCH");
      expect(result.issue.toleranceMeters).toBe(ENDPOINT_TOLERANCE_METERS);
    }
  });

  it("accepts the inclusive 100 m boundary and rejects just past it", () => {
    const start = offsetNorth(A, 100);
    expect(checkPathEndpoints(line([start, B]), [A, B]).ok).toBe(false);
    expect(checkPathEndpoints(line([offsetNorth(A, 99.5), B]), [A, B]).ok).toBe(
      true,
    );
    expect(
      checkPathEndpoints(line([offsetNorth(A, 100.5), B]), [A, B]).ok,
    ).toBe(false);

    const measured = coordsDistanceMeters(offsetNorth(A, 100), A);
    expect(
      checkPathEndpoints(line([offsetNorth(A, 100), B]), [A, B], measured).ok,
    ).toBe(true);
    const exact = checkPathEndpoints(
      line([offsetNorth(A, 100), B]),
      [A, B],
      measured * (1 - 1e-9),
    );
    expect(exact.ok).toBe(false);
    if (!exact.ok) expect(exact.issue.code).toBe("PATH_START_MISMATCH");
  });

  it("honours an explicit endpoint tolerance", () => {
    const start = offsetNorth(A, 50);
    expect(checkPathEndpoints(line([start, B]), [A, B], 60).ok).toBe(true);
    const tight = checkPathEndpoints(line([start, B]), [A, B], 40);
    expect(tight.ok).toBe(false);
    if (!tight.ok) expect(tight.issue.code).toBe("PATH_START_MISMATCH");
  });
});

describe("checkPathCoverage", () => {
  it("accepts stops that lie on the path", () => {
    expect(checkPathCoverage(line([A, MID, B]), [A, MID, B]).ok).toBe(true);
  });

  it("reports the first uncovered stop with its index and distance", () => {
    const result = checkPathCoverage(line([A, MID, B]), [A, FAR, B]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issue.code).toBe("PATH_STOP_UNCOVERED");
      expect(result.issue.stopIndex).toBe(1);
      expect(result.issue.distanceMeters).toBeCloseTo(
        distanceToPolylineMeters(FAR, line([A, MID, B]).coordinates),
        6,
      );
      expect(result.issue.toleranceMeters).toBe(STOP_COVERAGE_TOLERANCE_METERS);
    }
  });

  it("accepts an empty stop list and rejects an empty polyline", () => {
    expect(checkPathCoverage(line([A, B]), []).ok).toBe(true);
    const empty = checkPathCoverage(line([]), [A]);
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.issue.code).toBe("PATH_STOP_UNCOVERED");
      expect(empty.issue.stopIndex).toBe(0);
      expect(empty.issue.distanceMeters).toBe(Number.POSITIVE_INFINITY);
    }
  });

  it("measures point-to-path distance, not nearest vertex", () => {
    const polyline = line([
      [122.5, 10.6],
      [122.52, 10.6],
    ]);
    const mid = offsetNorth([122.51, 10.6], 100);
    const distance = distanceToPolylineMeters(mid, polyline.coordinates);
    expect(distance).toBeCloseTo(100, 0);
    expect(
      checkPathCoverage(polyline, [[122.5, 10.6], mid, [122.52, 10.6]]).ok,
    ).toBe(true);
  });

  it("accepts the inclusive 150 m boundary and rejects just past it", () => {
    const polyline = line([
      [122.5, 10.6],
      [122.52, 10.6],
    ]);
    const start = [122.5, 10.6] as CoordinatePair;
    const end = [122.52, 10.6] as CoordinatePair;
    const mid = (meters: number) => offsetNorth([122.51, 10.6], meters);
    expect(checkPathCoverage(polyline, [start, mid(149.5), end]).ok).toBe(true);
    const past = checkPathCoverage(polyline, [start, mid(150.5), end]);
    expect(past.ok).toBe(false);
    if (!past.ok) expect(past.issue.code).toBe("PATH_STOP_UNCOVERED");

    const stop = mid(100);
    const measured = distanceToPolylineMeters(stop, polyline.coordinates);
    expect(checkPathCoverage(polyline, [start, stop, end], measured).ok).toBe(
      true,
    );
    const exact = checkPathCoverage(
      polyline,
      [start, stop, end],
      measured * (1 - 1e-9),
    );
    expect(exact.ok).toBe(false);
    if (!exact.ok) expect(exact.issue.code).toBe("PATH_STOP_UNCOVERED");
  });
});

describe("checkPathGeometry", () => {
  it("checks endpoints before coverage", () => {
    const result = checkPathGeometry(line([offsetNorth(A, 300), B]), [A, FAR]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issue.code).toBe("PATH_START_MISMATCH");
  });

  it("returns coverage failures when endpoints pass", () => {
    const result = checkPathGeometry(line([A, MID, B]), [A, FAR, B]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issue.code).toBe("PATH_STOP_UNCOVERED");
      expect(result.issue.stopIndex).toBe(1);
    }
  });

  it("accepts a valid path", () => {
    expect(checkPathGeometry(line([A, MID, B]), [A, B]).ok).toBe(true);
  });

  it("honours per-rule tolerance overrides", () => {
    const result = checkPathGeometry(line([offsetNorth(A, 50), B]), [A, B], {
      endpoint: 40,
      coverage: STOP_COVERAGE_TOLERANCE_METERS,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issue.code).toBe("PATH_START_MISMATCH");
  });
});

describe("checkPathStopOrder", () => {
  it("accepts matching ids and rejects null, length and order mismatches", () => {
    expect(checkPathStopOrder(["a", "b"], ["a", "b"]).ok).toBe(true);
    for (const pathStopIds of [
      null,
      undefined,
      ["a"],
      ["a", "b", "c"],
      ["b", "a"],
    ]) {
      const result = checkPathStopOrder(["a", "b"], pathStopIds);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.issue.code).toBe("PATH_STOP_ORDER_MISMATCH");
      }
    }
    const order = checkPathStopOrder(["a", "b"], ["b", "a"]);
    if (!order.ok) expect(order.issue.stopIndex).toBe(0);
  });
});

describe("checkDetourAnchors", () => {
  it("rejects anchors that coincide within the inclusive tolerance", () => {
    const near = offsetNorth(A, 20);
    const result = checkDetourAnchors(A, near);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issue.code).toBe("DETOUR_DEGENERATE");
      expect(result.issue.distanceMeters).toBeCloseTo(
        coordsDistanceMeters(A, near),
        6,
      );
      expect(result.issue.toleranceMeters).toBe(
        DETOUR_ON_LINE_TOLERANCE_METERS,
      );
    }
  });

  it("accepts anchors farther apart than the tolerance", () => {
    expect(checkDetourAnchors(A, offsetNorth(A, 31)).ok).toBe(true);
  });

  it("treats the exact tolerance boundary as degenerate", () => {
    const far = offsetNorth(A, 30);
    const measured = coordsDistanceMeters(A, far);
    const at = checkDetourAnchors(A, far, measured);
    expect(at.ok).toBe(false);
    if (!at.ok) expect(at.issue.code).toBe("DETOUR_DEGENERATE");
    expect(checkDetourAnchors(A, far, measured * (1 - 1e-9)).ok).toBe(true);
  });
});

describe("checkDetourLoop", () => {
  it("accepts a loop that starts at entry, ends at exit and is not degenerate", () => {
    expect(checkDetourLoop(line([A, MID, B]), A, B).ok).toBe(true);
  });

  it("rejects an empty loop as a start mismatch", () => {
    const result = checkDetourLoop(line([]), A, B);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issue.code).toBe("DETOUR_START_MISMATCH");
      expect(result.issue.toleranceMeters).toBe(
        DETOUR_ON_LINE_TOLERANCE_METERS,
      );
    }
  });

  it("reports loop start and end mismatches with distances", () => {
    const start = checkDetourLoop(line([offsetNorth(A, 40), B]), A, B);
    expect(start.ok).toBe(false);
    if (!start.ok) {
      expect(start.issue.code).toBe("DETOUR_START_MISMATCH");
      expect(start.issue.distanceMeters).toBeCloseTo(40, 0);
    }
    const end = checkDetourLoop(line([A, offsetNorth(B, 40)]), A, B);
    expect(end.ok).toBe(false);
    if (!end.ok) {
      expect(end.issue.code).toBe("DETOUR_END_MISMATCH");
      expect(end.issue.distanceMeters).toBeCloseTo(40, 0);
    }
  });

  it("rejects a loop whose anchors are degenerate", () => {
    const result = checkDetourLoop(line([A, MID, A]), A, offsetNorth(A, 10));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issue.code).toBe("DETOUR_DEGENERATE");
  });
});

describe("checkDetourGeometry", () => {
  it("accepts a valid detour against the base polyline", () => {
    const result = checkDetourGeometry({
      basePolyline: line([A, MID, B]),
      loop: line([A, offsetNorth(MID, 100), B]),
      entry: A,
      exit: B,
    });
    expect(result.ok).toBe(true);
  });

  it("checks anchors on the base before the loop", () => {
    const entryOff = checkDetourGeometry({
      basePolyline: line([A, MID, B]),
      loop: line([offsetNorth(A, 50), B]),
      entry: offsetNorth(A, 50),
      exit: B,
    });
    expect(entryOff.ok).toBe(false);
    if (!entryOff.ok) {
      expect(entryOff.issue.code).toBe("DETOUR_ENTRY_OFF_BASE");
      expect(entryOff.issue.toleranceMeters).toBe(
        DETOUR_ON_LINE_TOLERANCE_METERS,
      );
    }
    const exitOff = checkDetourGeometry({
      basePolyline: line([A, MID, B]),
      loop: line([A, offsetNorth(B, 50)]),
      entry: A,
      exit: offsetNorth(B, 50),
    });
    expect(exitOff.ok).toBe(false);
    if (!exitOff.ok) expect(exitOff.issue.code).toBe("DETOUR_EXIT_OFF_BASE");
  });

  it("applies the loop rule after the anchors when they are on base", () => {
    const start = checkDetourGeometry({
      basePolyline: line([A, MID, B]),
      loop: line([offsetNorth(A, 40), B]),
      entry: A,
      exit: B,
    });
    expect(start.ok).toBe(false);
    if (!start.ok) expect(start.issue.code).toBe("DETOUR_START_MISMATCH");
  });

  it("skips the base check when no base polyline is supplied", () => {
    const result = checkDetourGeometry({
      loop: line([offsetNorth(A, 50), B]),
      entry: offsetNorth(A, 50),
      exit: B,
    });
    expect(result.ok).toBe(true);
  });

  it("honours an explicit detour tolerance", () => {
    const result = checkDetourGeometry({
      basePolyline: line([A, MID, B]),
      loop: line([A, offsetNorth(MID, 100), B]),
      entry: A,
      exit: offsetNorth(B, 50),
      toleranceMeters: 60,
    });
    expect(result.ok).toBe(true);
  });
});

describe("parity fixture corpus", () => {
  it.each(PATH_PARITY_FIXTURES)(
    "path fixture: $name",
    ({ polyline, stops, expectedIssueCode }) => {
      const result = checkPathGeometry(
        polyline,
        stops.map((stop) => stop.location),
      );
      expect(issueCode(result)).toBe(expectedIssueCode);
    },
  );

  it.each(DETOUR_PARITY_FIXTURES)(
    "detour fixture: $name",
    ({ basePolyline, loop, entry, exit, expectedIssueCode }) => {
      const result = checkDetourGeometry({
        basePolyline,
        loop,
        entry,
        exit,
      });
      expect(issueCode(result)).toBe(expectedIssueCode);
    },
  );
});
