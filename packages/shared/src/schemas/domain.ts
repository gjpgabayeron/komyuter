import { z } from "zod";
import { geoPointSchema, geoLineStringSchema } from "./geometry";

export const stopTypeSchema = z.enum([
  "terminal",
  "major_stop",
  "waiting_area",
]);

/** Which direction of the pair a row is: the admin-plotted base or the
 *  auto-derived return (ADR-0011). */
export const directionKindSchema = z.enum(["base", "return"]);

export const restrictionKindSchema = z.enum([
  "no_loading",
  "no_unloading",
  "both",
]);

export const routeIdSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "route_id must be a lower-case slug");

/**
 * The read/wire contract (ADR-0037): the server's runtime JSON is the truth.
 * Every schema below is strict so a contract test parsing a real response
 * rejects any field the contract does not declare (unknown keys are errors).
 * None of these is attached as a Fastify response schema.
 */

const isoDateTimeSchema = z.iso.datetime();

/** An Account named as creator or last writer (ADR-0025), or null when the
 *  write was never recorded. */
export const attributedAccountSchema = z.strictObject({
  userId: z.string(),
  name: z.string(),
});

export const attributionSchema = attributedAccountSchema.nullable();

const auditFields = {
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
  created_by: attributionSchema,
  updated_by: attributionSchema,
};

/** Wire Route entity (the bare read shape; envelopes wrap it). */
export const routeSchema = z.strictObject({
  route_id: routeIdSchema,
  name: z.string(),
  short_name: z.string(),
  color: z.string().nullable(),
  is_active: z.boolean(),
  fare_config_id: z.string().nullable(),
  version: z.number().int().min(1),
  ...auditFields,
});

/** Wire Stop entity. `derived_from_stop_id` is a storage/export column and is
 *  deliberately not on the wire. */
export const stopSchema = z.strictObject({
  stop_id: z.string(),
  direction_id: z.string(),
  name: z.string(),
  stop_order: z.number().int(),
  type: stopTypeSchema,
  location: geoPointSchema,
  is_guaranteed_service: z.boolean(),
  ar_marker_enabled: z.boolean(),
  landmark_hint: z.string().nullable(),
  notes: z.string().nullable(),
  is_active: z.boolean(),
  ...auditFields,
});

/** Wire Stop owned by a detour (never part of the base chain). */
export const detourStopSchema = z.strictObject({
  detour_stop_id: z.string(),
  detour_id: z.string(),
  stop_order: z.number().int(),
  name: z.string(),
  location: geoPointSchema,
  type: stopTypeSchema,
  is_guaranteed_service: z.boolean(),
  landmark_hint: z.string().nullable(),
  notes: z.string().nullable(),
  ...auditFields,
});

/** Wire Detour entity. */
export const detourSchema = z.strictObject({
  detour_id: z.string(),
  direction_id: z.string(),
  label: z.string(),
  entry: geoPointSchema,
  exit: geoPointSchema,
  detour_polyline: geoLineStringSchema,
  additional_distance_meters: z.number().int().nullable(),
  commuter_instruction: z.string(),
  driver_instruction: z.string().nullable(),
  detour_stops: z.array(detourStopSchema),
  is_active: z.boolean(),
  ...auditFields,
});

/** Wire Restriction entity. */
export const restrictionSchema = z.strictObject({
  restriction_id: z.string(),
  direction_id: z.string(),
  detour_id: z.string().nullable(),
  from_coord_index: z.number().int().min(0),
  to_coord_index: z.number().int().min(0),
  kind: restrictionKindSchema,
  note: z.string().nullable(),
  is_active: z.boolean(),
  ...auditFields,
});

/** Wire FareConfiguration entity. */
export const fareConfigurationSchema = z.strictObject({
  fare_config_id: z.string(),
  label: z.string(),
  base_fare: z.number(),
  base_distance_km: z.number(),
  rate_per_km: z.number(),
  student_discount_pct: z.number(),
  senior_discount_pct: z.number(),
  is_default: z.boolean(),
  is_active: z.boolean(),
  ...auditFields,
});

/** Wire Direction entity without its children. `direction_kind` is a storage
 *  column and deliberately not on the wire. */
export const directionSchema = z.strictObject({
  direction_id: z.string(),
  route_id: z.string(),
  label: z.string(),
  base_polyline: geoLineStringSchema,
  origin_stop_id: z.string().nullable(),
  destination_stop_id: z.string().nullable(),
  is_active: z.boolean(),
  version: z.number().int().min(1),
  ...auditFields,
});

/** The directions LIST payload is the bare Direction entity (no children). */
export const directionSummarySchema = directionSchema;

/** The direction DETAIL payload embeds its stops, detours and restrictions. */
export const directionDetailSchema = directionSchema.extend({
  stops: z.array(stopSchema),
  detours: z.array(detourSchema),
  restrictions: z.array(restrictionSchema),
});

/** The flat direction payload a plotted save returns for the base and the
 *  derived return (stops only). */
export const directionPayloadSchema = directionSchema.extend({
  stops: z.array(stopSchema),
});

/** POST/PUT plotted direction save result: base payload, derived return and
 *  any stale-restriction warnings. */
export const directionSaveResultSchema = directionPayloadSchema.extend({
  return_direction: directionPayloadSchema,
  restriction_warnings: z.array(z.string()),
});

/** The legacy non-plotted create result: the flat payload WITHOUT `version`
 *  (recorded inconsistency; no other direction response omits it). */
export const directionCreateResultSchema = directionPayloadSchema.omit({
  version: true,
});

/** PUT /directions/:id metadata branch result. */
export const directionUpdateResultSchema = directionDetailSchema.extend({
  restriction_warnings: z.array(z.string()),
});

/** DELETE /directions/:id result. */
export const directionDeleteResultSchema = z.strictObject({
  direction_id: z.string(),
  is_active: z.boolean(),
});

/** GET /routes and POST /routes row. */
export const routeSummarySchema = routeSchema.extend({
  direction_count: z.number().int().min(0),
});

/** GET /routes/:routeId detail (embedded full directions). */
export const routeDetailSchema = routeSchema.extend({
  directions: z.array(directionDetailSchema),
});

/** DELETE /routes/:routeId result. */
export const routeDeleteResultSchema = z.strictObject({
  route_id: z.string(),
});

/** DELETE /stops/:stopId result. */
export const stopDeleteResultSchema = z.strictObject({
  stop_id: z.string(),
  is_active: z.boolean(),
});

/** POST/PUT detour save result. */
export const detourSaveResultSchema = detourSchema.extend({
  direction_version: z.number().int().min(1),
});

/** PUT /detours/:detourId result (adds stale-restriction warnings). */
export const detourUpdateResultSchema = detourSaveResultSchema.extend({
  restriction_warnings: z.array(z.string()),
});

/** DELETE /detours/:detourId result. */
export const detourDeleteResultSchema = z.strictObject({
  detour_id: z.string(),
  direction_version: z.number().int().min(1),
});

/** POST/PUT restriction save result. */
export const restrictionSaveResultSchema = restrictionSchema.extend({
  direction_version: z.number().int().min(1),
});

/** DELETE /restrictions/:restrictionId result. */
export const restrictionDeleteResultSchema = z.strictObject({
  restriction_id: z.string(),
  is_active: z.boolean(),
  direction_version: z.number().int().min(1),
});

/** GET /fare-configs list row (adds active Route reference count). */
export const fareConfigListItemSchema = fareConfigurationSchema.extend({
  active_route_count: z.number().int().min(0),
});

/** DELETE /fare-configs/:fareConfigId result. */
export const fareConfigDeleteResultSchema = z.strictObject({
  fare_config_id: z.string(),
  is_active: z.boolean(),
});

/**
 * One route's overview rendering payload: its base (admin-plotted) polyline,
 * the derived return (null for legacy single directions), and the base
 * direction's stops. Fetched in a SINGLE request so the overview never
 * fans out N detail calls (perf audit). The server emits the FULL Stop
 * payload, so the schema declares full stops.
 */
export const overviewRouteSchema = z.strictObject({
  route_id: routeIdSchema,
  name: z.string(),
  color: z.string().nullable(),
  is_active: z.boolean(),
  base_polyline: geoLineStringSchema.nullable(),
  return_polyline: geoLineStringSchema.nullable(),
  stops: z.array(stopSchema),
});

export const overviewRoutesSchema = z.array(overviewRouteSchema);

export type OverviewRouteEntity = z.infer<typeof overviewRouteSchema>;

export const createRouteSchema = z.object({
  route_id: routeIdSchema.optional(),
  name: z.string().min(1),
  short_name: z.string().min(1),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional(),
  fare_config_id: z.string().min(1).nullable().optional(),
  is_active: z.boolean().optional(),
});

export const updateRouteSchema = createRouteSchema.partial().extend({
  is_active: z.boolean().optional(),
  /** The Route Version the save is based on (ADR-0020). Optional in the
   *  schema so body validation cannot outrank the Permission check; the
   *  handler refuses a save without it. */
  base_version: z.number().int().min(1).optional(),
});

/** A detour stop input — same shape as a base stop input, scoped to its
 *  detour by the detour's own save (order comes from the array position).
 *  `detour_stop_id` is the row the replace keeps, so its creator attribution
 *  survives a re-save (D1). An unknown id is treated as a new stop. */
export const detourStopInputSchema = z.object({
  detour_stop_id: z.string().min(1).optional(),
  name: z.string().min(1),
  location: geoPointSchema,
  type: stopTypeSchema.optional(),
  is_guaranteed_service: z.boolean().optional(),
  landmark_hint: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
});

export const createStopSchema = z.object({
  name: z.string().min(1),
  type: stopTypeSchema,
  location: geoPointSchema,
  stop_order: z.number().int().min(1).optional(),
  is_guaranteed_service: z.boolean().optional(),
  landmark_hint: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
});

/** A plotted-save stop: the same shape plus the id the row already has. The
 *  save upserts by it (ADR-0031); an unknown id is treated as a new stop, so a
 *  Draft from before stable ids still saves once. */
export const plotStopSchema = createStopSchema.extend({
  stop_id: z.string().min(1).optional(),
});

export const createDirectionSchema = z.object({
  label: z.string().min(1),
  base_polyline: geoLineStringSchema,
  origin_stop_id: z.string().min(1).nullable().optional(),
  destination_stop_id: z.string().min(1).nullable().optional(),
  stops: z.array(plotStopSchema).optional(),
});

export const updateDirectionSchema = createDirectionSchema.partial().extend({
  is_active: z.boolean().optional(),
  /** The Direction Version the save is based on (ADR-0020). Optional in the
   *  schema; the handler refuses a save without it. */
  base_version: z.number().int().min(1).optional(),
});

export const updateStopSchema = createStopSchema.partial().extend({
  is_active: z.boolean().optional(),
});

export const createDetourSchema = z.object({
  label: z.string().min(1),
  entry: geoPointSchema,
  exit: geoPointSchema,
  detour_polyline: geoLineStringSchema,
  additional_distance_meters: z.number().int().min(0).nullable().optional(),
  commuter_instruction: z.string().min(1),
  driver_instruction: z.string().nullable().optional(),
  detour_stops: z.array(detourStopInputSchema).optional(),
  /** The Direction Version this write is based on (ADR-0020 §M2d). Optional
   *  in the schema so body validation cannot outrank the Permission check;
   *  the handler refuses a write without it. */
  base_version: z.number().int().min(1).optional(),
});

export const updateDetourSchema = createDetourSchema.partial().extend({
  is_active: z.boolean().optional(),
});

export const createRestrictionSchema = z.object({
  from_coord_index: z.number().int().min(0),
  to_coord_index: z.number().int().min(0),
  kind: restrictionKindSchema,
  detour_id: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  /** The Direction Version this write is based on (ADR-0020 §M2d). Optional
   *  in the schema; the handler refuses a write without it. */
  base_version: z.number().int().min(1).optional(),
});

export const updateRestrictionSchema = createRestrictionSchema
  .partial()
  .extend({
    is_active: z.boolean().optional(),
  });

export const createFareConfigSchema = z.object({
  label: z.string().min(1),
  base_fare: z.number().nonnegative(),
  base_distance_km: z.number().nonnegative(),
  rate_per_km: z.number().nonnegative(),
  student_discount_pct: z.number().min(0).max(100),
  senior_discount_pct: z.number().min(0).max(100),
  is_default: z.boolean().optional(),
});

export const updateFareConfigSchema = createFareConfigSchema.partial().extend({
  is_active: z.boolean().optional(),
});
