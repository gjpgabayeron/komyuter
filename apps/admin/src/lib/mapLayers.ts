import { useEffect, useRef } from "react";
import type {
  ExpressionSpecification,
  GeoJSONSource,
  LayerSpecification,
  Map as MapLibreMap,
} from "maplibre-gl";
import type { GeoLineString } from "@komyuter/shared";

/**
 * Shared imperative MapLibre line-drawing lifecycle for the plotting
 * (`RouteLines`) and overview (`RouteOverviewLayer`) renderers — one source of
 * truth so both pipelines behave identically and reliably.
 *
 * Perf-audit fixes this addresses:
 * - "no render until interaction": the old code gated every draw on
 *   `map.isStyleLoaded()` and relied on `load`/`styledata` re-firing. With a
 *   vector style that stays "not loaded" for a long time, data arriving in
 *   that window could never be drawn. `useDrawWhenReady` marks the draw
 *   DIRTY and retries on `load`/`styledata`/`idle` until the first success.
 * - perpetual idle→setData loop: `idle` only re-ticks when a draw is still
 *   dirty (or layers were just rebuilt), and callers skip `setData` when the
 *   content signature is unchanged — so settled maps stop redrawing.
 * - style reloads destroy runtime layers: `load`/`styledata` invalidate the
 *   "ensured" flag so the source/layers are rebuilt and the data redrawn.
 */

/** Ensures a GeoJSON source exists under `id`; returns true once present. */
export function ensureGeoJsonSource(map: MapLibreMap, id: string): boolean {
  if (!map.getSource(id)) {
    map.addSource(id, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
  }
  return true;
}

/** Pushes features into a GeoJSON source (no-op when the source is missing). */
export function setSourceData(
  map: MapLibreMap,
  sourceId: string,
  features: readonly {
    type: "Feature";
    properties: Record<string, unknown>;
    geometry: GeoLineString;
  }[],
): void {
  (map.getSource(sourceId) as GeoJSONSource | undefined)?.setData({
    type: "FeatureCollection",
    features,
  } as Parameters<GeoJSONSource["setData"]>[0]);
}

/** Builds a basic line layer spec with a kind/direction filter. */
export function lineLayerSpec(
  id: string,
  opts: {
    source: string;
    filter: ExpressionSpecification;
    color: ExpressionSpecification;
    width: number;
    dasharray?: number[];
    opacity?: ExpressionSpecification | number;
  },
): LayerSpecification {
  return {
    id,
    type: "line",
    source: opts.source,
    filter: opts.filter,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": opts.color,
      "line-width": opts.width,
      ...(opts.dasharray ? { "line-dasharray": opts.dasharray } : {}),
      ...(opts.opacity !== undefined ? { "line-opacity": opts.opacity } : {}),
    },
  };
}

/**
 * Canonical bottom→top stacking order of the editor's line layers. Every
 * layer group re-asserts this order after an ensure, so the stacking no longer
 * depends on which component happened to create its layers first (or on a
 * style reload re-adding them in a different order).
 */
export const MAP_LAYER_ORDER: readonly string[] = [
  "route-line-connecting",
  "route-line-draft",
  "route-line-replaced",
  "detour-line",
  "detour-draft-line",
  "restriction-band",
  "restriction-band-selected",
  "restriction-line",
  "restriction-draft-band",
  "restriction-draft-line",
];

/**
 * Reorders the layers of `order` that exist on the map so their relative
 * stacking matches `order` (bottom→top). Layers not named in `order` are left
 * exactly where they are: each moved layer is placed immediately after the
 * previous existing layer of the order, never on top of the whole style.
 */
export function applyLayerOrder(
  map: MapLibreMap,
  order: readonly string[] = MAP_LAYER_ORDER,
): void {
  const ids = (map.getStyle()?.layers ?? []).map((layer) => layer.id);
  let anchor: string | null = null;
  for (const id of order) {
    const index = ids.indexOf(id);
    if (index === -1) continue;
    if (anchor === null) {
      anchor = id;
      continue;
    }
    const anchorIndex = ids.indexOf(anchor);
    if (anchorIndex < index) {
      anchor = id;
      continue;
    }
    map.moveLayer(id, ids[anchorIndex + 1]);
    ids.splice(index, 1);
    ids.splice(ids.indexOf(anchor) + 1, 0, id);
    anchor = id;
  }
}

/**
 * A declarative set of sources and layers one component owns on the map.
 * `useLayerGroup` creates the sources and layers, applies data through
 * `apply` only when `signature` changed, keeps the canonical stacking order,
 * and removes the owned layers and sources on unmount (MapLibre keeps them
 * after React unmounts).
 */
export interface LayerGroup {
  /** GeoJSON source ids this group owns. */
  sources: readonly string[];
  /** Layers this group owns, in bottom→top order. */
  layers: readonly LayerSpecification[];
  /** Re-run the ensure/apply cycle when any of these change. */
  deps: readonly unknown[];
  /** Content signature: `apply` runs only when it changes. */
  signature: () => unknown;
  /** Pushes feature data into the owned sources. */
  apply: (map: MapLibreMap) => void;
  /** When false the group removes its layers and sources. */
  enabled?: boolean;
}

function removeOwnedLayers(
  map: MapLibreMap,
  owned: { sources: string[]; layers: string[] },
): void {
  for (const id of owned.layers) if (map.getLayer(id)) map.removeLayer(id);
  for (const id of owned.sources) if (map.getSource(id)) map.removeSource(id);
}

/**
 * Draws one component's layer group through the shared lifecycle. Built on
 * `useDrawWhenReady`, so the style-reload and idle-loop behaviour is the same
 * as the low-level primitive.
 */
export function useLayerGroup(
  map: MapLibreMap | undefined,
  group: LayerGroup,
): void {
  const groupRef = useRef(group);
  groupRef.current = group;
  const ownedRef = useRef<{ sources: string[]; layers: string[] }>({
    sources: [],
    layers: [],
  });
  // Bumped whenever the ensure had to (re)create something, so a re-created
  // empty source is always redrawn even when the content signature is equal.
  const rebuildRef = useRef(0);
  const sigCacheRef = useRef<{
    raw: unknown;
    rebuild: number;
    value: unknown;
  } | null>(null);
  const layerIds = group.layers.map((layer) => layer.id);

  useEffect(() => {
    if (!map) return;
    return () => {
      removeOwnedLayers(map, ownedRef.current);
      ownedRef.current = { sources: [], layers: [] };
    };
  }, [map]);

  // A disabled group takes its layers off the map; re-enabling recreates them
  // (the tick notices the missing layers and re-ensures).
  useEffect(() => {
    if (!map || group.enabled !== false) return;
    removeOwnedLayers(map, ownedRef.current);
    ownedRef.current = { sources: [], layers: [] };
  }, [map, group.enabled]);

  useDrawWhenReady(
    map,
    [group.enabled ?? true, ...group.deps],
    () => {
      if (!map) return false;
      const current = groupRef.current;
      if (current.enabled === false) {
        removeOwnedLayers(map, ownedRef.current);
        ownedRef.current = { sources: [], layers: [] };
        return false;
      }
      let rebuilt = false;
      for (const id of current.sources) {
        if (!map.getSource(id)) rebuilt = true;
        ensureGeoJsonSource(map, id);
      }
      for (const spec of current.layers) {
        if (!map.getLayer(spec.id)) {
          map.addLayer(spec);
          rebuilt = true;
        }
      }
      if (rebuilt) rebuildRef.current += 1;
      ownedRef.current = {
        sources: [...current.sources],
        layers: current.layers.map((layer) => layer.id),
      };
      applyLayerOrder(map);
      return true;
    },
    () => {
      const raw = groupRef.current.signature();
      const rebuild = rebuildRef.current;
      const cache = sigCacheRef.current;
      if (cache && cache.raw === raw && cache.rebuild === rebuild) {
        return cache.value;
      }
      const value = { raw, rebuild };
      sigCacheRef.current = { raw, rebuild, value };
      return value;
    },
    () => {
      if (map) groupRef.current.apply(map);
    },
    layerIds,
  );
}

/**
 * Runs `ensure` (create source/layers; returns true when present) and, when
 * the content signature changed, `apply` (setData) — whenever `deps` change
 * or the map becomes drawable, retrying until the first successful draw.
 * `idle` re-ticks only while dirty, so a settled map does not redraw in a
 * loop. On a style (re)load the source/layers are destroyed: `invalidate`
 * resets the signature so `apply` always runs after a rebuild.
 */
export function useDrawWhenReady(
  map: MapLibreMap | undefined,
  deps: unknown[],
  ensure: () => boolean,
  signature: () => unknown,
  apply: () => void,
  layerIds?: readonly string[],
): void {
  const ensureRef = useRef(ensure);
  ensureRef.current = ensure;
  const signatureRef = useRef(signature);
  signatureRef.current = signature;
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const layerIdsRef = useRef(layerIds);
  layerIdsRef.current = layerIds;
  const ensuredRef = useRef(false);
  const dirtyRef = useRef(false);
  const lastSignature = useRef<unknown>(null);

  useEffect(() => {
    if (!map) return;
    const tick = () => {
      if (!map.isStyleLoaded()) return;
      // Layers removed outside a style reload (a group disabled itself, or a
      // sibling teardown took them) must be rebuilt on the next tick.
      const ids = layerIdsRef.current;
      if (
        ensuredRef.current &&
        ids &&
        ids.length > 0 &&
        !ids.every((id) => map.getLayer(id))
      ) {
        ensuredRef.current = false;
        dirtyRef.current = true;
        lastSignature.current = null;
      }
      if (!ensuredRef.current) {
        ensuredRef.current = ensureRef.current();
      }
      if (ensuredRef.current && dirtyRef.current) {
        const signatureValue = signatureRef.current();
        if (signatureValue !== lastSignature.current) {
          lastSignature.current = signatureValue;
          applyRef.current();
        }
        dirtyRef.current = false;
      }
    };
    const invalidate = () => {
      // A style (re)load destroys runtime layers — rebuild AND force a
      // redraw even if the content signature is unchanged.
      ensuredRef.current = false;
      dirtyRef.current = true;
      lastSignature.current = null;
      tick();
    };
    const onStyledata = () => {
      // `styledata` fires for ANY style update — including the crossfade's
      // per-frame setPaintProperty calls. Only a style RELOAD (or explicit
      // layer removal) destroys our layers, so resetting the signature here
      // unconditionally made every fade frame force a full redraw (transition
      // stutter). Detect destruction via the caller's layer ids: layers gone
      // ⇒ invalidate; layers present ⇒ paint-only update, leave it alone.
      // NOTE: no isStyleLoaded() gate — it OSCILLATES during transitions
      // (paint churn), so gating here starves the retry path.
      const ids = layerIdsRef.current;
      if (ids && ids.length > 0 && ids.every((id) => map.getLayer(id))) {
        // Layers intact: paint-only update (fades) — never invalidate, just
        // ensure the source if somehow missing.
        if (!ensuredRef.current) {
          ensuredRef.current = ensureRef.current();
        }
        return;
      }
      invalidate();
    };
    dirtyRef.current = true;
    tick();
    // Ensure-retry safety net: the event-driven path (idle/load/styledata)
    // can stall while the style flaps and the map never settles to idle
    // (transition paint churn) — poll a bounded number of frames so the
    // source/layers are built shortly after the style becomes drawable.
    let ensureRetries = 0;
    const retryEnsure = () => {
      if (ensuredRef.current) return;
      if (map.isStyleLoaded()) {
        ensuredRef.current = ensureRef.current();
        if (ensuredRef.current && dirtyRef.current) tick();
        return;
      }
      if (ensureRetries++ < 150) requestAnimationFrame(retryEnsure);
    };
    retryEnsure();
    map.on("load", invalidate);
    map.on("styledata", onStyledata);
    map.on("idle", tick);
    return () => {
      map.off("load", invalidate);
      map.off("styledata", onStyledata);
      map.off("idle", tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, ...deps]);
}
