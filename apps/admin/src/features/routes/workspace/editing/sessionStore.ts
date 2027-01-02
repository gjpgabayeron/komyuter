import { create } from "zustand";
import { documentFingerprint } from "./document/fingerprint";
import type { DirectionDocument } from "./document/types";
import { reduce } from "./session/reduce";
import { sessionEpoch } from "./session/effects";
import { isDirty } from "./session/selectors";
import type {
  SerializedSession,
  SessionEffect,
  SessionIntent,
  SessionState,
} from "./session/types";

/**
 * The workspace editing session store (ADR-0039).
 *
 * Holds one `SessionState` per open direction and is the only writer of it:
 * callers dispatch intents and get the reducer's data effects back. Phase 2
 * uses it for the restriction editor; the detour and plotting editors join in
 * phases 3 and 4.
 */
interface SessionStoreState {
  session: SessionState;
  dispatch: (intent: SessionIntent) => readonly SessionEffect[];
}

/** The runner for the reducer's data effects (ADR-0039 §5). It is injected by
 *  `detourLoop.ts` so the store does not import the network layer directly. */
export type SessionEffectRunner = (
  effect: SessionEffect,
  epoch: number,
) => void;

const effectRunners = new Set<SessionEffectRunner>();

/** Registers a runner for one kind of effect (each effect module registers
 *  its own, so the detour loop and the road snap coexist). */
export function addSessionEffectRunner(runner: SessionEffectRunner): void {
  effectRunners.add(runner);
}

export function setSessionEffectRunner(next: SessionEffectRunner | null): void {
  effectRunners.clear();
  if (next) effectRunners.add(next);
}

export const useSessionStore = create<SessionStoreState>((set, get) => ({
  session: { status: "closed", epoch: 0 },
  dispatch: (intent) => {
    const current = get().session;
    const result = reduce(current, intent);
    if (result.state !== current) set({ session: result.state });
    const epoch = sessionEpoch(result.state);
    for (const effect of result.effects) {
      for (const runner of effectRunners) runner(effect, epoch);
    }
    return result.effects;
  },
}));

export function sessionState(): SessionState {
  return useSessionStore.getState().session;
}

export function dispatchSession(
  intent: SessionIntent,
): readonly SessionEffect[] {
  return useSessionStore.getState().dispatch(intent);
}

/** Closes the session (bumping the epoch) — sign-out and route teardown. */
export function resetSessionStore(): void {
  dispatchSession({ type: "CloseDocument" });
}

/** Restores the session half of a persisted draft (same document + base). */
export function restoreSessionDraft(payload: SerializedSession): void {
  dispatchSession({ type: "RestoreSessionDraft", payload, at: Date.now() });
}

/** Adopts a server Direction into the session after an RA-34 adoption. */
export function adoptServerDocument(document: DirectionDocument): void {
  dispatchSession({ type: "AdoptServerDocument", document, at: Date.now() });
}

/**
 * Seeds the session from the loaded server document. A different direction
 * always opens a fresh session; the same direction only re-opens when the
 * session is clean (no edits, no open transaction) and the server content
 * changed — a dirty session keeps its working copy and base version.
 */
export function seedSessionDocument(document: DirectionDocument): void {
  const state = sessionState();
  if (state.status === "open") {
    const session = state.session;
    if (session.documentId === document.id) {
      if (
        !isDirty(session) &&
        !session.transaction &&
        documentFingerprint(session.base.document) !==
          documentFingerprint(document)
      ) {
        dispatchSession({ type: "OpenDocument", document, at: Date.now() });
      }
      return;
    }
  }
  dispatchSession({ type: "OpenDocument", document, at: Date.now() });
}
