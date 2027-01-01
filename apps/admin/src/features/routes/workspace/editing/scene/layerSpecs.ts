import type { LayerSpecification } from "maplibre-gl";
import { lineLayerSpec } from "@/lib/mapLayers";
import {
  DETOUR_DASH,
  DRAFT_LINE,
  PREVIEW_LINE,
} from "@/features/routes/map/constants";
import {
  LAYER_STACK,
  orderedLayers,
  type LayerDeclaration,
} from "./layerStack";

/**
 * The MapLibre specs of the declared layer stack. Specs are static (colors and
 * filters read feature properties), so they are built once per controller and
 * the render controller only ever pushes source data.
 */
export interface MapLayerSpec extends LayerDeclaration {
  readonly spec: LayerSpecification;
}

function specFor(id: string, source: string): LayerSpecification {
  switch (id) {
    case "route-line-connecting":
      return lineLayerSpec(id, {
        source,
        filter: ["==", ["get", "kind"], "connecting"],
        color: ["coalesce", ["get", "color"], PREVIEW_LINE],
        width: 4,
        dasharray: [2, 1],
      });
    case "route-line-draft":
      return lineLayerSpec(id, {
        source,
        filter: ["==", ["get", "kind"], "draft"],
        color: ["coalesce", ["get", "color"], DRAFT_LINE],
        width: 4,
      });
    case "route-line-replaced":
      return lineLayerSpec(id, {
        source,
        filter: ["==", ["get", "kind"], "replaced"],
        color: ["coalesce", ["get", "color"], DRAFT_LINE],
        width: 4,
        dasharray: [...DETOUR_DASH],
        opacity: 0.45,
      });
    case "detour-line":
      return lineLayerSpec(id, {
        source,
        filter: ["==", "kind", "detour"],
        color: ["get", "color"],
        width: 4,
        dasharray: [...DETOUR_DASH],
        // Literal opacity (not a data-driven expression): alternatives must
        // visibly recede even when MapLibre refuses to evaluate line-opacity
        // for a feature expression.
        opacity: 0.3,
      });
    case "detour-draft-line":
      return lineLayerSpec(id, {
        source,
        filter: ["==", "kind", "detour-draft"],
        color: ["get", "color"],
        width: 4,
      });
    case "restriction-band":
      return lineLayerSpec(id, {
        source,
        filter: [
          "all",
          ["==", "kind", "restriction"],
          ["==", "selected", false],
        ],
        color: ["get", "color"],
        width: 8,
        opacity: 1,
      });
    case "restriction-band-selected":
      return lineLayerSpec(id, {
        source,
        filter: [
          "all",
          ["==", "kind", "restriction"],
          ["==", "selected", true],
        ],
        color: ["get", "color"],
        width: 12,
        opacity: 1,
      });
    case "restriction-line":
      return lineLayerSpec(id, {
        source,
        filter: ["==", "kind", "restriction"],
        color: ["to-color", "#FFFFFF"],
        width: 4,
        opacity: 1,
      });
    case "restriction-draft-band":
      return lineLayerSpec(id, {
        source,
        filter: ["==", "kind", "restriction-draft"],
        color: ["get", "color"],
        width: 10,
        opacity: 1,
      });
    case "restriction-draft-line":
      return lineLayerSpec(id, {
        source,
        filter: ["==", "kind", "restriction-draft"],
        color: ["to-color", "#FFFFFF"],
        width: 5,
        opacity: 1,
      });
    default:
      throw new Error(`No MapLibre spec declared for layer "${id}"`);
  }
}

export function buildMapLayers(
  stack: readonly LayerDeclaration[] = LAYER_STACK,
): readonly MapLayerSpec[] {
  return orderedLayers(stack).map((declaration) => ({
    ...declaration,
    spec: specFor(declaration.id, declaration.source),
  }));
}
