import { create } from "zustand";

/**
 * Recent transport health (S8).
 *
 * `useOnline` only knows whether the browser has a network interface; a
 * reachable browser with a broken backend used to show nothing at all. The API
 * interceptors report failures here, so a 5xx burst raises a persistent notice
 * that clears on the next successful response.
 */
interface RequestHealthState {
  degraded: boolean;
  failures: number;
  reportFailure: () => void;
  reportSuccess: () => void;
  dismiss: () => void;
}

export const useRequestHealth = create<RequestHealthState>((set) => ({
  degraded: false,
  failures: 0,
  reportFailure: () =>
    set((state) => ({ degraded: true, failures: state.failures + 1 })),
  reportSuccess: () => set({ degraded: false, failures: 0 }),
  dismiss: () => set({ degraded: false, failures: 0 }),
}));

/** Imperative hooks for the API interceptors (not React code). */
export function reportRequestFailure(): void {
  useRequestHealth.getState().reportFailure();
}

export function reportRequestSuccess(): void {
  useRequestHealth.getState().reportSuccess();
}
