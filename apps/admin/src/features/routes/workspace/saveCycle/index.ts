import type { GeoLineString } from "@komyuter/shared";
import type { DraftBase } from "@/lib/draft";
import type { Connection } from "@/lib/connections";
import type { DraftStop, RouteMetaDraft } from "@/lib/plottingStore";
import type {
  CreateDirectionPayload,
  DirectionSaveResult,
  RouteDetail,
  RouteSummary,
} from "@/features/routes/routesApi";
import type { MetadataPatch } from "./rules";

/**
 * The Save Cycle interface.
 *
 * A stateless module: the caller hands in an explicit snapshot of the
 * workspace state and injected ports, and receives one outcome carrying the
 * next base values to write back. It never reads a React ref, a store hook or
 * a toast; the provider is the adapter that binds those.
 */

/** What a stale direction conflict resolved to (ADR-0020 §3-5). */
export type Resolution = "retry" | "resolved" | "blocked" | "stale";

/** Refusal codes the provider adapter maps to today's toast copy. */
export type SaveRefusalCode =
  | "route-not-loaded"
  | "base-direction-inactive"
  | "too-few-stops"
  | "no-polyline"
  | "path-start-mismatch"
  | "path-end-mismatch"
  | "path-covers-mismatch"
  | "path-stop-order-mismatch"
  | "direction-missing"
  | "base-version-missing"
  | "direction-exists"
  | "save-failed"
  | "child-save-failed";

/** The plotting-store fields the cycle reads. */
export interface SaveCycleStoreState {
  routeId: string | null;
  directionId: string | null;
  routeVisit: number;
  stops: DraftStop[];
  connections: Connection[];
  polyline: GeoLineString | null;
  pathStopIds: string[] | null;
  routeMeta: RouteMetaDraft | null;
  draftDirty: boolean;
}

/** Everything the cycle starts from. */
export interface SaveCycleSnapshot {
  routeId: string | null;
  store: SaveCycleStoreState;
  routeQuery: {
    isPending: boolean;
    isError: boolean;
    data: RouteDetail | undefined;
  };
  routes: RouteSummary[];
  detourOpen: boolean;
  restrictionDirty: boolean;
  base: DraftBase | null;
  baseMeta: RouteMetaDraft | null;
  baseMetaVersion: number | null;
  metaVersion: number | null;
}

export interface DirectionWriteRequest {
  editingId: string | null;
  payload: CreateDirectionPayload;
  baseVersion: number;
}

export interface MetadataWriteRequest {
  patch: MetadataPatch;
  baseVersion: number;
}

/** The normalised shape both child saves speak (candidate 7's port). */
export type ChildWriteOutcome =
  | {
      ok: true;
      directionVersion: number;
      warningsAdded?: string[];
      warningIdsCleared?: string[];
    }
  | { ok: false; conflictVersion?: number };

export interface SaveCyclePorts {
  /** The live plotting-store state, read at each ownership check. */
  live(): SaveCycleStoreState;
  resolvePendingSnap(): Promise<void>;
  saveDetour(baseVersion: number): Promise<ChildWriteOutcome>;
  saveRestriction(baseVersion: number): Promise<ChildWriteOutcome>;
  saveDirection(request: DirectionWriteRequest): Promise<DirectionSaveResult>;
  updateMetadata(request: MetadataWriteRequest): Promise<RouteSummary>;
  resolveDirectionConflict(): Promise<Resolution>;
  /** The base refs after an external re-base (a retry after a clean merge). */
  readBase(): {
    base: DraftBase | null;
    baseMeta: RouteMetaDraft | null;
    baseMetaVersion: number | null;
    metaVersion: number | null;
  };
  warnings: {
    add(warnings: string[]): void;
    clearId(id: string): void;
    replace(warnings: string[]): void;
  };
}

/** The next values the caller writes into its base refs. */
export interface SaveRebase {
  base?: DraftBase | null;
  baseSeedKey?: string | null;
  baseMeta?: RouteMetaDraft | null;
  baseMetaVersion?: number | null;
  metaVersion?: number | null;
}

export type SavedMetadataEffect =
  | {
      kind: "written";
      meta: RouteMetaDraft;
      version: number;
      updated: RouteSummary;
    }
  | { kind: "adopted"; meta: RouteMetaDraft; version: number };

export type SaveOutcome = {
  rebase?: SaveRebase;
} & (
  | {
      kind: "saved";
      direction?: DirectionSaveResult;
      directionOwnershipLost?: boolean;
      metadata?: SavedMetadataEffect;
      directionSaved: boolean;
    }
  | {
      kind: "adopted";
      directionId: string;
      base: DraftBase;
      baseMeta: RouteMetaDraft | null;
      baseMetaVersion: number | null;
      baseSeedKey: string;
    }
  | {
      kind: "refused";
      code: SaveRefusalCode;
      message?: string;
      /** Present when the Direction half already persisted before this refusal. */
      direction?: DirectionSaveResult;
    }
  | {
      kind: "conflict";
      half: "direction" | "metadata" | "child";
      child?: "detour" | "restriction";
      currentVersion?: number;
      /** No base to merge from — the plate and the reload copy (RA-24). */
      blocked?: boolean;
      /** The resolver dialog was opened by the resolution port; no plate. */
      mergeOpened?: boolean;
      /** True when the direction half completed before the metadata conflict. */
      directionSaved?: boolean;
      /** Present when the Direction half already persisted before this conflict. */
      direction?: DirectionSaveResult;
    }
  | { kind: "superseded"; direction?: DirectionSaveResult }
  | {
      kind: "deleted";
      routeExists: boolean;
      routeName: string;
    }
);

export { runSaveCycle } from "./cycle";
export {
  isRouteMetaDirty,
  metaFromRoute,
  routeMetaPatch,
  validateDirectionSave,
} from "./rules";
export type {
  DirectionRefusalCode,
  DirectionValidation,
  DirectionValidationInput,
  MetadataPatch,
  RouteMetaSource,
} from "./rules";
