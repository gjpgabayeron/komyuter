import { describe, expect, it } from "vitest";
import {
  toDraftStop,
  toDraftStops,
  toStopInput,
} from "../features/routes/stopPayload";
import type { StopEntity } from "../features/routes/routesApi";

const attribution = { userId: "user-1", name: "Ana" };

const persisted: StopEntity = {
  stop_id: "stop-1",
  direction_id: "dir-1",
  name: "Guadalupe",
  stop_order: 0,
  type: "waiting_area" as StopEntity["type"],
  location: { type: "Point", coordinates: [121.047, 14.565] },
  is_guaranteed_service: false,
  ar_marker_enabled: true,
  landmark_hint: "Beside the barangay hall",
  notes: "Night trips skip this stop",
  is_active: true,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-02T00:00:00.000Z",
  created_by: attribution,
  updated_by: attribution,
};

describe("stop payload mapping (W3)", () => {
  it("hydrates every persisted stop field into the draft", () => {
    expect(toDraftStop(persisted)).toEqual({
      id: "stop-1",
      name: "Guadalupe",
      type: "waiting_area",
      location: [121.047, 14.565],
      is_guaranteed_service: false,
      landmark_hint: "Beside the barangay hall",
      notes: "Night trips skip this stop",
      created_by: attribution,
      updated_by: attribution,
    });
  });

  it("round-trips a loaded stop through the next save payload unchanged", () => {
    expect(toStopInput(toDraftStop(persisted))).toEqual({
      stop_id: "stop-1",
      name: "Guadalupe",
      type: "waiting_area",
      location: { type: "Point", coordinates: [121.047, 14.565] },
      is_guaranteed_service: false,
      landmark_hint: "Beside the barangay hall",
      notes: "Night trips skip this stop",
    });
  });

  it("keeps absent hints and notes as explicit nulls", () => {
    const draft = toDraftStop({
      ...persisted,
      landmark_hint: null,
      notes: null,
    });

    expect(draft.landmark_hint).toBeNull();
    expect(draft.notes).toBeNull();
    expect(toStopInput(draft)).toMatchObject({
      landmark_hint: null,
      notes: null,
    });
  });

  it("maps a list of stops in order", () => {
    const second = { ...persisted, stop_id: "stop-2", stop_order: 1 };

    expect(toDraftStops([persisted, second]).map((stop) => stop.id)).toEqual([
      "stop-1",
      "stop-2",
    ]);
  });
});
