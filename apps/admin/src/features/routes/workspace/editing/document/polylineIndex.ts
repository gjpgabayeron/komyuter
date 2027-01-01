import { coordsDistanceMeters } from "@komyuter/shared";
import type { Polyline } from "./types";

/**
 * Measured index of a polyline: the cumulative distance at every vertex, the
 * bounding box and the total length. Derived, never stored on the value —
 * `polylineIndex` memoizes by the polyline object identity, so replacing the
 * polyline (an edit) recomputes and an unchanged reference is free.
 */
export interface PolylineIndex {
  /** Length = coordinates.length; entry `i` is the distance from vertex 0. */
  readonly cumulativeMeters: Float64Array;
  /** `[minLng, minLat, maxLng, maxLat]`, or `null` for an empty polyline. */
  readonly bbox: readonly [number, number, number, number] | null;
  readonly lengthMeters: number;
}

const indexCache = new WeakMap<Polyline, PolylineIndex>();

export function polylineIndex(polyline: Polyline): PolylineIndex {
  const cached = indexCache.get(polyline);
  if (cached) return cached;
  const coordinates = polyline.coordinates;
  const cumulativeMeters = new Float64Array(coordinates.length);
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (let i = 0; i < coordinates.length; i++) {
    const [lng, lat] = coordinates[i];
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (i > 0) {
      cumulativeMeters[i] =
        cumulativeMeters[i - 1] +
        coordsDistanceMeters(coordinates[i - 1], coordinates[i]);
    }
  }
  const index: PolylineIndex = {
    cumulativeMeters,
    bbox: coordinates.length > 0 ? [minLng, minLat, maxLng, maxLat] : null,
    lengthMeters:
      coordinates.length > 0 ? cumulativeMeters[coordinates.length - 1] : 0,
  };
  indexCache.set(polyline, index);
  return index;
}
