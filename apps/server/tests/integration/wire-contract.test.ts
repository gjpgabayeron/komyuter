import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import {
  detourDeleteResultSchema,
  detourSaveResultSchema,
  detourSchema,
  detourUpdateResultSchema,
  directionCreateResultSchema,
  directionDeleteResultSchema,
  directionDetailSchema,
  directionSaveResultSchema,
  directionSummarySchema,
  directionUpdateResultSchema,
  fareConfigDeleteResultSchema,
  fareConfigListItemSchema,
  fareConfigurationSchema,
  overviewRoutesSchema,
  restrictionDeleteResultSchema,
  restrictionSaveResultSchema,
  restrictionSchema,
  routeDeleteResultSchema,
  routeDetailSchema,
  routeSchema,
  routeSummarySchema,
  stopDeleteResultSchema,
  stopSchema,
} from "@komyuter/shared";
import { buildTestApp, signInAdmin, uniqueRouteId } from "./helpers";

const A: [number, number] = [122.5, 10.6];
const MID: [number, number] = [122.51, 10.61];
const B: [number, number] = [122.52, 10.62];

const LINE = {
  type: "LineString",
  coordinates: [A, MID, B],
} as const;

function point(coordinates: [number, number]) {
  return { type: "Point" as const, coordinates };
}

function expectStatus(
  res: LightMyRequestResponse,
  status: number,
): LightMyRequestResponse {
  expect(res.statusCode, res.body).toBe(status);
  return res;
}

function parseData<T>(
  schema: { parse(input: unknown): T },
  res: LightMyRequestResponse,
): T {
  return schema.parse(res.json().data);
}

describe("Wire contract (ADR-0037)", () => {
  let app: FastifyInstance;
  let token = "";

  beforeAll(async () => {
    app = buildTestApp();
    await app.ready();
    token = await signInAdmin();
  });

  afterAll(async () => {
    await app.close();
  });

  const auth = () => ({ authorization: `Bearer ${token}` });

  it("strict-parses every in-scope admin success payload against its shared schema", async () => {
    // --- Fare configurations ---
    const fareCreate = expectStatus(
      await app.inject({
        method: "POST",
        url: "/api/admin/fare-configs",
        headers: auth(),
        payload: {
          label: `Wire Fare ${Date.now()}`,
          base_fare: 13,
          base_distance_km: 4,
          rate_per_km: 1.8,
          student_discount_pct: 20,
          senior_discount_pct: 20,
        },
      }),
      201,
    );
    const fare = parseData(fareConfigurationSchema, fareCreate);
    const fareId = fare.fare_config_id;

    const fareList = expectStatus(
      await app.inject({
        method: "GET",
        url: "/api/admin/fare-configs",
        headers: auth(),
      }),
      200,
    );
    const fareItems = fareList.json().data as unknown[];
    fareItems.forEach((item) => fareConfigListItemSchema.parse(item));
    expect(
      fareItems.some(
        (item) =>
          (item as { fare_config_id: string }).fare_config_id === fareId,
      ),
    ).toBe(true);

    parseData(
      fareConfigurationSchema,
      expectStatus(
        await app.inject({
          method: "GET",
          url: `/api/admin/fare-configs/${fareId}`,
          headers: auth(),
        }),
        200,
      ),
    );

    parseData(
      fareConfigurationSchema,
      expectStatus(
        await app.inject({
          method: "PUT",
          url: `/api/admin/fare-configs/${fareId}`,
          headers: auth(),
          payload: { label: "Wire Fare Updated" },
        }),
        200,
      ),
    );

    expect(
      parseData(
        fareConfigDeleteResultSchema,
        expectStatus(
          await app.inject({
            method: "DELETE",
            url: `/api/admin/fare-configs/${fareId}`,
            headers: auth(),
          }),
          200,
        ),
      ),
    ).toMatchObject({ fare_config_id: fareId, is_active: false });

    // --- Routes ---
    const routeId = uniqueRouteId("wire-route");
    const routeCreate = expectStatus(
      await app.inject({
        method: "POST",
        url: "/api/admin/routes",
        headers: auth(),
        payload: { route_id: routeId, name: "Wire Route", short_name: "WR" },
      }),
      201,
    );
    const createdRoute = parseData(routeSummarySchema, routeCreate);
    expect(createdRoute.direction_count).toBe(0);

    const routeList = expectStatus(
      await app.inject({
        method: "GET",
        url: "/api/admin/routes",
        headers: auth(),
      }),
      200,
    );
    const routeRows = routeList.json().data as unknown[];
    routeRows.forEach((row) => routeSummarySchema.parse(row));
    expect(
      routeRows.some(
        (row) => (row as { route_id: string }).route_id === routeId,
      ),
    ).toBe(true);

    const routeUpdate = expectStatus(
      await app.inject({
        method: "PUT",
        url: `/api/admin/routes/${routeId}`,
        headers: auth(),
        payload: {
          name: "Wire Route Updated",
          base_version: createdRoute.version,
        },
      }),
      200,
    );
    const updatedRoute = parseData(routeSchema, routeUpdate);
    expect("direction_count" in updatedRoute).toBe(false);

    // --- Non-plotted (legacy) direction create + list + delete ---
    const legacyRouteId = uniqueRouteId("wire-legacy");
    parseData(
      routeSummarySchema,
      expectStatus(
        await app.inject({
          method: "POST",
          url: "/api/admin/routes",
          headers: auth(),
          payload: {
            route_id: legacyRouteId,
            name: "Wire Legacy Route",
            short_name: "WL",
          },
        }),
        201,
      ),
    );

    const legacyCreate = expectStatus(
      await app.inject({
        method: "POST",
        url: `/api/admin/routes/${legacyRouteId}/directions`,
        headers: auth(),
        payload: { label: "Legacy Outbound", base_polyline: LINE },
      }),
      201,
    );
    const legacyDirection = parseData(
      directionCreateResultSchema,
      legacyCreate,
    );
    expect("version" in legacyDirection).toBe(false);

    const legacyList = expectStatus(
      await app.inject({
        method: "GET",
        url: `/api/admin/routes/${legacyRouteId}/directions`,
        headers: auth(),
      }),
      200,
    );
    const legacySummaries = (legacyList.json().data as unknown[]).map((row) =>
      directionSummarySchema.parse(row),
    );
    const legacySummary = legacySummaries.find(
      (row) => row.direction_id === legacyDirection.direction_id,
    );
    expect(legacySummary).toBeTruthy();

    // --- Stops ---
    const stopCreate = expectStatus(
      await app.inject({
        method: "POST",
        url: `/api/admin/directions/${legacyDirection.direction_id}/stops`,
        headers: auth(),
        payload: {
          name: "Legacy Stop",
          type: "waiting_area",
          location: point(A),
          stop_order: 1,
        },
      }),
      201,
    );
    const createdStop = parseData(stopSchema, stopCreate);

    const stopList = expectStatus(
      await app.inject({
        method: "GET",
        url: `/api/admin/directions/${legacyDirection.direction_id}/stops`,
        headers: auth(),
      }),
      200,
    );
    const stops = (stopList.json().data as unknown[]).map((row) =>
      stopSchema.parse(row),
    );
    expect(stops.some((row) => row.stop_id === createdStop.stop_id)).toBe(true);

    parseData(
      stopSchema,
      expectStatus(
        await app.inject({
          method: "PUT",
          url: `/api/admin/stops/${createdStop.stop_id}`,
          headers: auth(),
          payload: { name: "Legacy Stop Edited" },
        }),
        200,
      ),
    );

    expect(
      parseData(
        stopDeleteResultSchema,
        expectStatus(
          await app.inject({
            method: "DELETE",
            url: `/api/admin/stops/${createdStop.stop_id}`,
            headers: auth(),
          }),
          200,
        ),
      ),
    ).toMatchObject({ stop_id: createdStop.stop_id, is_active: false });

    expect(
      parseData(
        directionDeleteResultSchema,
        expectStatus(
          await app.inject({
            method: "DELETE",
            url: `/api/admin/directions/${legacyDirection.direction_id}?base_version=${legacySummary!.version}`,
            headers: auth(),
          }),
          200,
        ),
      ),
    ).toMatchObject({
      direction_id: legacyDirection.direction_id,
      is_active: false,
    });

    expect(
      parseData(
        routeDeleteResultSchema,
        expectStatus(
          await app.inject({
            method: "DELETE",
            url: `/api/admin/routes/${legacyRouteId}?base_version=1`,
            headers: auth(),
          }),
          200,
        ),
      ),
    ).toEqual({ route_id: legacyRouteId });

    // --- Plotted direction save (create + replace + metadata update) ---
    const saveDirection = expectStatus(
      await app.inject({
        method: "POST",
        url: `/api/admin/routes/${routeId}/directions`,
        headers: auth(),
        payload: {
          label: "Outbound",
          base_polyline: LINE,
          stops: [
            {
              name: "Start",
              type: "terminal",
              location: point(A),
              stop_order: 1,
            },
            {
              name: "End",
              type: "major_stop",
              location: point(B),
              stop_order: 2,
            },
          ],
        },
      }),
      201,
    );
    const saved = parseData(directionSaveResultSchema, saveDirection);
    const baseDirectionId = saved.direction_id;

    const overview = expectStatus(
      await app.inject({
        method: "GET",
        url: "/api/admin/routes/overview",
        headers: auth(),
      }),
      200,
    );
    const overviewRows = overviewRoutesSchema.parse(overview.json().data);
    const overviewRoute = overviewRows.find((row) => row.route_id === routeId);
    expect(overviewRoute).toBeTruthy();
    expect(overviewRoute!.stops).toHaveLength(2);

    const detail = parseData(
      routeDetailSchema,
      expectStatus(
        await app.inject({
          method: "GET",
          url: `/api/admin/routes/${routeId}`,
          headers: auth(),
        }),
        200,
      ),
    );
    expect(detail.directions).toHaveLength(2);
    expect(detail.directions[0].stops).toHaveLength(2);
    expect(detail.directions[0].detours).toEqual([]);
    expect(detail.directions[0].restrictions).toEqual([]);

    const directionsList = expectStatus(
      await app.inject({
        method: "GET",
        url: `/api/admin/routes/${routeId}/directions`,
        headers: auth(),
      }),
      200,
    );
    const summaries = (directionsList.json().data as unknown[]).map((row) =>
      directionSummarySchema.parse(row),
    );
    expect(summaries).toHaveLength(2);

    const directionDetail = parseData(
      directionDetailSchema,
      expectStatus(
        await app.inject({
          method: "GET",
          url: `/api/admin/directions/${baseDirectionId}`,
          headers: auth(),
        }),
        200,
      ),
    );
    expect(directionDetail.stops).toHaveLength(2);

    const metaUpdate = parseData(
      directionUpdateResultSchema,
      expectStatus(
        await app.inject({
          method: "PUT",
          url: `/api/admin/directions/${baseDirectionId}`,
          headers: auth(),
          payload: {
            label: "Outbound Updated",
            base_version: saved.version,
          },
        }),
        200,
      ),
    );

    const replace = parseData(
      directionSaveResultSchema,
      expectStatus(
        await app.inject({
          method: "PUT",
          url: `/api/admin/directions/${baseDirectionId}`,
          headers: auth(),
          payload: {
            label: "Outbound Updated",
            base_polyline: LINE,
            base_version: metaUpdate.version,
            stops: directionDetail.stops.map((stop) => ({
              stop_id: stop.stop_id,
              name: stop.name,
              type: stop.type,
              location: stop.location,
            })),
          },
        }),
        200,
      ),
    );

    // --- Detours ---
    const detourCreate = expectStatus(
      await app.inject({
        method: "POST",
        url: `/api/admin/directions/${baseDirectionId}/detours`,
        headers: auth(),
        payload: {
          label: "Bypass",
          entry: point(A),
          exit: point(B),
          detour_polyline: {
            type: "LineString",
            coordinates: [A, [122.505, 10.605], B],
          },
          additional_distance_meters: 400,
          commuter_instruction: "Take the bypass",
          detour_stops: [
            {
              name: "Bypass Stop",
              location: point([122.505, 10.605]),
              type: "waiting_area",
            },
          ],
          base_version: replace.version,
        },
      }),
      201,
    );
    const detourSaved = parseData(detourSaveResultSchema, detourCreate);

    const detourList = expectStatus(
      await app.inject({
        method: "GET",
        url: `/api/admin/directions/${baseDirectionId}/detours`,
        headers: auth(),
      }),
      200,
    );
    const detours = (detourList.json().data as unknown[]).map((row) =>
      detourSchema.parse(row),
    );
    expect(
      detours.find((row) => row.detour_id === detourSaved.detour_id)
        ?.detour_stops,
    ).toHaveLength(1);

    const detourUpdate = parseData(
      detourUpdateResultSchema,
      expectStatus(
        await app.inject({
          method: "PUT",
          url: `/api/admin/detours/${detourSaved.detour_id}`,
          headers: auth(),
          payload: {
            label: "Bypass Updated",
            base_version: detourSaved.direction_version,
          },
        }),
        200,
      ),
    );

    const detourDelete = parseData(
      detourDeleteResultSchema,
      expectStatus(
        await app.inject({
          method: "DELETE",
          url: `/api/admin/detours/${detourSaved.detour_id}?base_version=${detourUpdate.direction_version}`,
          headers: auth(),
        }),
        200,
      ),
    );

    // --- Restrictions ---
    const restrictionCreate = expectStatus(
      await app.inject({
        method: "POST",
        url: `/api/admin/directions/${baseDirectionId}/restrictions`,
        headers: auth(),
        payload: {
          from_coord_index: 0,
          to_coord_index: 1,
          kind: "no_loading",
          note: "No loading here",
          base_version: detourDelete.direction_version,
        },
      }),
      201,
    );
    const restrictionSaved = parseData(
      restrictionSaveResultSchema,
      restrictionCreate,
    );

    const restrictionList = expectStatus(
      await app.inject({
        method: "GET",
        url: `/api/admin/directions/${baseDirectionId}/restrictions`,
        headers: auth(),
      }),
      200,
    );
    const restrictions = (restrictionList.json().data as unknown[]).map((row) =>
      restrictionSchema.parse(row),
    );
    expect(
      restrictions.some(
        (row) => row.restriction_id === restrictionSaved.restriction_id,
      ),
    ).toBe(true);

    const restrictionUpdate = parseData(
      restrictionSaveResultSchema,
      expectStatus(
        await app.inject({
          method: "PUT",
          url: `/api/admin/restrictions/${restrictionSaved.restriction_id}`,
          headers: auth(),
          payload: {
            note: "Updated note",
            base_version: restrictionSaved.direction_version,
          },
        }),
        200,
      ),
    );

    const restrictionDelete = parseData(
      restrictionDeleteResultSchema,
      expectStatus(
        await app.inject({
          method: "DELETE",
          url: `/api/admin/restrictions/${restrictionSaved.restriction_id}?base_version=${restrictionUpdate.direction_version}`,
          headers: auth(),
        }),
        200,
      ),
    );

    // --- Direction + route delete ---
    expect(
      parseData(
        directionDeleteResultSchema,
        expectStatus(
          await app.inject({
            method: "DELETE",
            url: `/api/admin/directions/${baseDirectionId}?base_version=${restrictionDelete.direction_version}`,
            headers: auth(),
          }),
          200,
        ),
      ),
    ).toMatchObject({ direction_id: baseDirectionId, is_active: false });

    expect(
      parseData(
        routeDeleteResultSchema,
        expectStatus(
          await app.inject({
            method: "DELETE",
            url: `/api/admin/routes/${routeId}?base_version=${updatedRoute.version}`,
            headers: auth(),
          }),
          200,
        ),
      ),
    ).toEqual({ route_id: routeId });
  });
});
