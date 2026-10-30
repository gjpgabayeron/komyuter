import { z } from "zod";
import { coordinatePairSchema } from "./geometry";
import { stopTypeSchema } from "./domain";
import { geocodeHitSchema } from "./mapbox";

export const searchEntityKindSchema = z.enum(["place", "stop", "route"]);

/**
 * `[west, south, east, north]` in `[lng, lat]` order. A bounding box narrows a
 * query; it never replaces the Service Area check (ADR-0025).
 */
export const searchBoundingBoxSchema = z
  .tuple([
    z.number().min(-180).max(180),
    z.number().min(-90).max(90),
    z.number().min(-180).max(180),
    z.number().min(-90).max(90),
  ])
  .refine(([west, south, east, north]) => west <= east && south <= north, {
    message:
      "bbox must be [west, south, east, north] with west <= east and south <= north",
  });

export const searchQuerySchema = z.object({
  q: z.string().trim().min(3).max(120),
  limit: z.number().int().min(1).max(20).optional(),
  bbox: searchBoundingBoxSchema.optional(),
  types: z.array(searchEntityKindSchema).min(1).optional(),
});

export const searchWarningSchema = z
  .enum(["not_configured", "upstream_error", "stale_index"])
  .nullable();

export const searchScoreSchema = z.object({
  total: z.number(),
  text: z.number(),
  nameSimilarity: z.number(),
  typeBoost: z.number(),
  distancePenalty: z.number(),
});

export const placeSearchHitSchema = geocodeHitSchema.extend({
  kind: z.literal("place"),
  source: z.literal("osm"),
  score: searchScoreSchema.optional(),
});

export const stopSearchHitSchema = z.object({
  kind: z.literal("stop"),
  stop_id: z.string().min(1),
  name: z.string().min(1),
  type: stopTypeSchema,
  location: coordinatePairSchema,
  route_id: z.string().min(1),
  route_name: z.string().min(1),
  direction_id: z.string().min(1),
  direction_label: z.string().min(1),
  distance_m: z.number().nonnegative().nullable(),
  score: searchScoreSchema.optional(),
});

export const routeSearchHitSchema = z.object({
  kind: z.literal("route"),
  route_id: z.string().min(1),
  name: z.string().min(1),
  short_name: z.string().min(1),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable(),
  distance_m: z.number().nonnegative().nullable(),
  score: searchScoreSchema.optional(),
});

export const searchHitSchema = z.discriminatedUnion("kind", [
  placeSearchHitSchema,
  stopSearchHitSchema,
  routeSearchHitSchema,
]);

export const searchResponseDataSchema = z.object({
  places: z.array(placeSearchHitSchema),
  stops: z.array(stopSearchHitSchema),
  routes: z.array(routeSearchHitSchema),
  dataset_version: z.string().nullable(),
  extract_date: z.string().nullable(),
  warnings: z.object({
    places: searchWarningSchema,
    dataset: searchWarningSchema,
  }),
});
