import type {
  EditingSession,
  SerializedSession,
  SessionEffect,
  SessionState,
} from "./types";

/**
 * Effect ownership (ADR-0039 §5).
 *
 * The reducer returns plain-data effects; the runner stamps the session epoch
 * on every request and the reducer drops any result whose epoch is not the
 * current one. No hook or action checks ownership itself.
 */
export interface StampedEffect {
  readonly epoch: number;
  readonly effect: SessionEffect;
}

export function sessionEpoch(state: SessionState): number {
  return state.status === "closed" ? state.epoch : state.session.epoch;
}

export function stampEffects(
  effects: readonly SessionEffect[],
  epoch: number,
): readonly StampedEffect[] {
  return effects.map((effect) => ({ epoch, effect }));
}

/** A result is owned only when its epoch is the session's current epoch. */
export function acceptsResult(
  currentEpoch: number,
  result: { readonly epoch: number },
): boolean {
  return result.epoch === currentEpoch;
}

/** The draft payload: the working copy, its base identity, selection and the
 *  open preview (an in-flight detour or restriction draft). */
export function serializeSession(session: EditingSession): SerializedSession {
  return {
    documentId: session.documentId,
    baseVersion: session.base.document.version,
    baseFingerprint: session.base.fingerprint,
    working: session.working,
    selection: session.selection,
    preview: session.preview,
    pathStopIds: session.pathStopIds,
  };
}
