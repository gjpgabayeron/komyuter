import type { z } from "zod";
import {
  createDetourSchema,
  createDirectionSchema,
  createRestrictionSchema,
  createRouteSchema,
  updateDetourSchema,
  updateDirectionSchema,
  updateRestrictionSchema,
} from "@komyuter/shared";
import type {
  CoordinatePair,
  Detour,
  DetourDeleteResult,
  DetourSaveResult,
  DetourStop,
  DetourStopInput,
  DetourUpdateResult,
  DirectionDetail,
  DirectionSaveResult,
  DirectionSummary,
  OverviewRouteEntity,
  PlotStopInput,
  Restriction,
  RestrictionDeleteResult,
  RestrictionSaveResult as SharedRestrictionSaveResult,
  Route,
  RouteDeleteResult,
  RouteDetail,
  RouteSummary,
  SnappedPath,
  Stop,
  StopDeleteResult,
} from "@komyuter/shared";
import { api } from "@/lib/api";

// Wire types are inferred from the shared schemas (ADR-0037); these aliases
// keep the admin's existing import names and stay type-only.

/** GET /api/admin/routes row and POST /api/admin/routes result. */
export type { RouteSummary };

/** PUT /api/admin/routes/:routeId result (no `direction_count` on the wire). */
export type { Route };

/** GET /api/admin/routes/:routeId row. */
export type { RouteDetail };

export type RouteDeletePayload = RouteDeleteResult;

/** Wire Stop entity. */
export type StopEntity = Stop;
export type StopDeletePayload = StopDeleteResult;

/** Full Direction embedded in RouteDetail (stops, detours, restrictions). */
export type DirectionEntity = DirectionDetail;
export type { DirectionSummary };

export type CreateRoutePayload = z.infer<typeof createRouteSchema>;

/** A plotted-save stop input; the id the row already has rides along. */
export type SaveStopPayload = PlotStopInput;

type PlottedStops = NonNullable<z.infer<typeof createDirectionSchema>["stops"]>;
type DirectionBasePolyline = z.infer<
  typeof createDirectionSchema
>["base_polyline"];

/**
 * The admin only speaks the plotted save contract: a payload without `stops`
 * selects the server's legacy non-plotted branch, whose response omits
 * `version` and `return_direction` (ADR-0037, issue #127).
 */
export type CreateDirectionPayload = z.infer<typeof createDirectionSchema> & {
  stops: PlottedStops;
};

/** A plotted replace carries the geometry and Direction Version (ADR-0020);
 *  omitting stops selects the server's metadata-only response branch. */
export type ReplaceDirectionPayload = z.infer<typeof updateDirectionSchema> & {
  base_polyline: DirectionBasePolyline;
  stops: PlottedStops;
  base_version: number;
};

export type { DirectionSaveResult };

/** A stop owned by a detour (never part of the base chain). */
export type DetourStopEntity = DetourStop;

/** A detour-stop authoring input (order comes from the array position). */
export type { DetourStopInput };

export type DetourEntity = Detour;

export type SaveDetourPayload = z.infer<typeof createDetourSchema>;

export type UpdateDetourPayload = z.infer<typeof updateDetourSchema>;

/** A restriction's writable fields. `from`/`to` are base-polyline indices. */
export type SaveRestrictionPayload = z.infer<typeof createRestrictionSchema>;

export type UpdateRestrictionPayload = z.infer<typeof updateRestrictionSchema>;

/** A restriction plus the Direction Version its write produced. */
export type RestrictionSaveResult = SharedRestrictionSaveResult;

export type RestrictionDeactivateResult = RestrictionDeleteResult;

export type { DetourSaveResult, DetourUpdateResult, DetourDeleteResult };

export async function listRoutes(): Promise<RouteSummary[]> {
  const { data } = await api.get<RouteSummary[]>("/api/admin/routes");
  return data;
}

/** GET /api/admin/routes/overview — every route's base/return polylines +
 *  stops in ONE request (perf audit: replaces the N+1 overview fetches). */
export async function listOverview(): Promise<OverviewRouteEntity[]> {
  const { data } = await api.get<OverviewRouteEntity[]>(
    "/api/admin/routes/overview",
  );
  return data;
}

export async function createRoute(
  payload: CreateRoutePayload,
): Promise<RouteSummary> {
  const { data } = await api.post<RouteSummary>("/api/admin/routes", payload);
  return data;
}

/** Hard-deletes a route (and its plotted directions + stops via cascade). */
export async function deleteRoute(
  routeId: string,
  baseVersion: number,
): Promise<RouteDeleteResult> {
  const { data } = await api.delete<RouteDeleteResult>(
    `/api/admin/routes/${routeId}?base_version=${baseVersion}`,
  );
  return data;
}

/** Updates route metadata (name, short name, colour, status, fare config). */
export async function updateRoute(
  routeId: string,
  patch: Partial<
    Pick<
      CreateRoutePayload,
      "name" | "short_name" | "color" | "fare_config_id"
    > & { is_active?: boolean }
  > & { base_version: number },
): Promise<Route> {
  const { data } = await api.put<Route>(`/api/admin/routes/${routeId}`, patch);
  return data;
}

export async function getRoute(routeId: string): Promise<RouteDetail> {
  const { data } = await api.get<RouteDetail>(`/api/admin/routes/${routeId}`);
  return data;
}

export async function listDirections(
  routeId: string,
): Promise<DirectionSummary[]> {
  const { data } = await api.get<DirectionSummary[]>(
    `/api/admin/routes/${routeId}/directions`,
  );
  return data;
}

export async function getDirectionStops(directionId: string): Promise<Stop[]> {
  const { data } = await api.get<Stop[]>(
    `/api/admin/directions/${directionId}/stops`,
  );
  return data;
}

/** Atomic create: base direction + stops + derived return in one transaction. */
export async function saveDirection(
  routeId: string,
  payload: CreateDirectionPayload,
): Promise<DirectionSaveResult> {
  const { data } = await api.post<DirectionSaveResult>(
    `/api/admin/routes/${routeId}/directions`,
    payload,
  );
  return data;
}

/** Atomic replace: replaces the direction + re-derives its return. */
export async function replaceDirection(
  directionId: string,
  payload: ReplaceDirectionPayload,
): Promise<DirectionSaveResult> {
  const { data } = await api.put<DirectionSaveResult>(
    `/api/admin/directions/${directionId}`,
    payload,
  );
  return data;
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

export async function listDetours(directionId: string): Promise<Detour[]> {
  const { data } = await api.get<Detour[]>(
    `/api/admin/directions/${directionId}/detours`,
  );
  return data;
}

export async function createDetour(
  directionId: string,
  payload: SaveDetourPayload,
): Promise<DetourSaveResult> {
  const { data } = await api.post<DetourSaveResult>(
    `/api/admin/directions/${directionId}/detours`,
    payload,
  );
  return data;
}

export async function updateDetour(
  detourId: string,
  patch: UpdateDetourPayload,
): Promise<DetourUpdateResult> {
  const { data } = await api.put<DetourUpdateResult>(
    `/api/admin/detours/${detourId}`,
    patch,
  );
  return data;
}

export async function deleteDetour(
  detourId: string,
  baseVersion: number,
): Promise<DetourDeleteResult> {
  const { data } = await api.delete<DetourDeleteResult>(
    `/api/admin/detours/${detourId}?base_version=${baseVersion}`,
  );
  return data;
}

export async function listRestrictions(
  directionId: string,
): Promise<Restriction[]> {
  const { data } = await api.get<Restriction[]>(
    `/api/admin/directions/${directionId}/restrictions`,
  );
  return data;
}

export async function createRestriction(
  directionId: string,
  payload: SaveRestrictionPayload,
): Promise<RestrictionSaveResult> {
  const { data } = await api.post<RestrictionSaveResult>(
    `/api/admin/directions/${directionId}/restrictions`,
    payload,
  );
  return data;
}

export async function updateRestriction(
  restrictionId: string,
  patch: UpdateRestrictionPayload,
): Promise<RestrictionSaveResult> {
  const { data } = await api.put<RestrictionSaveResult>(
    `/api/admin/restrictions/${restrictionId}`,
    patch,
  );
  return data;
}

export async function deactivateRestriction(
  restrictionId: string,
  baseVersion: number,
): Promise<RestrictionDeleteResult> {
  const { data } = await api.delete<RestrictionDeleteResult>(
    `/api/admin/restrictions/${restrictionId}?base_version=${baseVersion}`,
  );
  return data;
}
