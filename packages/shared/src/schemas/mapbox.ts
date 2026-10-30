import { z } from "zod";
import { coordinatePairSchema, geoLineStringSchema } from "./geometry";

/**
 * Wire shape of the admin Mapbox Directions proxy response
 * (GET /api/admin/mapbox/directions). Field names mirror Mapbox's
 * snake_case JSON so the response can be passed through as-is.
 */
export const mapboxDirectionsResponseSchema = z.object({
  polyline: geoLineStringSchema,
  distance_meters: z.number().nonnegative(),
  snapped: z.boolean(),
  warning: z.string().nullable(),
});

export type MapboxDirectionsResponse = z.infer<
  typeof mapboxDirectionsResponseSchema
>;

/**
 * One place-search hit as the admin consumes it. The optional fields model
 * providers that do not ship them (ADR-0028: a missing tag is a blank row,
 * never a broken contract).
 */
export const geocodeHitSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  location: coordinatePairSchema,
  category: z.string().nullable().optional(),
  distanceMeters: z.number().nullable().optional(),
  openHours: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  website: z.string().nullable().optional(),
});
