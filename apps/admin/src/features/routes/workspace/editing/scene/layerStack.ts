import type { Map as MapLibreMap } from "maplibre-gl";
/**
 * The declared map layer stack (ADR-0039 Â§7).
 *
 * Adding a layer is one entry here: its source, whether it is committed
 * geometry or a preview, and its stacking priority. The render controller
 * creates the stack in this order and re-creates it after a style reload, so
 * no component keeps its own ordering rule.
 */
export type LayerKind = "committed" | "preview";

export interface LayerDeclaration {
  readonly id: string;
  readonly source: string;
  readonly kind: LayerKind;
  /** Ascending â€” lower is drawn first (bottom). */
  readonly priority: number;
}

/** Sources holding geometry of the working document. */
export const COMMITTED_SOURCES = {
  routeLines: "route-lines",
  detourLines: "detour-lines",
  restrictionBands: "restriction-bands",
} as const;

/** Sources holding gesture/preview geometry that is never in the document. */
export const PREVIEW_SOURCES = {
  routePreview: "pv-route-preview",
  detourDraft: "pv-detour-draft",
  restrictionDraft: "pv-restriction-draft",
  drag: "pv-drag",
  conflict: "pv-conflict",
} as const;

/**
 * Parity with today's `MAP_LAYER_ORDER`: the same layer ids, in the same
 * bottomâ†’top order, now carrying their source and kind.
 */
export const LAYER_STACK: readonly LayerDeclaration[] = [
  {
    id: "route-line-connecting",
    source: PREVIEW_SOURCES.routePreview,
    kind: "preview",
    priority: 10,
  },
  {
    id: "route-line-draft",
    source: COMMITTED_SOURCES.routeLines,
    kind: "committed",
    priority: 20,
  },
  {
    id: "route-line-replaced",
    source: COMMITTED_SOURCES.routeLines,
    kind: "committed",
    priority: 30,
  },
  {
    id: "detour-line",
    source: COMMITTED_SOURCES.detourLines,
    kind: "committed",
    priority: 40,
  },
  {
    id: "detour-draft-line",
    source: PREVIEW_SOURCES.detourDraft,
    kind: "preview",
    priority: 50,
  },
  {
    id: "restriction-band",
    source: COMMITTED_SOURCES.restrictionBands,
    kind: "committed",
    priority: 60,
  },
  {
    id: "restriction-band-selected",
    source: COMMITTED_SOURCES.restrictionBands,
    kind: "committed",
    priority: 70,
  },
  {
    id: "restriction-line",
    source: COMMITTED_SOURCES.restrictionBands,
    kind: "committed",
    priority: 80,
  },
  {
    id: "restriction-draft-band",
    source: PREVIEW_SOURCES.restrictionDraft,
    kind: "preview",
    priority: 90,
  },
  {
    id: "restriction-draft-line",
    source: PREVIEW_SOURCES.restrictionDraft,
    kind: "preview",
    priority: 100,
  },
];

export function orderedLayers(
  stack: readonly LayerDeclaration[] = LAYER_STACK,
): readonly LayerDeclaration[] {
  return [...stack].sort((a, b) => a.priority - b.priority);
}

export function orderedLayerIds(
  stack: readonly LayerDeclaration[] = LAYER_STACK,
): readonly string[] {
  return orderedLayers(stack).map((layer) => layer.id);
}

/**
 * Reorders the layers of `order` that exist on the map so their relative
 * stacking matches `order` (bottom -> top). Layers not named in `order` are
 * left exactly where they are: each moved layer is placed immediately after
 * the previous existing layer of the order, never on top of the whole style.
 */
export function applyLayerOrder(
  map: MapLibreMap,
  order: readonly string[],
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
