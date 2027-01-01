import type { RestrictionKind } from "@komyuter/shared";
import type {
  DirectionDocument,
  DocumentPatch,
  EntityId,
  RestrictionScope,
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

export interface PreviewState {
  /** The new restriction being composed; `null` when editing an existing one. */
  readonly restrictionDraft: RestrictionDraft | null;
}

export type SnapStatus = "idle" | "pending" | "applied" | "failed";

export interface SnapState {
  readonly status: SnapStatus;
}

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
  /** The preview draft at transaction start, so Escape can tell a clean
   *  transaction from one the operator changed. */
  readonly startDraft: RestrictionDraft | null;
}

export interface HistoryEntry {
  readonly document: DirectionDocument;
  readonly label: string;
  readonly coalesceKey?: string;
  readonly at: number;
  readonly selection: Selection;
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
  readonly snap: SnapState;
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
  | { readonly type: "CommitRestrictionEdit"; readonly at: number }
  | { readonly type: "CancelRestrictionEdit" }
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
      readonly type: "save";
      readonly documentId: string;
      readonly patch: DocumentPatch;
      readonly baseVersion: number;
    }
  | { readonly type: "confirmDiscardTransaction"; readonly label: string }
  | { readonly type: "escapeUnhandled" };

/** What a draft slot stores: the working copy and what it started from. */
export interface SerializedSession {
  readonly documentId: string;
  readonly baseVersion: number;
  readonly baseFingerprint: string;
  readonly working: DirectionDocument;
  readonly selection: Selection;
}

export const DEFAULT_RESTRICTION_KIND: RestrictionKind = "both";
