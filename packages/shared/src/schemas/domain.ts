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
export const detourStopSchema = z.object({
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

/** Lean stop shape for the overview — enough to render markers + labels. */
export const overviewStopSchema = z.object({
  stop_id: z.string(),
  name: z.string(),
  type: stopTypeSchema,
  location: geoPointSchema,
});

/**
 * One route's overview rendering payload: its base (admin-plotted) polyline,
 * the derived return (null for legacy single directions), and the base
 * direction's stops. Fetched in a SINGLE request so the overview never
 * fans out N detail calls (perf audit).
 */
export const overviewRouteSchema = z.object({
  route_id: routeIdSchema,
  name: z.string(),
  color: z.string().nullable(),
  is_active: z.boolean(),
  base_polyline: geoLineStringSchema.nullable(),
  return_polyline: geoLineStringSchema.nullable(),
  stops: z.array(overviewStopSchema),
});

export const overviewRoutesSchema = z.array(overviewRouteSchema);

export type OverviewRouteEntity = z.infer<typeof overviewRouteSchema>;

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
  detour_stops: z.array(detourStopSchema).optional(),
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
