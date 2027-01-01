import { describe, expect, it } from "vitest";
import {
  createDetourSchema,
  detourDeleteResultSchema,
  detourSaveResultSchema,
  detourSchema,
  detourStopInputSchema,
  detourStopSchema,
  detourUpdateResultSchema,
  directionCreateResultSchema,
  directionDeleteResultSchema,
  directionDetailSchema,
  directionSaveResultSchema,
  directionSchema,
  directionSummarySchema,
  directionUpdateResultSchema,
  fareConfigDeleteResultSchema,
  fareConfigListItemSchema,
  fareConfigurationSchema,
  overviewRouteSchema,
  restrictionDeleteResultSchema,
  restrictionSaveResultSchema,
  restrictionSchema,
  routeDeleteResultSchema,
  routeDetailSchema,
  routeSchema,
  routeSummarySchema,
  stopDeleteResultSchema,
  stopSchema,
} from "./domain";
import {
  DIRECTION_KIND_VALUES,
  RESTRICTION_KIND_VALUES,
  STOP_TYPE_VALUES,
} from "../types/domain";

const TS = "2027-01-01T00:00:00.000Z";
const POINT = { type: "Point", coordinates: [122.5, 10.6] };
const LINE = {
  type: "LineString",
  coordinates: [
    [122.5, 10.6],
    [122.52, 10.62],
  ],
};
const ACTOR = { userId: "acct-1", name: "Ada Admin" };

function without(
  value: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).filter(([name]) => name !== key),
  );
}

const audit = {
  created_at: TS,
  updated_at: TS,
  created_by: ACTOR,
  updated_by: null,
};

const route = {
  route_id: "r1",
  name: "Route One",
  short_name: "R1",
  color: "#1B7A6A",
  is_active: true,
  fare_config_id: "default",
  version: 3,
  ...audit,
};

const stop = {
  stop_id: "stop-1",
  direction_id: "dir-1",
  name: "Terminal",
  stop_order: 1,
  type: "terminal",
  location: POINT,
  is_guaranteed_service: true,
  ar_marker_enabled: false,
  landmark_hint: null,
  notes: null,
  is_active: true,
  ...audit,
};

const detourStop = {
  detour_stop_id: "dstp-1",
  detour_id: "detour-1",
  stop_order: 0,
  name: "Detour stop",
  location: POINT,
  type: "waiting_area",
  is_guaranteed_service: false,
  landmark_hint: null,
  notes: null,
  ...audit,
};

const detour = {
  detour_id: "detour-1",
  direction_id: "dir-1",
  label: "Flood bypass",
  entry: POINT,
  exit: POINT,
  detour_polyline: LINE,
  additional_distance_meters: 120,
  commuter_instruction: "Take the bypass",
  driver_instruction: null,
  detour_stops: [detourStop],
  is_active: true,
  ...audit,
};

const restriction = {
  restriction_id: "restr-1",
  direction_id: "dir-1",
  detour_id: null,
  from_coord_index: 0,
  to_coord_index: 1,
  kind: "no_loading",
  note: null,
  is_active: true,
  ...audit,
};

const direction = {
  direction_id: "dir-1",
  route_id: "r1",
  label: "Outbound",
  base_polyline: LINE,
  origin_stop_id: "stop-1",
  destination_stop_id: "stop-2",
  is_active: true,
  version: 2,
  ...audit,
};

const directionDetail = {
  ...direction,
  stops: [stop],
  detours: [detour],
  restrictions: [restriction],
};

const directionPayload = { ...direction, stops: [stop] };

const fareConfig = {
  fare_config_id: "default",
  label: "Default",
  base_fare: 13,
  base_distance_km: 4,
  rate_per_km: 1.8,
  student_discount_pct: 20,
  senior_discount_pct: 20,
  is_default: true,
  is_active: true,
  ...audit,
};

describe("shared enum lists", () => {
  it("derives the runtime value lists from the zod enum options", () => {
    expect(STOP_TYPE_VALUES).toEqual([
      "terminal",
      "major_stop",
      "waiting_area",
    ]);
    expect(DIRECTION_KIND_VALUES).toEqual(["base", "return"]);
    expect(RESTRICTION_KIND_VALUES).toEqual([
      "no_loading",
      "no_unloading",
      "both",
    ]);
  });
});

describe("read wire entity schemas", () => {
  it("parses the runtime entity payloads and keeps attribution nullable", () => {
    expect(routeSchema.parse(route)).toEqual(route);
    expect(stopSchema.parse(stop)).toEqual(stop);
    expect(detourStopSchema.parse(detourStop)).toEqual(detourStop);
    expect(detourSchema.parse(detour)).toEqual(detour);
    expect(restrictionSchema.parse(restriction)).toEqual(restriction);
    expect(directionSchema.parse(direction)).toEqual(direction);
    expect(fareConfigurationSchema.parse(fareConfig)).toEqual(fareConfig);
  });

  it("rejects unknown keys and fields that are not on the wire", () => {
    expect(() =>
      stopSchema.parse({ ...stop, derived_from_stop_id: "stop-0" }),
    ).toThrow();
    expect(() =>
      directionSchema.parse({ ...direction, direction_kind: "base" }),
    ).toThrow();
    expect(() => routeSchema.parse({ ...route, extra: true })).toThrow();
    expect(() =>
      stopSchema.parse({ ...stop, created_by: { ...ACTOR, email: "x" } }),
    ).toThrow();
  });

  it("requires the fields the old hand-written copies omitted", () => {
    expect(() => routeSchema.parse(without(route, "version"))).toThrow();
    expect(() =>
      directionSchema.parse(without(direction, "version")),
    ).toThrow();
    expect(() =>
      stopSchema.parse(without(stop, "ar_marker_enabled")),
    ).toThrow();
    expect(() =>
      fareConfigurationSchema.parse(without(fareConfig, "is_active")),
    ).toThrow();
  });
});

describe("response envelopes", () => {
  it("parses route summary, detail, overview and delete results", () => {
    expect(routeSummarySchema.parse({ ...route, direction_count: 2 })).toEqual({
      ...route,
      direction_count: 2,
    });
    expect(
      routeDetailSchema.parse({ ...route, directions: [directionDetail] }),
    ).toEqual({ ...route, directions: [directionDetail] });
    expect(routeDeleteResultSchema.parse({ route_id: "r1" })).toEqual({
      route_id: "r1",
    });
    expect(
      stopDeleteResultSchema.parse({ stop_id: "stop-1", is_active: false }),
    ).toEqual({ stop_id: "stop-1", is_active: false });
  });

  it("parses direction summary, detail, save, create, update and delete results", () => {
    expect(directionSummarySchema.parse(direction)).toEqual(direction);
    expect(directionDetailSchema.parse(directionDetail)).toEqual(
      directionDetail,
    );
    const saveResult = {
      ...directionPayload,
      return_direction: directionPayload,
      restriction_warnings: [],
    };
    expect(directionSaveResultSchema.parse(saveResult)).toEqual(saveResult);
    expect(() =>
      directionSaveResultSchema.parse({ ...saveResult, extra: 1 }),
    ).toThrow();

    const createResult = without(directionPayload, "version");
    expect(directionCreateResultSchema.parse(createResult)).toEqual(
      createResult,
    );
    expect(() => directionCreateResultSchema.parse(directionPayload)).toThrow();

    const updateResult = { ...directionDetail, restriction_warnings: [] };
    expect(directionUpdateResultSchema.parse(updateResult)).toEqual(
      updateResult,
    );
    expect(
      directionDeleteResultSchema.parse({
        direction_id: "dir-1",
        is_active: false,
      }),
    ).toEqual({ direction_id: "dir-1", is_active: false });
  });

  it("parses detour and restriction save and delete results", () => {
    const detourSave = { ...detour, direction_version: 4 };
    expect(detourSaveResultSchema.parse(detourSave)).toEqual(detourSave);
    const detourUpdate = {
      ...detourSave,
      restriction_warnings: ["Re-range restriction r1"],
    };
    expect(detourUpdateResultSchema.parse(detourUpdate)).toEqual(detourUpdate);
    expect(() => detourSaveResultSchema.parse(detourUpdate)).toThrow();
    expect(
      detourDeleteResultSchema.parse({
        detour_id: "detour-1",
        direction_version: 5,
      }),
    ).toEqual({ detour_id: "detour-1", direction_version: 5 });

    const restrictionSave = { ...restriction, direction_version: 6 };
    expect(restrictionSaveResultSchema.parse(restrictionSave)).toEqual(
      restrictionSave,
    );
    expect(
      restrictionDeleteResultSchema.parse({
        restriction_id: "restr-1",
        is_active: false,
        direction_version: 7,
      }),
    ).toEqual({
      restriction_id: "restr-1",
      is_active: false,
      direction_version: 7,
    });
  });

  it("parses fare config list rows and delete results", () => {
    expect(
      fareConfigListItemSchema.parse({ ...fareConfig, active_route_count: 2 }),
    ).toEqual({ ...fareConfig, active_route_count: 2 });
    expect(
      fareConfigDeleteResultSchema.parse({
        fare_config_id: "default",
        is_active: false,
      }),
    ).toEqual({ fare_config_id: "default", is_active: false });
  });

  it("describes the overview with full stops instead of the lean stop", () => {
    const overview = {
      route_id: "r1",
      name: "Route One",
      color: "#1B7A6A",
      is_active: true,
      base_polyline: LINE,
      return_polyline: null,
      stops: [stop],
    };
    expect(overviewRouteSchema.parse(overview)).toEqual(overview);
    expect(() =>
      overviewRouteSchema.parse({
        ...overview,
        stops: [
          {
            stop_id: "stop-1",
            name: "Terminal",
            type: "terminal",
            location: POINT,
          },
        ],
      }),
    ).toThrow();
  });
});

describe("input schemas", () => {
  it("keeps the detour stop input schema separate from the read schema", () => {
    const input = {
      name: "Detour stop",
      location: POINT,
      type: "waiting_area",
    };
    expect(detourStopInputSchema.parse(input)).toEqual(input);
    expect(() => detourStopSchema.parse(input)).toThrow();
    expect(
      createDetourSchema.parse({
        label: "Flood bypass",
        entry: POINT,
        exit: POINT,
        detour_polyline: LINE,
        commuter_instruction: "Take the bypass",
        detour_stops: [input],
      }).detour_stops,
    ).toEqual([input]);
  });
});
