// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Map as MapLibreMap } from "maplibre-gl";
import {
  MAP_LAYER_ORDER,
  applyLayerOrder,
  lineLayerSpec,
  useLayerGroup,
  type LayerGroup,
} from "@/lib/mapLayers";

/** Minimal MapLibre stand-in: sources, ordered layers and event handlers. */
class FakeMap {
  sources = new Map<string, { data: unknown }>();
  layers: Array<{ id: string }> = [];
  handlers = new Map<string, Set<() => void>>();
  styleLoaded = true;
  moves: string[] = [];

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
    this.sources.set(id, { data: spec.data });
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
      this.moves.push(id);
      return;
    }
    const beforeIndex = this.layers.findIndex((entry) => entry.id === beforeId);
    if (beforeIndex === -1) {
      this.layers.push(layer!);
      this.moves.push(id);
      return;
    }
    this.layers.splice(beforeIndex, 0, layer!);
    this.moves.push(id);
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
  /** Simulates a style reload: runtime layers and sources are destroyed. */
  dropRuntime() {
    this.layers = [];
    this.sources.clear();
  }
  layerIds() {
    return this.layers.map((layer) => layer.id);
  }
}

function spec(source: string, id: string) {
  return lineLayerSpec(id, {
    source,
    filter: ["==", ["get", "kind"], "draft"],
    color: ["get", "color"],
    width: 4,
  });
}

function asMap(fake: FakeMap): MapLibreMap {
  return fake as unknown as MapLibreMap;
}

describe("MAP_LAYER_ORDER", () => {
  it("stacks route lines beneath detour lines beneath restriction bands", () => {
    const position = (id: string) => MAP_LAYER_ORDER.indexOf(id);
    expect(position("route-line-draft")).toBeLessThan(position("detour-line"));
    expect(position("detour-draft-line")).toBeLessThan(
      position("restriction-band"),
    );
    expect(position("restriction-band")).toBeLessThan(
      position("restriction-draft-line"),
    );
  });
});

describe("applyLayerOrder", () => {
  it("reorders the named layers and leaves unrelated layers in place", () => {
    const fake = new FakeMap();
    fake.layers = [
      { id: "detour-line" },
      { id: "route-line-draft" },
      { id: "unrelated" },
    ];

    applyLayerOrder(asMap(fake));

    expect(fake.layerIds()).toEqual([
      "route-line-draft",
      "detour-line",
      "unrelated",
    ]);
    expect(fake.moves).toEqual(["detour-line"]);
  });

  it("does nothing when the order already matches", () => {
    const fake = new FakeMap();
    fake.layers = [
      { id: "route-line-draft" },
      { id: "detour-line" },
      { id: "restriction-band" },
    ];

    applyLayerOrder(asMap(fake));

    expect(fake.layerIds()).toEqual([
      "route-line-draft",
      "detour-line",
      "restriction-band",
    ]);
    expect(fake.moves).toEqual([]);
  });
});

describe("useLayerGroup", () => {
  function group(overrides: Partial<LayerGroup> = {}): LayerGroup {
    return {
      sources: ["route-lines"],
      layers: [spec("route-lines", "route-line-draft")],
      deps: ["a"],
      signature: () => "sig-a",
      apply: () => {},
      ...overrides,
    };
  }

  it("creates its sources and layers, then applies once per signature", () => {
    const fake = new FakeMap();
    const applied: string[] = [];
    const make = (deps: unknown[], signature: string): LayerGroup => ({
      ...group(),
      deps,
      signature: () => signature,
      apply: () => {
        applied.push(signature);
      },
    });
    const { rerender } = renderHook(
      ({ current }: { current: LayerGroup }) =>
        useLayerGroup(asMap(fake), current),
      { initialProps: { current: make(["a"], "sig-a") } },
    );

    expect(fake.getSource("route-lines")).toBeDefined();
    expect(fake.getLayer("route-line-draft")).toBeDefined();
    expect(applied).toEqual(["sig-a"]);

    // Same deps, same signature: nothing reapplies.
    rerender({ current: make(["a"], "sig-a") });
    expect(applied).toEqual(["sig-a"]);

    // New deps, new signature: applies once.
    rerender({ current: make(["b"], "sig-b") });
    expect(applied).toEqual(["sig-a", "sig-b"]);
  });

  it("rebuilds and redraws after a style reload", () => {
    const fake = new FakeMap();
    const applied: string[] = [];
    const current: LayerGroup = {
      ...group(),
      apply: () => {
        applied.push("apply");
      },
    };
    renderHook(() => useLayerGroup(asMap(fake), current));
    expect(applied).toEqual(["apply"]);

    act(() => {
      fake.dropRuntime();
      fake.fire("styledata");
    });

    expect(fake.getLayer("route-line-draft")).toBeDefined();
    expect(fake.getSource("route-lines")).toBeDefined();
    expect(applied).toEqual(["apply", "apply"]);
  });

  it("keeps the canonical stacking order when another layer was added on top", () => {
    const fake = new FakeMap();
    fake.layers = [{ id: "detour-line" }];
    const current: LayerGroup = {
      ...group(),
      layers: [spec("route-lines", "route-line-draft")],
    };
    renderHook(() => useLayerGroup(asMap(fake), current));

    expect(fake.layerIds()).toEqual(["route-line-draft", "detour-line"]);
  });

  it("removes its own layers and sources on unmount", () => {
    const fake = new FakeMap();
    fake.layers = [{ id: "unrelated" }];
    const { unmount } = renderHook(() => useLayerGroup(asMap(fake), group()));
    expect(fake.getLayer("route-line-draft")).toBeDefined();

    unmount();

    expect(fake.getLayer("route-line-draft")).toBeUndefined();
    expect(fake.getSource("route-lines")).toBeUndefined();
    expect(fake.layerIds()).toEqual(["unrelated"]);
  });

  it("removes its layers and sources while disabled and recreates them when enabled", () => {
    const fake = new FakeMap();
    const make = (enabled: boolean): LayerGroup => ({
      ...group(),
      enabled,
    });
    const { rerender } = renderHook(
      ({ current }: { current: LayerGroup }) =>
        useLayerGroup(asMap(fake), current),
      { initialProps: { current: make(false) } },
    );
    expect(fake.getLayer("route-line-draft")).toBeUndefined();

    rerender({ current: make(true) });
    expect(fake.getLayer("route-line-draft")).toBeDefined();

    rerender({ current: make(false) });
    expect(fake.getLayer("route-line-draft")).toBeUndefined();
    expect(fake.getSource("route-lines")).toBeUndefined();
  });
});
