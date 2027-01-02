import type { RestrictionKind } from "@komyuter/shared";
import type {
  Detour,
  DetourStop,
  DirectionDocument,
  DocumentPatch,
  EntityId,
  LonLat,
  Polyline,
  Restriction,
  RestrictionScope,
  RouteMeta,
  StopConnection,
  StopLink,
} from "../document/types";

/**
 * The editing session state machine (ADR-0039).
 *
 * One session exists per open direction. It is written only by `reduce`
 * (`session/reduce.ts`), which returns the next state plus data effects for
 * the runner to execute. "Which editor is live" is derived from `armedTool`,
 * `focused` and `transaction` — no consumer keeps a precedence chain.
 */

export const HISTORY_LIMIT = 50;
/** Text edits within this window coalesce into one history entry. */
export const TEXT_COALESCE_MS = 1000;

export type ToolId =
  "select" | "placeStop" | "placeDetourAnchor" | "pickRestrictionRange";

/** What is being edited (the open transaction's subject), if anything. */
export type Focus =
  | { readonly kind: "stop"; readonly id: EntityId }
  | { readonly kind: "detour"; readonly id: EntityId }
  | { readonly kind: "restriction"; readonly id: EntityId }
  | { readonly kind: "vertex"; readonly index: number }
  | {
      readonly kind: "detourAnchor";
      readonly detourId: EntityId;
      readonly anchor: "entry" | "exit";
    }
  | {
      readonly kind: "waypoint";
      readonly detourId: EntityId;
      readonly id: EntityId;
    };

/** What is highlighted. Independent of focus (a stop can be selected while a
 *  restriction is being edited). */
export type Selection =
  | { readonly kind: "none" }
  | { readonly kind: "stop"; readonly id: EntityId }
  | { readonly kind: "detour"; readonly id: EntityId }
  | { readonly kind: "restriction"; readonly id: EntityId }
  | {
      readonly kind: "detourStop";
      readonly detourId: EntityId;
      readonly id: EntityId;
    };

/** A restriction being composed that is not yet a document entity. */
export interface RestrictionDraft {
  readonly id: EntityId;
  readonly scope: RestrictionScope;
  readonly fromIndex: number | null;
  readonly toIndex: number | null;
  readonly kind: RestrictionKind;
  readonly note: string | null;
  readonly isActive: boolean;
}

export interface PendingRange {
  readonly fromIndex: number | null;
  readonly toIndex: number | null;
}

/** A point projected onto the base polyline (entry or exit anchor). */
export interface DetourAnchor {
  readonly coordinate: LonLat;
  readonly index: number;
  readonly fraction: number;
}

export interface DetourLoopKeys {
  readonly entryKey: string;
  readonly exitKey: string;
  readonly stopsKey: string;
}

/** The async loop rebuild state, keyed so a stale result is dropped. */
export type DetourLoopState =
  | { readonly status: "none" }
  | ({ readonly status: "building" } & DetourLoopKeys)
  | ({
      readonly status: "ready" | "error";
      readonly loop: Polyline;
      readonly warning: "upstream_error" | null;
    } & DetourLoopKeys);

export type DetourRefusal =
  | {
      readonly kind: "order";
      readonly entryIndex: number;
      readonly exitIndex: number;
      readonly exitProjection: DetourAnchor;
    }
  | { readonly kind: "degenerate" };

/**
 * The detour being composed or edited. It lives in `preview` until commit —
 * it is not a document entity yet. `startIndex` is the history entry of the
 * "Open detour" snapshot: cancel rolls back to before it, commit collapses
 * the draft edits into one document entry.
 */
export interface DetourDraft {
  readonly id: EntityId;
  readonly editId: EntityId | null;
  readonly baseline: Detour | null;
  readonly startIndex: number;
  readonly mode: "entry" | "exit" | "waypoint";
  readonly entry: DetourAnchor | null;
  readonly exit: DetourAnchor | null;
  readonly stops: readonly DetourStop[];
  readonly loopState: DetourLoopState;
  readonly label: string;
  readonly commuterInstruction: string;
  readonly driverInstruction: string;
  readonly isActive: boolean;
  readonly additionalDistanceMeters: number | null;
  readonly refusal: DetourRefusal | null;
  readonly composeError: string | null;
  readonly selectedStopId: EntityId | null;
}

export interface PreviewState {
  /** The new restriction being composed; `null` when editing an existing one. */
  readonly restrictionDraft: RestrictionDraft | null;
  readonly pendingRange: PendingRange | null;
  /** The detour being composed or edited; `null` when no detour editor is open. */
  readonly detourDraft: DetourDraft | null;
}

export type SnapStatus = "idle" | "pending" | "applied" | "failed";

/** The road-snap state of the working polyline. */
export interface SnapState {
  readonly status: SnapStatus;
  /** The snapped path of the last applied result (null otherwise). */
  readonly polyline: Polyline | null;
  readonly distanceMeters: number | null;
  readonly snapped: boolean;
  readonly warning: string | null;
  /** Bumped by every request; a result carries it back and a stale generation
   *  is dropped. */
  readonly generation: number;
  /** The stop sequence the request snapped for. */
  readonly stopIds: readonly EntityId[];
}

export const EMPTY_SNAP: SnapState = {
  status: "idle",
  polyline: null,
  distanceMeters: null,
  snapped: false,
  warning: null,
  generation: 0,
  stopIds: [],
};

/** The answer of one snap request (a straight-line fallback is `snapped: false`). */
export type SnapOutcome =
  | {
      readonly snapped: true;
      readonly polyline: Polyline;
      readonly distanceMeters: number;
    }
  | { readonly snapped: false; readonly warning: string | null };

export type SaveState =
  | { readonly status: "idle" }
  | {
      readonly status: "saving";
      readonly step: string;
      /** The history index whose document this save persists. */
      readonly savedIndex: number;
      /** Fingerprint of that document, to detect edits made while saving. */
      readonly savedFingerprint: string;
    }
  | { readonly status: "failed"; readonly reason: string }
  | { readonly status: "conflict"; readonly conflictVersion: number };

/**
 * An open sub-editor (detour, restriction). Cancel rolls the working document
 * back to `startIndex`; commit closes the transaction and keeps the edits.
 */
export interface Transaction {
  readonly label: string;
  readonly startIndex: number;
  /** The preview state at transaction start, so Escape can tell a clean
   *  transaction from one the operator changed and cancel can restore it. */
  readonly startPreview: PreviewState;
}

export interface HistoryEntry {
  readonly document: DirectionDocument;
  readonly preview: PreviewState;
  readonly label: string;
  readonly coalesceKey?: string;
  readonly at: number;
  readonly selection: Selection;
  /** The stop sequence this entry's polyline was snapped for, restored on
   *  undo/redo so a stale path never passes the save guard. */
  readonly pathStopIds?: readonly EntityId[] | null;
}

export interface SessionBase {
  readonly document: DirectionDocument;
  readonly fingerprint: string;
}

export interface EditingSession {
  readonly documentId: string;
  /** Bumped on open/close; every effect request carries it. */
  readonly epoch: number;
  readonly base: SessionBase;
  /** Always `history[historyIndex].document`. */
  readonly working: DirectionDocument;
  readonly history: readonly HistoryEntry[];
  readonly historyIndex: number;
  readonly transaction: Transaction | null;
  readonly armedTool: ToolId;
  readonly focused: Focus | null;
  readonly selection: Selection;
  readonly preview: PreviewState;
  readonly lastError: string | null;
  readonly snap: SnapState;
  /** Ordered stop ids the working polyline was snapped for; null = unknown. */
  readonly pathStopIds: readonly EntityId[] | null;
  /** History index of the edit that owns the next snap result (its polyline
   *  merges into that entry instead of pushing a new one). */
  readonly snapOwner: number | null;
  readonly save: SaveState;
}

/** Closed sessions keep the epoch so a stale result can never match a reopen. */
export type SessionState =
  | { readonly status: "closed"; readonly epoch: number }
  | { readonly status: "open"; readonly session: EditingSession };

export type SaveOutcome =
  | { readonly status: "saved"; readonly document: DirectionDocument }
  | { readonly status: "failed"; readonly reason: string }
  | { readonly status: "conflict"; readonly conflictVersion: number };

/** A patch to one base stop (the plotting editor's stop fields). */
export interface StopPatch {
  readonly name?: string;
  readonly location?: LonLat;
  readonly type?: StopLink["type"];
  readonly isGuaranteedService?: boolean;
  readonly arMarkerEnabled?: boolean;
  readonly landmarkHint?: string | null;
  readonly notes?: string | null;
  readonly isActive?: boolean;
}

export interface DetourStopPatch {
  readonly name?: string;
  readonly type?: DetourStop["type"];
  readonly isGuaranteedService?: boolean;
  readonly landmarkHint?: string | null;
  readonly notes?: string | null;
}

export type SessionIntent =
  | {
      readonly type: "OpenDocument";
      readonly document: DirectionDocument;
      readonly at: number;
    }
  | { readonly type: "CloseDocument" }
  | {
      readonly type: "BeginRestrictionEdit";
      readonly target:
        | { readonly kind: "existing"; readonly id: EntityId }
        | {
            readonly kind: "new";
            readonly id: EntityId;
            readonly scope: RestrictionScope;
          };
      readonly at: number;
    }
  | {
      readonly type: "SetRestrictionRange";
      readonly fromIndex: number;
      readonly toIndex: number;
      readonly at: number;
    }
  | {
      readonly type: "SetRestrictionKind";
      readonly kind: RestrictionKind;
      readonly at: number;
    }
  | {
      readonly type: "SetRestrictionNote";
      readonly note: string | null;
      readonly at: number;
    }
  | {
      readonly type: "SetRestrictionActive";
      readonly isActive: boolean;
      readonly at: number;
    }
  | {
      readonly type: "PickRestrictionVertex";
      readonly index: number;
      readonly at: number;
    }
  | { readonly type: "BeginRestrictionRerange"; readonly at: number }
  | {
      readonly type: "MoveRestrictionEndpoint";
      readonly role: "from" | "to";
      readonly index: number;
      readonly at: number;
    }
  | { readonly type: "SetRestrictionError"; readonly message: string | null }
  | { readonly type: "SyncRestriction"; readonly restriction: Restriction }
  | {
      readonly type: "MarkRestrictionSaved";
      readonly restriction: Restriction;
      readonly directionVersion?: number;
      readonly at: number;
    }
  | { readonly type: "CommitRestrictionEdit"; readonly at: number }
  | { readonly type: "CancelRestrictionEdit" }
  | {
      readonly type: "BeginDetourEdit";
      readonly target:
        | { readonly kind: "new"; readonly id: EntityId }
        | { readonly kind: "existing"; readonly id: EntityId };
      readonly at: number;
    }
  | {
      readonly type: "DetourMapClick";
      readonly point: LonLat;
      readonly at: number;
    }
  | { readonly type: "SwapDetourEntryExit"; readonly at: number }
  | {
      readonly type: "MoveDetourAnchor";
      readonly anchor: "entry" | "exit";
      readonly point: LonLat;
      readonly at: number;
    }
  | {
      readonly type: "UpdateDetourStop";
      readonly id: EntityId;
      readonly patch: DetourStopPatch;
      readonly at: number;
    }
  | {
      readonly type: "MoveDetourStop";
      readonly id: EntityId;
      readonly point: LonLat;
      readonly at: number;
    }
  | {
      readonly type: "RemoveDetourStop";
      readonly id: EntityId;
      readonly at: number;
    }
  | { readonly type: "SelectDetourStop"; readonly id: EntityId | null }
  | {
      readonly type: "SetDetourLabel";
      readonly value: string;
      readonly at: number;
    }
  | {
      readonly type: "SetDetourCommuterInstruction";
      readonly value: string;
      readonly at: number;
    }
  | {
      readonly type: "SetDetourDriverInstruction";
      readonly value: string;
      readonly at: number;
    }
  | {
      readonly type: "SetDetourActive";
      readonly isActive: boolean;
      readonly at: number;
    }
  | {
      readonly type: "DetourLoopBuilt";
      readonly epoch: number;
      readonly detourId: EntityId;
      readonly entryKey: string;
      readonly exitKey: string;
      readonly stopsKey: string;
      readonly loop: Polyline;
      readonly warning: "upstream_error" | null;
    }
  | { readonly type: "CommitDetourEdit"; readonly at: number }
  | { readonly type: "CancelDetourEdit" }
  | {
      readonly type: "MarkDetourSaved";
      readonly detour: Detour;
      readonly directionVersion?: number;
      readonly at: number;
    }
  | {
      readonly type: "RestoreDetourDraft";
      readonly draft: DetourDraft;
      readonly at: number;
    }
  | {
      readonly type: "RestoreSessionDraft";
      readonly payload: SerializedSession;
      readonly at: number;
    }
  | { readonly type: "DetourKeepAsNew"; readonly at: number }
  | { readonly type: "SetSessionError"; readonly message: string | null }
  | {
      readonly type: "DeleteDetour";
      readonly id: EntityId;
      readonly at: number;
    }
  | { readonly type: "AddStop"; readonly stop: StopLink; readonly at: number }
  | {
      readonly type: "InsertStopAfter";
      readonly afterId: EntityId | null;
      readonly stop: StopLink;
      readonly at: number;
    }
  | {
      readonly type: "UpdateStop";
      readonly id: EntityId;
      readonly patch: StopPatch;
      readonly at: number;
    }
  | {
      readonly type: "MoveStop";
      readonly id: EntityId;
      readonly location: LonLat;
      readonly at: number;
    }
  | {
      readonly type: "ReorderStop";
      readonly from: number;
      readonly to: number;
      readonly at: number;
    }
  | { readonly type: "RemoveStop"; readonly id: EntityId; readonly at: number }
  | {
      readonly type: "SetPolyline";
      readonly polyline: Polyline;
      readonly at: number;
    }
  | {
      readonly type: "SetRouteMeta";
      readonly patch: Partial<RouteMeta>;
      readonly at: number;
    }
  | {
      readonly type: "PlaceStop";
      readonly stop: StopLink;
      readonly at: number;
    }
  | {
      readonly type: "SetStopLinks";
      readonly id: EntityId;
      readonly patch: {
        readonly from?: EntityId | null;
        readonly to?: EntityId | null;
      };
      readonly at: number;
    }
  | {
      readonly type: "ReplaceStops";
      readonly stops: readonly StopLink[];
      readonly connections: readonly StopConnection[];
      readonly polyline: Polyline;
      readonly pathStopIds: readonly EntityId[] | null;
      readonly at: number;
    }
  | {
      readonly type: "CaptureBaseline";
      readonly version: number | null;
      readonly at: number;
    }
  | { readonly type: "RequestSnap"; readonly at: number }
  | {
      readonly type: "SnapResult";
      readonly epoch: number;
      readonly generation: number;
      readonly outcome: SnapOutcome;
      readonly at: number;
    }
  | { readonly type: "SetSnapState"; readonly status: SnapStatus }
  | { readonly type: "SetSelection"; readonly selection: Selection }
  | { readonly type: "ClearHistory" }
  | { readonly type: "AdoptBaseVersion"; readonly version: number }
  | { readonly type: "SyncBaseMeta" }
  | {
      readonly type: "AdoptServerDocument";
      readonly document: DirectionDocument;
      readonly at: number;
    }
  | {
      readonly type: "RestoreLegacyDraft";
      readonly document: DirectionDocument;
      readonly base: DirectionDocument | null;
      readonly pathStopIds: readonly EntityId[] | null;
      /** Keeps the live session base (a session half restores on top of it). */
      readonly preserveBase?: boolean;
      readonly at: number;
    }
  | { readonly type: "Undo" }
  | { readonly type: "Redo" }
  | {
      readonly type: "Escape";
      readonly dialogOpen: boolean;
      readonly formField: boolean;
    }
  | { readonly type: "SaveRequested" }
  | {
      readonly type: "SaveResult";
      readonly epoch: number;
      readonly outcome: SaveOutcome;
    };

export interface ReduceResult {
  readonly state: SessionState;
  readonly effects: readonly SessionEffect[];
}

/** Data the reducer asks the runner to perform (see `session/effects.ts`). */
export type SessionEffect =
  | {
      readonly type: "persistDraft";
      readonly documentId: string;
      readonly payload: SerializedSession;
    }
  | { readonly type: "clearDraft"; readonly documentId: string }
  | {
      readonly type: "snap";
      readonly documentId: string;
      readonly generation: number;
      readonly coordinates: readonly LonLat[];
    }
  | { readonly type: "cancelSnap"; readonly documentId: string }
  | {
      readonly type: "save";
      readonly documentId: string;
      readonly patch: DocumentPatch;
      readonly baseVersion: number;
    }
  | {
      readonly type: "buildDetourLoop";
      readonly documentId: string;
      readonly detourId: EntityId;
      readonly coordinates: readonly LonLat[];
      readonly entryKey: string;
      readonly exitKey: string;
      readonly stopsKey: string;
    }
  | { readonly type: "confirmDiscardTransaction"; readonly label: string }
  | { readonly type: "escapeUnhandled" };

/** What a draft slot stores: the working copy, what it started from, and the
 *  open preview so an in-flight sub-editor (a detour draft) survives a reload. */
export interface SerializedSession {
  readonly documentId: string;
  readonly baseVersion: number;
  readonly baseFingerprint: string;
  readonly working: DirectionDocument;
  readonly selection: Selection;
  readonly preview: PreviewState;
  /** The path association of the restored draft (absent on old drafts). */
  readonly pathStopIds?: readonly EntityId[] | null;
}

export const DEFAULT_RESTRICTION_KIND: RestrictionKind = "both";
