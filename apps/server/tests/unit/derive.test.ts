import { describe, expect, it } from "vitest";
import type { CoordinatePair, GeoLineString } from "@komyuter/shared";
import { checkPathEndpoints, checkPathGeometry } from "@komyuter/shared";
import {
  buildDerivedReturn,
  checkPlotPathEndpoints,
  deriveReturnLabel,
  normalizeStopOrder,
  reverseCoordinates,
  type PlotStopInput,
} from "../../src/domain/derive";

const R = 6_371_000;
/** A point due north of `base` at `meters` distance (meridian haversine). */
function offsetNorth(base: CoordinatePair, meters: number): CoordinatePair {
  return [base[0], base[1] + (meters * 180) / (Math.PI * R)];
}

const A: CoordinatePair = [122.5, 10.6];
const B: CoordinatePair = [122.52, 10.62];
const C: CoordinatePair = [122.54, 10.64];

function stop(
  name: string,
  location: CoordinatePair,
  stop_order?: number,
): PlotStopInput {
  return {
    name,
    type: "terminal",
    location: { type: "Point", coordinates: location },
    stop_order,
  };
}

describe("reverseCoordinates", () => {
  it("returns a reversed copy without mutating the input", () => {
    const input: CoordinatePair[] = [A, B, C];
    const result = reverseCoordinates(input);
    expect(result).toEqual([C, B, A]);
    expect(input).toEqual([A, B, C]);
    expect(result).not.toBe(input);
  });
});

describe("deriveReturnLabel", () => {
  it('produces "To {first stop name}"', () => {
    expect(deriveReturnLabel([{ name: "City Hall" }, { name: "Port" }])).toBe(
      "To City Hall",
    );
  });
});

describe("buildDerivedReturn", () => {
  const polyline: GeoLineString = {
    type: "LineString",
    coordinates: [A, B, C],
  };
  const base = {
    label: "Outbound",
    polyline,
    stops: [stop("City Hall", A, 1), stop("Port", C, 2)],
  };

  it("reverses the polyline coordinates", () => {
    expect(buildDerivedReturn(base).polyline.coordinates).toEqual([C, B, A]);
  });

  it("derives the return label from the first base stop", () => {
    expect(buildDerivedReturn(base).label).toBe("To City Hall");
  });

  it("reverses stop order and renumbers stop_order from 1", () => {
    const derived = buildDerivedReturn(base);
    expect(derived.stops.map((s) => s.name)).toEqual(["Port", "City Hall"]);
    expect(derived.stops.map((s) => s.stop_order)).toEqual([1, 2]);
  });

  it("never reuses the base stop objects or their location objects", () => {
    const derived = buildDerivedReturn(base);
    expect(derived.stops[1]).not.toBe(base.stops[0]);
    expect(derived.stops[1].location).not.toBe(base.stops[0].location);
  });

  it("does not mutate the base polyline or stops", () => {
    buildDerivedReturn(base);
    expect(polyline.coordinates).toEqual([A, B, C]);
    expect(base.stops.map((s) => s.name)).toEqual(["City Hall", "Port"]);
  });

  it("keeps the first stop leading when the base is a closed loop (FR-004)", () => {
    const loopBase = {
      label: "Loop",
      polyline: {
        type: "LineString" as const,
        coordinates: [A, B, C, A],
      },
      stops: [stop("A", A, 1), stop("B", B, 2), stop("C", C, 3)],
    };
    const derived = buildDerivedReturn(loopBase);
    // The reversed ring already starts at A, so the FIRST base stop must lead
    // the return's stop list too — otherwise the return would appear to start
    // at the terminus (stop C) while its polyline starts at stop A.
    expect(derived.stops.map((s) => s.name)).toEqual(["A", "C", "B"]);
    expect(derived.stops.map((s) => s.stop_order)).toEqual([1, 2, 3]);
    expect(derived.polyline.coordinates).toEqual([A, C, B, A]);
    expect(derived.label).toBe("To A");
  });

  it("keeps the unrotated stop order when rotation would violate the endpoint rule", () => {
    // A valid base in the 100-150 m band: end is 102 m from A (closed by the
    // 150 m loop-close rule) and 20 m from the last stop C (122 m from A).
    // Rotating would put A first while the reversed polyline starts at `end`
    // (>100 m from A), so the derived return must keep the reversed order.
    const c122 = offsetNorth(A, 122);
    const end = offsetNorth(A, 102);
    const derived = buildDerivedReturn({
      label: "Band",
      polyline: { type: "LineString", coordinates: [A, end] },
      stops: [stop("A", A, 1), stop("C", c122, 2)],
    });
    expect(derived.stops.map((s) => s.name)).toEqual(["C", "A"]);
    expect(derived.polyline.coordinates).toEqual([end, A]);
    expect(
      checkPathEndpoints(
        derived.polyline,
        derived.stops.map((s) => s.location.coordinates),
      ),
    ).toEqual({ ok: true });
  });

  it("does not treat a base ending past 150 m as closed", () => {
    const pastClose = offsetNorth(A, 151);
    const derived = buildDerivedReturn({
      label: "Loop",
      polyline: {
        type: "LineString",
        coordinates: [A, B, C, pastClose],
      },
      stops: [stop("A", A, 1), stop("B", B, 2), stop("C", C, 3)],
    });
    expect(derived.stops.map((s) => s.name)).toEqual(["C", "B", "A"]);
  });
});

describe("checkPlotPathEndpoints", () => {
  it("accepts a path whose ends match the first and last stops", () => {
    const polyline: GeoLineString = {
      type: "LineString",
      coordinates: [A, B, C],
    };
    expect(
      checkPlotPathEndpoints(polyline, [stop("A", A), stop("B", C)]),
    ).toEqual({ ok: true });
  });

  it("accepts a loop ending on the start stop (FR-004)", () => {
    const loop: GeoLineString = { type: "LineString", coordinates: [A, B, A] };
    expect(checkPlotPathEndpoints(loop, [stop("A", A), stop("B", B)])).toEqual({
      ok: true,
    });
  });

  it("rejects a path starting far from the first stop", () => {
    const polyline: GeoLineString = {
      type: "LineString",
      coordinates: [[122.6, 10.7], B, C],
    };
    const result = checkPlotPathEndpoints(polyline, [
      stop("A", A),
      stop("B", C),
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issue.code).toBe("PATH_START_MISMATCH");
      expect(result.issue.distanceMeters).toBeGreaterThan(1000);
    }
  });

  it("rejects a path ending far from the last stop", () => {
    const polyline: GeoLineString = {
      type: "LineString",
      coordinates: [A, B, [122.6, 10.7]],
    };
    const result = checkPlotPathEndpoints(polyline, [
      stop("A", A),
      stop("B", C),
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issue.code).toBe("PATH_END_MISMATCH");
    }
  });

  it("rejects fewer than 2 stops as insufficient stops", () => {
    const polyline: GeoLineString = { type: "LineString", coordinates: [A, B] };
    expect(checkPlotPathEndpoints(polyline, [stop("Only", A)])).toMatchObject({
      ok: false,
      issue: { code: "PATH_INSUFFICIENT_STOPS" },
    });
  });
});

describe("normalizeStopOrder", () => {
  it("renumbers stops 1..n in array order", () => {
    const result = normalizeStopOrder([stop("X", A, 9), stop("Y", C, 3)]);
    expect(result.map((s) => s.stop_order)).toEqual([1, 2]);
  });
});

describe("derived return validity property", () => {
  it("produces a return that satisfies the shared path rules for every valid base in a deterministic corpus", () => {
    const stopDistances = [0, 50, 99, 100, 101, 120, 149, 150, 151, 200];
    const endOffsets = [0, 50, 100, 120, 149, 150, 200, 250];
    let validBases = 0;

    for (const stopDistance of stopDistances) {
      for (const endOffset of endOffsets) {
        const baseStops = [
          stop("A", A),
          stop("B", offsetNorth(A, stopDistance)),
        ];
        const basePolyline: GeoLineString = {
          type: "LineString",
          coordinates: [A, offsetNorth(A, endOffset)],
        };
        const stopLocations = baseStops.map((s) => s.location.coordinates);
        if (!checkPathGeometry(basePolyline, stopLocations).ok) continue;
        validBases += 1;

        const derived = buildDerivedReturn({
          label: "Base",
          polyline: basePolyline,
          stops: baseStops,
        });
        expect(derived.stops).toHaveLength(2);
        expect(
          checkPathGeometry(
            derived.polyline,
            derived.stops.map((s) => s.location.coordinates),
          ).ok,
        ).toBe(true);
      }
    }

    expect(validBases).toBeGreaterThan(0);
  });
});
