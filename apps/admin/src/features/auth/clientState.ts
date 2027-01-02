import { resetEditingSession } from "@/features/routes/workspace/plotting";
import { clearOverviewCache } from "@/lib/overviewCache";
import { queryClient } from "@/lib/queryClient";

/**
 * Drops every trace of the signed-out Account's data (S5).
 *
 * The token lives in localStorage and the server session lives with the
 * identity provider, but the SPA also keeps a React Query cache, an overview
 * cache and the editing-session stores. Without this a second Account signing
 * in on the same tab can read the first one's Routes, drafts and permissions
 * for the cache's lifetime. Called on sign-out and on access revocation.
 */
export function clearClientState(): void {
  void queryClient.cancelQueries();
  queryClient.clear();
  clearOverviewCache();
  resetEditingSession();
}
