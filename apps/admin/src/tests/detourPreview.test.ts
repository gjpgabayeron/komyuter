import { beforeEach, describe, expect, it } from "vitest";
import {
  previewOwnedBy,
  useDetourPreviewStore,
  type DetourPreview,
} from "@/features/detours/detourPreviewStore";
import type { DetourEntity } from "@/features/routes/routesApi";

const POINT = {
  type: "Point" as const,
  coordinates: [122.5, 10.6] as [number, number],
};

function detour(directionId: string): DetourEntity {
  return {
    detour_id: "det-1",
    direction_id: directionId,
    label: "Flood",
    entry: POINT,
    exit: POINT,
    detour_polyline: { type: "LineString", coordinates: [] },
    additional_distance_meters: 400,
    commuter_instruction: "",
    driver_instruction: null,
    detour_stops: [],
    is_active: true,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    created_by: null,
    updated_by: null,
  };
}

function preview(directionId: string): DetourPreview {
  return { detour: detour(directionId), longitude: 122.5, latitude: 10.6 };
}

describe("detour preview ownership (L-26)", () => {
  beforeEach(() => {
    useDetourPreviewStore.getState().hide();
  });

  it("belongs to the Direction it was opened on", () => {
    expect(previewOwnedBy(preview("dir-1"), "dir-1")).toBe(true);
  });

  it("is withdrawn once another Direction is open", () => {
    // The CTA rebuilds a target from the open Direction's stops, so a preview
    // left over from the other one would act on the wrong set (or nothing).
    expect(previewOwnedBy(preview("dir-1"), "dir-2")).toBe(false);
    expect(previewOwnedBy(preview("dir-1"), null)).toBe(false);
    expect(previewOwnedBy(null, "dir-1")).toBe(false);
  });

  it("hides the stored preview without touching anything else", () => {
    useDetourPreviewStore.getState().show(detour("dir-1"), [122.5, 10.6]);
    expect(useDetourPreviewStore.getState().preview?.detour.detour_id).toBe(
      "det-1",
    );
    useDetourPreviewStore.getState().hide();
    expect(useDetourPreviewStore.getState().preview).toBeNull();
  });
});
