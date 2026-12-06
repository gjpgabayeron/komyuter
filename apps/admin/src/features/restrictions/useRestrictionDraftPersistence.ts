import { useEffect } from "react";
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
  useEffect(() => {
    const route = routeId;
    const direction = directionId;
    // M25/R2: the detail load fills the Direction after the Route opens, so
    // this effect must react to it; reading once on route change left the
    // saved range stranded in sessionStorage.
    if (route && direction) {
      const saved = takeRestrictionDraft(route, direction);
      if (saved) restoreRestrictionDraft(saved);
      else useRestrictionStore.getState().exit();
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
  }, [routeId, directionId]);
}
