import { useSessionStore, dispatchSession, sessionState } from "./sessionStore";
import { isDirty, openSession } from "./session/selectors";
import type {
  EntityId,
  LonLat,
  Polyline,
  RouteMeta,
  StopLink,
} from "./document/types";
import type { SnapStatus, StopPatch, SessionState } from "./session/types";

/**
 * The plotting editor's view and commands over the editing session (Phase 4,
 * T118). The base chain, the road path, the route metadata and the snap status
 * are intents on the direction document; the old plotting store's adapters
 * call these until it is deleted (T119).
 */
export interface PlottingView {
  readonly editing: true;
  readonly stops: readonly StopLink[];
  readonly polyline: Polyline;
  readonly meta: RouteMeta;
  readonly snap: SnapStatus;
  readonly dirty: boolean;
}

export function plottingView(state: SessionState): PlottingView | null {
  const session = openSession(state);
  if (!session) return null;
  return {
    editing: true,
    stops: session.working.stops,
    polyline: session.working.polyline,
    meta: session.working.meta,
    snap: session.snap.status,
    dirty: isDirty(session),
  };
}

export function usePlottingEditor(): PlottingView | null {
  const state = useSessionStore((s) => s.session);
  return plottingView(state);
}

export function plottingEditor(): PlottingView | null {
  return plottingView(sessionState());
}

function now(): number {
  return Date.now();
}

export function addStop(stop: StopLink): void {
  dispatchSession({ type: "AddStop", stop, at: now() });
}

export function insertStopAfter(
  afterId: EntityId | null,
  stop: StopLink,
): void {
  dispatchSession({ type: "InsertStopAfter", afterId, stop, at: now() });
}

export function updateStop(id: EntityId, patch: StopPatch): void {
  dispatchSession({ type: "UpdateStop", id, patch, at: now() });
}

export function moveStop(id: EntityId, location: LonLat): void {
  dispatchSession({ type: "MoveStop", id, location, at: now() });
}

export function reorderStop(from: number, to: number): void {
  dispatchSession({ type: "ReorderStop", from, to, at: now() });
}

export function removeStop(id: EntityId): void {
  dispatchSession({ type: "RemoveStop", id, at: now() });
}

export function setPolyline(polyline: Polyline): void {
  dispatchSession({ type: "SetPolyline", polyline, at: now() });
}

export function setRouteMeta(patch: Partial<RouteMeta>): void {
  dispatchSession({ type: "SetRouteMeta", patch, at: now() });
}

export function setSnapState(status: SnapStatus): void {
  dispatchSession({ type: "SetSnapState", status });
}
