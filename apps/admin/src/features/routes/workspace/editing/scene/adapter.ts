import type {
  Detour,
  GeoLineString,
  Restriction,
  RestrictionKind,
} from "@komyuter/shared";
import type { DetourBaseSplit } from "@/features/detours/detourSplit";
import {
  PREVIEW_LINE,
  restrictionColorFor,
} from "@/features/routes/map/constants";
import { inheritedMainRestrictions } from "@/features/restrictions/inheritance";
import { restrictionLine } from "@/features/restrictions/restrictionHelpers";
import { COMMITTED_SOURCES, PREVIEW_SOURCES } from "./layerStack";
import type { Scene, SceneFeature, SceneSource } from "./scene";

/**
 * Temporary scene adapter (Phase 1 of the strangler, ADR-0039).
 *
 * It builds the scene from the same store/query fields the three layer
 * components read (`RouteLines`, `DetourLayer`, `RestrictionLayer`), with the
 * same feature properties the layer specs filter on. Phases 2–4 replace its
 * inputs with the editing session; it is deleted with the last old store.
 */
/** The only direction field the restriction geometry needs. */
export interface SceneDirection {
  readonly base_polyline: GeoLineString;
}

export interface RouteSceneInput {
  readonly routeId: string | null;
  /** Draft line color: route color or the draft default. */
  readonly color: string;
  readonly draft: GeoLineString | null;
  readonly connecting: GeoLineString | null;
  readonly detourSplit: DetourBaseSplit | null;
  readonly detourOpen: boolean;
  readonly detourLoop: GeoLineString | null;
  readonly detourTargeted: boolean;
  readonly detourColor: string;
  readonly detours: readonly Detour[];
  /** The Layers → Detours toggle: saved alternative lines only draw while on. */
  readonly detoursVisible: boolean;
  /** Per-detour eye toggles (view preference, never persisted). */
  readonly hiddenDetourIds: readonly string[];
  /** Saved alternative lines use the route color or the default route color. */
  readonly savedDetourColor: string;
  readonly direction: SceneDirection | null;
  readonly restrictions: readonly Restriction[];
  readonly scopeDetourId: string | null;
  readonly selectedId: string | null;
  readonly fromIndex: number | null;
  readonly toIndex: number | null;
  readonly restrictionKind: RestrictionKind;
}

function draftFeature(geometry: GeoLineString, color: string): SceneFeature {
  return {
    type: "Feature",
    properties: { kind: "draft", color },
    geometry,
  };
}

function routeFeatures(input: RouteSceneInput): SceneFeature[] {
  const features: SceneFeature[] = [];
  if (input.detourSplit) {
    if (input.detourSplit.before) {
      features.push(draftFeature(input.detourSplit.before, input.color));
    }
    if (input.detourSplit.after) {
      features.push(draftFeature(input.detourSplit.after, input.color));
    }
    features.push({
      type: "Feature",
      properties: { kind: "replaced", color: input.color },
      geometry: input.detourSplit.replaced,
    });
  } else if (input.draft) {
    features.push(draftFeature(input.draft, input.color));
  }
  return features;
}

function routePreviewFeatures(input: RouteSceneInput): SceneFeature[] {
  if (!input.connecting) return [];
  return [
    {
      type: "Feature",
      properties: { kind: "connecting", color: PREVIEW_LINE },
      geometry: input.connecting,
    },
  ];
}

/**
 * Saved alternative lines: the OPEN direction's detours in the route color,
 * dashed and faded, minus the eye-hidden ones. While a detour editor is open
 * the saved lines step aside so the live composition is the only alternative
 * competing with the main route (parity with the deleted `DetourLayer`).
 */
function detourFeatures(input: RouteSceneInput): SceneFeature[] {
  if (!input.detoursVisible || input.detourOpen) return [];
  const features: SceneFeature[] = [];
  for (const detour of input.detours) {
    if (input.hiddenDetourIds.includes(detour.detour_id)) continue;
    features.push({
      type: "Feature",
      properties: {
        kind: "detour",
        color: input.savedDetourColor,
        detourIndex: 0,
        detourId: detour.detour_id,
        active: detour.is_active,
      },
      geometry: detour.detour_polyline,
    });
  }
  return features;
}

function detourDraftFeatures(input: RouteSceneInput): SceneFeature[] {
  if (!input.detourOpen || !input.detourLoop || !input.detourTargeted) {
    return [];
  }
  return [
    {
      type: "Feature",
      properties: {
        kind: "detour-draft",
        color: input.detourColor,
        detourIndex: -1,
        active: true,
      },
      geometry: input.detourLoop,
    },
  ];
}

interface RestrictionScopeView {
  readonly visibleRestrictions: readonly Restriction[];
  readonly lineFor: (restriction: {
    detour_id: string | null;
  }) => GeoLineString | undefined;
  readonly draftLine: GeoLineString | undefined;
}

function restrictionScope(input: RouteSceneInput): RestrictionScopeView {
  const direction = input.direction;
  const scopeDetourId = input.scopeDetourId;
  const detour =
    input.detours.find((item) => item.detour_id === scopeDetourId) ?? null;
  const scoped = input.restrictions.filter(
    (restriction) => restriction.detour_id === scopeDetourId,
  );
  const inherited =
    detour && direction
      ? inheritedMainRestrictions(direction.base_polyline, detour, [
          ...input.restrictions,
        ])
      : [];
  return {
    visibleRestrictions: [...scoped, ...inherited],
    lineFor: (restriction) =>
      restriction.detour_id === null
        ? direction?.base_polyline
        : detour?.detour_polyline,
    draftLine:
      scopeDetourId !== null
        ? detour?.detour_polyline
        : direction?.base_polyline,
  };
}

function restrictionFeatures(
  input: RouteSceneInput,
  scope: RestrictionScopeView,
): SceneFeature[] {
  if (!input.direction) return [];
  const features: SceneFeature[] = [];
  for (const restriction of scope.visibleRestrictions) {
    if (
      !restriction.is_active &&
      restriction.restriction_id !== input.selectedId
    ) {
      continue;
    }
    const line = scope.lineFor(restriction);
    if (!line) continue;
    const geometry = restrictionLine(line, restriction);
    if (geometry.coordinates.length < 2) continue;
    features.push({
      type: "Feature",
      properties: {
        kind: "restriction",
        restrictionId: restriction.restriction_id,
        selected: restriction.restriction_id === input.selectedId,
        color: restrictionColorFor(restriction.kind),
      },
      geometry,
    });
  }
  return features;
}

function restrictionDraftFeatures(
  input: RouteSceneInput,
  scope: RestrictionScopeView,
): SceneFeature[] {
  if (!scope.draftLine || input.fromIndex === null || input.toIndex === null) {
    return [];
  }
  const geometry = restrictionLine(scope.draftLine, {
    from_coord_index: input.fromIndex,
    to_coord_index: input.toIndex,
  });
  if (geometry.coordinates.length < 2) return [];
  return [
    {
      type: "Feature",
      properties: {
        kind: "restriction-draft",
        selected: true,
        color: restrictionColorFor(input.restrictionKind),
      },
      geometry,
    },
  ];
}

function emptySource(): SceneSource {
  return { revision: [null], features: [] };
}

export function buildRouteScene(input: RouteSceneInput): Scene {
  const scope = restrictionScope(input);
  const committed: Record<string, SceneSource> = {};
  const preview: Record<string, SceneSource> = {};
  for (const source of Object.values(COMMITTED_SOURCES)) {
    committed[source] = emptySource();
  }
  for (const source of Object.values(PREVIEW_SOURCES)) {
    preview[source] = emptySource();
  }
  committed[COMMITTED_SOURCES.routeLines] = {
    revision: [input.routeId, input.color, input.draft, input.detourSplit],
    features: routeFeatures(input),
  };
  preview[PREVIEW_SOURCES.routePreview] = {
    revision: [input.connecting],
    features: routePreviewFeatures(input),
  };
  committed[COMMITTED_SOURCES.detourLines] = {
    revision: [
      input.detours,
      input.detoursVisible,
      input.detourOpen,
      input.hiddenDetourIds,
      input.savedDetourColor,
    ],
    features: detourFeatures(input),
  };
  preview[PREVIEW_SOURCES.detourDraft] = {
    revision: [
      input.detourOpen,
      input.detourLoop,
      input.detourTargeted,
      input.detourColor,
    ],
    features: detourDraftFeatures(input),
  };
  committed[COMMITTED_SOURCES.restrictionBands] = {
    revision: [
      input.direction,
      input.restrictions,
      input.detours,
      input.scopeDetourId,
      input.selectedId,
    ],
    features: restrictionFeatures(input, scope),
  };
  preview[PREVIEW_SOURCES.restrictionDraft] = {
    revision: [
      input.direction,
      input.detours,
      input.scopeDetourId,
      input.fromIndex,
      input.toIndex,
      input.restrictionKind,
    ],
    features: restrictionDraftFeatures(input, scope),
  };
  return {
    committed,
    preview,
    context: { routeId: input.routeId },
  };
}
