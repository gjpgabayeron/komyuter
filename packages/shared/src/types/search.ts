import type { CoordinatePair } from "./geometry";
import type { StopType } from "./domain";
import type { GeocodeHit } from "./mapbox";

/** Which corpus a hit came from. */
export type SearchEntityKind = "place" | "stop" | "route";

/**
 * `[west, south, east, north]` in `[lng, lat]` order (ADR-0013). A bounding box
 * narrows a query; it never replaces the Service Area check (ADR-0025).
 */
export type SearchBoundingBox = [number, number, number, number];

/** The semantic query shape. The wire form carries `bbox` as `w,s,e,n`. */
export interface SearchQuery {
  q: string;
  limit?: number;
  bbox?: SearchBoundingBox;
  types?: SearchEntityKind[];
}

/**
 * Why one corpus returned nothing, or `null` when it answered.
 * `stale_index` means the derived index no longer matches the published
 * Dataset Version (ADR-0026).
 */
export type SearchWarning =
  "not_configured" | "upstream_error" | "stale_index" | null;

/**
 * Ranking components, exposed so a result can be explained rather than
 * asserted. `total` is the value the server sorts by.
 */
export interface SearchScore {
  total: number;
  text: number;
  nameSimilarity: number;
  typeBoost: number;
  distancePenalty: number;
}

/** A place-search hit: the external corpus (ADR-0028). */
export interface SearchPlaceHit extends GeocodeHit {
  kind: "place";
  /** The data source that answered; the only external corpus today. */
  source: "osm";
  score?: SearchScore;
}

/** A stop from the Working Set (admin) or the Published Dataset (mobile). */
export interface SearchStopHit {
  kind: "stop";
  stop_id: string;
  name: string;
  type: StopType;
  location: CoordinatePair;
  route_id: string;
  route_name: string;
  direction_id: string;
  direction_label: string;
  /** Metres from the query's proximity point, when one was supplied. */
  distance_m: number | null;
  score?: SearchScore;
}

/** A Route from the Working Set (admin) or the Published Dataset (mobile). */
export interface SearchRouteHit {
  kind: "route";
  route_id: string;
  name: string;
  short_name: string;
  color: string | null;
  distance_m: number | null;
  score?: SearchScore;
}

export type SearchHit = SearchPlaceHit | SearchStopHit | SearchRouteHit;

/** The grouped answer of `GET /api/admin/search`. */
export interface SearchResponseData {
  places: SearchPlaceHit[];
  stops: SearchStopHit[];
  routes: SearchRouteHit[];
  /**
   * The Dataset Version the dataset corpora were read from; `null` while the
   * admin is searching the mutable Working Set.
   */
  dataset_version: string | null;
  /** The OSM extract behind place search, so a stale index is visible. */
  extract_date: string | null;
  warnings: {
    places: SearchWarning;
    dataset: SearchWarning;
  };
}
