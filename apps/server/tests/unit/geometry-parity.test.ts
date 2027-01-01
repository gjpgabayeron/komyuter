import { describe, expect, it } from "vitest";
import { DETOUR_PARITY_FIXTURES, PATH_PARITY_FIXTURES } from "@komyuter/shared";
import type { CoordinatePair, GeoPoint } from "@komyuter/shared";
import { validatePlottedPayload } from "../../src/api/directions";
import type { PlotStopInput } from "../../src/domain/derive";
import { assertDetourGeometry } from "../../src/domain/validation";

const point = (coordinates: CoordinatePair): GeoPoint => ({
  type: "Point",
  coordinates,
});

describe("shared geometry parity — server write rules", () => {
  it.each(PATH_PARITY_FIXTURES)(
    "path fixture: $name",
    ({ polyline, stops, expectedIssueCode }) => {
      const payloadStops: PlotStopInput[] = stops.map((stop) => ({
        stop_id: stop.stop_id,
        name: stop.name,
        type: "major_stop",
        location: point(stop.location),
      }));
      if (expectedIssueCode === null) {
        expect(() =>
          validatePlottedPayload(payloadStops, polyline),
        ).not.toThrow();
      } else {
        expect(() => validatePlottedPayload(payloadStops, polyline)).toThrow(
          /Plotted path|plotted direction/,
        );
      }
    },
  );

  it.each(DETOUR_PARITY_FIXTURES)(
    "detour fixture: $name",
    ({ basePolyline, loop, entry, exit, expectedIssueCode }) => {
      if (expectedIssueCode === null) {
        expect(() =>
          assertDetourGeometry(basePolyline, loop, point(entry), point(exit)),
        ).not.toThrow();
      } else {
        expect(() =>
          assertDetourGeometry(basePolyline, loop, point(entry), point(exit)),
        ).toThrow();
      }
    },
  );
});
