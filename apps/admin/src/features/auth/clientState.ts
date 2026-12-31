import { useDetourStore } from "@/features/detours/detourStore";
import { useRestrictionStore } from "@/features/restrictions/restrictionStore";
import { clearOverviewCache } from "@/lib/overviewCache";
import { usePlottingStore } from "@/lib/plottingStore";
import { queryClient } from "@/lib/queryClient";

/**
 * Drops every trace of the signed-out Account's data (S5).
 *
 * The token lives in localStorage and the server session lives with the
 * identity provider, but the SPA also keeps a React Query cache, an overview
 * cache and three zustand stores. Without this a second Account signing in on the same tab can read
 * the first one's Routes, drafts and permissions for the cache's lifetime.
 * Called on sign-out and on access revocation.
 */
export function clearClientState(): void {
  void queryClient.cancelQueries();
  queryClient.clear();
  clearOverviewCache();
  usePlottingStore.getState().reset();
  useDetourStore.getState().close();
  useRestrictionStore.getState().reset();
}
