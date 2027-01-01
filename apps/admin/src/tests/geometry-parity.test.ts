import { describe, expect, it } from "vitest";
import { DETOUR_PARITY_FIXTURES, PATH_PARITY_FIXTURES } from "@komyuter/shared";
import type { CoordinatePair, ProjectedPoint } from "@komyuter/shared";
import {
  createDetourStore,
  detourLoopKeys,
  type DetourLoopState,
  type DetourStopDraft,
  type DetourTarget,
} from "@/features/detours/detourStore";
import { validateDirectionSave } from "@/features/routes/workspace/saveCycle/rules";
import type { DraftStop } from "@/lib/plottingStore";

const projected = (coordinate: CoordinatePair): ProjectedPoint => ({
  coordinate,
  index: 0,
  fraction: 0,
  distanceMeters: 0,
});

const pathRefusalCode = (issueCode: string | null): string | null => {
  switch (issueCode) {
    case "PATH_INSUFFICIENT_STOPS":
      return "too-few-stops";
    case "PATH_START_MISMATCH":
      return "path-start-mismatch";
    case "PATH_END_MISMATCH":
      return "path-end-mismatch";
    case "PATH_STOP_UNCOVERED":
      return "path-covers-mismatch";
    default:
      return null;
  }
};

describe("shared geometry parity — admin save preflight", () => {
  it.each(PATH_PARITY_FIXTURES)(
    "path fixture: $name",
    ({ polyline, stops, expectedIssueCode }) => {
      const draftStops: DraftStop[] = stops.map((stop) => ({
        id: stop.stop_id,
        name: stop.name,
        type: "terminal",
        location: stop.location,
      }));
      const result = validateDirectionSave({
        stops: draftStops,
        connections: [],
        polyline,
        pathStopIds: draftStops.map((stop) => stop.id),
      });
      expect(result.ok).toBe(expectedIssueCode === null);
      if (!result.ok) {
        expect(result.code).toBe(pathRefusalCode(expectedIssueCode));
      }
    },
  );

  it.each(DETOUR_PARITY_FIXTURES)(
    "detour fixture: $name",
    ({ basePolyline, loop, entry, exit, expectedIssueCode }) => {
      const entryPoint = projected(entry);
      const exitPoint = projected(exit);
      const detourStops: DetourStopDraft[] = [
        {
          id: "detour-stop-1",
          name: "Detour stop",
          location: loop.coordinates[1] ?? loop.coordinates[0] ?? entry,
          type: "waiting_area",
          is_guaranteed_service: false,
          landmark_hint: null,
          notes: null,
        },
      ];
      const loopState: DetourLoopState = {
        status: "ready",
        ...detourLoopKeys(entryPoint, exitPoint, detourStops),
        loop,
      };
      const target: DetourTarget = {
        directionId: "dir-1",
        directionLabel: "Fixture direction",
        routeId: "route-1",
        routeName: "Fixture route",
        basePolyline,
        existingDetourCount: 0,
        existingDetourLabels: [],
        stops: [
          { stop_id: "stop-a", name: "Start", location: entry },
          { stop_id: "stop-b", name: "End", location: exit },
        ],
      };
      const store = createDetourStore(async (coordinates) => ({
        type: "LineString" as const,
        coordinates,
      }));
      store.getState().openNew(target);
      store.setState({
        open: true,
        mode: "waypoint",
        target,
        entry: entryPoint,
        exit: exitPoint,
        detourStops,
        loopState,
        loop,
        label: "Fixture detour",
        commuterInstruction: "Take the detour",
        driverInstruction: "",
        isActive: true,
        touched: true,
      });
      const result = store.getState().validateSave();
      expect(result.ok).toBe(expectedIssueCode === null);
    },
  );
});
