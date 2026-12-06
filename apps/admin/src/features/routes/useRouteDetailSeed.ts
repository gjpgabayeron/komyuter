import { useEffect } from "react";
import { baselineMatchesServer } from "@/lib/baselineContent";
import { readOverviewCache } from "@/lib/overviewCache";
import { usePlottingStore } from "@/lib/plottingStore";
import type { RouteDetail } from "./routesApi";
import { toDraftStops } from "./stopPayload";

/**
 * Seeds the plotting store from a Route's detail payload.
 *
 * The effect lives here rather than in `RouteList` so it can be exercised
 * without the full page; the page mounts it once per open Route.
 */
export function useRouteDetailSeed(
  routeId: string | null,
  detail: RouteDetail | null | undefined,
) {
  useEffect(() => {
    const store = usePlottingStore.getState();
    if (store.routeId === null || store.routeId !== routeId) return;

    // 1) Detail arrived: fill an empty draft, or upgrade a pristine cache seed.
    const base = detail?.directions[0];
    if (base && detail?.route_id === routeId) {
      const state = usePlottingStore.getState();
      const pristineCacheSeed =
        state.seedSource === "cache" &&
        !state.draftDirty &&
        state.stops.length > 0 &&
        state.stops.length === base.stops.length &&
        state.stops.every((stop, i) => stop.id === base.stops[i]?.stop_id);
      // M-8: a clean draft follows the server when the Direction moved on.
      // A dirty draft is never re-seeded; metadata edits are a separate draft.
      const cleanDetailSeed =
        state.seedSource === "detail" &&
        !state.draftDirty &&
        (base.direction_id !== state.directionId ||
          base.version !== state.savedBaseline?.version);
      if (state.stops.length === 0 || pristineCacheSeed || cleanDetailSeed) {
        store.setDirectionId(base.direction_id);
        store.setStops(toDraftStops(base.stops), base.base_polyline);
        store.setPolyline(base.base_polyline);
        store.captureSavedBaseline(base.version);
        store.requestFit();
        usePlottingStore.setState({ seedSource: "detail" });
      } else if (
        state.draftDirty &&
        state.savedBaseline !== null &&
        (state.savedBaseline.version ?? 0) < 1 &&
        baselineMatchesServer(
          state.savedBaseline,
          base.stops,
          base.base_polyline,
        )
      ) {
        // L-21: the draft was seeded from the cached overview, which carries no
        // Version, and it was edited before this detail landed. Its ancestor is
        // exactly this Direction, so the Version is adopted rather than leaving
        // a save the server would have to refuse.
        store.adoptBaselineVersion(base.version);
      }
      return; // dirty draft — never clobber
    }

    // 2) Detail not ready yet: seed instantly from the cached overview payload.
    if (usePlottingStore.getState().stops.length > 0) return;
    const cached = readOverviewCache();
    const row = cached?.find((r) => r.route_id === routeId);
    if (!row?.base_polyline) return;
    usePlottingStore.getState().seedFromOverview({
      polyline: row.base_polyline,
      stops: row.stops.map((stop) => ({
        id: stop.stop_id,
        name: stop.name,
        type: stop.type,
        location: stop.location.coordinates,
      })),
    });
  }, [routeId, detail]);
}
