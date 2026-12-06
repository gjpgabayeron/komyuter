// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { CoordinatePair } from "@komyuter/shared";
import { usePlottingStore } from "@/lib/plottingStore";
import { useRouteDetailSeed } from "@/features/routes/useRouteDetailSeed";
import type { RouteDetail } from "@/features/routes/routesApi";

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";
const DIRECTION_ID = "22222222-2222-4222-8222-222222222222";

function detail(
  version: number,
  stops: { id: string; name: string; location: CoordinatePair }[],
): RouteDetail {
  return {
    route_id: ROUTE_ID,
    directions: [
      {
        direction_id: DIRECTION_ID,
        version,
        base_polyline: {
          type: "LineString",
          coordinates: [
            [121, 14],
            [121.01, 14.01],
          ],
        },
        stops: stops.map((stop, index) => ({
          stop_id: stop.id,
          name: stop.name,
          type: "major_stop",
          location: { type: "Point", coordinates: stop.location },
          stop_order: index,
        })),
      },
    ],
  } as unknown as RouteDetail;
}

beforeEach(() => {
  usePlottingStore.getState().reset();
  localStorage.clear();
});

describe("route detail seeding (M-8)", () => {
  it("follows a newer server version when the draft is clean", () => {
    const store = usePlottingStore.getState();
    store.openRoute(ROUTE_ID);
    store.setDirectionId(DIRECTION_ID);
    store.setStops(
      [{ id: "s1", name: "One", type: "major_stop", location: [121, 14] }],
      {
        type: "LineString",
        coordinates: [
          [121, 14],
          [121.01, 14.01],
        ],
      },
    );
    store.captureSavedBaseline(3);
    usePlottingStore.setState({ seedSource: "detail" });

    const { rerender } = renderHook(
      ({ route }: { route: RouteDetail }) =>
        useRouteDetailSeed(ROUTE_ID, route),
      {
        initialProps: {
          route: detail(3, [{ id: "s1", name: "One", location: [121, 14] }]),
        },
      },
    );

    rerender({
      route: detail(4, [{ id: "s9", name: "Nine", location: [121.02, 14.02] }]),
    });

    const after = usePlottingStore.getState();
    expect(after.stops.map((stop) => stop.id)).toEqual(["s9"]);
    expect(after.savedBaseline?.version).toBe(4);
  });

  it("keeps local edits when the server moves", () => {
    const store = usePlottingStore.getState();
    store.openRoute(ROUTE_ID);
    store.setDirectionId(DIRECTION_ID);
    store.setStops(
      [{ id: "s1", name: "One", type: "major_stop", location: [121, 14] }],
      {
        type: "LineString",
        coordinates: [
          [121, 14],
          [121.01, 14.01],
        ],
      },
    );
    store.captureSavedBaseline(3);
    store.updateStop("s1", { name: "One edited" });
    usePlottingStore.setState({ seedSource: "detail" });

    const { rerender } = renderHook(
      ({ route }: { route: RouteDetail }) =>
        useRouteDetailSeed(ROUTE_ID, route),
      {
        initialProps: {
          route: detail(3, [{ id: "s1", name: "One", location: [121, 14] }]),
        },
      },
    );

    rerender({
      route: detail(4, [{ id: "s9", name: "Nine", location: [121.02, 14.02] }]),
    });

    const after = usePlottingStore.getState();
    expect(after.stops.map((stop) => stop.id)).toEqual(["s1"]);
    expect(after.stops[0]?.name).toBe("One edited");
    expect(after.savedBaseline?.version).toBe(3);
  });
});
