import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { GeoLineString, GeoPoint } from "@komyuter/shared";
import {
  buildTestApp,
  createTestAdmin,
  signInAdmin,
  signInAs,
  uniqueRouteId,
} from "./helpers";

const A: [number, number] = [122.5, 10.6];
const B: [number, number] = [122.52, 10.62];

const POLYLINE: GeoLineString = { type: "LineString", coordinates: [A, B] };

function point(coordinates: [number, number]): GeoPoint {
  return { type: "Point", coordinates };
}

/**
 * ADR-0020 (optimistic concurrency), ADR-0031 (stop identity). A Route and a
 * Direction each carry the stamp a save is based on; a save whose base is stale
 * is refused with VERSION_CONFLICT and writes nothing.
 */
describe("Route and Direction versions (ADR-0020)", () => {
  let app: FastifyInstance;
  let token = "";
  let plotterToken = "";

  beforeAll(async () => {
    app = buildTestApp();
    await app.ready();
    token = await signInAdmin();
    const plotter = await createTestAdmin("versions-plotter", "plotter");
    plotterToken = await signInAs(plotter.email, plotter.password);
  });

  afterAll(async () => {
    await app.close();
  });

  const auth = (as = token) => ({ authorization: `Bearer ${as}` });

  async function createRoute(): Promise<{ routeId: string; version: number }> {
    const routeId = uniqueRouteId("ver");
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/routes",
      headers: auth(),
      payload: { route_id: routeId, name: "Versioned Route", short_name: "VR" },
    });
    expect(res.statusCode).toBe(201);
    return { routeId, version: res.json().data.version };
  }

  async function createPlottedDirection(routeId: string) {
    const res = await app.inject({
      method: "POST",
      url: `/api/admin/routes/${routeId}/directions`,
      headers: auth(),
      payload: {
        label: "To Port",
        base_polyline: POLYLINE,
        stops: [
          { name: "Start", type: "terminal", location: point(A) },
          { name: "End", type: "terminal", location: point(B) },
        ],
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json().data as {
      direction_id: string;
      version: number;
      stops: { stop_id: string; name: string }[];
      return_direction: { direction_id: string; version: number };
    };
  }

  function getDirection(directionId: string) {
    return app.inject({
      method: "GET",
      url: `/api/admin/directions/${directionId}`,
      headers: auth(),
    });
  }

  function plotPayload(label: string) {
    return {
      label,
      base_polyline: POLYLINE,
      stops: [
        { name: "Start", type: "terminal", location: point(A) },
        { name: "End", type: "terminal", location: point(B) },
      ],
    };
  }

  it("a new Route and a new Direction each start at version 1", async () => {
    const { routeId, version } = await createRoute();
    expect(version).toBe(1);

    const direction = await createPlottedDirection(routeId);
    expect(direction.version).toBe(1);
    expect(direction.return_direction.version).toBe(1);
  });

  it("accepts a save based on the current version and returns the next one", async () => {
    const { routeId } = await createRoute();
    const direction = await createPlottedDirection(routeId);

    const res = await app.inject({
      method: "PUT",
      url: `/api/admin/directions/${direction.direction_id}`,
      headers: auth(),
      payload: {
        ...plotPayload("To Port Updated"),
        base_version: direction.version,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.version).toBe(direction.version + 1);
  });

  it("refuses a stale Direction save with VERSION_CONFLICT and writes nothing", async () => {
    const { routeId } = await createRoute();
    const direction = await createPlottedDirection(routeId);

    const first = await app.inject({
      method: "PUT",
      url: `/api/admin/directions/${direction.direction_id}`,
      headers: auth(),
      payload: {
        ...plotPayload("First Save"),
        base_version: direction.version,
      },
    });
    expect(first.statusCode).toBe(200);
    const savedStopIds = first
      .json()
      .data.stops.map((stop: { stop_id: string }) => stop.stop_id);

    // A second Account still holding the pre-save base.
    const stale = await app.inject({
      method: "PUT",
      url: `/api/admin/directions/${direction.direction_id}`,
      headers: auth(plotterToken),
      payload: {
        ...plotPayload("Stale Save"),
        base_version: direction.version,
      },
    });

    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({
      success: false,
      error: { code: "VERSION_CONFLICT" },
    });
    expect(stale.json().error.current_version).toBe(direction.version + 1);

    const current = await getDirection(direction.direction_id);
    expect(current.json().data.label).toBe("First Save");
    expect(current.json().data.version).toBe(direction.version + 1);
    expect(
      current
        .json()
        .data.stops.map((stop: { stop_id: string }) => stop.stop_id),
    ).toEqual(savedStopIds);
  });

  it("refuses a stale Route metadata save", async () => {
    const { routeId, version } = await createRoute();

    const first = await app.inject({
      method: "PUT",
      url: `/api/admin/routes/${routeId}`,
      headers: auth(),
      payload: { name: "First Name", base_version: version },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.version).toBe(version + 1);

    const stale = await app.inject({
      method: "PUT",
      url: `/api/admin/routes/${routeId}`,
      headers: auth(),
      payload: { name: "Stale Name", base_version: version },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("VERSION_CONFLICT");

    const current = await app.inject({
      method: "GET",
      url: `/api/admin/routes/${routeId}`,
      headers: auth(),
    });
    expect(current.json().data.name).toBe("First Name");
  });

  it("refuses a stale Direction delete", async () => {
    const { routeId } = await createRoute();
    const direction = await createPlottedDirection(routeId);

    const bumped = await app.inject({
      method: "PUT",
      url: `/api/admin/directions/${direction.direction_id}`,
      headers: auth(),
      payload: { ...plotPayload("Renamed"), base_version: direction.version },
    });
    expect(bumped.statusCode).toBe(200);

    const stale = await app.inject({
      method: "DELETE",
      url: `/api/admin/directions/${direction.direction_id}?base_version=${direction.version}`,
      headers: auth(),
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("VERSION_CONFLICT");

    const current = await getDirection(direction.direction_id);
    expect(current.json().data.is_active).toBe(true);
  });

  it("refuses a stale Route delete and accepts the current version", async () => {
    const { routeId, version } = await createRoute();

    const renamed = await app.inject({
      method: "PUT",
      url: `/api/admin/routes/${routeId}`,
      headers: auth(),
      payload: { name: "Renamed", base_version: version },
    });
    expect(renamed.statusCode).toBe(200);

    const stale = await app.inject({
      method: "DELETE",
      url: `/api/admin/routes/${routeId}?base_version=${version}`,
      headers: auth(),
    });
    expect(stale.statusCode).toBe(409);

    const ok = await app.inject({
      method: "DELETE",
      url: `/api/admin/routes/${routeId}?base_version=${version + 1}`,
      headers: auth(),
    });
    expect(ok.statusCode).toBe(200);
  });

  it("refuses to save the derived return Direction as a base", async () => {
    const { routeId } = await createRoute();
    const direction = await createPlottedDirection(routeId);

    const res = await app.inject({
      method: "PUT",
      url: `/api/admin/directions/${direction.return_direction.direction_id}`,
      headers: auth(),
      payload: {
        ...plotPayload("Return As Base"),
        base_version: direction.return_direction.version,
      },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("CONFLICT");
  });

  it("requires base_version on every mutating save", async () => {
    const { routeId, version } = await createRoute();
    const direction = await createPlottedDirection(routeId);

    const routeSave = await app.inject({
      method: "PUT",
      url: `/api/admin/routes/${routeId}`,
      headers: auth(),
      payload: { name: "No Version" },
    });
    expect([400, 422]).toContain(routeSave.statusCode);

    const directionSave = await app.inject({
      method: "PUT",
      url: `/api/admin/directions/${direction.direction_id}`,
      headers: auth(),
      payload: plotPayload("No Version"),
    });
    expect([400, 422]).toContain(directionSave.statusCode);

    const routeDelete = await app.inject({
      method: "DELETE",
      url: `/api/admin/routes/${routeId}`,
      headers: auth(),
    });
    expect([400, 422]).toContain(routeDelete.statusCode);
    expect(version).toBe(1);
  });

  function detourBody(label: string) {
    return {
      label,
      entry: point(A),
      exit: point(B),
      detour_polyline: POLYLINE,
      commuter_instruction: "Take the diversion",
    };
  }

  it("bumps the Direction Version when a detour is created", async () => {
    const { routeId } = await createRoute();
    const direction = await createPlottedDirection(routeId);

    const created = await app.inject({
      method: "POST",
      url: `/api/admin/directions/${direction.direction_id}/detours`,
      headers: auth(),
      payload: { ...detourBody("Diversion"), base_version: direction.version },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().data.direction_version).toBe(direction.version + 1);

    const current = await getDirection(direction.direction_id);
    expect(current.json().data.version).toBe(direction.version + 1);
  });

  it("refuses a stale detour write with VERSION_CONFLICT and writes nothing", async () => {
    const { routeId } = await createRoute();
    const direction = await createPlottedDirection(routeId);
    const created = await app.inject({
      method: "POST",
      url: `/api/admin/directions/${direction.direction_id}/detours`,
      headers: auth(),
      payload: { ...detourBody("First"), base_version: direction.version },
    });
    expect(created.statusCode).toBe(201);

    const stale = await app.inject({
      method: "PUT",
      url: `/api/admin/detours/${created.json().data.detour_id}`,
      headers: auth(plotterToken),
      payload: { label: "Stale", base_version: direction.version },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("VERSION_CONFLICT");
    expect(stale.json().error.current_version).toBe(direction.version + 1);

    const listed = await app.inject({
      method: "GET",
      url: `/api/admin/directions/${direction.direction_id}/detours`,
      headers: auth(),
    });
    expect(listed.json().data[0].label).toBe("First");
  });

  it("refuses a detour create whose base predates a Direction save", async () => {
    const { routeId } = await createRoute();
    const direction = await createPlottedDirection(routeId);
    const saved = await app.inject({
      method: "PUT",
      url: `/api/admin/directions/${direction.direction_id}`,
      headers: auth(),
      payload: {
        ...plotPayload("Bumped"),
        base_version: direction.version,
      },
    });
    expect(saved.statusCode).toBe(200);

    const stale = await app.inject({
      method: "POST",
      url: `/api/admin/directions/${direction.direction_id}/detours`,
      headers: auth(),
      payload: {
        ...detourBody("Stale create"),
        base_version: direction.version,
      },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("VERSION_CONFLICT");
    expect(stale.json().error.current_version).toBe(direction.version + 1);
  });

  it("keeps a detour stop's identity and creator across a replace", async () => {
    const { routeId } = await createRoute();
    const direction = await createPlottedDirection(routeId);
    const created = await app.inject({
      method: "POST",
      url: `/api/admin/directions/${direction.direction_id}/detours`,
      headers: auth(),
      payload: {
        ...detourBody("With stops"),
        base_version: direction.version,
        detour_stops: [{ name: "Market", location: point([122.51, 10.61]) }],
      },
    });
    expect(created.statusCode).toBe(201);
    const before = created.json().data.detour_stops[0];

    const replaced = await app.inject({
      method: "PUT",
      url: `/api/admin/detours/${created.json().data.detour_id}`,
      headers: auth(plotterToken),
      payload: {
        base_version: created.json().data.direction_version,
        detour_stops: [
          {
            detour_stop_id: before.detour_stop_id,
            name: "Market renamed",
            location: point([122.51, 10.61]),
          },
          { name: "Bridge", location: point([122.515, 10.615]) },
        ],
      },
    });
    expect(replaced.statusCode).toBe(200);
    const after = replaced.json().data.detour_stops;
    expect(after[0].detour_stop_id).toBe(before.detour_stop_id);
    expect(after[0].created_by).toEqual(before.created_by);
    expect(after[0].updated_by).toEqual({
      userId: expect.any(String),
      name: "Test Admin",
    });
    expect(after[1].detour_stop_id).not.toBe(before.detour_stop_id);
  });

  it("bumps the Direction Version when a restriction is written", async () => {
    const { routeId } = await createRoute();
    const direction = await createPlottedDirection(routeId);
    const created = await app.inject({
      method: "POST",
      url: `/api/admin/directions/${direction.direction_id}/restrictions`,
      headers: auth(),
      payload: {
        from_coord_index: 0,
        to_coord_index: 1,
        kind: "no_loading",
        base_version: direction.version,
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().data.direction_version).toBe(direction.version + 1);

    const stale = await app.inject({
      method: "PUT",
      url: `/api/admin/restrictions/${created.json().data.restriction_id}`,
      headers: auth(plotterToken),
      payload: { kind: "both", base_version: direction.version },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("VERSION_CONFLICT");
    expect(stale.json().error.current_version).toBe(direction.version + 1);
  });

  it("requires base_version on detour and restriction writes", async () => {
    const { routeId } = await createRoute();
    const direction = await createPlottedDirection(routeId);

    const detourCreate = await app.inject({
      method: "POST",
      url: `/api/admin/directions/${direction.direction_id}/detours`,
      headers: auth(),
      payload: detourBody("No version"),
    });
    expect([400, 422]).toContain(detourCreate.statusCode);

    const restrictionCreate = await app.inject({
      method: "POST",
      url: `/api/admin/directions/${direction.direction_id}/restrictions`,
      headers: auth(),
      payload: { from_coord_index: 0, to_coord_index: 1, kind: "no_loading" },
    });
    expect([400, 422]).toContain(restrictionCreate.statusCode);

    const restrictionDelete = await app.inject({
      method: "DELETE",
      url: "/api/admin/restrictions/00000000-0000-4000-8000-000000000000",
      headers: auth(),
    });
    expect([400, 422]).toContain(restrictionDelete.statusCode);
  });

  it("warns when a detour loop move invalidates a detour-scoped range (RA-10)", async () => {
    const { routeId } = await createRoute();
    const direction = await createPlottedDirection(routeId);

    const loop = (mid: [number, number]): GeoLineString => ({
      type: "LineString",
      coordinates: [A, mid, B],
    });
    const created = await app.inject({
      method: "POST",
      url: `/api/admin/directions/${direction.direction_id}/detours`,
      headers: auth(),
      payload: {
        ...detourBody("Scoped"),
        detour_polyline: loop([122.51, 10.61]),
        base_version: direction.version,
      },
    });
    expect(created.statusCode).toBe(201);

    // The range indexes into the detour loop, not the base polyline.
    const restriction = await app.inject({
      method: "POST",
      url: `/api/admin/directions/${direction.direction_id}/restrictions`,
      headers: auth(),
      payload: {
        from_coord_index: 0,
        to_coord_index: 1,
        kind: "no_loading",
        detour_id: created.json().data.detour_id,
        base_version: created.json().data.direction_version,
      },
    });
    expect(restriction.statusCode).toBe(201);

    const movedResponse = await app.inject({
      method: "PUT",
      url: `/api/admin/detours/${created.json().data.detour_id}`,
      headers: auth(),
      payload: {
        detour_polyline: loop([122.505, 10.605]),
        base_version: restriction.json().data.direction_version,
      },
    });
    expect(movedResponse.statusCode).toBe(200);
    expect(movedResponse.json().data.restriction_warnings).toHaveLength(1);
    expect(movedResponse.json().data.restriction_warnings[0]).toMatch(
      /Re-range/,
    );
  });
});
