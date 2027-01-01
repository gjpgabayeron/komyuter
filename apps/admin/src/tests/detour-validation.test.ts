import { describe, expect, it } from "vitest";
import {
  localId,
  serverId,
  validateDetourDraft,
  type DetourAnchor,
  type DetourDraft,
  type Polyline,
} from "@/features/routes/workspace/editing";

const BASE: Polyline = {
  coordinates: [
    [120.98, 14.6],
    [120.99, 14.61],
    [121.0, 14.62],
    [121.01, 14.63],
  ],
};

const ENTRY: DetourAnchor = {
  coordinate: [120.99, 14.61],
  index: 1,
  fraction: 0,
};
const EXIT: DetourAnchor = {
  coordinate: [121.0, 14.62],
  index: 2,
  fraction: 0,
};

function makeDraft(overrides: Partial<DetourDraft> = {}): DetourDraft {
  const entry = overrides.entry ?? ENTRY;
  const exit = overrides.exit ?? EXIT;
  const stops = overrides.stops ?? [
    {
      id: serverId("s1"),
      name: "Stop 1",
      type: "waiting_area" as const,
      location: [120.995, 14.65] as [number, number],
      isGuaranteedService: false,
      landmarkHint: null,
      notes: null,
    },
  ];
  const loop = {
    coordinates: [
      entry?.coordinate ?? [120.99, 14.61],
      ...stops.map((stop) => stop.location),
      exit?.coordinate ?? [121.0, 14.62],
    ] as [number, number][],
  };
  return {
    id: localId("d-new"),
    editId: null,
    baseline: null,
    startIndex: 0,
    mode: "waypoint",
    entry,
    exit,
    stops,
    loopState: {
      status: "ready",
      entryKey: entry ? `${entry.coordinate[0]},${entry.coordinate[1]}` : "",
      exitKey: exit ? `${exit.coordinate[0]},${exit.coordinate[1]}` : "",
      stopsKey: stops
        .map(
          (stop) =>
            `${stop.id.kind}:${stop.id.value}@${stop.location[0]},${stop.location[1]}`,
        )
        .join("|"),
      loop,
      warning: null,
    },
    label: "Flood bypass",
    commuterInstruction: "Take the detour",
    driverInstruction: "",
    isActive: true,
    additionalDistanceMeters: 120,
    refusal: null,
    composeError: null,
    selectedStopId: null,
    ...overrides,
  };
}

function reason(draft: DetourDraft | null, existingLabels?: string[]): string {
  const result = validateDetourDraft(draft, {
    basePolyline: BASE,
    existingLabels,
  });
  if (result.ok) throw new Error("expected a refusal");
  return result.reason;
}

describe("detour save validation", () => {
  it("accepts a complete draft and builds the save payload", () => {
    const result = validateDetourDraft(makeDraft(), { basePolyline: BASE });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload).toEqual({
      label: "Flood bypass",
      entry: { type: "Point", coordinates: [120.99, 14.61] },
      exit: { type: "Point", coordinates: [121.0, 14.62] },
      detour_polyline: {
        type: "LineString",
        coordinates: [
          [120.99, 14.61],
          [120.995, 14.65],
          [121.0, 14.62],
        ],
      },
      additional_distance_meters: 120,
      commuter_instruction: "Take the detour",
      driver_instruction: null,
      detour_stops: [
        {
          detour_stop_id: "s1",
          name: "Stop 1",
          location: { type: "Point", coordinates: [120.995, 14.65] },
          type: "waiting_area",
          is_guaranteed_service: false,
          landmark_hint: null,
          notes: null,
        },
      ],
    });
  });

  it("refuses a missing editor and missing anchors with the exact copy", () => {
    expect(reason(null)).toBe("The detour editor is not open.");
    expect(reason(makeDraft({ entry: null }))).toBe(
      "Place the SPLIT node — click the main route where the alternative path diverges.",
    );
    expect(reason(makeDraft({ exit: null }))).toBe(
      "Place the MERGE node — click the main route ahead of the split where the path rejoins.",
    );
  });

  it("refuses missing stops, a building or failed loop and mismatched keys", () => {
    expect(reason(makeDraft({ stops: [] }))).toBe(
      "Add detour stops — click along the alternative path between the split and merge nodes.",
    );
    expect(
      reason(
        makeDraft({
          loopState: {
            status: "building",
            entryKey: "120.99,14.61",
            exitKey: "121.0,14.62",
            stopsKey: "server:s1@120.995,14.65",
          },
        }),
      ),
    ).toBe(
      "The detour path is still building — place the detour stop or wait a moment.",
    );
    expect(
      reason(
        makeDraft({
          loopState: {
            status: "error",
            entryKey: "120.99,14.61",
            exitKey: "121.0,14.62",
            stopsKey: "server:s1@120.995,14.65",
            loop: {
              coordinates: [
                [120.99, 14.61],
                [121.0, 14.62],
              ],
            },
            warning: "upstream_error",
          },
        }),
      ),
    ).toBe(
      "The detour path could not be built — try again when the map service is available.",
    );
    const stale = makeDraft();
    if (stale.loopState.status !== "ready") throw new Error("expected ready");
    expect(
      reason(
        makeDraft({
          loopState: { ...stale.loopState, stopsKey: "server:other@0,0" },
        }),
      ),
    ).toBe(
      "The detour path is still building — place the detour stop or wait a moment.",
    );
  });

  it("refuses an empty label, a duplicate label and a missing instruction", () => {
    expect(reason(makeDraft({ label: "  " }))).toBe("Give the detour a label.");
    expect(reason(makeDraft(), ["Flood bypass"])).toBe(
      "Another alternative route on this Direction already uses that label.",
    );
    expect(
      reason(makeDraft({ label: " flood BYPASS " }), ["Flood bypass"]),
    ).toBe(
      "Another alternative route on this Direction already uses that label.",
    );
    expect(reason(makeDraft({ commuterInstruction: "  " }))).toBe(
      "Write the passenger-facing instruction.",
    );
  });

  it("allows the baseline's own label and trims the driver instruction", () => {
    const baseline = {
      id: serverId("d1"),
      label: "Flood bypass",
      entry: [120.99, 14.61] as [number, number],
      exit: [121.0, 14.62] as [number, number],
      polyline: {
        coordinates: [
          [120.99, 14.61],
          [121.0, 14.62],
        ] as [number, number][],
      },
      stops: [],
      commuterInstruction: "Take the detour",
      driverInstruction: null,
      isActive: true,
    };
    const edited = makeDraft({
      id: serverId("d1"),
      editId: serverId("d1"),
      baseline,
      label: "Flood bypass",
      driverInstruction: "  Turn right at the market  ",
    });
    const result = validateDetourDraft(edited, {
      basePolyline: BASE,
      existingLabels: ["Flood bypass", "Other"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.driver_instruction).toBe("Turn right at the market");
  });

  it("maps a geometry issue to its message", () => {
    const farEntry: DetourAnchor = {
      coordinate: [121.2, 14.8],
      index: 0,
      fraction: 0,
    };
    expect(reason(makeDraft({ entry: farEntry }))).toBe(
      "The SPLIT node is no longer on the main route — place it again.",
    );
  });
});
