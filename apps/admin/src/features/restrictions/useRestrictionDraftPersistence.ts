import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { routeKeys } from "@/lib/queryKeys";
import {
  documentFromRouteDetail,
  resetRestrictionEditor,
  seedSessionDocument,
  useRestrictionUiStore,
  useSessionStore,
  type WireRouteDetail,
} from "@/features/routes/workspace/editing";
import {
  persistRestrictionDraft,
  restoreRestrictionDraft,
  takeRestrictionDraft,
} from "./restrictionDraft";

/**
 * Keeps a typed restriction range attached to its Route/Direction and seeds
 * the editing session's document from the loaded route detail.
 *
 * The range must survive a browser refresh, not only an unmount: the page
 * cleanup below is invisible to a reload, so the editor is also mirrored to
 * sessionStorage while it is live and dirty.
 */
export function useRestrictionDraftPersistence(
  routeId: string | null,
  directionId: string | null,
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const route = routeId;
    const direction = directionId;
    const seed = () => {
      if (!route || !direction) return;
      const detail = queryClient.getQueryData<WireRouteDetail>(
        routeKeys.detail(route),
      );
      if (!detail) return;
      const document = documentFromRouteDetail(detail, direction);
      if (document) seedSessionDocument(document);
    };
    // M25/R2: the detail load fills the Direction after the Route opens, so
    // this effect must react to it; reading once on route change left the
    // saved range stranded in sessionStorage.
    if (route && direction) {
      seed();
      const saved = takeRestrictionDraft(route, direction);
      // L-13: the saved range may name a Restriction or Detour that has been
      // deleted since. Validate against what the cache holds; an absent list
      // (null) validates nothing, so a cold cache never discards work.
      const restrictions = queryClient.getQueryData<
        { restriction_id: string }[]
      >(routeKeys.restrictions(direction));
      const detours = queryClient.getQueryData<{ detour_id: string }[]>(
        routeKeys.detours(direction),
      );
      const restored =
        saved !== null &&
        restoreRestrictionDraft(saved, {
          restrictionIds:
            restrictions?.map((row) => row.restriction_id) ?? null,
          detourIds: detours?.map((row) => row.detour_id) ?? null,
        });
      if (!restored) resetRestrictionEditor();
    } else {
      resetRestrictionEditor();
    }
    // A refresh does not run the cleanup, so mirror every dirty change while
    // the editor is live; the cleanup below flushes the last one.
    const persist = () => {
      if (route && direction) persistRestrictionDraft(route, direction);
    };
    const unsubscribeSession = useSessionStore.subscribe(persist);
    const unsubscribeUi = useRestrictionUiStore.subscribe(persist);
    // The detail query can resolve after this effect runs; re-seed when the
    // cache updates so the session always has the loaded document.
    const unsubscribeCache = queryClient.getQueryCache().subscribe(() => {
      seed();
    });
    return () => {
      unsubscribeSession();
      unsubscribeUi();
      unsubscribeCache();
      persist();
      resetRestrictionEditor();
    };
  }, [queryClient, routeId, directionId]);
}
