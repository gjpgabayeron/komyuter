import type { DraftStop } from "@/features/routes/workspace/plotting";
import type { SaveStopPayload, StopEntity } from "./routesApi";

/**
 * The one place a persisted stop becomes a plotting draft stop, and back.
 *
 * Hydration used to be mapped inline in the workspace provider and the route
 * list. The save response mapping omitted `is_guaranteed_service`,
 * `landmark_hint` and `notes`, so the next save wrote defaults back over them
 * (W3). Every hydration path must go through here.
 */
export function toDraftStop(stop: StopEntity): DraftStop {
  return {
    id: stop.stop_id,
    name: stop.name,
    type: stop.type,
    location: stop.location.coordinates,
    is_guaranteed_service: stop.is_guaranteed_service,
    landmark_hint: stop.landmark_hint,
    notes: stop.notes,
    created_by: stop.created_by,
    updated_by: stop.updated_by,
  };
}

export function toDraftStops(stops: readonly StopEntity[]): DraftStop[] {
  return stops.map(toDraftStop);
}

/**
 * A draft stop as the save endpoint expects it. Nulls are sent explicitly:
 * the server compares every field, so an omitted hint/note would look like an
 * edit on each save and move `updated_by`.
 */
export function toStopInput(stop: DraftStop): SaveStopPayload {
  return {
    stop_id: stop.id,
    name: stop.name,
    type: stop.type,
    location: { type: "Point", coordinates: stop.location },
    is_guaranteed_service: stop.is_guaranteed_service,
    landmark_hint: stop.landmark_hint ?? null,
    notes: stop.notes ?? null,
  };
}
