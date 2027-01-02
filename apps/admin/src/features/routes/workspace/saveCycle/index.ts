import type { GeoLineString } from "@komyuter/shared";
import type { DraftBase } from "@/lib/draft";
import type { Connection } from "@/lib/connections";
import type {
  DraftStop,
  RouteMetaDraft,
} from "@/features/routes/workspace/plotting";
import type {
  CreateDirectionPayload,
  DirectionSaveResult,
  Route,
  RouteDetail,
  RouteSummary,
} from "@/features/routes/routesApi";
import type { MetadataPatch } from "./rules";
import type { SavePlanDocuments } from "./documents";

/**
 * The Save Cycle interface.
 *
 * A stateful controller owns the base versions, the seed key and the metadata
 * version; callers seed it on route open/merge and its `save()` runs the four
 * halves internally, returning one outcome envelope:
 * `{ status, reason?, applied, next? }`. `applied` is what already persisted,
 * whatever the ending, so partial success is one shape on every branch.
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

/** The workspace context a save starts from (read at call time). */
export interface SaveCycleContext {
  routeQuery: {
    isPending: boolean;
    isError: boolean;
    data: RouteDetail | undefined;
  };
  routes: RouteSummary[];
  detourOpen: boolean;
  restrictionDirty: boolean;
}

/** The base state the controller owns. */
export interface CycleBase {
  base: DraftBase | null;
  baseMeta: RouteMetaDraft | null;
  baseMetaVersion: number | null;
  metaVersion: number | null;
  baseSeedKey: string | null;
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
export type ChildResult =
  | {
      ok: true;
      directionVersion: number;
      warningsAdded?: string[];
      warningIdsCleared?: string[];
    }
  | { ok: false; conflictVersion?: number };

export interface SaveCycleDeps {
  store: {
    read(): SaveCycleStoreState;
    resolvePendingSnap(): Promise<void>;
  };
  /** The document pair the save plan diffs (`diffDocuments(base, working)`). */
  documents(): SavePlanDocuments;
  context(): SaveCycleContext;
  persistDirection(
    request: DirectionWriteRequest,
  ): Promise<DirectionSaveResult>;
  persistMetadata(request: MetadataWriteRequest): Promise<Route>;
  children: {
    detour(baseVersion: number): Promise<ChildResult>;
    restriction(baseVersion: number): Promise<ChildResult>;
  };
  resolveConflict(): Promise<Resolution>;
  setWarnings(update: (current: string[]) => string[]): void;
}

export type SaveStatus =
  "saved" | "adopted" | "refused" | "conflict" | "superseded" | "deleted";

export type SaveReason =
  | SaveRefusalCode
  | "blocked"
  | "merge-opened"
  | "direction-conflict"
  | "metadata-conflict"
  | "child-conflict";

export type MetadataApplied =
  | {
      kind: "written";
      meta: RouteMetaDraft;
      version: number;
      updated: Route;
    }
  | { kind: "adopted"; meta: RouteMetaDraft; version: number };

/** What the save already persisted, whatever the ending. */
export interface AppliedEffects {
  direction?: DirectionSaveResult;
  metadata?: MetadataApplied;
  adoptedDirectionId?: string;
}

export interface SaveOutcome {
  status: SaveStatus;
  reason?: SaveReason;
  /** Refusal/error message from the server, when there is one. */
  message?: string;
  /** The child whose save conflicted, for `child-conflict`. */
  child?: "detour" | "restriction";
  /** The version a metadata conflict lost against. */
  currentVersion?: number;
  /** The saved Direction belonged to a Route the visitor had already left. */
  directionOwnershipLost?: boolean;
  /** The Route was gone when the direction half wrote. */
  deleted?: { routeExists: boolean; routeName: string };
  /** What already persisted before this ending. */
  applied: AppliedEffects;
  /** The controller's base state after the run. */
  next?: CycleBase;
}

export { SaveCycle } from "./cycle";
export { documentsFromStore } from "./documents";
export type { SavePlanDocuments } from "./documents";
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
