import {
  checkDetourGeometry,
  type CoordinatePair,
  type GeoLineString,
  type GeoPoint,
  type StopType,
} from "@komyuter/shared";
import type { Polyline } from "./document/types";
import type { DetourAnchor, DetourDraft } from "./session/types";

/**
 * The detour editor's save validation (the old `detourStore.validateSave`
 * messages, kept verbatim). Pure: the adapter calls it before dispatching a
 * commit or a wire save, so the reducer never has to know the copy.
 */
export interface DetourStopPayload {
  readonly detour_stop_id: string;
  readonly name: string;
  readonly location: GeoPoint;
  readonly type: StopType;
  readonly is_guaranteed_service: boolean;
  readonly landmark_hint: string | null;
  readonly notes: string | null;
}

export interface DetourSavePayload {
  readonly label: string;
  readonly entry: GeoPoint;
  readonly exit: GeoPoint;
  readonly detour_polyline: GeoLineString;
  readonly additional_distance_meters: number;
  readonly commuter_instruction: string;
  readonly driver_instruction: string | null;
  readonly detour_stops: readonly DetourStopPayload[];
}

export interface DetourValidationOptions {
  readonly basePolyline: Polyline;
  readonly existingLabels?: readonly string[];
}

export type DetourValidation =
  | { readonly ok: true; readonly payload: DetourSavePayload }
  | { readonly ok: false; readonly reason: string };

const STILL_BUILDING =
  "The detour path is still building — place the detour stop or wait a moment.";

function anchorKey(anchor: DetourAnchor): string {
  return `${anchor.coordinate[0]},${anchor.coordinate[1]}`;
}

function stopsKey(stops: DetourDraft["stops"]): string {
  return stops
    .map(
      (stop) =>
        `${stop.id.kind}:${stop.id.value}@${stop.location[0]},${stop.location[1]}`,
    )
    .join("|");
}

function line(coordinates: readonly CoordinatePair[]): GeoLineString {
  return { type: "LineString", coordinates: [...coordinates] };
}

function point(coordinates: CoordinatePair): GeoPoint {
  return { type: "Point", coordinates };
}

export function validateDetourDraft(
  draft: DetourDraft | null,
  options: DetourValidationOptions,
): DetourValidation {
  if (!draft) {
    return { ok: false, reason: "The detour editor is not open." };
  }
  if (!draft.entry) {
    return {
      ok: false,
      reason:
        "Place the SPLIT node — click the main route where the alternative path diverges.",
    };
  }
  if (!draft.exit) {
    return {
      ok: false,
      reason:
        "Place the MERGE node — click the main route ahead of the split where the path rejoins.",
    };
  }
  if (draft.stops.length === 0) {
    return {
      ok: false,
      reason:
        "Add detour stops — click along the alternative path between the split and merge nodes.",
    };
  }
  const loopState = draft.loopState;
  if (loopState.status !== "ready") {
    return {
      ok: false,
      reason:
        loopState.status === "error"
          ? "The detour path could not be built — try again when the map service is available."
          : STILL_BUILDING,
    };
  }
  const keysMatch =
    loopState.entryKey === anchorKey(draft.entry) &&
    loopState.exitKey === anchorKey(draft.exit) &&
    loopState.stopsKey === stopsKey(draft.stops);
  if (!keysMatch || loopState.loop.coordinates.length < 2) {
    return { ok: false, reason: STILL_BUILDING };
  }
  const label = draft.label.trim();
  if (label === "") {
    return { ok: false, reason: "Give the detour a label." };
  }
  const geometry = checkDetourGeometry({
    basePolyline: line(options.basePolyline.coordinates),
    loop: line(loopState.loop.coordinates),
    entry: draft.entry.coordinate,
    exit: draft.exit.coordinate,
  });
  if (!geometry.ok) {
    switch (geometry.issue.code) {
      case "DETOUR_ENTRY_OFF_BASE":
        return {
          ok: false,
          reason:
            "The SPLIT node is no longer on the main route — place it again.",
        };
      case "DETOUR_EXIT_OFF_BASE":
        return {
          ok: false,
          reason:
            "The MERGE node is no longer on the main route — place it again.",
        };
      case "DETOUR_START_MISMATCH":
        return {
          ok: false,
          reason:
            "The detour path does not start at the SPLIT node — rebuild the path.",
        };
      case "DETOUR_END_MISMATCH":
        return {
          ok: false,
          reason:
            "The detour path does not end at the MERGE node — rebuild the path.",
        };
      default:
        return {
          ok: false,
          reason:
            "The SPLIT and MERGE nodes are too close together — place them farther apart.",
        };
    }
  }
  const baselineLabel = (draft.baseline?.label ?? "").trim().toLowerCase();
  const taken = (options.existingLabels ?? [])
    .map((candidate) => candidate.trim().toLowerCase())
    .filter((candidate) => candidate !== baselineLabel);
  if (taken.includes(label.toLowerCase())) {
    return {
      ok: false,
      reason:
        "Another alternative route on this Direction already uses that label.",
    };
  }
  const commuterInstruction = draft.commuterInstruction.trim();
  if (commuterInstruction === "") {
    return { ok: false, reason: "Write the passenger-facing instruction." };
  }
  const driverInstruction = draft.driverInstruction.trim();
  return {
    ok: true,
    payload: {
      label,
      entry: point(draft.entry.coordinate),
      exit: point(draft.exit.coordinate),
      detour_polyline: {
        type: "LineString",
        coordinates: [...loopState.loop.coordinates],
      },
      additional_distance_meters: draft.additionalDistanceMeters ?? 0,
      commuter_instruction: commuterInstruction,
      driver_instruction: driverInstruction === "" ? null : driverInstruction,
      detour_stops: draft.stops.map((stop) => ({
        detour_stop_id: stop.id.value,
        name: stop.name,
        location: point(stop.location),
        type: stop.type,
        is_guaranteed_service: stop.isGuaranteedService,
        landmark_hint: stop.landmarkHint,
        notes: stop.notes,
      })),
    },
  };
}
