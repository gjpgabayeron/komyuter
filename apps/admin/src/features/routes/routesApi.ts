import type { CoordinatePair, SnappedPath } from "@komyuter/shared";
import {
  createDetourOperation,
  createDirectionPlottedOperation,
  createRestrictionOperation,
  createRouteOperation,
  deactivateRestrictionOperation,
  deleteDetourOperation,
  deleteRouteOperation,
  deleteStopOperation,
  getDirectionOperation,
  getRouteOperation,
  getRouteOverviewOperation,
  listDetoursOperation,
  listDirectionStopsOperation,
  listDirectionsOperation,
  listRestrictionsOperation,
  listRoutesOperation,
  replaceDirectionPlottedOperation,
  updateDetourOperation,
  updateRestrictionOperation,
  updateRouteOperation,
  type OperationBody,
  type OperationResponse,
} from "@komyuter/shared/contracts";
import { api } from "@/lib/api";
import { requestOperation } from "@/lib/contracts";

// Wire types are derived from the operation contracts (ADR-0038); these aliases
// keep the admin's existing import names and stay type-only.

/** GET /api/admin/routes row and POST /api/admin/routes result. */
export type RouteSummary = OperationResponse<
  typeof listRoutesOperation
>[number];

/** PUT /api/admin/routes/:routeId result (no `direction_count` on the wire). */
export type Route = OperationResponse<typeof updateRouteOperation>;

/** GET /api/admin/routes/:routeId row. */
export type RouteDetail = OperationResponse<typeof getRouteOperation>;

export type RouteDeletePayload = OperationResponse<typeof deleteRouteOperation>;

/** Wire Stop entity. */
export type StopEntity = OperationResponse<
  typeof listDirectionStopsOperation
>[number];
export type StopDeletePayload = OperationResponse<typeof deleteStopOperation>;

/** Full Direction embedded in RouteDetail (stops, detours, restrictions). */
export type DirectionEntity = OperationResponse<typeof getDirectionOperation>;
export type DirectionSummary = OperationResponse<
  typeof listDirectionsOperation
>[number];

export type CreateRoutePayload = OperationBody<typeof createRouteOperation>;

/** A plotted-save stop input; the id the row already has rides along. */
export type SaveStopPayload = OperationBody<
  typeof createDirectionPlottedOperation
>["stops"][number];

/**
 * The admin only speaks the plotted save contract: a payload without `stops`
 * selects the server's legacy non-plotted branch, whose response omits
 * `version` and `return_direction` (ADR-0037, issue #127).
 */
export type CreateDirectionPayload = OperationBody<
  typeof createDirectionPlottedOperation
>;

/** A plotted replace carries the geometry and Direction Version (ADR-0020);
 *  omitting stops selects the server's metadata-only response branch. */
export type ReplaceDirectionPayload = OperationBody<
  typeof replaceDirectionPlottedOperation
>;

export type DirectionSaveResult = OperationResponse<
  typeof replaceDirectionPlottedOperation
>;

/** A stop owned by a detour (never part of the base chain). */
export type DetourEntity = OperationResponse<
  typeof listDetoursOperation
>[number];
export type DetourStopEntity = DetourEntity["detour_stops"][number];

/** A detour-stop authoring input (order comes from the array position). */
export type DetourStopInput = NonNullable<
  OperationBody<typeof createDetourOperation>["detour_stops"]
>[number];

export type SaveDetourPayload = OperationBody<typeof createDetourOperation>;
export type UpdateDetourPayload = OperationBody<typeof updateDetourOperation>;

/** A restriction's writable fields. `from`/`to` are base-polyline indices. */
export type SaveRestrictionPayload = OperationBody<
  typeof createRestrictionOperation
>;
export type UpdateRestrictionPayload = OperationBody<
  typeof updateRestrictionOperation
>;

/** A restriction plus the Direction Version its write produced. */
export type RestrictionSaveResult = OperationResponse<
  typeof createRestrictionOperation
>;
export type RestrictionDeactivateResult = OperationResponse<
  typeof deactivateRestrictionOperation
>;

export type DetourSaveResult = OperationResponse<typeof createDetourOperation>;
export type DetourUpdateResult = OperationResponse<
  typeof updateDetourOperation
>;
export type DetourDeleteResult = OperationResponse<
  typeof deleteDetourOperation
>;

export async function listRoutes(): Promise<RouteSummary[]> {
  return requestOperation(listRoutesOperation);
}

/** GET /api/admin/routes/overview — every route's base/return polylines +
 *  stops in ONE request (perf audit: replaces the N+1 overview fetches). */
export async function listOverview(): Promise<
  OperationResponse<typeof getRouteOverviewOperation>
> {
  return requestOperation(getRouteOverviewOperation);
}

export async function createRoute(
  payload: CreateRoutePayload,
): Promise<RouteSummary> {
  return requestOperation(createRouteOperation, { body: payload });
}

/** Hard-deletes a route (and its plotted directions + stops via cascade). */
export async function deleteRoute(
  routeId: string,
  baseVersion: number,
): Promise<RouteDeletePayload> {
  return requestOperation(deleteRouteOperation, {
    params: { routeId },
    query: { base_version: baseVersion },
  });
}

/** Updates route metadata (name, short name, colour, status, fare config). */
export async function updateRoute(
  routeId: string,
  patch: Omit<OperationBody<typeof updateRouteOperation>, "base_version"> & {
    base_version: number;
  },
): Promise<Route> {
  return requestOperation(updateRouteOperation, {
    params: { routeId },
    body: patch,
  });
}

export async function getRoute(routeId: string): Promise<RouteDetail> {
  return requestOperation(getRouteOperation, { params: { routeId } });
}

export async function listDirections(
  routeId: string,
): Promise<DirectionSummary[]> {
  return requestOperation(listDirectionsOperation, { params: { routeId } });
}

export async function getDirectionStops(
  directionId: string,
): Promise<StopEntity[]> {
  return requestOperation(listDirectionStopsOperation, {
    params: { directionId },
  });
}

/** Atomic create: base direction + stops + derived return in one transaction. */
export async function saveDirection(
  routeId: string,
  payload: CreateDirectionPayload,
): Promise<DirectionSaveResult> {
  return requestOperation(createDirectionPlottedOperation, {
    params: { routeId },
    body: payload,
  });
}

/** Atomic replace: replaces the direction + re-derives its return. */
export async function replaceDirection(
  directionId: string,
  payload: ReplaceDirectionPayload,
): Promise<DirectionSaveResult> {
  return requestOperation(replaceDirectionPlottedOperation, {
    params: { directionId },
    body: payload,
  });
}

/** Road-following preview via the admin Mapbox proxy ([lng,lat] order). */
export async function snapPreview(
  coordinates: CoordinatePair[],
): Promise<SnappedPath> {
  const query = coordinates.map(([lng, lat]) => `${lng},${lat}`).join(";");
  const { data } = await api.get<SnappedPath>(
    `/api/admin/mapbox/directions?coordinates=${encodeURIComponent(query)}`,
  );
  return data;
}

export async function listDetours(
  directionId: string,
): Promise<DetourEntity[]> {
  return requestOperation(listDetoursOperation, { params: { directionId } });
}

export async function createDetour(
  directionId: string,
  payload: SaveDetourPayload,
): Promise<DetourSaveResult> {
  return requestOperation(createDetourOperation, {
    params: { directionId },
    body: payload,
  });
}

export async function updateDetour(
  detourId: string,
  patch: UpdateDetourPayload,
): Promise<DetourUpdateResult> {
  return requestOperation(updateDetourOperation, {
    params: { detourId },
    body: patch,
  });
}

export async function deleteDetour(
  detourId: string,
  baseVersion: number,
): Promise<DetourDeleteResult> {
  return requestOperation(deleteDetourOperation, {
    params: { detourId },
    query: { base_version: baseVersion },
  });
}

export async function listRestrictions(
  directionId: string,
): Promise<OperationResponse<typeof listRestrictionsOperation>> {
  return requestOperation(listRestrictionsOperation, {
    params: { directionId },
  });
}

export async function createRestriction(
  directionId: string,
  payload: SaveRestrictionPayload,
): Promise<RestrictionSaveResult> {
  return requestOperation(createRestrictionOperation, {
    params: { directionId },
    body: payload,
  });
}

export async function updateRestriction(
  restrictionId: string,
  patch: UpdateRestrictionPayload,
): Promise<RestrictionSaveResult> {
  return requestOperation(updateRestrictionOperation, {
    params: { restrictionId },
    body: patch,
  });
}

export async function deactivateRestriction(
  restrictionId: string,
  baseVersion: number,
): Promise<RestrictionDeactivateResult> {
  return requestOperation(deactivateRestrictionOperation, {
    params: { restrictionId },
    query: { base_version: baseVersion },
  });
}
