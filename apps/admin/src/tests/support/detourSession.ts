import type { CoordinatePair, GeoLineString } from "@komyuter/shared";
import {
  resetSessionStore,
  seedSessionDocument,
  serverId,
  type Detour,
  type DirectionDocument,
} from "@/features/routes/workspace/editing";

/** Shared fixture for the session-backed detour editor tests. */
export const LINE: [number, number][] = [
  [120.98, 14.6],
  [120.99, 14.61],
  [121.0, 14.62],
  [121.01, 14.63],
];

export function existingDetour(overrides: Partial<Detour> = {}): Detour {
  return {
    id: serverId("d1"),
    label: "Flood bypass",
    entry: [120.99, 14.61],
    exit: [121.0, 14.62],
    polyline: {
      coordinates: [
        [120.99, 14.61],
        [120.995, 14.65],
        [121.0, 14.62],
      ],
    },
    stops: [],
    commuterInstruction: "Take the detour",
    driverInstruction: null,
    isActive: true,
    ...overrides,
  };
}

export function makeDocument(
  detours: readonly Detour[] = [],
): DirectionDocument {
  return {
    id: "dir-1",
    version: 1,
    routeId: "route-1",
    label: "Outbound",
    meta: {
      name: "CPU–Tagbak",
      shortName: "CPU-Tagbak",
      color: "#1B6DB2",
      isActive: true,
      fareConfigId: null,
    },
    polyline: { coordinates: LINE },
    stops: [],
    detours,
    connections: [],
    restrictions: [],
  };
}

export function seed(detours: readonly Detour[] = []): void {
  resetSessionStore();
  seedSessionDocument(makeDocument(detours));
}

export const identitySnap = async (
  coordinates: CoordinatePair[],
): Promise<GeoLineString> => ({
  type: "LineString",
  coordinates,
});
