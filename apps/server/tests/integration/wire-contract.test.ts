import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  ADMIN_OPERATIONS,
  createDirectionLegacyOperation,
  createDirectionPlottedOperation,
  createDetourOperation,
  createFareConfigOperation,
  createRestrictionOperation,
  createRouteOperation,
  createStopOperation,
  deactivateFareConfigOperation,
  deactivateRestrictionOperation,
  deleteDetourOperation,
  deleteDirectionOperation,
  deleteRouteOperation,
  deleteStopOperation,
  directionCreatePlottedRequestSchema,
  getDirectionOperation,
  getFareConfigOperation,
  getRouteOperation,
  getRouteOverviewOperation,
  listDetoursOperation,
  listDirectionStopsOperation,
  listDirectionsOperation,
  listFareConfigsOperation,
  listRestrictionsOperation,
  listRoutesOperation,
  parseOperationResponse,
  replaceDirectionPlottedOperation,
  updateDetourOperation,
  updateDirectionMetadataOperation,
  updateFareConfigOperation,
  updateRestrictionOperation,
  updateRouteOperation,
  updateStopOperation,
  type OperationContract,
  type OperationResponse,
} from "@komyuter/shared/contracts";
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

describe("Wire contract (ADR-0037, ADR-0038)", () => {
  let app: FastifyInstance;
  let token = "";
  const seen = new Set<string>();

  beforeAll(async () => {
    app = buildTestApp();
    await app.ready();
    token = await signInAdmin();
  });

  afterAll(async () => {
    await app.close();
  });

  const auth = () => ({ authorization: `Bearer ${token}` });

  const call = async <T extends OperationContract>(
    operation: T,
    input: {
      params?: Record<string, unknown>;
      query?: Record<string, unknown>;
      body?: unknown;
    } = {},
  ): Promise<OperationResponse<T>> => {
    const params = operation.request.params
      ? (operation.request.params.parse(input.params ?? {}) as Record<
          string,
          unknown
        >)
      : {};
    let url = operation.path.replace(/:([A-Za-z0-9_]+)/g, (_, name: string) => {
      const value = params[name];
      if (value === undefined) {
        throw new Error(`Missing path param ${name} for ${operation.id}`);
      }
      return encodeURIComponent(String(value));
    });
    const query = operation.request.query
      ? (operation.request.query.parse(input.query ?? {}) as Record<
          string,
          unknown
        >)
      : undefined;
    if (query) {
      const search = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) search.set(key, String(value));
      }
      const qs = search.toString();
      if (qs) url += `?${qs}`;
    }
    const body = operation.request.body
      ? operation.request.body.parse(input.body)
      : undefined;

    const res = await app.inject({
      method: operation.method,
      url,
      headers: auth(),
      ...(body !== undefined
        ? { payload: body as Record<string, unknown> }
        : {}),
    });
    expect(res.statusCode, res.body).toBe(operation.successStatus);
    const envelope = res.json() as {
      success: boolean;
      data?: unknown;
      error?: unknown;
    };
    expect(envelope.success, res.body).toBe(true);
    seen.add(operation.id);
    return parseOperationResponse(operation, envelope.data);
  };

  it("strict-parses every in-scope admin operation through its shared operation contract", async () => {
    // --- Fare configurations ---
    const fare = await call(createFareConfigOperation, {
      body: {
        label: `Wire Fare ${Date.now()}`,
        base_fare: 13,
        base_distance_km: 4,
        rate_per_km: 1.8,
        student_discount_pct: 20,
        senior_discount_pct: 20,
      },
    });
    const fareId = fare.fare_config_id;

    const fareItems = await call(listFareConfigsOperation);
    expect(fareItems.some((item) => item.fare_config_id === fareId)).toBe(true);

    await call(getFareConfigOperation, { params: { fareConfigId: fareId } });
    await call(updateFareConfigOperation, {
      params: { fareConfigId: fareId },
      body: { label: "Wire Fare Updated" },
    });
    expect(
      await call(deactivateFareConfigOperation, {
        params: { fareConfigId: fareId },
      }),
    ).toMatchObject({ fare_config_id: fareId, is_active: false });

    // --- Routes ---
    const routeId = uniqueRouteId("wire-route");
    const createdRoute = await call(createRouteOperation, {
      body: { route_id: routeId, name: "Wire Route", short_name: "WR" },
    });
    expect(createdRoute.direction_count).toBe(0);

    const routeRows = await call(listRoutesOperation);
    expect(routeRows.some((row) => row.route_id === routeId)).toBe(true);

    const updatedRoute = await call(updateRouteOperation, {
      params: { routeId },
      body: { name: "Wire Route Updated", base_version: createdRoute.version },
    });
    expect("direction_count" in updatedRoute).toBe(false);

    // --- Non-plotted (legacy) direction create + list + delete ---
    const legacyRouteId = uniqueRouteId("wire-legacy");
    await call(createRouteOperation, {
      body: {
        route_id: legacyRouteId,
        name: "Wire Legacy Route",
        short_name: "WL",
      },
    });

    const legacyDirection = await call(createDirectionLegacyOperation, {
      params: { routeId: legacyRouteId },
      body: { label: "Legacy Outbound", base_polyline: LINE },
    });
    expect("version" in legacyDirection).toBe(false);

    const legacySummaries = await call(listDirectionsOperation, {
      params: { routeId: legacyRouteId },
    });
    const legacySummary = legacySummaries.find(
      (row) => row.direction_id === legacyDirection.direction_id,
    );
    expect(legacySummary).toBeTruthy();

    // --- Stops ---
    const createdStop = await call(createStopOperation, {
      params: { directionId: legacyDirection.direction_id },
      body: {
        name: "Legacy Stop",
        type: "waiting_area",
        location: point(A),
        stop_order: 1,
      },
    });

    const stops = await call(listDirectionStopsOperation, {
      params: { directionId: legacyDirection.direction_id },
    });
    expect(stops.some((row) => row.stop_id === createdStop.stop_id)).toBe(true);

    await call(updateStopOperation, {
      params: { stopId: createdStop.stop_id },
      body: { name: "Legacy Stop Edited" },
    });

    expect(
      await call(deleteStopOperation, {
        params: { stopId: createdStop.stop_id },
      }),
    ).toMatchObject({ stop_id: createdStop.stop_id, is_active: false });

    expect(
      await call(deleteDirectionOperation, {
        params: { directionId: legacyDirection.direction_id },
        query: { base_version: legacySummary!.version },
      }),
    ).toMatchObject({
      direction_id: legacyDirection.direction_id,
      is_active: false,
    });

    expect(
      await call(deleteRouteOperation, {
        params: { routeId: legacyRouteId },
        query: { base_version: 1 },
      }),
    ).toEqual({ route_id: legacyRouteId });

    // --- Plotted direction save (create + replace + metadata update) ---
    const saved = await call(createDirectionPlottedOperation, {
      params: { routeId },
      body: {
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
    });
    const baseDirectionId = saved.direction_id;

    const overviewRows = await call(getRouteOverviewOperation);
    const overviewRoute = overviewRows.find((row) => row.route_id === routeId);
    expect(overviewRoute).toBeTruthy();
    expect(overviewRoute!.stops).toHaveLength(2);

    const detail = await call(getRouteOperation, { params: { routeId } });
    expect(detail.directions).toHaveLength(2);
    expect(detail.directions[0].stops).toHaveLength(2);
    expect(detail.directions[0].detours).toEqual([]);
    expect(detail.directions[0].restrictions).toEqual([]);

    const summaries = await call(listDirectionsOperation, {
      params: { routeId },
    });
    expect(summaries).toHaveLength(2);

    const directionDetail = await call(getDirectionOperation, {
      params: { directionId: baseDirectionId },
    });
    expect(directionDetail.stops).toHaveLength(2);

    const metaUpdate = await call(updateDirectionMetadataOperation, {
      params: { directionId: baseDirectionId },
      body: { label: "Outbound Updated", base_version: saved.version },
    });
    expect(metaUpdate).not.toBeNull();

    const replace = await call(replaceDirectionPlottedOperation, {
      params: { directionId: baseDirectionId },
      body: {
        label: "Outbound Updated",
        base_polyline: LINE,
        base_version: metaUpdate!.version,
        stops: directionDetail.stops.map((stop) => ({
          stop_id: stop.stop_id,
          name: stop.name,
          type: stop.type,
          location: stop.location,
        })),
      },
    });

    // --- Detours ---
    const detourSaved = await call(createDetourOperation, {
      params: { directionId: baseDirectionId },
      body: {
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
    });

    const detours = await call(listDetoursOperation, {
      params: { directionId: baseDirectionId },
    });
    expect(
      detours.find((row) => row.detour_id === detourSaved.detour_id)
        ?.detour_stops,
    ).toHaveLength(1);

    const detourUpdate = await call(updateDetourOperation, {
      params: { detourId: detourSaved.detour_id },
      body: {
        label: "Bypass Updated",
        base_version: detourSaved.direction_version,
      },
    });

    const detourDelete = await call(deleteDetourOperation, {
      params: { detourId: detourSaved.detour_id },
      query: { base_version: detourUpdate.direction_version },
    });

    // --- Restrictions ---
    const restrictionSaved = await call(createRestrictionOperation, {
      params: { directionId: baseDirectionId },
      body: {
        from_coord_index: 0,
        to_coord_index: 1,
        kind: "no_loading",
        note: "No loading here",
        base_version: detourDelete.direction_version,
      },
    });

    const restrictions = await call(listRestrictionsOperation, {
      params: { directionId: baseDirectionId },
    });
    expect(
      restrictions.some(
        (row) => row.restriction_id === restrictionSaved.restriction_id,
      ),
    ).toBe(true);

    const restrictionUpdate = await call(updateRestrictionOperation, {
      params: { restrictionId: restrictionSaved.restriction_id },
      body: {
        note: "Updated note",
        base_version: restrictionSaved.direction_version,
      },
    });

    const restrictionDelete = await call(deactivateRestrictionOperation, {
      params: { restrictionId: restrictionSaved.restriction_id },
      query: { base_version: restrictionUpdate.direction_version },
    });

    // --- Direction + route delete ---
    expect(
      await call(deleteDirectionOperation, {
        params: { directionId: baseDirectionId },
        query: { base_version: restrictionDelete.direction_version },
      }),
    ).toMatchObject({ direction_id: baseDirectionId, is_active: false });

    expect(
      await call(deleteRouteOperation, {
        params: { routeId },
        query: { base_version: updatedRoute.version },
      }),
    ).toEqual({ route_id: routeId });

    expect([...seen].sort()).toEqual(
      ADMIN_OPERATIONS.map((operation) => operation.id).sort(),
    );
  });

  it("keeps the shared geometry rule behind a schema-valid plotted contract", async () => {
    const routeId = uniqueRouteId("wire-geometry");
    const created = await call(createRouteOperation, {
      body: {
        route_id: routeId,
        name: "Wire Geometry Route",
        short_name: "WG",
      },
    });
    const body = {
      label: "To End",
      base_polyline: LINE,
      stops: [
        {
          name: "Start",
          type: "terminal" as const,
          location: point(A),
          stop_order: 1,
        },
        {
          name: "Far",
          type: "major_stop" as const,
          location: point([122.7, 10.9]),
          stop_order: 2,
        },
        {
          name: "End",
          type: "major_stop" as const,
          location: point(B),
          stop_order: 3,
        },
      ],
    };
    expect(directionCreatePlottedRequestSchema.safeParse(body).success).toBe(
      true,
    );

    const res = await app.inject({
      method: "POST",
      url: `/api/admin/routes/${routeId}/directions`,
      headers: auth(),
      payload: body,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({
      success: false,
      error: { code: "VALIDATION_ERROR" },
    });

    expect(
      await call(listDirectionsOperation, { params: { routeId } }),
    ).toEqual([]);
    await call(deleteRouteOperation, {
      params: { routeId },
      query: { base_version: created.version },
    });
  });
});
