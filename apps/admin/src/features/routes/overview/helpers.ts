import type { Map as MapLibreMap } from "maplibre-gl";
import type { GeoLineString, OverviewRouteEntity } from "@komyuter/shared";
import {
  OVERVIEW_FADE_MS,
  mapIsUsable,
  overviewOpacityAt,
} from "@/lib/overviewFade";
import type { CameraPadding } from "@/features/routes/workspace/geometry";

/** All overview line + arrow layers — casing included so hit targets stay wide. */
export const OVERVIEW_LAYERS = [
  "overview-lines-base",
  "overview-lines-return",
  "overview-lines-casing-base",
  "overview-lines-casing-return",
  "overview-arrows-base",
  "overview-arrows-return",
];

/** Distance between direction arrows along a polyline (pixels). */
export const ARROW_SPACING_PX = 200;

/** Creates the small right-pointing triangle used for direction arrows. */
export function createArrowIcon(): {
  width: number;
  height: number;
  data: Uint8ClampedArray;
} | null {
  const size = 28;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.moveTo(6, 5);
  ctx.lineTo(23, 14);
  ctx.lineTo(6, 23);
  ctx.closePath();
  ctx.fill();
  return {
    width: size,
    height: size,
    data: ctx.getImageData(0, 0, size, size).data,
  };
}

/** Writes the current fade-in opacity (overviewOpacityAt(t)) to every existing
 *  overview layer. Missing layers are skipped — the writes are safe no-ops
 *  until the layers exist. */
export function writeOverviewOpacity(map: MapLibreMap, t: number): void {
  if (!mapIsUsable(map)) return;
  const isLine = (layerId: string) => layerId.startsWith("overview-lines-");
  const opacity = overviewOpacityAt(t);
  for (const layerId of OVERVIEW_LAYERS) {
    if (!map.getLayer(layerId)) continue;
    map.setPaintProperty(
      layerId,
      isLine(layerId) ? "line-opacity" : "icon-opacity",
      opacity,
    );
  }
}

/** Cancel handles of the fade-in timelines, keyed by the map they animate. */
const fadeCancels = new WeakMap<MapLibreMap, () => void>();

/** Stops the fade-in running on `map`, if any. A stale timeline that outlived
 *  its mount would otherwise keep writing opacity (and leave the map latched). */
export function cancelOverviewFadeIn(map: MapLibreMap): void {
  fadeCancels.get(map)?.();
  fadeCancels.delete(map);
}

/** Runs the 0→1 fade-in on a fixed 25 ms timer (immune to rAF starvation).
 *  `onDone` fires on completion. The caller zeroes first via
 *  writeOverviewOpacity(map, 0) — so freshly created layers never paint a
 *  full-opacity frame. A newer call on the same map supersedes the running
 *  timeline: the mount that owns the layers now must still see its fade.
 *  Returns the handle that cancels this timeline. */
export function animateOverviewFadeIn(
  map: MapLibreMap,
  onDone?: () => void,
): () => void {
  cancelOverviewFadeIn(map);
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    if (fadeCancels.get(map) === cancel) fadeCancels.delete(map);
  };
  fadeCancels.set(map, cancel);
  writeOverviewOpacity(map, 0);
  const start = performance.now();
  const step = () => {
    if (cancelled) return;
    const t = Math.max(
      0,
      Math.min(1, (performance.now() - start) / OVERVIEW_FADE_MS),
    );
    writeOverviewOpacity(map, t);
    if (t < 1) {
      setTimeout(step, 25);
    } else {
      cancel();
      onDone?.();
    }
  };
  step();
  return cancel;
}

export interface OverviewRoute {
  routeId: string;
  name: string;
  color: string | null;
  /** Base direction polyline (admin-plotted direction). */
  polyline: GeoLineString | null;
  /** Derived return direction polyline (may be null for legacy single directions). */
  returnPolyline: GeoLineString | null;
  stops: OverviewRouteEntity["stops"];
}

/** Frames a clicked route in the region the focus layout leaves visible. */
export function fitToOverview(
  map: MapLibreMap,
  overview: OverviewRoute,
  padding: CameraPadding,
) {
  const points: [number, number][] = [
    ...(overview.polyline?.coordinates ?? []),
    ...overview.stops.map((stop) => stop.location.coordinates),
  ];
  if (points.length === 0) return;
  const bounds = points.reduce(
    (acc, [lng, lat]) => {
      acc[0][0] = Math.min(acc[0][0], lng);
      acc[0][1] = Math.min(acc[0][1], lat);
      acc[1][0] = Math.max(acc[1][0], lng);
      acc[1][1] = Math.max(acc[1][1], lat);
      return acc;
    },
    [
      [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
    ] as [[number, number], [number, number]],
  );
  // The route is being focused, so frame it against the focus layout's
  // visible region, not the overview layout that is still on screen.
  map.setPadding(padding);
  map.fitBounds(bounds, { maxZoom: 14.5, duration: 500 });
}
