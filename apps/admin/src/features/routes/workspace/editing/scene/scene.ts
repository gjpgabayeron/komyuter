import type { GeoLineString } from "@komyuter/shared";
import type { EditingSession } from "../session/types";
import { COMMITTED_SOURCES, PREVIEW_SOURCES } from "./layerStack";

/**
 * The scene contract between the session/view state and the map render
 * controller (ADR-0039 §7).
 *
 * `buildScene` is pure: it turns the session and view state into one entry per
 * declared source. Each source reports a `revision` — the object references
 * that produced its features — and the controller redraws a source only when
 * one of those references changed. That replaces the per-component
 * `JSON.stringify` coordinate signature.
 */
export type SourceId = string;

export interface SceneFeature {
  readonly type: "Feature";
  readonly properties: Readonly<Record<string, unknown>>;
  readonly geometry: GeoLineString;
}

export interface SceneSource {
  /** Contributing references, compared element-wise by the controller. */
  readonly revision: readonly unknown[];
  readonly features: readonly SceneFeature[];
}

/** Context the controller needs that is not feature geometry. */
export interface SceneContext {
  /** The open route; the draft-line fade-in re-arms per route. */
  readonly routeId: string | null;
}

export interface Scene {
  readonly committed: Readonly<Record<SourceId, SceneSource>>;
  readonly preview: Readonly<Record<SourceId, SceneSource>>;
  readonly context: SceneContext;
}

/** Operator view state — never in history, drafts or saves. */
export interface ViewState {
  readonly basemap: "default" | "minimalist" | "3d";
  readonly opacity: number;
  readonly visible: Readonly<Record<string, boolean>>;
  readonly viewport: {
    readonly bounds: readonly [number, number, number, number] | null;
    readonly zoom: number;
    readonly width: number;
    readonly height: number;
  };
  readonly hover: unknown | null;
}

export interface SceneInput {
  readonly session: EditingSession | null;
  readonly view: ViewState;
}

export const EMPTY_SCENE: Scene = {
  committed: {},
  preview: {},
  context: { routeId: null },
};

function revisionForSource(
  source: SourceId,
  session: EditingSession | null,
): readonly unknown[] {
  if (!session) return [null];
  switch (source) {
    case COMMITTED_SOURCES.routeLines:
      return [session.working.polyline];
    case COMMITTED_SOURCES.detourLines:
      return [session.working.detours];
    case COMMITTED_SOURCES.restrictionBands:
      return [session.working.restrictions, session.selection];
    case PREVIEW_SOURCES.routePreview:
      return [session.preview];
    case PREVIEW_SOURCES.detourDraft:
      return [session.preview];
    case PREVIEW_SOURCES.restrictionDraft:
      return [session.preview, session.working.polyline];
    case PREVIEW_SOURCES.drag:
      return [session.preview];
    case PREVIEW_SOURCES.conflict:
      return [session.base.document.polyline, session.working.polyline];
    default:
      return [session.working];
  }
}

export function buildScene(input: SceneInput): Scene {
  const { session } = input;
  const committed: Record<SourceId, SceneSource> = {};
  const preview: Record<SourceId, SceneSource> = {};
  for (const source of Object.values(COMMITTED_SOURCES)) {
    committed[source] = {
      revision: revisionForSource(source, session),
      features: [],
    };
  }
  for (const source of Object.values(PREVIEW_SOURCES)) {
    preview[source] = {
      revision: revisionForSource(source, session),
      features: [],
    };
  }
  return {
    committed,
    preview,
    context: { routeId: session?.working.routeId ?? null },
  };
}
