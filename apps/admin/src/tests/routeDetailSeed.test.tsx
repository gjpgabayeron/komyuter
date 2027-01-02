// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { CoordinatePair } from "@komyuter/shared";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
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

  it("adopts the version of a cache seed edited before the detail landed (L-21)", () => {
    const store = usePlottingStore.getState();
    store.openRoute(ROUTE_ID);
    // The overview cache carries no Direction Version, so this baseline has
    // none: `version` stays null while the operator edits.
    store.seedFromOverview({
      polyline: {
        type: "LineString",
        coordinates: [
          [121, 14],
          [121.01, 14.01],
        ],
      },
      stops: [
        { id: "s1", name: "One", type: "major_stop", location: [121, 14] },
      ],
    });
    store.setDirectionId(DIRECTION_ID);
    store.updateStop("s1", { name: "One edited" });
    expect(usePlottingStore.getState().savedBaseline?.version).toBeNull();

    const { rerender } = renderHook(
      ({ route }: { route: RouteDetail }) =>
        useRouteDetailSeed(ROUTE_ID, route),
      {
        initialProps: {
          route: detail(5, [{ id: "s1", name: "One", location: [121, 14] }]),
        },
      },
    );
    rerender({
      route: detail(5, [{ id: "s1", name: "One", location: [121, 14] }]),
    });

    const after = usePlottingStore.getState();
    expect(after.savedBaseline?.version).toBe(5);
    // Adopting the version is not a save: the edit is still the operator's.
    expect(after.draftDirty).toBe(true);
    expect(after.stops[0]?.name).toBe("One edited");
  });

  it("leaves the version unknown when the ancestor is not the server's content (L-21)", () => {
    const store = usePlottingStore.getState();
    store.openRoute(ROUTE_ID);
    store.seedFromOverview({
      polyline: {
        type: "LineString",
        coordinates: [
          [121, 14],
          [121.01, 14.01],
        ],
      },
      stops: [
        { id: "s1", name: "One", type: "major_stop", location: [121, 14] },
      ],
    });
    store.setDirectionId(DIRECTION_ID);
    store.updateStop("s1", { name: "One edited" });

    renderHook(
      () =>
        useRouteDetailSeed(
          ROUTE_ID,
          detail(5, [{ id: "s9", name: "Nine", location: [121.02, 14.02] }]),
        ),
      {},
    );

    const after = usePlottingStore.getState();
    expect(after.savedBaseline?.version).toBeNull();
    expect(after.stops.map((stop) => stop.id)).toEqual(["s1"]);
  });
});
