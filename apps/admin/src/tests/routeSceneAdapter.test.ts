import { describe, expect, it } from "vitest";
import type { Detour, GeoLineString, Restriction } from "@komyuter/shared";
import {
  buildRouteScene,
  COMMITTED_SOURCES,
  PREVIEW_SOURCES,
  type RouteSceneInput,
} from "@/features/routes/workspace/editing";
import {
  PREVIEW_LINE,
  restrictionColorFor,
} from "@/features/routes/map/constants";
import { restrictionLine } from "@/features/restrictions/restrictionHelpers";

const BASE: GeoLineString = {
  type: "LineString",
  coordinates: [
    [122.5, 10.7],
    [122.51, 10.71],
    [122.52, 10.7],
    [122.53, 10.71],
  ],
};

const DRAFT: GeoLineString = {
  type: "LineString",
  coordinates: [
    [122.5, 10.7],
    [122.505, 10.705],
  ],
};

const DETOUR_LINE: GeoLineString = {
  type: "LineString",
  coordinates: [
    [122.51, 10.71],
    [122.515, 10.715],
    [122.52, 10.7],
  ],
};

function restriction(overrides: Record<string, unknown> = {}): Restriction {
  return {
    restriction_id: "r1",
    direction_id: "d1",
    detour_id: null,
    from_coord_index: 0,
    to_coord_index: 1,
    kind: "both",
    note: null,
    is_active: true,
    ...overrides,
  } as unknown as Restriction;
}

function detour(overrides: Record<string, unknown> = {}): Detour {
  return {
    detour_id: "det-1",
    direction_id: "d1",
    label: "Detour 1",
    entry: { type: "Point", coordinates: [122.51, 10.71] },
    exit: { type: "Point", coordinates: [122.52, 10.7] },
    detour_polyline: DETOUR_LINE,
    additional_distance_meters: null,
    commuter_instruction: "",
    driver_instruction: null,
    detour_stops: [],
    is_active: true,
    ...overrides,
  } as unknown as Detour;
}

function input(overrides: Partial<RouteSceneInput> = {}): RouteSceneInput {
  return {
    routeId: "route-1",
    color: "#111111",
    draft: null,
    connecting: null,
    detourSplit: null,
    detourOpen: false,
    detourLoop: null,
    detourTargeted: false,
    detourColor: "#222222",
    detours: [],
    detoursVisible: true,
    hiddenDetourIds: [],
    savedDetourColor: "#222222",
    direction: { base_polyline: BASE },
    restrictions: [],
    scopeDetourId: null,
    selectedId: null,
    fromIndex: null,
    toIndex: null,
    restrictionKind: "both",
    ...overrides,
  };
}

describe("buildRouteScene", () => {
  it("declares every source and carries the route context", () => {
    const scene = buildRouteScene(input());
    expect(Object.keys(scene.committed).sort()).toEqual(
      Object.values(COMMITTED_SOURCES).sort(),
    );
    expect(Object.keys(scene.preview).sort()).toEqual(
      Object.values(PREVIEW_SOURCES).sort(),
    );
    expect(scene.context.routeId).toBe("route-1");
    expect(scene.committed[COMMITTED_SOURCES.routeLines].features).toEqual([]);
  });

  it("draws the draft polyline with the route color", () => {
    const scene = buildRouteScene(input({ draft: DRAFT, color: "#ABCDEF" }));
    expect(scene.committed[COMMITTED_SOURCES.routeLines].features).toEqual([
      {
        type: "Feature",
        properties: { kind: "draft", color: "#ABCDEF" },
        geometry: DRAFT,
      },
    ]);
  });

  it("splits the draft around a detour and marks the replaced span", () => {
    const split = {
      before: DRAFT,
      after: BASE,
      replaced: DETOUR_LINE,
    };
    const scene = buildRouteScene(input({ draft: DRAFT, detourSplit: split }));
    const features = scene.committed[COMMITTED_SOURCES.routeLines].features;
    expect(features.map((feature) => feature.properties.kind)).toEqual([
      "draft",
      "draft",
      "replaced",
    ]);
    expect(features[2].geometry).toBe(DETOUR_LINE);
  });

  it("puts the connecting line in the preview source", () => {
    const scene = buildRouteScene(input({ connecting: DRAFT }));
    expect(scene.preview[PREVIEW_SOURCES.routePreview].features).toEqual([
      {
        type: "Feature",
        properties: { kind: "connecting", color: PREVIEW_LINE },
        geometry: DRAFT,
      },
    ]);
    expect(scene.committed[COMMITTED_SOURCES.routeLines].features).toEqual([]);
  });

  it("draws the live detour loop in the preview source only while the editor is open", () => {
    const open = buildRouteScene(
      input({
        detourOpen: true,
        detourLoop: DRAFT,
        detourTargeted: true,
        detourColor: "#333333",
      }),
    );
    expect(open.preview[PREVIEW_SOURCES.detourDraft].features).toEqual([
      {
        type: "Feature",
        properties: {
          kind: "detour-draft",
          color: "#333333",
          detourIndex: -1,
          active: true,
        },
        geometry: DRAFT,
      },
    ]);
    expect(open.committed[COMMITTED_SOURCES.detourLines].features).toEqual([]);
    // Saved alternative lines step aside while a detour editor is open.
    const closed = buildRouteScene(
      input({ detourOpen: false, detourLoop: DRAFT, detourTargeted: true }),
    );
    expect(closed.preview[PREVIEW_SOURCES.detourDraft].features).toEqual([]);
  });

  it("draws the saved detour lines while the detour editor is closed", () => {
    const scene = buildRouteScene(
      input({
        detours: [detour(), detour({ detour_id: "det-2", is_active: false })],
        detoursVisible: true,
        hiddenDetourIds: ["det-2"],
        savedDetourColor: "#444444",
      }),
    );
    expect(scene.committed[COMMITTED_SOURCES.detourLines].features).toEqual([
      {
        type: "Feature",
        properties: {
          kind: "detour",
          color: "#444444",
          detourIndex: 0,
          detourId: "det-1",
          active: true,
        },
        geometry: DETOUR_LINE,
      },
    ]);
    // The Layers → Detours toggle hides them all.
    const hidden = buildRouteScene(
      input({ detours: [detour()], detoursVisible: false }),
    );
    expect(hidden.committed[COMMITTED_SOURCES.detourLines].features).toEqual(
      [],
    );
  });

  it("draws active and selected restrictions over the base polyline", () => {
    const active = restriction();
    const inactive = restriction({ restriction_id: "r2", is_active: false });
    const scene = buildRouteScene(
      input({ restrictions: [active, inactive], selectedId: null }),
    );
    const features =
      scene.committed[COMMITTED_SOURCES.restrictionBands].features;
    expect(features).toHaveLength(1);
    expect(features[0].properties).toEqual({
      kind: "restriction",
      restrictionId: "r1",
      selected: false,
      color: restrictionColorFor("both"),
    });
    expect(features[0].geometry).toEqual(
      restrictionLine(BASE, {
        from_coord_index: 0,
        to_coord_index: 1,
      }),
    );

    const selected = buildRouteScene(
      input({ restrictions: [active, inactive], selectedId: "r2" }),
    );
    const selectedFeatures =
      selected.committed[COMMITTED_SOURCES.restrictionBands].features;
    expect(selectedFeatures).toHaveLength(2);
    expect(selectedFeatures[1].properties.selected).toBe(true);
  });

  it("draws the pending range in the preview source with the current kind color", () => {
    const scene = buildRouteScene(
      input({
        fromIndex: 1,
        toIndex: 2,
        restrictionKind: "no_loading",
      }),
    );
    expect(scene.preview[PREVIEW_SOURCES.restrictionDraft].features).toEqual([
      {
        type: "Feature",
        properties: {
          kind: "restriction-draft",
          selected: true,
          color: restrictionColorFor("no_loading"),
        },
        geometry: restrictionLine(BASE, {
          from_coord_index: 1,
          to_coord_index: 2,
        }),
      },
    ]);
    const empty = buildRouteScene(input({ fromIndex: null, toIndex: 2 }));
    expect(empty.preview[PREVIEW_SOURCES.restrictionDraft].features).toEqual(
      [],
    );
  });

  it("uses the detour polyline for restrictions scoped to that detour", () => {
    const scoped = restriction({
      detour_id: "det-1",
      from_coord_index: 0,
      to_coord_index: 1,
    });
    const scene = buildRouteScene(
      input({
        detours: [detour()],
        restrictions: [scoped],
        scopeDetourId: "det-1",
        fromIndex: 0,
        toIndex: 1,
      }),
    );
    const features =
      scene.committed[COMMITTED_SOURCES.restrictionBands].features;
    expect(features).toHaveLength(1);
    expect(features[0].geometry).toEqual(
      restrictionLine(DETOUR_LINE, {
        from_coord_index: 0,
        to_coord_index: 1,
      }),
    );
    expect(scene.preview[PREVIEW_SOURCES.restrictionDraft].features).toEqual([
      {
        type: "Feature",
        properties: {
          kind: "restriction-draft",
          selected: true,
          color: restrictionColorFor("both"),
        },
        geometry: restrictionLine(DETOUR_LINE, {
          from_coord_index: 0,
          to_coord_index: 1,
        }),
      },
    ]);
  });

  it("reports reference revisions that change only for the affected sources", () => {
    const first = buildRouteScene(
      input({ draft: DRAFT, restrictions: [restriction()] }),
    );
    const second = buildRouteScene(
      input({ draft: DRAFT, restrictions: [restriction()], selectedId: "r1" }),
    );
    expect(second.committed[COMMITTED_SOURCES.routeLines].revision).toEqual(
      first.committed[COMMITTED_SOURCES.routeLines].revision,
    );
    expect(
      second.committed[COMMITTED_SOURCES.restrictionBands].revision,
    ).not.toEqual(first.committed[COMMITTED_SOURCES.restrictionBands].revision);
    const third = buildRouteScene(
      input({ draft: { ...DRAFT }, restrictions: [restriction()] }),
    );
    expect(third.committed[COMMITTED_SOURCES.routeLines].revision[2]).not.toBe(
      first.committed[COMMITTED_SOURCES.routeLines].revision[2],
    );
  });
});
