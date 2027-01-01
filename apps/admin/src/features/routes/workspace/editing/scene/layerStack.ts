/**
 * The declared map layer stack (ADR-0039 §7).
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
  /** Ascending — lower is drawn first (bottom). */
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
 * bottom→top order, now carrying their source and kind.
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
