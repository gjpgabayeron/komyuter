import { describe, expect, it } from "vitest";
import type { Map as MapLibreMap } from "maplibre-gl";
import {
  applyLayerOrder,
  orderedLayerIds,
} from "@/features/routes/workspace/editing";

/** Minimal MapLibre stand-in: ordered layers and the moves they received. */
class FakeMap {
  layers: Array<{ id: string }> = [];
  moves: string[] = [];

  getStyle() {
    return { layers: this.layers };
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
  layerIds() {
    return this.layers.map((layer) => layer.id);
  }
}

function asMap(fake: FakeMap): MapLibreMap {
  return fake as unknown as MapLibreMap;
}

describe("LAYER_STACK order", () => {
  it("stacks route lines beneath detour lines beneath restriction bands", () => {
    const ids = orderedLayerIds();
    const position = (id: string) => ids.indexOf(id);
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
  const ORDER = ["route-line-draft", "detour-line", "restriction-band"];

  it("reorders the named layers and leaves unrelated layers in place", () => {
    const fake = new FakeMap();
    fake.layers = [
      { id: "detour-line" },
      { id: "route-line-draft" },
      { id: "unrelated" },
    ];

    applyLayerOrder(asMap(fake), ORDER);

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

    applyLayerOrder(asMap(fake), ORDER);

    expect(fake.layerIds()).toEqual([
      "route-line-draft",
      "detour-line",
      "restriction-band",
    ]);
    expect(fake.moves).toEqual([]);
  });
});
