import type { CoordinatePair, GeoLineString } from "../types/geometry";
import type { GeometryIssueCode } from "./issues";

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
const HORIZONTAL_MID: CoordinatePair = [122.51, 10.6];

export interface PathParityFixture {
  name: string;
  polyline: GeoLineString;
  stops: { stop_id: string; name: string; location: CoordinatePair }[];
  expectedIssueCode: GeometryIssueCode | null;
}

/**
 * One fixture corpus for every layer that applies the shared path rules:
 * shared rules, server plotted write validation, and admin save preflight.
 */
export const PATH_PARITY_FIXTURES: readonly PathParityFixture[] = [
  {
    name: "valid path through a middle stop",
    polyline: line([A, MID, B]),
    stops: [
      { stop_id: "stop-a", name: "Start", location: A },
      { stop_id: "stop-b", name: "End", location: B },
    ],
    expectedIssueCode: null,
  },
  {
    name: "loop path ending on the start stop",
    polyline: line([A, MID, A]),
    stops: [
      { stop_id: "stop-a", name: "Start", location: A },
      { stop_id: "stop-mid", name: "Mid", location: MID },
    ],
    expectedIssueCode: null,
  },
  {
    name: "segment-distance coverage accepts a stop off the middle of a long segment",
    polyline: line([
      [122.5, 10.6],
      [122.52, 10.6],
    ]),
    stops: [
      { stop_id: "stop-a", name: "Start", location: [122.5, 10.6] },
      {
        stop_id: "stop-mid",
        name: "Mid",
        location: offsetNorth(HORIZONTAL_MID, 100),
      },
      { stop_id: "stop-b", name: "End", location: [122.52, 10.6] },
    ],
    expectedIssueCode: null,
  },
  {
    name: "path starts far from the first stop",
    polyline: line([[122.6, 10.7], B]),
    stops: [
      { stop_id: "stop-a", name: "Start", location: A },
      { stop_id: "stop-b", name: "End", location: B },
    ],
    expectedIssueCode: "PATH_START_MISMATCH",
  },
  {
    name: "path ends far from both last and first stops",
    polyline: line([A, FAR]),
    stops: [
      { stop_id: "stop-a", name: "Start", location: A },
      { stop_id: "stop-b", name: "End", location: B },
    ],
    expectedIssueCode: "PATH_END_MISMATCH",
  },
  {
    name: "fewer than two stops",
    polyline: line([A, B]),
    stops: [{ stop_id: "stop-a", name: "Start", location: A }],
    expectedIssueCode: "PATH_INSUFFICIENT_STOPS",
  },
  {
    name: "middle stop is uncovered while endpoints match",
    polyline: line([A, MID, B]),
    stops: [
      { stop_id: "stop-a", name: "Start", location: A },
      { stop_id: "stop-far", name: "Far", location: FAR },
      { stop_id: "stop-b", name: "End", location: B },
    ],
    expectedIssueCode: "PATH_STOP_UNCOVERED",
  },
];

export interface DetourParityFixture {
  name: string;
  basePolyline: GeoLineString;
  entry: CoordinatePair;
  exit: CoordinatePair;
  loop: GeoLineString;
  expectedIssueCode: GeometryIssueCode | null;
}

/** One fixture corpus for the shared detour write rule (anchors + loop). */
export const DETOUR_PARITY_FIXTURES: readonly DetourParityFixture[] = [
  {
    name: "valid detour loop",
    basePolyline: line([A, MID, B]),
    entry: A,
    exit: B,
    loop: line([A, [122.505, 10.615], B]),
    expectedIssueCode: null,
  },
  {
    name: "entry anchor off the base polyline",
    basePolyline: line([A, MID, B]),
    entry: offsetNorth(A, 50),
    exit: B,
    loop: line([offsetNorth(A, 50), B]),
    expectedIssueCode: "DETOUR_ENTRY_OFF_BASE",
  },
  {
    name: "exit anchor off the base polyline",
    basePolyline: line([A, MID, B]),
    entry: A,
    exit: offsetNorth(B, 50),
    loop: line([A, offsetNorth(B, 50)]),
    expectedIssueCode: "DETOUR_EXIT_OFF_BASE",
  },
  {
    name: "loop start off the entry anchor",
    basePolyline: line([A, MID, B]),
    entry: A,
    exit: B,
    loop: line([offsetNorth(A, 40), B]),
    expectedIssueCode: "DETOUR_START_MISMATCH",
  },
  {
    name: "loop end off the exit anchor",
    basePolyline: line([A, MID, B]),
    entry: A,
    exit: B,
    loop: line([A, offsetNorth(B, 40)]),
    expectedIssueCode: "DETOUR_END_MISMATCH",
  },
  {
    name: "degenerate entry and exit anchors",
    basePolyline: line([A, MID, B]),
    entry: A,
    exit: A,
    loop: line([A, A]),
    expectedIssueCode: "DETOUR_DEGENERATE",
  },
];
