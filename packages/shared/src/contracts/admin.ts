import { z } from "zod";

import {
  createDetourSchema,
  createDirectionSchema,
  createFareConfigSchema,
  createRestrictionSchema,
  createRouteSchema,
  createStopSchema,
  detourDeleteResultSchema,
  detourSaveResultSchema,
  detourSchema,
  detourUpdateResultSchema,
  directionCreateResultSchema,
  directionDeleteResultSchema,
  directionDetailSchema,
  directionSaveResultSchema,
  directionSummarySchema,
  directionUpdateResultSchema,
  fareConfigDeleteResultSchema,
  fareConfigListItemSchema,
  fareConfigurationSchema,
  overviewRoutesSchema,
  plotStopSchema,
  restrictionDeleteResultSchema,
  restrictionSaveResultSchema,
  restrictionSchema,
  routeDeleteResultSchema,
  routeDetailSchema,
  routeSchema,
  routeSummarySchema,
  stopDeleteResultSchema,
  stopSchema,
  updateDetourSchema,
  updateDirectionSchema,
  updateFareConfigSchema,
  updateRestrictionSchema,
  updateRouteSchema,
  updateStopSchema,
} from "../schemas/domain";
import { geoLineStringSchema } from "../schemas/geometry";
import { defineOperation, type OperationContract } from "./operation";

const idParam = (name: string) => z.object({ [name]: z.string().min(1) });

const routeParamsSchema = idParam("routeId");
const directionParamsSchema = idParam("directionId");
const stopParamsSchema = idParam("stopId");
const detourParamsSchema = idParam("detourId");
const restrictionParamsSchema = idParam("restrictionId");
const fareConfigParamsSchema = idParam("fareConfigId");

const baseVersionQuerySchema = z.object({
  base_version: z.coerce.number().int().min(1),
});

/** The admin's plotted create contract: a plotted save always carries stops. */
export const directionCreatePlottedRequestSchema = createDirectionSchema.extend(
  {
    stops: z.array(plotStopSchema).min(1),
  },
);

/** The legacy non-plotted create contract (stops omitted; response omits version). */
export const directionCreateLegacyRequestSchema = createDirectionSchema
  .omit({ stops: true })
  .strict();

/** The admin's plotted replace contract: geometry, stops and Direction Version. */
export const directionReplacePlottedRequestSchema =
  updateDirectionSchema.extend({
    base_polyline: geoLineStringSchema,
    stops: z.array(plotStopSchema).min(1),
    base_version: z.number().int().min(1),
  });

/** The metadata-only replace branch (server returns DirectionUpdateResult or null). */
export const directionUpdateMetadataRequestSchema = updateDirectionSchema
  .omit({ base_polyline: true, stops: true })
  .extend({ base_version: z.number().int().min(1) })
  .strict();

const updateRouteRequestSchema = updateRouteSchema
  .omit({ route_id: true })
  .extend({ base_version: z.number().int().min(1) });

const baseVersionBodySchema = z.object({
  base_version: z.number().int().min(1),
});

/** Versioned detour/restriction writes always carry a required base_version. */
export const detourCreateRequestSchema = createDetourSchema.extend(
  baseVersionBodySchema.shape,
);
export const detourUpdateRequestSchema = updateDetourSchema.extend(
  baseVersionBodySchema.shape,
);
export const restrictionCreateRequestSchema = createRestrictionSchema.extend(
  baseVersionBodySchema.shape,
);
export const restrictionUpdateRequestSchema = updateRestrictionSchema.extend(
  baseVersionBodySchema.shape,
);

// Routes

export const listRoutesOperation = defineOperation({
  id: "listRoutes",
  method: "GET",
  path: "/api/admin/routes",
  request: {},
  response: z.array(routeSummarySchema),
  successStatus: 200,
});

export const createRouteOperation = defineOperation({
  id: "createRoute",
  method: "POST",
  path: "/api/admin/routes",
  request: { body: createRouteSchema },
  response: routeSummarySchema,
  successStatus: 201,
});

export const getRouteOverviewOperation = defineOperation({
  id: "getRouteOverview",
  method: "GET",
  path: "/api/admin/routes/overview",
  request: {},
  response: overviewRoutesSchema,
  successStatus: 200,
});

export const getRouteOperation = defineOperation({
  id: "getRoute",
  method: "GET",
  path: "/api/admin/routes/:routeId",
  request: { params: routeParamsSchema },
  response: routeDetailSchema,
  successStatus: 200,
});

export const updateRouteOperation = defineOperation({
  id: "updateRoute",
  method: "PUT",
  path: "/api/admin/routes/:routeId",
  request: { params: routeParamsSchema, body: updateRouteRequestSchema },
  response: routeSchema,
  successStatus: 200,
});

export const deleteRouteOperation = defineOperation({
  id: "deleteRoute",
  method: "DELETE",
  path: "/api/admin/routes/:routeId",
  request: { params: routeParamsSchema, query: baseVersionQuerySchema },
  response: routeDeleteResultSchema,
  successStatus: 200,
});

// Directions

export const listDirectionsOperation = defineOperation({
  id: "listDirections",
  method: "GET",
  path: "/api/admin/routes/:routeId/directions",
  request: { params: routeParamsSchema },
  response: z.array(directionSummarySchema),
  successStatus: 200,
});

export const createDirectionPlottedOperation = defineOperation({
  id: "createDirectionPlotted",
  method: "POST",
  path: "/api/admin/routes/:routeId/directions",
  request: {
    params: routeParamsSchema,
    body: directionCreatePlottedRequestSchema,
  },
  response: directionSaveResultSchema,
  successStatus: 201,
});

export const createDirectionLegacyOperation = defineOperation({
  id: "createDirectionLegacy",
  method: "POST",
  path: "/api/admin/routes/:routeId/directions",
  request: {
    params: routeParamsSchema,
    body: directionCreateLegacyRequestSchema,
  },
  response: directionCreateResultSchema,
  successStatus: 201,
});

export const getDirectionOperation = defineOperation({
  id: "getDirection",
  method: "GET",
  path: "/api/admin/directions/:directionId",
  request: { params: directionParamsSchema },
  response: directionDetailSchema,
  successStatus: 200,
});

export const replaceDirectionPlottedOperation = defineOperation({
  id: "replaceDirectionPlotted",
  method: "PUT",
  path: "/api/admin/directions/:directionId",
  request: {
    params: directionParamsSchema,
    body: directionReplacePlottedRequestSchema,
  },
  response: directionSaveResultSchema,
  successStatus: 200,
});

export const updateDirectionMetadataOperation = defineOperation({
  id: "updateDirectionMetadata",
  method: "PUT",
  path: "/api/admin/directions/:directionId",
  request: {
    params: directionParamsSchema,
    body: directionUpdateMetadataRequestSchema,
  },
  response: directionUpdateResultSchema.nullable(),
  successStatus: 200,
});

export const deleteDirectionOperation = defineOperation({
  id: "deleteDirection",
  method: "DELETE",
  path: "/api/admin/directions/:directionId",
  request: { params: directionParamsSchema, query: baseVersionQuerySchema },
  response: directionDeleteResultSchema,
  successStatus: 200,
});

// Stops

export const listDirectionStopsOperation = defineOperation({
  id: "listDirectionStops",
  method: "GET",
  path: "/api/admin/directions/:directionId/stops",
  request: { params: directionParamsSchema },
  response: z.array(stopSchema),
  successStatus: 200,
});

export const createStopOperation = defineOperation({
  id: "createStop",
  method: "POST",
  path: "/api/admin/directions/:directionId/stops",
  request: { params: directionParamsSchema, body: createStopSchema },
  response: stopSchema,
  successStatus: 201,
});

export const updateStopOperation = defineOperation({
  id: "updateStop",
  method: "PUT",
  path: "/api/admin/stops/:stopId",
  request: { params: stopParamsSchema, body: updateStopSchema },
  response: stopSchema,
  successStatus: 200,
});

export const deleteStopOperation = defineOperation({
  id: "deleteStop",
  method: "DELETE",
  path: "/api/admin/stops/:stopId",
  request: { params: stopParamsSchema },
  response: stopDeleteResultSchema,
  successStatus: 200,
});

// Detours

export const listDetoursOperation = defineOperation({
  id: "listDetours",
  method: "GET",
  path: "/api/admin/directions/:directionId/detours",
  request: { params: directionParamsSchema },
  response: z.array(detourSchema),
  successStatus: 200,
});

export const createDetourOperation = defineOperation({
  id: "createDetour",
  method: "POST",
  path: "/api/admin/directions/:directionId/detours",
  request: { params: directionParamsSchema, body: detourCreateRequestSchema },
  response: detourSaveResultSchema,
  successStatus: 201,
});

export const updateDetourOperation = defineOperation({
  id: "updateDetour",
  method: "PUT",
  path: "/api/admin/detours/:detourId",
  request: { params: detourParamsSchema, body: detourUpdateRequestSchema },
  response: detourUpdateResultSchema,
  successStatus: 200,
});

export const deleteDetourOperation = defineOperation({
  id: "deleteDetour",
  method: "DELETE",
  path: "/api/admin/detours/:detourId",
  request: { params: detourParamsSchema, query: baseVersionQuerySchema },
  response: detourDeleteResultSchema,
  successStatus: 200,
});

// Restrictions

export const listRestrictionsOperation = defineOperation({
  id: "listRestrictions",
  method: "GET",
  path: "/api/admin/directions/:directionId/restrictions",
  request: { params: directionParamsSchema },
  response: z.array(restrictionSchema),
  successStatus: 200,
});

export const createRestrictionOperation = defineOperation({
  id: "createRestriction",
  method: "POST",
  path: "/api/admin/directions/:directionId/restrictions",
  request: {
    params: directionParamsSchema,
    body: restrictionCreateRequestSchema,
  },
  response: restrictionSaveResultSchema,
  successStatus: 201,
});

export const updateRestrictionOperation = defineOperation({
  id: "updateRestriction",
  method: "PUT",
  path: "/api/admin/restrictions/:restrictionId",
  request: {
    params: restrictionParamsSchema,
    body: restrictionUpdateRequestSchema,
  },
  response: restrictionSaveResultSchema,
  successStatus: 200,
});

export const deactivateRestrictionOperation = defineOperation({
  id: "deactivateRestriction",
  method: "DELETE",
  path: "/api/admin/restrictions/:restrictionId",
  request: { params: restrictionParamsSchema, query: baseVersionQuerySchema },
  response: restrictionDeleteResultSchema,
  successStatus: 200,
});

// Fare configurations

export const listFareConfigsOperation = defineOperation({
  id: "listFareConfigs",
  method: "GET",
  path: "/api/admin/fare-configs",
  request: {},
  response: z.array(fareConfigListItemSchema),
  successStatus: 200,
});

export const getFareConfigOperation = defineOperation({
  id: "getFareConfig",
  method: "GET",
  path: "/api/admin/fare-configs/:fareConfigId",
  request: { params: fareConfigParamsSchema },
  response: fareConfigurationSchema,
  successStatus: 200,
});

export const createFareConfigOperation = defineOperation({
  id: "createFareConfig",
  method: "POST",
  path: "/api/admin/fare-configs",
  request: { body: createFareConfigSchema },
  response: fareConfigurationSchema,
  successStatus: 201,
});

export const updateFareConfigOperation = defineOperation({
  id: "updateFareConfig",
  method: "PUT",
  path: "/api/admin/fare-configs/:fareConfigId",
  request: { params: fareConfigParamsSchema, body: updateFareConfigSchema },
  response: fareConfigurationSchema,
  successStatus: 200,
});

export const deactivateFareConfigOperation = defineOperation({
  id: "deactivateFareConfig",
  method: "DELETE",
  path: "/api/admin/fare-configs/:fareConfigId",
  request: { params: fareConfigParamsSchema },
  response: fareConfigDeleteResultSchema,
  successStatus: 200,
});

/** Every in-scope admin domain operation, in test order. */
export const ADMIN_OPERATIONS = [
  listRoutesOperation,
  createRouteOperation,
  getRouteOverviewOperation,
  getRouteOperation,
  updateRouteOperation,
  deleteRouteOperation,
  listDirectionsOperation,
  createDirectionPlottedOperation,
  createDirectionLegacyOperation,
  getDirectionOperation,
  replaceDirectionPlottedOperation,
  updateDirectionMetadataOperation,
  deleteDirectionOperation,
  listDirectionStopsOperation,
  createStopOperation,
  updateStopOperation,
  deleteStopOperation,
  listDetoursOperation,
  createDetourOperation,
  updateDetourOperation,
  deleteDetourOperation,
  listRestrictionsOperation,
  createRestrictionOperation,
  updateRestrictionOperation,
  deactivateRestrictionOperation,
  listFareConfigsOperation,
  getFareConfigOperation,
  createFareConfigOperation,
  updateFareConfigOperation,
  deactivateFareConfigOperation,
] as const satisfies readonly OperationContract[];
