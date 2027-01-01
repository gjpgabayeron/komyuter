import { describe, expect, it, vi } from "vitest";
import type { Map as MapLibreMap } from "maplibre-gl";
import type { GeoLineString } from "@komyuter/shared";
import {
  buildMapLayers,
  COMMITTED_SOURCES,
  MapRenderController,
  PREVIEW_SOURCES,
  type RenderScheduler,
  type Scene,
  type SceneFeature,
} from "@/features/routes/workspace/editing";

class FakeMap {
  sources = new Map<
    string,
    { data: unknown; calls: number; setData: (data: unknown) => void }
  >();
  layers: Array<{ id: string }> = [];
  handlers = new Map<string, Set<() => void>>();
  styleLoaded = true;

  getStyle() {
    return { layers: this.layers };
  }
  isStyleLoaded() {
    return this.styleLoaded;
  }
  getSource(id: string) {
    return this.sources.get(id);
  }
  addSource(id: string, spec: { data: unknown }) {
    const entry = {
      data: spec.data,
      calls: 0,
      setData: (data: unknown) => {
        entry.data = data;
        entry.calls += 1;
      },
    };
    this.sources.set(id, entry);
  }
  removeSource(id: string) {
    this.sources.delete(id);
  }
  getLayer(id: string) {
    return this.layers.find((layer) => layer.id === id);
  }
  addLayer(spec: { id: string }) {
    this.layers.push({ id: spec.id });
  }
  removeLayer(id: string) {
    this.layers = this.layers.filter((layer) => layer.id !== id);
  }
  moveLayer(id: string, beforeId?: string) {
    const index = this.layers.findIndex((layer) => layer.id === id);
    if (index === -1) return;
    const [layer] = this.layers.splice(index, 1);
    if (beforeId === undefined) {
      this.layers.push(layer!);
      return;
    }
    const beforeIndex = this.layers.findIndex((entry) => entry.id === beforeId);
    if (beforeIndex === -1) {
      this.layers.push(layer!);
      return;
    }
    this.layers.splice(beforeIndex, 0, layer!);
  }
  on(event: string, handler: () => void) {
    const set = this.handlers.get(event) ?? new Set();
    set.add(handler);
    this.handlers.set(event, set);
  }
  off(event: string, handler: () => void) {
    this.handlers.get(event)?.delete(handler);
  }
  fire(event: string) {
    for (const handler of this.handlers.get(event) ?? []) handler();
  }
  dropRuntime() {
    this.layers = [];
    this.sources.clear();
  }
  layerIds() {
    return this.layers.map((layer) => layer.id);
  }
  dataOf(id: string) {
    return this.sources.get(id)?.data as
      { features: SceneFeature[] } | undefined;
  }
  calls(id: string) {
    return this.sources.get(id)?.calls ?? 0;
  }
}

function asMap(fake: FakeMap): MapLibreMap {
  return fake as unknown as MapLibreMap;
}

function makeScheduler() {
  const queue: Array<{ id: number; callback: () => void }> = [];
  let nextId = 1;
  const scheduler: RenderScheduler = {
    schedule: (callback) => {
      const id = nextId++;
      queue.push({ id, callback });
      return id;
    },
    cancel: (id) => {
      const index = queue.findIndex((entry) => entry.id === id);
      if (index >= 0) queue.splice(index, 1);
    },
  };
  const run = () => {
    const pending = queue.splice(0);
    for (const entry of pending) entry.callback();
  };
  return { scheduler, run, pending: () => queue.length };
}

const POLYLINE: GeoLineString = {
  type: "LineString",
  coordinates: [
    [122.5, 10.7],
    [122.51, 10.71],
  ],
};

function feature(kind: string): SceneFeature {
  return {
    type: "Feature",
    properties: { kind, color: "#111111" },
    geometry: POLYLINE,
  };
}

const NO_FEATURES: SceneFeature[] = [];

interface SceneOverrides {
  readonly route?: SceneFeature[];
  readonly restriction?: SceneFeature[];
  readonly routeId?: string | null;
}

function makeScene(overrides: SceneOverrides = {}): Scene {
  const routeFeatures = overrides.route ?? NO_FEATURES;
  const committed: Record<
    string,
    { revision: readonly unknown[]; features: readonly SceneFeature[] }
  > = {};
  const preview: Record<
    string,
    { revision: readonly unknown[]; features: readonly SceneFeature[] }
  > = {};
  for (const id of Object.values(COMMITTED_SOURCES)) {
    committed[id] = { revision: [null], features: NO_FEATURES };
  }
  for (const id of Object.values(PREVIEW_SOURCES)) {
    preview[id] = { revision: [null], features: NO_FEATURES };
  }
  committed[COMMITTED_SOURCES.routeLines] = {
    revision: [routeFeatures],
    features: routeFeatures,
  };
  if (overrides.restriction) {
    committed[COMMITTED_SOURCES.restrictionBands] = {
      revision: [overrides.restriction],
      features: overrides.restriction,
    };
  }
  return {
    committed,
    preview,
    context: { routeId: overrides.routeId ?? "route-1" },
  };
}

function harness() {
  const fake = new FakeMap();
  const scheduler = makeScheduler();
  const fadeIn = vi.fn();
  const fadeOut = vi.fn(() => vi.fn());
  const controller = new MapRenderController(asMap(fake), {
    scheduler: scheduler.scheduler,
    fadeIn,
    fadeOut,
  });
  return { fake, scheduler, fadeIn, fadeOut, controller };
}

describe("MapRenderController", () => {
  it("creates the declared sources and layers in stack order", () => {
    const { fake, scheduler, controller } = harness();
    scheduler.run();
    expect(fake.layerIds()).toEqual(buildMapLayers().map((layer) => layer.id));
    expect([...fake.sources.keys()].sort()).toEqual(
      [
        ...Object.values(COMMITTED_SOURCES),
        ...Object.values(PREVIEW_SOURCES),
      ].sort(),
    );
    controller.dispose();
  });

  it("applies a source only when its revision references change", () => {
    const { fake, scheduler, controller } = harness();
    scheduler.run();
    const routeFeatures = [feature("draft")];
    const restrictionFeatures = [feature("restriction")];
    const first = makeScene({
      route: routeFeatures,
      restriction: restrictionFeatures,
    });
    controller.setScene(first);
    scheduler.run();
    expect(fake.calls(COMMITTED_SOURCES.routeLines)).toBe(1);
    expect(fake.calls(COMMITTED_SOURCES.restrictionBands)).toBe(1);
    expect(fake.dataOf(COMMITTED_SOURCES.routeLines)?.features).toEqual(
      routeFeatures,
    );

    controller.setScene(first);
    scheduler.run();
    expect(fake.calls(COMMITTED_SOURCES.routeLines)).toBe(1);
    expect(fake.calls(COMMITTED_SOURCES.restrictionBands)).toBe(1);

    const second = makeScene({
      route: routeFeatures,
      restriction: [feature("restriction")],
    });
    controller.setScene(second);
    scheduler.run();
    expect(fake.calls(COMMITTED_SOURCES.routeLines)).toBe(1);
    expect(fake.calls(COMMITTED_SOURCES.restrictionBands)).toBe(2);
    controller.dispose();
  });

  it("coalesces several setScene calls into one frame", () => {
    const { fake, scheduler, controller } = harness();
    scheduler.run();
    controller.setScene(makeScene({ route: [feature("draft")] }));
    const latest = [feature("draft"), feature("replaced")];
    controller.setScene(makeScene({ route: latest }));
    scheduler.run();
    expect(fake.calls(COMMITTED_SOURCES.routeLines)).toBe(1);
    expect(fake.dataOf(COMMITTED_SOURCES.routeLines)?.features).toEqual(latest);
    controller.dispose();
  });

  it("re-creates layers and redraws everything after a style reload", () => {
    const { fake, scheduler, controller } = harness();
    scheduler.run();
    const routeFeatures = [feature("draft")];
    controller.setScene(makeScene({ route: routeFeatures }));
    scheduler.run();
    fake.dropRuntime();
    fake.fire("styledata");
    scheduler.run();
    expect(fake.layerIds()).toEqual(buildMapLayers().map((layer) => layer.id));
    expect(fake.dataOf(COMMITTED_SOURCES.routeLines)?.features).toEqual(
      routeFeatures,
    );
    expect(fake.calls(COMMITTED_SOURCES.routeLines)).toBe(1);
    controller.dispose();
  });

  it("does not redraw on a paint-only styledata when the layers are intact", () => {
    const { fake, scheduler, controller } = harness();
    scheduler.run();
    controller.setScene(makeScene({ route: [feature("draft")] }));
    scheduler.run();
    const calls = fake.calls(COMMITTED_SOURCES.routeLines);
    fake.fire("styledata");
    scheduler.run();
    expect(fake.calls(COMMITTED_SOURCES.routeLines)).toBe(calls);
    controller.dispose();
  });

  it("retries while the style is not loaded and creates layers once it is", () => {
    const fake = new FakeMap();
    fake.styleLoaded = false;
    const scheduler = makeScheduler();
    const controller = new MapRenderController(asMap(fake), {
      scheduler: scheduler.scheduler,
      fadeIn: vi.fn(),
      fadeOut: vi.fn(() => vi.fn()),
    });
    scheduler.run();
    expect(fake.layers).toHaveLength(0);
    expect(scheduler.pending()).toBeGreaterThan(0);
    fake.styleLoaded = true;
    scheduler.run();
    expect(fake.layerIds()).toEqual(buildMapLayers().map((layer) => layer.id));
    controller.dispose();
  });

  it("removes its layers and sources and detaches on dispose", () => {
    const { fake, scheduler, controller } = harness();
    scheduler.run();
    controller.setScene(makeScene({ route: [feature("draft")] }));
    scheduler.run();
    controller.dispose();
    expect(fake.layers).toHaveLength(0);
    expect(fake.sources.size).toBe(0);
    controller.setScene(makeScene({ route: [feature("draft")] }));
    scheduler.run();
    expect(fake.layers).toHaveLength(0);
    fake.fire("load");
    expect(fake.layers).toHaveLength(0);
  });
});

describe("MapRenderController draft fade", () => {
  it("fades the draft line in once per route and out when it disappears", () => {
    const { fake, scheduler, fadeIn, fadeOut, controller } = harness();
    scheduler.run();
    const draft = [feature("draft")];
    controller.setScene(makeScene({ route: draft, routeId: "route-1" }));
    scheduler.run();
    expect(fadeIn).toHaveBeenCalledTimes(1);
    expect(fadeIn).toHaveBeenCalledWith(expect.anything(), [
      { id: "route-line-draft", prop: "line-opacity" },
    ]);

    controller.setScene(
      makeScene({ route: [feature("draft")], routeId: "route-1" }),
    );
    scheduler.run();
    expect(fadeIn).toHaveBeenCalledTimes(1);

    const empty = makeScene({ route: NO_FEATURES, routeId: "route-1" });
    controller.setScene(empty);
    scheduler.run();
    expect(fadeOut).toHaveBeenCalledTimes(1);
    // The previous geometry is pinned while the fade runs.
    expect(fake.dataOf(COMMITTED_SOURCES.routeLines)?.features).toHaveLength(1);

    const onDone = (fadeOut.mock.calls[0] as unknown[])[3] as () => void;
    onDone();
    expect(fake.dataOf(COMMITTED_SOURCES.routeLines)?.features).toEqual([]);
    controller.dispose();
  });

  it("cancels the fade and draws again when the draft returns", () => {
    const { fake, scheduler, fadeIn, fadeOut, controller } = harness();
    scheduler.run();
    const cancel = vi.fn();
    fadeOut.mockReturnValue(cancel);
    controller.setScene(
      makeScene({ route: [feature("draft")], routeId: "route-1" }),
    );
    scheduler.run();
    controller.setScene(makeScene({ route: NO_FEATURES, routeId: "route-1" }));
    scheduler.run();
    expect(fadeOut).toHaveBeenCalledTimes(1);

    const returned = [feature("draft"), feature("replaced")];
    controller.setScene(makeScene({ route: returned, routeId: "route-1" }));
    scheduler.run();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fake.dataOf(COMMITTED_SOURCES.routeLines)?.features).toEqual(
      returned,
    );
    expect(fadeIn).toHaveBeenCalledTimes(2);
    controller.dispose();
  });
});
