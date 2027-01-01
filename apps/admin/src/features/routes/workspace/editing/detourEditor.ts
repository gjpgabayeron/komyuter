import { useSessionStore, dispatchSession, sessionState } from "./sessionStore";
import { runBuildDetourLoop } from "./detourLoop";
import { sessionEpoch } from "./session/effects";
import { isTransactionDirty, openSession } from "./session/selectors";
import {
  localId,
  serverId,
  type DetourStop,
  type EntityId,
  type LonLat,
  type Polyline,
} from "./document/types";
import type {
  DetourAnchor,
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

function dispatchWithEffects(intent: SessionIntent): readonly SessionEffect[] {
  const effects = dispatchSession(intent);
  const epoch = sessionEpoch(sessionState());
  for (const effect of effects) {
    if (effect.type === "buildDetourLoop")
      void runBuildDetourLoop(effect, epoch);
  }
  return effects;
}

function now(): number {
  return Date.now();
}

/** Opens a new detour transaction; false when no document is open. */
export function beginDetourNew(): boolean {
  if (!openSession(sessionState())) return false;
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
  dispatchWithEffects({
    type: "BeginDetourEdit",
    target: { kind: "existing", id: serverId(detourId) },
    at: now(),
  });
  return isDetourEditing();
}

export function detourMapClick(point: LonLat): void {
  dispatchWithEffects({ type: "DetourMapClick", point, at: now() });
}

export function swapDetourEntryExit(): void {
  dispatchWithEffects({ type: "SwapDetourEntryExit", at: now() });
}

export function moveDetourAnchor(
  anchor: "entry" | "exit",
  point: LonLat,
): void {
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

export function deleteDetour(detourId: string): void {
  dispatchSession({ type: "DeleteDetour", id: serverId(detourId), at: now() });
}
