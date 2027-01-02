import { useMemo } from "react";
import { create } from "zustand";
import type { RestrictionKind } from "@komyuter/shared";
import { restrictionFromWire, type WireRestriction } from "./document/fromWire";
import {
  localId,
  sameEntityId,
  serverId,
  type EntityId,
} from "./document/types";
import { focusedRestriction, isTransactionDirty } from "./session/selectors";
import { DEFAULT_RESTRICTION_KIND, type SessionState } from "./session/types";
import { dispatchSession, sessionState, useSessionStore } from "./sessionStore";

/**
 * The restriction editor adapter over the editing session (Phase 2 of the
 * strangler plan). The editor's state lives in the session (one working
 * document, one history, one transaction); only the "Restrictions mode is on"
 * scope, the save flag and the discard prompt are UI state here. The discard
 * prompt is UI over a transaction rollback: confirming dispatches
 * `CancelRestrictionEdit` and then runs the action that was deferred.
 */
export type RestrictionDiscardPrompt = "exit" | "enter" | "new" | "select";

interface RestrictionUiState {
  /** Restrictions mode is on (the editor panel is showing). */
  active: boolean;
  /** The detour the editor is scoped to; `null` is the main route. */
  scopeDetourId: string | null;
  saving: boolean;
  discardPrompt: RestrictionDiscardPrompt | null;
  pendingAction: (() => void) | null;
}

export const useRestrictionUiStore = create<RestrictionUiState>(() => ({
  active: false,
  scopeDetourId: null,
  saving: false,
  discardPrompt: null,
  pendingAction: null,
}));

export interface RestrictionEditorView {
  editing: boolean;
  mode: "idle" | "picking";
  detourId: string | null;
  selectedId: string | null;
  fromIndex: number | null;
  toIndex: number | null;
  kind: RestrictionKind;
  note: string;
  isActive: boolean;
  lastError: string | null;
  saving: boolean;
  dirty: boolean;
  discardPrompt: RestrictionDiscardPrompt | null;
}

const EMPTY_VIEW: Omit<
  RestrictionEditorView,
  "editing" | "detourId" | "saving" | "discardPrompt"
> = {
  mode: "idle",
  selectedId: null,
  fromIndex: null,
  toIndex: null,
  kind: DEFAULT_RESTRICTION_KIND,
  note: "",
  isActive: true,
  lastError: null,
  dirty: false,
};

/** Pure projection of the session + UI state into the editor's view. */
export function restrictionEditorView(
  state: SessionState,
  ui: RestrictionUiState,
): RestrictionEditorView {
  const base = {
    editing: ui.active,
    detourId: ui.scopeDetourId,
    saving: ui.saving,
    discardPrompt: ui.discardPrompt,
  };
  const session = state.status === "open" ? state.session : null;
  if (!session || !ui.active) return { ...base, ...EMPTY_VIEW };
  const draft = session.preview.restrictionDraft;
  if (draft) {
    return {
      ...base,
      mode:
        draft.fromIndex === null || draft.toIndex === null ? "picking" : "idle",
      selectedId: null,
      fromIndex: draft.fromIndex,
      toIndex: draft.toIndex,
      kind: draft.kind,
      note: draft.note ?? "",
      isActive: draft.isActive,
      lastError: session.lastError,
      dirty: isTransactionDirty(session),
    };
  }
  const pending = session.preview.pendingRange;
  const focused = focusedRestriction(session);
  if (focused) {
    return {
      ...base,
      mode: pending ? "picking" : "idle",
      selectedId: focused.id.kind === "server" ? focused.id.value : null,
      fromIndex: pending ? pending.fromIndex : focused.fromIndex,
      toIndex: pending ? pending.toIndex : focused.toIndex,
      kind: focused.kind,
      note: focused.note ?? "",
      isActive: focused.isActive,
      lastError: session.lastError,
      dirty: isTransactionDirty(session),
    };
  }
  const selection = session.selection;
  const selected =
    selection.kind === "restriction"
      ? (session.working.restrictions.find((restriction) =>
          sameEntityId(restriction.id, selection.id),
        ) ?? null)
      : null;
  if (selected) {
    return {
      ...base,
      mode: "idle",
      selectedId: selected.id.kind === "server" ? selected.id.value : null,
      fromIndex: selected.fromIndex,
      toIndex: selected.toIndex,
      kind: selected.kind,
      note: selected.note ?? "",
      isActive: selected.isActive,
      lastError: session.lastError,
      dirty: isTransactionDirty(session),
    };
  }
  return { ...base, ...EMPTY_VIEW, lastError: session.lastError };
}

export function useRestrictionEditor(): RestrictionEditorView {
  const state = useSessionStore((store) => store.session);
  const ui = useRestrictionUiStore();
  return useMemo(() => restrictionEditorView(state, ui), [state, ui]);
}

export function restrictionEditor(): RestrictionEditorView {
  return restrictionEditorView(
    sessionState(),
    useRestrictionUiStore.getState(),
  );
}

export function isRestrictionEditing(): boolean {
  return useRestrictionUiStore.getState().active;
}

function openSessionOrNull() {
  const state = sessionState();
  return state.status === "open" ? state.session : null;
}

function transactionIsDirty(): boolean {
  const session = openSessionOrNull();
  return Boolean(session?.transaction && isTransactionDirty(session));
}

/** Defers `action` behind the discard prompt when the transaction is dirty. */
function requestAction(
  prompt: RestrictionDiscardPrompt,
  action: () => void,
): boolean {
  if (useRestrictionUiStore.getState().saving) return false;
  if (transactionIsDirty()) {
    useRestrictionUiStore.setState({
      discardPrompt: prompt,
      pendingAction: action,
    });
    return true;
  }
  action();
  return true;
}

function scopeFromDetourId(
  detourId: string | null,
):
  | { kind: "route" }
  | { kind: "detour"; detourId: ReturnType<typeof serverId> } {
  return detourId === null
    ? { kind: "route" }
    : { kind: "detour", detourId: serverId(detourId) };
}

export function enterRestrictions(detourId: string | null = null): void {
  if (useRestrictionUiStore.getState().saving) return;
  dispatchSession({ type: "CancelRestrictionEdit" });
  useRestrictionUiStore.setState({
    active: true,
    scopeDetourId: detourId,
    discardPrompt: null,
    pendingAction: null,
  });
}

export function requestExitRestriction(after?: () => void): boolean {
  const exit = () => {
    dispatchSession({ type: "CancelRestrictionEdit" });
    useRestrictionUiStore.setState({
      active: false,
      scopeDetourId: null,
      discardPrompt: null,
      pendingAction: null,
    });
    after?.();
  };
  if (useRestrictionUiStore.getState().saving) return false;
  if (!useRestrictionUiStore.getState().active) {
    after?.();
    return true;
  }
  if (transactionIsDirty()) {
    useRestrictionUiStore.setState({
      discardPrompt: "exit",
      pendingAction: exit,
    });
    return true;
  }
  exit();
  return true;
}

export function exitRestrictions(): void {
  requestExitRestriction();
}

export function requestEnterRestriction(detourId: string | null): boolean {
  const enter = () => {
    dispatchSession({ type: "CancelRestrictionEdit" });
    useRestrictionUiStore.setState({
      active: true,
      scopeDetourId: detourId,
      discardPrompt: null,
      pendingAction: null,
    });
  };
  return requestAction("enter", enter);
}

export function startNewRestriction(): void {
  const state = openSessionOrNull();
  if (!state) return;
  if (state.transaction) dispatchSession({ type: "CancelRestrictionEdit" });
  const scopeDetourId = useRestrictionUiStore.getState().scopeDetourId;
  dispatchSession({
    type: "BeginRestrictionEdit",
    target: {
      kind: "new",
      id: localId(crypto.randomUUID()),
      scope: scopeFromDetourId(scopeDetourId),
    },
    at: Date.now(),
  });
  useRestrictionUiStore.setState({ active: true });
}

export function requestStartNewRestriction(): boolean {
  return requestAction("new", startNewRestriction);
}

export function selectRestriction(wire: WireRestriction): void {
  if (useRestrictionUiStore.getState().saving) return;
  const state = openSessionOrNull();
  if (!state) return;
  if (state.transaction) dispatchSession({ type: "CancelRestrictionEdit" });
  const restriction = restrictionFromWire(wire);
  dispatchSession({ type: "SyncRestriction", restriction });
  dispatchSession({
    type: "BeginRestrictionEdit",
    target: { kind: "existing", id: restriction.id },
    at: Date.now(),
  });
  setUiAfterSelect(wire.detour_id);
}

function setUiAfterSelect(detourId: string | null): void {
  useRestrictionUiStore.setState({
    active: true,
    scopeDetourId: detourId,
    discardPrompt: null,
    pendingAction: null,
  });
}

export function requestSelectRestriction(wire: WireRestriction): boolean {
  return requestAction("select", () => selectRestriction(wire));
}

export function confirmDiscard(): void {
  const pendingAction = useRestrictionUiStore.getState().pendingAction;
  useRestrictionUiStore.setState({ discardPrompt: null, pendingAction: null });
  if (!pendingAction) return;
  dispatchSession({ type: "CancelRestrictionEdit" });
  pendingAction();
}

export function cancelDiscard(): void {
  useRestrictionUiStore.setState({ discardPrompt: null, pendingAction: null });
}

export function cancelRestrictionEdit(): void {
  dispatchSession({ type: "CancelRestrictionEdit" });
}

export function beginRestrictionEditExisting(id: EntityId): void {
  dispatchSession({
    type: "BeginRestrictionEdit",
    target: { kind: "existing", id },
    at: Date.now(),
  });
}

export function beginRestrictionEditNew(
  id: EntityId,
  scopeDetourId: string | null,
): void {
  dispatchSession({
    type: "BeginRestrictionEdit",
    target: {
      kind: "new",
      id,
      scope: scopeFromDetourId(scopeDetourId),
    },
    at: Date.now(),
  });
}

export function setRestrictionRange(fromIndex: number, toIndex: number): void {
  dispatchSession({
    type: "SetRestrictionRange",
    fromIndex,
    toIndex,
    at: Date.now(),
  });
}

export function beginRestrictionRerange(): void {
  dispatchSession({ type: "BeginRestrictionRerange", at: Date.now() });
}

export function pickRestrictionVertex(index: number): void {
  dispatchSession({ type: "PickRestrictionVertex", index, at: Date.now() });
}

export function moveRestrictionEndpoint(
  role: "from" | "to",
  index: number,
): void {
  dispatchSession({
    type: "MoveRestrictionEndpoint",
    role,
    index,
    at: Date.now(),
  });
}

export function setRestrictionKind(kind: RestrictionKind): void {
  dispatchSession({ type: "SetRestrictionKind", kind, at: Date.now() });
}

export function setRestrictionNote(note: string): void {
  dispatchSession({ type: "SetRestrictionNote", note, at: Date.now() });
}

export function setRestrictionActive(isActive: boolean): void {
  dispatchSession({
    type: "SetRestrictionActive",
    isActive,
    at: Date.now(),
  });
}

export function commitRestrictionEdit(): void {
  dispatchSession({ type: "CommitRestrictionEdit", at: Date.now() });
}

export function setRestrictionSaving(saving: boolean): void {
  useRestrictionUiStore.setState({ saving });
}

export function setRestrictionError(message: string | null): void {
  dispatchSession({ type: "SetRestrictionError", message });
}

/** Applies the saved wire restriction to the session (base + working). */
export function markRestrictionSaved(
  wire: WireRestriction,
  directionVersion?: number,
): void {
  dispatchSession({
    type: "MarkRestrictionSaved",
    restriction: restrictionFromWire(wire),
    directionVersion,
    at: Date.now(),
  });
  useRestrictionUiStore.setState({ scopeDetourId: wire.detour_id });
}

export function leaveRestrictionEditor(after?: () => void): boolean {
  if (!useRestrictionUiStore.getState().active) {
    after?.();
    return true;
  }
  return requestExitRestriction(after);
}

/** Clears the editor UI state (sign-out, teardown). */
/**
 * Leaves the restriction editor and clears the discard prompt. The busy flag
 * survives unless `clearSaving` is set, matching the old store's `exit()`
 * (L-15: a write in flight keeps the gate closed until it settles); sign-out
 * passes `true` because the write is abandoned with the Account.
 */
export function resetRestrictionEditor(clearSaving = false): void {
  useRestrictionUiStore.setState((ui) => ({
    active: false,
    scopeDetourId: null,
    saving: clearSaving ? false : ui.saving,
    discardPrompt: null,
    pendingAction: null,
  }));
}

export type { WireRestriction };
