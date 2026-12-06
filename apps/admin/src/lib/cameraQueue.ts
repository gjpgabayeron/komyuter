/**
 * One camera move per commit (P4).
 *
 * Four effects can ask MapLibre to move the camera in the same commit: the
 * stop panner (a click), the search focuser (a chosen place), the route fitter
 * (a load) and the padding controller (a layout change). Each used to call
 * `easeTo`/`fitBounds` directly, so the last effect in tree order won and the
 * final camera depended on component order rather than intent.
 *
 * This queue coalesces a commit: every request schedules an `apply` callback,
 * the highest-priority request wins, and the callback runs once on the next
 * microtask. Priority follows the decision recorded in the audit — explicit
 * user navigation, then a search focus, then a route fit, then padding.
 */

export type CameraMoveKind = "padding" | "routeFit" | "poiFocus" | "selection";

const PRIORITY: Record<CameraMoveKind, number> = {
  padding: 0,
  routeFit: 1,
  poiFocus: 2,
  selection: 3,
};

let pending: { kind: CameraMoveKind; apply: () => void } | null = null;
/** A request refused by a higher-priority one: it still has to run, just not in
 *  this commit (L-1). Keeping the highest refused request means nothing the
 *  operator asked for is silently lost. */
let deferred: { kind: CameraMoveKind; apply: () => void } | null = null;
let flushScheduled = false;

function flush() {
  flushScheduled = false;
  const next = pending;
  pending = null;
  next?.apply();
  if (!deferred) return;
  pending = deferred;
  deferred = null;
  flushScheduled = true;
  // A macrotask, not a microtask: the winner owns this commit, and the refused
  // move lands after it rather than in the same flush chain.
  setTimeout(flush, 0);
}

/**
 * Asks for a camera move. A request replaces a queued one of equal or lower
 * priority; a higher-priority request already queued keeps this commit and the
 * caller's request runs on the next one. Returns whether it was accepted now
 * (a refused request is still owed and will run after the winner).
 */
export function scheduleCameraMove(
  kind: CameraMoveKind,
  apply: () => void,
): boolean {
  if (pending && PRIORITY[pending.kind] > PRIORITY[kind]) {
    // Keep the most important of the refused requests; the rest are
    // duplicates of an answer this commit already outranks.
    if (!deferred || PRIORITY[deferred.kind] <= PRIORITY[kind]) {
      deferred = { kind, apply };
    }
    return false;
  }
  pending = { kind, apply };
  if (flushScheduled) return true;
  flushScheduled = true;
  queueMicrotask(flush);
  return true;
}

/** Priority of a move, exposed for tests and call sites that need to compare. */
export function cameraPriority(kind: CameraMoveKind): number {
  return PRIORITY[kind];
}

/** Drops a queued move — test teardown only. */
export function resetCameraQueue(): void {
  pending = null;
  deferred = null;
  flushScheduled = false;
}
