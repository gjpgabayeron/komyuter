import type { CoordinatePair, SnappedPath } from "@komyuter/shared";
import { snapPreview } from "@/features/routes/routesApi";
import {
  addSessionEffectRunner,
  dispatchSession,
  sessionState,
} from "./sessionStore";
import type { SnapOutcome, SnapState, SessionEffect } from "./session/types";

/**
 * Runs the road-snap requests emitted by the reducer (ADR-0039 §5, Phase 4).
 *
 * The reducer never awaits: it emits `snap` with the coordinates and the
 * generation it recorded on `session.snap`. The runner debounces the network
 * call (`SNAP_DEBOUNCE_MS`, the old store's window), asks the fetcher for the
 * road path and dispatches `SnapResult` stamped with the epoch and generation
 * of the request. The reducer drops a result whose epoch or generation no
 * longer matches, so a stale answer can never commit a path.
 */
export const SNAP_DEBOUNCE_MS = 300;

export type SnapFetcher = (
  coordinates: CoordinatePair[],
) => Promise<SnappedPath>;

const defaultFetcher: SnapFetcher = (coordinates) => snapPreview(coordinates);

let fetcher: SnapFetcher = defaultFetcher;
let bound = false;

/** Test seam: pass `null` to restore the Mapbox fetcher. */
export function bindSnapFetcher(next: SnapFetcher | null): void {
  bound = next !== null;
  fetcher = next ?? defaultFetcher;
}

/** True once a fetcher (the real one or a test seam) was bound. */
export function snapFetcherBound(): boolean {
  return bound;
}

/** Cancels a scheduled (debounced) snap request without touching state. */
export function cancelPendingSnap(): void {
  clearPending();
}

let snapTimer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;
let pending: {
  readonly epoch: number;
  readonly generation: number;
  readonly coordinates: CoordinatePair[];
} | null = null;
const tasks = new Set<Promise<void>>();

function clearPending(): void {
  if (snapTimer) {
    clearTimeout(snapTimer);
    snapTimer = null;
  }
  pending = null;
}

function runSnap(
  epoch: number,
  generation: number,
  coordinates: CoordinatePair[],
): Promise<void> {
  const task = (async () => {
    let outcome: SnapOutcome;
    try {
      const result = await fetcher(coordinates);
      if (result.snapped && result.polyline) {
        outcome = {
          snapped: true,
          polyline: { coordinates: result.polyline.coordinates },
          distanceMeters: result.distanceMeters ?? 0,
        };
      } else {
        outcome = { snapped: false, warning: result.warning ?? null };
      }
    } catch {
      outcome = { snapped: false, warning: "upstream_error" };
    }
    dispatchSession({
      type: "SnapResult",
      epoch,
      generation,
      outcome,
      at: Date.now(),
    });
  })();
  tasks.add(task);
  inFlight = task;
  void task.finally(() => {
    tasks.delete(task);
    if (inFlight === task) inFlight = null;
  });
  return task;
}

type SnapEffect = Extract<SessionEffect, { type: "snap" }>;

export function runSnapEffect(
  effect: SnapEffect,
  epoch: number,
): Promise<void> | null {
  clearPending();
  const coordinates = [...effect.coordinates] as CoordinatePair[];
  const request = {
    epoch,
    generation: effect.generation,
    coordinates,
  };
  pending = request;
  snapTimer = setTimeout(() => {
    snapTimer = null;
    if (pending !== request) return;
    pending = null;
    void runSnap(request.epoch, request.generation, request.coordinates);
  }, SNAP_DEBOUNCE_MS);
  return null;
}

/**
 * Fires a pending (debounced) request NOW and awaits it, or awaits an
 * in-flight one, so a save sees the road path and association the edit
 * produced.
 */
export async function resolvePendingSnap(): Promise<SnapState | null> {
  if (snapTimer && pending) {
    const request = pending;
    clearPending();
    await runSnap(request.epoch, request.generation, request.coordinates);
  } else if (inFlight) {
    await inFlight;
  }
  const state = sessionState();
  return state.status === "open" ? state.session.snap : null;
}

/** Resolves when every snap request started so far has been dispatched. */
export function whenSnapsSettled(): Promise<void> {
  return Promise.allSettled([...tasks]).then(() => undefined);
}

addSessionEffectRunner((effect, epoch) => {
  if (effect.type === "snap") runSnapEffect(effect, epoch);
  if (effect.type === "cancelSnap") clearPending();
});
