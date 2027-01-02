import { useEffect } from "react";
import { useMap } from "react-map-gl/maplibre";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import { scheduleCameraMove } from "@/lib/cameraQueue";

/**
 * Smoothly pans and centers the selected stop's marker (from map click or
 * stop list), so the active stop is always in view. Reads fresh store state
 * at application time so a stale stop id never panics.
 *
 * P4: a selection is explicit user navigation, so it outranks every other
 * camera request queued in the same commit (a fit, a search focus, padding).
 */
export function SelectionPanner() {
  const map = useMap().current;
  const selection = usePlottingStore((s) => s.selection);

  useEffect(() => {
    if (!map || selection.type !== "stop") return;
    const stopId = selection.stopId;
    scheduleCameraMove("selection", () => {
      const stop = usePlottingStore
        .getState()
        .stops.find((s) => s.id === stopId);
      if (!stop) return;
      map.easeTo({
        center: [stop.location[0], stop.location[1]],
        duration: 450,
      });
    });
  }, [selection, map]);

  return null;
}
