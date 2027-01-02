import { describe, expect, it } from "vitest";
import { DETOUR_PARITY_FIXTURES, PATH_PARITY_FIXTURES } from "@komyuter/shared";
import type { CoordinatePair } from "@komyuter/shared";
import {
  detourLoopKeys,
  localId,
  validateDetourDraft,
  type DetourAnchor,
  type DetourDraft,
  type DetourStop,
} from "@/features/routes/workspace/editing";
import { validateDirectionSave } from "@/features/routes/workspace/saveCycle/rules";
import type { DraftStop } from "@/features/routes/workspace/plotting";

const anchor = (coordinate: CoordinatePair): DetourAnchor => ({
  coordinate,
  index: 0,
  fraction: 0,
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
      const entryAnchor = anchor(entry);
      const exitAnchor = anchor(exit);
      const stops: DetourStop[] = [
        {
          id: localId("detour-stop-1"),
          name: "Detour stop",
          location: loop.coordinates[1] ?? loop.coordinates[0] ?? entry,
          type: "waiting_area",
          isGuaranteedService: false,
          landmarkHint: null,
          notes: null,
        },
      ];
      const draft: DetourDraft = {
        id: localId("detour-draft"),
        editId: null,
        baseline: null,
        startIndex: 0,
        mode: "waypoint",
        entry: entryAnchor,
        exit: exitAnchor,
        stops,
        loopState: {
          status: "ready",
          ...detourLoopKeys(entryAnchor, exitAnchor, stops),
          loop: { coordinates: loop.coordinates },
          warning: null,
        },
        label: "Fixture detour",
        commuterInstruction: "Take the detour",
        driverInstruction: "",
        isActive: true,
        additionalDistanceMeters: 0,
        refusal: null,
        composeError: null,
        selectedStopId: null,
      };
      const result = validateDetourDraft(draft, {
        basePolyline: { coordinates: basePolyline.coordinates },
        existingLabels: [],
      });
      expect(result.ok).toBe(expectedIssueCode === null);
    },
  );
});
