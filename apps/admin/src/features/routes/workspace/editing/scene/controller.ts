import type { Map as MapLibreMap } from "maplibre-gl";
import {
  applyLayerOrder,
  ensureGeoJsonSource,
  setSourceData,
} from "@/lib/mapLayers";
import { fadeLineLayers, fadeOutLayers, mapIsUsable } from "@/lib/overviewFade";
import { DRAFT_FADE_OUT_MS } from "@/features/routes/map/constants";
import { COMMITTED_SOURCES, PREVIEW_SOURCES } from "./layerStack";
import { buildMapLayers, type MapLayerSpec } from "./layerSpecs";
import type { Scene, SceneFeature } from "./scene";

/**
 * The map render controller (ADR-0039 §7).
 *
 * One controller per map, created once and disposed with the map. It owns the
 * declared layer stack and the scene's sources: creates them, re-creates them
 * after a style reload (style epoch), applies source data only when a source's
 * revision references changed, and pushes at most one `setData` per dirty
 * source per frame. Paint-only animations (the draft line's fade-in and
 * crossfade-out) run outside the ensure/apply cycle and are cancelled on
 * dispose.
 */
export interface RenderScheduler {
  schedule(callback: () => void): number;
  cancel(handle: number): void;
}

const defaultScheduler: RenderScheduler = {
  schedule: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle),
};

export interface MapRenderControllerOptions {
  /** Defaults to the declared `LAYER_STACK` with its MapLibre specs. */
  readonly layers?: readonly MapLayerSpec[];
  readonly scheduler?: RenderScheduler;
  readonly fadeIn?: typeof fadeLineLayers;
  readonly fadeOut?: typeof fadeOutLayers;
}

const ROUTE_SOURCE = COMMITTED_SOURCES.routeLines;
const DRAFT_LAYER = "route-line-draft";
const MAX_ENSURE_RETRIES = 150;

function sameRevision(
  previous: readonly unknown[] | undefined,
  next: readonly unknown[],
): boolean {
  if (!previous || previous.length !== next.length) return false;
  for (let index = 0; index < next.length; index++) {
    if (previous[index] !== next[index]) return false;
  }
  return true;
}

function hasDraftFeature(features: readonly SceneFeature[]): boolean {
  return features.some((feature) => {
    const kind = feature.properties.kind;
    return kind === "draft" || kind === "replaced";
  });
}

export class MapRenderController {
  private readonly map: MapLibreMap;
  private readonly layers: readonly MapLayerSpec[];
  private readonly layerIds: readonly string[];
  private readonly sourceIds: readonly string[];
  private readonly scheduler: RenderScheduler;
  private readonly fadeIn: typeof fadeLineLayers;
  private readonly fadeOut: typeof fadeOutLayers;
  private readonly onLoad: () => void;
  private readonly onStyleData: () => void;
  private readonly onIdle: () => void;

  private scene: Scene | null = null;
  private ensured = false;
  private disposed = false;
  private tickHandle: number | null = null;
  private retryHandle: number | null = null;
  private retryFrames = 0;
  private readonly lastRevision = new Map<string, readonly unknown[]>();
  private readonly lastFeatures = new Map<string, readonly SceneFeature[]>();
  private draftFadeOut = false;
  private fadeCancel: (() => void) | null = null;
  private draftFadedRoute: string | null = null;

  constructor(map: MapLibreMap, options: MapRenderControllerOptions = {}) {
    this.map = map;
    this.layers = options.layers ?? buildMapLayers();
    this.layerIds = this.layers.map((layer) => layer.id);
    this.sourceIds = [
      ...Object.values(COMMITTED_SOURCES),
      ...Object.values(PREVIEW_SOURCES),
    ];
    this.scheduler = options.scheduler ?? defaultScheduler;
    this.fadeIn = options.fadeIn ?? fadeLineLayers;
    this.fadeOut = options.fadeOut ?? fadeOutLayers;
    this.onLoad = () => this.invalidate();
    this.onStyleData = () => this.handleStyleData();
    this.onIdle = () => this.tick();
    map.on("load", this.onLoad);
    map.on("styledata", this.onStyleData);
    map.on("idle", this.onIdle);
    this.scheduleTick();
  }

  /** Publishes the latest scene; the flush is coalesced into one frame. */
  setScene(scene: Scene): void {
    if (this.disposed) return;
    this.scene = scene;
    this.scheduleTick();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.tickHandle !== null) this.scheduler.cancel(this.tickHandle);
    if (this.retryHandle !== null) this.scheduler.cancel(this.retryHandle);
    this.tickHandle = null;
    this.retryHandle = null;
    this.fadeCancel?.();
    this.fadeCancel = null;
    this.map.off("load", this.onLoad);
    this.map.off("styledata", this.onStyleData);
    this.map.off("idle", this.onIdle);
    if (mapIsUsable(this.map)) {
      for (const layer of [...this.layers].reverse()) {
        if (this.map.getLayer(layer.id)) this.map.removeLayer(layer.id);
      }
      for (const sourceId of this.sourceIds) {
        if (this.map.getSource(sourceId)) this.map.removeSource(sourceId);
      }
    }
    this.scene = null;
    this.lastRevision.clear();
    this.lastFeatures.clear();
  }

  private scheduleTick(): void {
    if (this.disposed || this.tickHandle !== null) return;
    this.tickHandle = this.scheduler.schedule(() => {
      this.tickHandle = null;
      this.tick();
    });
  }

  private tick(): void {
    if (this.disposed || !mapIsUsable(this.map)) return;
    if (!this.map.isStyleLoaded()) {
      this.scheduleRetry();
      return;
    }
    if (!this.ensured) this.ensured = this.ensureLayers();
    if (this.ensured) this.flush();
  }

  private scheduleRetry(): void {
    if (this.retryHandle !== null || this.retryFrames >= MAX_ENSURE_RETRIES) {
      return;
    }
    this.retryFrames += 1;
    this.retryHandle = this.scheduler.schedule(() => {
      this.retryHandle = null;
      this.tick();
    });
  }

  private ensureLayers(): boolean {
    let rebuilt = false;
    for (const sourceId of this.sourceIds) {
      if (!this.map.getSource(sourceId)) {
        ensureGeoJsonSource(this.map, sourceId);
        rebuilt = true;
      }
    }
    for (const layer of this.layers) {
      if (!this.map.getLayer(layer.id)) {
        this.map.addLayer(layer.spec);
        rebuilt = true;
      }
    }
    if (rebuilt) {
      // A style reload or a fresh map: everything is redrawn from the scene.
      this.lastRevision.clear();
      this.lastFeatures.clear();
      this.retryFrames = 0;
    }
    applyLayerOrder(this.map, this.layerIds);
    return true;
  }

  private handleStyleData(): void {
    if (this.disposed || !mapIsUsable(this.map)) return;
    const intact =
      this.layerIds.length > 0 &&
      this.layerIds.every((id) => this.map.getLayer(id));
    if (intact) {
      // Paint-only update (fades) or a sibling's layer change: never
      // invalidate, just keep the stack ordered and the sources present.
      if (!this.ensured) {
        this.ensured = this.ensureLayers();
        this.scheduleTick();
      } else {
        applyLayerOrder(this.map, this.layerIds);
      }
      return;
    }
    this.invalidate();
  }

  private invalidate(): void {
    this.ensured = false;
    this.lastRevision.clear();
    this.lastFeatures.clear();
    this.retryFrames = 0;
    this.tick();
  }

  private flush(): void {
    const scene = this.scene;
    if (!scene) return;
    const entries: Array<[string, Scene["committed"][string]]> = [
      ...Object.entries(scene.committed),
      ...Object.entries(scene.preview),
    ];
    for (const [sourceId, entry] of entries) {
      if (sameRevision(this.lastRevision.get(sourceId), entry.revision)) {
        continue;
      }
      if (sourceId === ROUTE_SOURCE) {
        const nextHasDraft = hasDraftFeature(entry.features);
        if (this.draftFadeOut && !nextHasDraft) continue;
        if (this.draftFadeOut) {
          // The draft returned mid fade-out: abort the fade and draw it.
          this.draftFadeOut = false;
          this.fadeCancel?.();
          this.fadeCancel = null;
          this.draftFadedRoute = null;
        }
        const previousFeatures = this.lastFeatures.get(sourceId) ?? [];
        if (
          !nextHasDraft &&
          hasDraftFeature(previousFeatures) &&
          !this.draftFadeOut
        ) {
          // Crossfade-out: pin the previous geometry until the fade ends,
          // then clear the source (see `startDraftFadeOut`).
          this.startDraftFadeOut();
          this.lastRevision.set(sourceId, entry.revision);
          continue;
        }
      }
      setSourceData(this.map, sourceId, entry.features);
      this.lastRevision.set(sourceId, entry.revision);
      this.lastFeatures.set(sourceId, entry.features);
      if (sourceId === ROUTE_SOURCE) {
        this.maybeFadeInDraft(scene, entry.features);
      }
    }
  }

  private maybeFadeInDraft(
    scene: Scene,
    features: readonly SceneFeature[],
  ): void {
    if (!hasDraftFeature(features)) return;
    const routeId = scene.context.routeId;
    if (routeId === null || this.draftFadedRoute === routeId) return;
    this.draftFadedRoute = routeId;
    this.fadeIn(this.map, [{ id: DRAFT_LAYER, prop: "line-opacity" }]);
  }

  private startDraftFadeOut(): void {
    this.draftFadeOut = true;
    this.draftFadedRoute = null;
    this.fadeCancel = this.fadeOut(
      this.map,
      [{ id: DRAFT_LAYER, prop: "line-opacity" }],
      DRAFT_FADE_OUT_MS,
      () => {
        this.draftFadeOut = false;
        this.fadeCancel = null;
        if (this.disposed || !mapIsUsable(this.map)) return;
        const current = this.scene?.committed[ROUTE_SOURCE];
        if (!current) return;
        if (hasDraftFeature(current.features)) {
          setSourceData(this.map, ROUTE_SOURCE, current.features);
          this.lastRevision.set(ROUTE_SOURCE, current.revision);
          this.lastFeatures.set(ROUTE_SOURCE, current.features);
          if (this.scene) this.maybeFadeInDraft(this.scene, current.features);
          return;
        }
        // The route is still closed: clear the faded geometry.
        setSourceData(this.map, ROUTE_SOURCE, []);
        this.lastFeatures.set(ROUTE_SOURCE, []);
      },
    );
  }
}
