import { useEffect } from "react";
import { readOverviewCache } from "@/lib/overviewCache";
import { documentFromRouteDetail } from "@/features/routes/workspace/editing";
import {
  seedDocumentFromServer,
  usePlottingStore,
} from "@/features/routes/workspace/plotting";
import type { RouteDetail } from "./routesApi";

/**
 * Seeds the editing session from a Route's detail payload.
 *
 * The effect lives here rather than in `RouteList` so it can be exercised
 * without the full page; the page mounts it once per open Route. A dirty
 * session is never re-seeded (it keeps its working copy and base version); a
 * clean one follows the server document. Before the detail arrives the draft
 * is seeded from the cached overview payload so the map paints instantly.
 */
export function useRouteDetailSeed(
  routeId: string | null,
  detail: RouteDetail | null | undefined,
) {
  useEffect(() => {
    const store = usePlottingStore.getState();
    if (store.routeId === null || store.routeId !== routeId) return;

    // 1) Detail arrived: seed or upgrade the session's document.
    const base = detail?.directions[0];
    if (base && detail?.route_id === routeId) {
      const document = documentFromRouteDetail(detail, base.direction_id);
      if (document) seedDocumentFromServer(document);
      return;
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
