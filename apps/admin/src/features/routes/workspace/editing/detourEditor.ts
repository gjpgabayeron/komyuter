import { create } from "zustand";
import { projectPointOnPolyline } from "@komyuter/shared";
import { useSessionStore, dispatchSession, sessionState } from "./sessionStore";
import "./detourLoop";
import { isTransactionDirty, openSession } from "./session/selectors";
import {
  localId,
  serverId,
  type Detour,
  type DetourStop,
  type EntityId,
  type LonLat,
  type Polyline,
} from "./document/types";
import type {
  DetourAnchor,
  DetourDraft,
  DetourLoopState,
  DetourRefusal,
  DetourStopPatch,
  SessionEffect,
  SessionIntent,
  SessionState,
} from "./session/types";

/**
 * The detour editor's view and commands over the editing session (Phase 3).
 *
 * A detour being edited is a `DetourDraft` in `preview` inside a transaction:
 * the draft never touches the working document until `commitDetourEdit`, so
 * cancel rolls back the preview and undo/redo inside the editor work through
 * the same history as every other editor. Loop rebuilds are effects run by
 * `detourLoop.ts`.
 */
export interface DetourEditorView {
  readonly editing: true;
  readonly mode: "entry" | "exit" | "waypoint";
  readonly detourId: EntityId;
  readonly editDetourId: EntityId | null;
  readonly entry: DetourAnchor | null;
  readonly exit: DetourAnchor | null;
  readonly stops: readonly DetourStop[];
  readonly loop: Polyline | null;
  readonly loopStatus: DetourLoopState["status"];
  readonly additionalDistanceMeters: number | null;
  readonly label: string;
  readonly commuterInstruction: string;
  readonly driverInstruction: string;
  readonly isActive: boolean;
  readonly refusal: DetourRefusal | null;
  readonly composeError: string | null;
  readonly selectedStopId: EntityId | null;
  readonly dirty: boolean;
}

export function detourEditorView(state: SessionState): DetourEditorView | null {
  const session = openSession(state);
  if (!session || !session.transaction) return null;
  const draft = session.preview.detourDraft;
  if (!draft) return null;
  const loopState = draft.loopState;
  return {
    editing: true,
    mode: draft.mode,
    detourId: draft.id,
    editDetourId: draft.editId,
    entry: draft.entry,
    exit: draft.exit,
    stops: draft.stops,
    loop:
      loopState.status === "ready" || loopState.status === "error"
        ? loopState.loop
        : null,
    loopStatus: loopState.status,
    additionalDistanceMeters: draft.additionalDistanceMeters,
    label: draft.label,
    commuterInstruction: draft.commuterInstruction,
    driverInstruction: draft.driverInstruction,
    isActive: draft.isActive,
    refusal: draft.refusal,
    composeError: draft.composeError,
    selectedStopId: draft.selectedStopId,
    dirty: isTransactionDirty(session),
  };
}

export function useDetourEditor(): DetourEditorView | null {
  const state = useSessionStore((s) => s.session);
  return detourEditorView(state);
}

export function detourEditor(): DetourEditorView | null {
  return detourEditorView(sessionState());
}

export function isDetourEditing(): boolean {
  return detourEditor() !== null;
}

/** The saved detour being edited (null for a new one); undefined when no
 *  detour editor is open. */
export function detourEditorEditId(): string | null | undefined {
  const view = detourEditor();
  if (!view) return undefined;
  return view.editDetourId?.value ?? null;
}

/** The draft being edited, straight from the session (for validation). */
export function detourDraft(): DetourDraft | null {
  const session = openSession(sessionState());
  if (!session || !session.transaction) return null;
  return session.preview.detourDraft;
}

/**
 * View-only detour state the session does not own: the save in flight, the
 * "deleted elsewhere" notice, the draft-offer banner, hidden lines and the
 * last tap's projection distance (the snap readout).
 */
export interface DetourUiState {
  readonly saving: boolean;
  readonly deleted: boolean;
  readonly draftOffer: boolean;
  readonly hiddenDetourIds: readonly string[];
  readonly snapDistanceMeters: number | null;
  /** Bumped every time an editor opens, so a late save can tell its editor
   *  from a newer one on the same detour (M-1). */
  readonly editorId: number;
}

const DETOUR_UI_IDLE: DetourUiState = {
  saving: false,
  deleted: false,
  draftOffer: false,
  hiddenDetourIds: [],
  snapDistanceMeters: null,
  editorId: 0,
};

let editorSeq = 0;

function nextEditorId(): number {
  editorSeq += 1;
  return editorSeq;
}

/** The identity of the detour editor that is open now (0 when none is). */
export function detourEditorId(): number {
  return useDetourUiStore.getState().editorId;
}

export const useDetourUiStore = create<DetourUiState>()(() => DETOUR_UI_IDLE);

export function detourUi(): DetourUiState {
  return useDetourUiStore.getState();
}

export function setDetourSaving(saving: boolean): void {
  useDetourUiStore.setState({ saving });
}

export function setDetourDeleted(deleted: boolean): void {
  useDetourUiStore.setState({ deleted });
}

export function offerDetourDraft(): void {
  useDetourUiStore.setState({ draftOffer: true });
}

export function markDetourDraftHandled(): void {
  useDetourUiStore.setState({ draftOffer: false });
}

export function toggleDetourVisibility(detourId: string): void {
  const hidden = useDetourUiStore.getState().hiddenDetourIds;
  useDetourUiStore.setState({
    hiddenDetourIds: hidden.includes(detourId)
      ? hidden.filter((id) => id !== detourId)
      : [...hidden, detourId],
  });
}

/** Clears the per-editor flags; `keepHidden` keeps the line visibility pref. */
export function resetDetourUi(keepHidden = true): void {
  const { hiddenDetourIds, editorId } = useDetourUiStore.getState();
  useDetourUiStore.setState({
    ...DETOUR_UI_IDLE,
    hiddenDetourIds: keepHidden ? hiddenDetourIds : [],
    editorId,
  });
}

const CORRIDOR_METERS = 5000;

function rememberSnap(point: LonLat): void {
  const session = openSession(sessionState());
  const projected = session
    ? projectPointOnPolyline(
        point,
        session.working.polyline.coordinates,
        CORRIDOR_METERS,
      )
    : null;
  useDetourUiStore.setState({
    snapDistanceMeters: projected ? projected.distanceMeters : null,
  });
}

function dispatchWithEffects(intent: SessionIntent): readonly SessionEffect[] {
  // Effects are executed by the store's runner (registered in detourLoop.ts).
  return dispatchSession(intent);
}

function now(): number {
  return Date.now();
}

/** Opens a new detour transaction; false when no document is open. */
export function beginDetourNew(): boolean {
  if (!openSession(sessionState())) return false;
  resetDetourUi();
  useDetourUiStore.setState({ editorId: nextEditorId() });
  dispatchWithEffects({
    type: "BeginDetourEdit",
    target: { kind: "new", id: localId(crypto.randomUUID()) },
    at: now(),
  });
  return isDetourEditing();
}

/** Opens an existing detour as a transaction; false when it is not in the document. */
export function beginDetourEdit(detourId: string): boolean {
  if (!openSession(sessionState())) return false;
  resetDetourUi();
  useDetourUiStore.setState({ editorId: nextEditorId() });
  dispatchWithEffects({
    type: "BeginDetourEdit",
    target: { kind: "existing", id: serverId(detourId) },
    at: now(),
  });
  return isDetourEditing();
}

/** Closes the detour editor, rolling the transaction back. */
export function closeDetourEditor(): void {
  dispatchSession({ type: "CancelDetourEdit" });
  resetDetourUi();
}

export function detourMapClick(point: LonLat): void {
  rememberSnap(point);
  dispatchWithEffects({ type: "DetourMapClick", point, at: now() });
}

export function swapDetourEntryExit(): void {
  dispatchWithEffects({ type: "SwapDetourEntryExit", at: now() });
}

export function moveDetourAnchor(
  anchor: "entry" | "exit",
  point: LonLat,
): void {
  rememberSnap(point);
  dispatchWithEffects({ type: "MoveDetourAnchor", anchor, point, at: now() });
}

export function updateDetourStop(id: EntityId, patch: DetourStopPatch): void {
  dispatchWithEffects({ type: "UpdateDetourStop", id, patch, at: now() });
}

export function moveDetourStop(id: EntityId, point: LonLat): void {
  dispatchWithEffects({ type: "MoveDetourStop", id, point, at: now() });
}

export function removeDetourStop(id: EntityId): void {
  dispatchWithEffects({ type: "RemoveDetourStop", id, at: now() });
}

export function selectDetourStop(id: EntityId | null): void {
  dispatchSession({ type: "SelectDetourStop", id });
}

export function setDetourLabel(value: string): void {
  dispatchWithEffects({ type: "SetDetourLabel", value, at: now() });
}

export function setDetourCommuterInstruction(value: string): void {
  dispatchWithEffects({
    type: "SetDetourCommuterInstruction",
    value,
    at: now(),
  });
}

export function setDetourDriverInstruction(value: string): void {
  dispatchWithEffects({ type: "SetDetourDriverInstruction", value, at: now() });
}

export function setDetourActive(isActive: boolean): void {
  dispatchWithEffects({ type: "SetDetourActive", isActive, at: now() });
}

export function commitDetourEdit(): void {
  dispatchWithEffects({ type: "CommitDetourEdit", at: now() });
}

export function cancelDetourEdit(): void {
  dispatchSession({ type: "CancelDetourEdit" });
}

/** Applies a saved detour from the server, closing the transaction. */
export function markDetourSaved(
  detour: Detour,
  directionVersion?: number,
): void {
  dispatchWithEffects({
    type: "MarkDetourSaved",
    detour,
    directionVersion,
    at: now(),
  });
  resetDetourUi();
}

/** D6: the saved detour was deleted elsewhere — keep composing it as new. */
export function keepDetourAsNew(): void {
  dispatchWithEffects({ type: "DetourKeepAsNew", at: now() });
  useDetourUiStore.setState({ deleted: false });
}

export function setDetourError(message: string | null): void {
  dispatchSession({ type: "SetSessionError", message });
}

/** Puts a restored draft into the open transaction (caller opened it first). */
export function restoreDetourDraft(draft: DetourDraft): void {
  dispatchWithEffects({ type: "RestoreDetourDraft", draft, at: now() });
}

export function deleteDetour(detourId: string): void {
  dispatchSession({ type: "DeleteDetour", id: serverId(detourId), at: now() });
}
