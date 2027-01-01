import type { DirectionSummary } from "@/features/routes/routesApi";
import type { DetourTarget } from "./detourStore";

/**
 * D3: the draft's change key. It must include the detour stops — a rename,
 * note or flag change on a stop is a composition change and has to persist.
 */
export function detourDraftSignature(input: {
  directionId: string | undefined;
  editDetourId: string | null;
  entry: { coordinate: readonly [number, number] } | null;
  exit: { coordinate: readonly [number, number] } | null;
  loop: { coordinates: readonly (readonly [number, number])[] } | null;
  label: string;
  commuterInstruction: string;
  driverInstruction: string;
  isActive: boolean;
  additionalDistanceMeters: number | null;
  detourStops: readonly {
    id: string;
    name: string;
    location: readonly [number, number];
    type: string;
    is_guaranteed_service: boolean;
    landmark_hint: string | null;
    notes: string | null;
  }[];
}): string {
  return JSON.stringify([
    input.directionId,
    input.editDetourId,
    input.entry?.coordinate,
    input.exit?.coordinate,
    input.loop?.coordinates,
    input.label,
    input.commuterInstruction,
    input.driverInstruction,
    input.isActive,
    input.additionalDistanceMeters,
    input.detourStops.map((stop) => ({
      id: stop.id,
      name: stop.name,
      location: stop.location,
      type: stop.type,
      is_guaranteed_service: stop.is_guaranteed_service,
      landmark_hint: stop.landmark_hint,
      notes: stop.notes,
    })),
  ]);
}

/**
 * Builds the store's editor target from a loaded Direction. The directions
 * LIST response does not embed stops (`loadDirectionSummary` returns the
 * direction row only) — stops must be fetched via `useDirectionStopsQuery`
 * and passed in chain order (`stop_order`): the flanking source for
 * quick-mode detour inference. Callers that lack stops simply pass `[]` (the
 * editor then prompts for a point between two stops once they load).
 *
 * `existingDetourLabels` (D7) lets the client refuse a duplicate label before
 * the request leaves the browser.
 */
export function buildDetourTarget(
  direction: DirectionSummary,
  routeName: string,
  existingDetourCount: number,
  stops: readonly {
    stop_id: string;
    name: string;
    location: [number, number];
  }[],
  existingDetourLabels: string[] = [],
): DetourTarget {
  return {
    directionId: direction.direction_id,
    directionLabel: direction.label,
    routeId: direction.route_id,
    routeName,
    basePolyline: direction.base_polyline,
    existingDetourCount,
    existingDetourLabels,
    stops,
  };
}
