import type { GeoLineString } from "@komyuter/shared";

interface BaselineStop {
  id: string;
  location: [number, number];
}

interface ServerStop {
  stop_id: string;
  location: { coordinates: [number, number] };
}

function sameCoordinate(
  a: readonly [number, number],
  b: readonly [number, number] | undefined,
): boolean {
  return b !== undefined && a[0] === b[0] && a[1] === b[1];
}

function samePolyline(
  a: GeoLineString | null,
  b: GeoLineString | null,
): boolean {
  if (a === null || b === null) return a === b;
  if (a.coordinates.length !== b.coordinates.length) return false;
  return a.coordinates.every((point, i) =>
    sameCoordinate(point, b.coordinates[i]),
  );
}

/**
 * L-21: whether a Draft's frozen ancestor is exactly the content the server
 * holds. A Draft seeded from the cached overview captures its baseline without
 * a Direction Version; if that ancestor turns out to be this Direction's
 * content, the Version is safe to adopt, so an edit made before the detail
 * landed can still be saved against it.
 *
 * Names and types are deliberately excluded: they are metadata an edit is
 * allowed to change without moving the plotted path.
 */
export function baselineMatchesServer(
  baseline: { stops: readonly BaselineStop[]; polyline: GeoLineString | null },
  serverStops: readonly ServerStop[],
  serverPolyline: GeoLineString | null,
): boolean {
  if (baseline.stops.length !== serverStops.length) return false;
  const placed = baseline.stops.every((stop, i) => {
    const server = serverStops[i];
    return (
      server !== undefined &&
      stop.id === server.stop_id &&
      sameCoordinate(stop.location, server.location.coordinates)
    );
  });
  if (!placed) return false;
  return samePolyline(baseline.polyline, serverPolyline);
}
