import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { fareConfigKeys, routeKeys } from "@/lib/queryKeys";
import {
  readOverviewCache,
  writeOverviewCache,
  clearOverviewCache,
} from "@/lib/overviewCache";
import {
  patchRouteCreated,
  patchRouteDeleted,
  patchRouteFromSave,
  patchRouteMeta,
} from "./routeCache";
import type {
  CreateRoutePayload,
  DetourEntity,
  DirectionSaveResult,
  DirectionSummary,
  Route,
  RouteDetail,
  RouteSummary,
  SaveDetourPayload,
  SaveRestrictionPayload,
  CreateDirectionPayload,
  ReplaceDirectionPayload,
  StopEntity,
  UpdateDetourPayload,
  UpdateRestrictionPayload,
} from "./routesApi";
import type { Restriction } from "@komyuter/shared";
import {
  createDetour,
  createRestriction,
  createRoute,
  deactivateRestriction,
  deleteDetour,
  deleteRoute,
  listDetours,
  listRestrictions,
  listOverview,
  getDirectionStops,
  getRoute,
  listDirections,
  listRoutes,
  replaceDirection,
  saveDirection,
  updateDetour,
  updateRestriction,
  updateRoute,
} from "./routesApi";

/**
 * P5: the overview mirror is a persisted copy of route geometry, so any write
 * that changes a route makes it wrong for the next reload (a deleted route came
 * back, an edited polyline was stale). Drop the mirror and refetch the live
 * query when one is mounted.
 */
function refreshOverviewCache(
  queryClient: QueryClient,
  key: readonly unknown[],
) {
  clearOverviewCache();
  void queryClient.invalidateQueries({ queryKey: key });
}

/** Route summary list (listRoutes); refetched on window focus so remote
 *  (multi-admin) changes surface without push infrastructure. */
export function useRoutesQuery() {
  return useQuery({
    queryKey: routeKeys.all,
    queryFn: listRoutes,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: true,
  });
}

/** Overview geometry (all routes' polylines/stops for the overview map),
 *  warmed from the localStorage overview cache for instant reloads. */
export function useOverviewQuery() {
  const query = useQuery({
    queryKey: routeKeys.overview,
    queryFn: listOverview,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    // Warm reloads render the cached geometry IMMEDIATELY alongside the map
    // (no blank state); the refetch then replaces it and RouteOverviewLayer
    // fades the fresh data in. The function form reads localStorage only
    // while the query is actually loading.
    placeholderData: () => readOverviewCache() ?? undefined,
  });
  // Mirror fresh data back to localStorage so the NEXT reload is instant
  // too. Skipped while the placeholder is on screen (that IS the cached
  // value — writing it back would be a needless churn).
  useEffect(() => {
    if (query.data && !query.isPlaceholderData) {
      writeOverviewCache(query.data);
    }
  }, [query.data, query.isPlaceholderData]);
  return query;
}

/** Single route detail (heaviest payload — 30 s stale, 5 min cache).
 *  Disabled until routeId is set. */
export function useRouteQuery(routeId: string | null) {
  return useQuery<RouteDetail>({
    queryKey: routeKeys.detail(routeId ?? ""),
    queryFn: () => getRoute(routeId as string),
    enabled: routeId !== null,
    // Route details are the heaviest payload — cache for 5 min so reopening a
    // route (or switching between routes) reuses the cached copy, and treat
    // them as fresh for 30 s (no refetch on every render).
    staleTime: 30_000,
    gcTime: 5 * 60_000,
  });
}

/** A route's directions list. Disabled until routeId is set. */
export function useDirectionsQuery(routeId: string | null) {
  return useQuery<DirectionSummary[]>({
    queryKey: routeKeys.directions(routeId ?? ""),
    queryFn: () => listDirections(routeId as string),
    enabled: routeId !== null,
    gcTime: 5 * 60_000,
  });
}

/** A direction's stops list. Disabled until directionId is set. */
export function useDirectionStopsQuery(directionId: string | null) {
  return useQuery<StopEntity[]>({
    queryKey: routeKeys.directionStops(directionId ?? ""),
    queryFn: () => getDirectionStops(directionId as string),
    enabled: directionId !== null,
    gcTime: 5 * 60_000,
  });
}

/** Create a route; patches the route-list cache and toasts success. */
export function useCreateRouteMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateRoutePayload) => createRoute(payload),
    onSuccess: (route: RouteSummary) => {
      patchRouteCreated(queryClient, route);
      refreshOverviewCache(queryClient, routeKeys.overview);
      // F4: active_route_count in the fare list just changed.
      void queryClient.invalidateQueries({ queryKey: fareConfigKeys.all });
      toast.success(`Route "${route.name}" created.`);
    },
    onError: (error: Error) => {
      toast.error(error.message);
    },
  });
}

/** Delete a route; patches the route-list cache and toasts success. */
export function useDeleteRouteMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      routeId,
      baseVersion,
    }: {
      routeId: string;
      baseVersion: number;
    }) => deleteRoute(routeId, baseVersion),
    onSuccess: (_result, { routeId }) => {
      patchRouteDeleted(queryClient, routeId);
      refreshOverviewCache(queryClient, routeKeys.overview);
      void queryClient.invalidateQueries({ queryKey: fareConfigKeys.all });
      toast.success("Route deleted.");
    },
    onError: (error: Error) => {
      toast.error(error.message);
    },
  });
}

/** Update route metadata; patches the cache and toasts success. */
export function useUpdateRouteMutation(routeId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: Parameters<typeof updateRoute>[1]) =>
      updateRoute(routeId, patch),
    onSuccess: (route: Route) => {
      patchRouteMeta(queryClient, route);
      refreshOverviewCache(queryClient, routeKeys.overview);
      void queryClient.invalidateQueries({ queryKey: fareConfigKeys.all });
      toast.success("Route updated.");
    },
    // X2: the workspace save owns the failure message; a hook-level toast here
    // duplicated it with different wording.
  });
}

/** Save a new direction (stops + path) for a route; patches the cache.
 *  CONFLICT errors are surfaced as an inline banner, not a toast. */
export function useSaveDirectionMutation(routeId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateDirectionPayload) =>
      saveDirection(routeId, payload),
    onSuccess: (result: DirectionSaveResult) => {
      patchRouteFromSave(queryClient, result);
      // A direction write changes the polyline the overview draws.
      refreshOverviewCache(queryClient, routeKeys.overview);
      // RA-02: the branch switcher and the restriction picker read this list
      // (geometry + version). A save that left it cached showed the old path.
      void queryClient.invalidateQueries({
        queryKey: routeKeys.directions(result.route_id),
      });
    },
    // X2: the workspace save owns every failure (conflict plate or one toast).
  });
}

/** Replace an existing direction (stops + path); patches the cache.
 *  CONFLICT errors are surfaced as an inline banner, not a toast. */
export function useReplaceDirectionMutation(directionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: ReplaceDirectionPayload) =>
      replaceDirection(directionId, payload),
    onSuccess: (result: DirectionSaveResult) => {
      patchRouteFromSave(queryClient, result);
      // A direction write changes the polyline the overview draws.
      refreshOverviewCache(queryClient, routeKeys.overview);
      // RA-02: same list, same staleness — see useSaveDirectionMutation.
      void queryClient.invalidateQueries({
        queryKey: routeKeys.directions(result.route_id),
      });
    },
  });
}

/** A direction's detours (alternative routes). Disabled until directionId. */
export function useDetoursQuery(directionId: string | null) {
  return useQuery<DetourEntity[]>({
    queryKey: routeKeys.detours(directionId ?? ""),
    queryFn: () => listDetours(directionId as string),
    enabled: directionId !== null,
    gcTime: 5 * 60_000,
  });
}

/** Create a detour for a direction; invalidates the detours list. */
export function useCreateDetourMutation(directionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: SaveDetourPayload) =>
      createDetour(directionId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: routeKeys.detours(directionId),
      });
    },
    // X2/L-24: the detour editor shows the refusal inline, and the workspace
    // says "saved" only once it accepts the result it asked for.
  });
}

/** Update a detour (metadata, geometry, notable stops, or activation). */
export function useUpdateDetourMutation(directionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: { detourId: string; patch: UpdateDetourPayload }) =>
      updateDetour(args.detourId, args.patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: routeKeys.detours(directionId),
      });
    },
    // X2/L-24: the detour editor owns the refusal (inline) and the RouteHeader
    // toggle decides its own message, so the hook claims nothing.
  });
}

/** Permanently delete a detour (destructive); invalidates the detours list. */
export function useDeleteDetourMutation(directionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      detourId,
      baseVersion,
    }: {
      detourId: string;
      baseVersion: number;
    }) => deleteDetour(detourId, baseVersion),
    onSuccess: (_result, variables) => {
      void queryClient.invalidateQueries({
        queryKey: routeKeys.detours(directionId),
      });
      queryClient.removeQueries({
        queryKey: routeKeys.detour(directionId, variables.detourId),
      });
      toast.success("Detour deleted.");
    },
    onError: (error: Error) => {
      toast.error(error.message);
    },
  });
}

/** A direction's restrictions (boarding/alighting rules over an index range). */
export function useRestrictionsQuery(directionId: string | null) {
  return useQuery<Restriction[]>({
    queryKey: routeKeys.restrictions(directionId ?? ""),
    queryFn: () => listRestrictions(directionId as string),
    enabled: directionId !== null,
    gcTime: 5 * 60_000,
  });
}

/** Create a restriction for a direction; invalidates the list. */
export function useCreateRestrictionMutation(directionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: SaveRestrictionPayload) =>
      createRestriction(directionId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: routeKeys.restrictions(directionId),
      });
    },
    // X2/L-24: the restriction editor shows the refusal inline, and the
    // workspace speaks for the save it accepts.
  });
}

/** Update a restriction's range, kind, note or active state. */
export function useUpdateRestrictionMutation(directionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: {
      restrictionId: string;
      patch: UpdateRestrictionPayload;
    }) => updateRestriction(args.restrictionId, args.patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: routeKeys.restrictions(directionId),
      });
    },
    // X2/L-24: the restriction editor shows the refusal inline; a later save
    // of the same editor speaks for itself.
  });
}

/** Soft-deactivate a restriction (the server never hard-deletes it). */
export function useDeactivateRestrictionMutation(directionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      restrictionId,
      baseVersion,
    }: {
      restrictionId: string;
      baseVersion: number;
    }) => deactivateRestriction(restrictionId, baseVersion),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: routeKeys.restrictions(directionId),
      });
      toast.success("Restriction deactivated.");
    },
    onError: (error: Error) => {
      toast.error(error.message);
    },
  });
}
