import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { routeKeys } from "@/lib/queryKeys";
import {
  persistRestrictionDraft,
  restoreRestrictionDraft,
  takeRestrictionDraft,
} from "./restrictionDraft";
import { useRestrictionStore } from "./restrictionStore";

/**
 * Keeps a typed restriction range attached to its Route/Direction.
 *
 * The range must survive a browser refresh, not only an unmount: the page
 * cleanup below is invisible to a reload, so the store is also mirrored to
 * sessionStorage while the editor is live and dirty.
 */
export function useRestrictionDraftPersistence(
  routeId: string | null,
  directionId: string | null,
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const route = routeId;
    const direction = directionId;
    // M25/R2: the detail load fills the Direction after the Route opens, so
    // this effect must react to it; reading once on route change left the
    // saved range stranded in sessionStorage.
    if (route && direction) {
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
      if (!restored) useRestrictionStore.getState().exit();
    } else {
      useRestrictionStore.getState().exit();
    }
    // A refresh does not run the cleanup, so mirror every dirty change while
    // the editor is live; the cleanup below flushes the last one.
    const unsubscribe = useRestrictionStore.subscribe((state) => {
      if (route && direction && state.editing && state.dirty) {
        persistRestrictionDraft(route, direction);
      }
    });
    return () => {
      unsubscribe();
      if (route && direction) persistRestrictionDraft(route, direction);
      useRestrictionStore.getState().exit();
    };
  }, [queryClient, routeId, directionId]);
}
