import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import { createRouteSchema, updateRouteSchema } from "@komyuter/shared";
import type {
  OverviewRouteEntity,
  Route,
  RouteDeleteResult,
  RouteDetail,
  RouteSummary,
} from "@komyuter/shared";
import {
  createRouteOperation,
  deleteRouteOperation,
  getRouteOperation,
  getRouteOverviewOperation,
  listRoutesOperation,
  parseOperationResponse,
  updateRouteOperation,
} from "@komyuter/shared/contracts";
import type { AppDeps, AppInstance } from "./app";
import {
  routes as routesTable,
  directions as directionsTable,
  fareConfigs as fareConfigsTable,
} from "../db/schema";
import { conflict, notFound, validationError } from "./errors";
import { requireBaseVersion, versionedWrite } from "./version";
import { uniqueSlug } from "../domain/ids";
import { loadDirectionFull } from "../domain/entities";
import { actorId } from "./auth";
import {
  createAttribution,
  loadAttributionResolver,
  updateAttribution,
} from "../domain/attribution";

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/**
 * A Route may only point at an existing, active Fare Config (RA-15), and an
 * unknown id is a validation error rather than a foreign-key 500 (RA-28).
 * Clearing the reference (`null`) stays legal, and an existing reference to a
 * since-deactivated config stays readable — it just cannot be re-assigned or
 * taken live.
 */
async function assertFareConfigAssignable(
  db: AppDeps["db"],
  fareConfigId: string | null | undefined,
): Promise<void> {
  if (fareConfigId == null) return;
  const [config] = await db
    .select({ is_active: fareConfigsTable.is_active })
    .from(fareConfigsTable)
    .where(eq(fareConfigsTable.fare_config_id, fareConfigId))
    .limit(1);
  if (!config) {
    throw validationError(`Fare config ${fareConfigId} does not exist`);
  }
  if (!config.is_active) {
    throw validationError(
      "That fare config is deactivated. Choose an active one.",
    );
  }
}

export async function registerRoutes(
  app: AppInstance,
  deps: AppDeps,
): Promise<void> {
  const { db, auth } = deps;

  app.get("/routes", async () => {
    const rows = await db
      .select({
        route_id: routesTable.route_id,
        name: routesTable.name,
        short_name: routesTable.short_name,
        color: routesTable.color,
        is_active: routesTable.is_active,
        fare_config_id: routesTable.fare_config_id,
        version: routesTable.version,
        created_at: routesTable.created_at,
        updated_at: routesTable.updated_at,
        created_by: routesTable.created_by,
        updated_by: routesTable.updated_by,
      })
      .from(routesTable)
      .orderBy(desc(routesTable.updated_at));

    const counts = await db
      .select({
        route_id: directionsTable.route_id,
        direction_count: count(directionsTable.direction_id),
      })
      .from(directionsTable)
      .groupBy(directionsTable.route_id);

    const countByRoute = new Map(
      counts.map((c) => [c.route_id, Number(c.direction_count)]),
    );

    // One identity listing per request, mapped over the rows (ADR-0025 §5).
    const attribution = await loadAttributionResolver(auth);

    const data: RouteSummary[] = rows.map((row) => ({
      ...row,
      created_by: attribution(row.created_by),
      updated_by: attribution(row.updated_by),
      direction_count: countByRoute.get(row.route_id) ?? 0,
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
    }));
    return {
      success: true,
      data: parseOperationResponse(listRoutesOperation, data),
    };
  });

  app.post(
    "/routes",
    {
      schema: { body: createRouteSchema },
      config: { permission: "ROUTES_EDIT" },
    },
    async (request, reply) => {
      const body = request.body;
      // The actor is the guard's Account — a client-supplied actor is not read.
      const actor = actorId(request);

      const existingIds = await db
        .select({ route_id: routesTable.route_id })
        .from(routesTable);
      // "overview" is a reserved static route segment (GET /routes/overview) —
      // an explicit route_id must not shadow it either (perf audit endpoint).
      const taken = new Set([
        ...existingIds.map((r) => r.route_id),
        "overview",
      ]);

      const routeId = body.route_id ?? uniqueSlug(body.name, taken);
      if (taken.has(routeId)) {
        throw conflict(`Route ${routeId} already exists`);
      }

      // A Route may only be created against a real, active Fare Config
      // (RA-15); an unknown id is a validation error, not a FK 500 (RA-28).
      await assertFareConfigAssignable(db, body.fare_config_id ?? null);

      const [inserted] = await db
        .insert(routesTable)
        .values({
          route_id: routeId,
          name: body.name,
          short_name: body.short_name,
          color: body.color ?? null,
          fare_config_id: body.fare_config_id ?? null,
          // Draft-first workflow: new routes start INACTIVE so they can be
          // reviewed before going live (Pasted #42).
          is_active: body.is_active ?? false,
          // A create is both the first and the last write (ADR-0025 §3).
          ...createAttribution(actor),
        })
        .returning();

      const attribution = await loadAttributionResolver(auth);

      const data: RouteSummary = {
        route_id: inserted.route_id,
        name: inserted.name,
        short_name: inserted.short_name,
        color: inserted.color,
        is_active: inserted.is_active,
        fare_config_id: inserted.fare_config_id,
        version: inserted.version,
        created_at: iso(inserted.created_at),
        updated_at: iso(inserted.updated_at),
        created_by: attribution(inserted.created_by),
        updated_by: attribution(inserted.updated_by),
        direction_count: 0,
      };
      return reply.code(201).send({
        success: true,
        data: parseOperationResponse(createRouteOperation, data),
      });
    },
  );

  // Overview payload: ALL routes' base/return polylines + stops in ONE request
  // (perf audit — replaces the N+1 detail fetches the overview used to make).
  // Registered before /routes/:routeId; Fastify gives the static segment
  // precedence, so "overview" is never treated as a route id.
  app.get("/routes/overview", async () => {
    const rows = await db
      .select({
        route_id: routesTable.route_id,
        name: routesTable.name,
        color: routesTable.color,
        is_active: routesTable.is_active,
      })
      .from(routesTable)
      // Keep the previous overview z-order (most recently updated first).
      .orderBy(desc(routesTable.updated_at));

    const attribution = await loadAttributionResolver(auth);

    const data: OverviewRouteEntity[] = await Promise.all(
      rows.map(async (route) => {
        const directionIds = await db
          .select({ direction_id: directionsTable.direction_id })
          .from(directionsTable)
          .where(eq(directionsTable.route_id, route.route_id))
          .orderBy(
            asc(directionsTable.direction_kind),
            asc(directionsTable.created_at),
            asc(directionsTable.direction_id),
          );
        const [base, ret] = await Promise.all(
          directionIds
            .slice(0, 2)
            .map((d) => loadDirectionFull(db, d.direction_id, attribution)),
        );
        return {
          route_id: route.route_id,
          name: route.name,
          color: route.color,
          is_active: route.is_active,
          base_polyline: base?.base_polyline ?? null,
          return_polyline: ret?.base_polyline ?? null,
          stops: base?.stops ?? [],
        };
      }),
    );

    return {
      success: true,
      data: parseOperationResponse(getRouteOverviewOperation, data),
    };
  });

  app.get("/routes/:routeId", async (request) => {
    const { routeId } = request.params as { routeId: string };

    const [row] = await db
      .select({
        route_id: routesTable.route_id,
        name: routesTable.name,
        short_name: routesTable.short_name,
        color: routesTable.color,
        is_active: routesTable.is_active,
        fare_config_id: routesTable.fare_config_id,
        version: routesTable.version,
        created_at: routesTable.created_at,
        updated_at: routesTable.updated_at,
        created_by: routesTable.created_by,
        updated_by: routesTable.updated_by,
      })
      .from(routesTable)
      .where(eq(routesTable.route_id, routeId))
      .limit(1);

    if (!row) {
      throw notFound(`Route ${routeId} not found`);
    }

    const directionRows = await db
      .select({ direction_id: directionsTable.direction_id })
      .from(directionsTable)
      .where(eq(directionsTable.route_id, routeId))
      // The admin-plotted BASE direction always comes first: the derived
      // return shares the pair's created_at (same atomic transaction), so the
      // kind marker — not row order — decides. Legacy rows default to 'base'.
      .orderBy(
        asc(directionsTable.direction_kind),
        asc(directionsTable.created_at),
        asc(directionsTable.direction_id),
      );

    const attribution = await loadAttributionResolver(auth);
    const directions = await Promise.all(
      directionRows.map((d) =>
        loadDirectionFull(db, d.direction_id, attribution),
      ),
    );

    const data: RouteDetail = {
      route_id: row.route_id,
      name: row.name,
      short_name: row.short_name,
      color: row.color,
      is_active: row.is_active,
      fare_config_id: row.fare_config_id,
      version: row.version,
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
      created_by: attribution(row.created_by),
      updated_by: attribution(row.updated_by),
      directions: directions.filter((d) => d !== null),
    };
    return {
      success: true,
      data: parseOperationResponse(getRouteOperation, data),
    };
  });

  app.put(
    "/routes/:routeId",
    {
      schema: { body: updateRouteSchema },
      config: { permission: "ROUTES_EDIT" },
    },
    async (request) => {
      const { routeId } = request.params as { routeId: string };
      const body = request.body;
      const actor = actorId(request);

      if (body.base_version === undefined) {
        throw validationError("base_version is required");
      }

      const [existing] = await db
        .select({
          route_id: routesTable.route_id,
          version: routesTable.version,
          is_active: routesTable.is_active,
          fare_config_id: routesTable.fare_config_id,
        })
        .from(routesTable)
        .where(eq(routesTable.route_id, routeId))
        .limit(1);
      if (!existing) {
        throw notFound(`Route ${routeId} not found`);
      }

      const patch: Record<string, unknown> = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.short_name !== undefined) patch.short_name = body.short_name;
      if (body.color !== undefined) patch.color = body.color;
      if (body.fare_config_id !== undefined)
        patch.fare_config_id = body.fare_config_id;
      if (body.is_active !== undefined) patch.is_active = body.is_active;

      // RA-15: validate an assignment, and validate the reference again when
      // the Route is being taken live — a draft may have been started against
      // a config that has since been deactivated.
      const nextFareConfigId =
        patch.fare_config_id !== undefined
          ? (patch.fare_config_id as string | null)
          : existing.fare_config_id;
      if (patch.fare_config_id !== undefined) {
        await assertFareConfigAssignable(db, nextFareConfigId);
      }
      const nextIsActive =
        patch.is_active !== undefined
          ? (patch.is_active as boolean)
          : existing.is_active;
      // M10: only taking a draft Route live re-validates its existing config.
      // Re-running the check on every save of an already-active Route turns an
      // unchanged (now inactive) reference into a false 422 on a rename.
      if (
        patch.fare_config_id === undefined &&
        !existing.is_active &&
        nextIsActive
      ) {
        await assertFareConfigAssignable(db, nextFareConfigId);
      }

      const updated = await versionedWrite(
        await db
          .update(routesTable)
          .set({
            ...patch,
            // The stamp moves with the write, in the same statement as the
            // precondition (ADR-0020): "this exact predecessor, or nothing".
            version: sql`${routesTable.version} + 1`,
            // Only the last writer moves: the creator is written once (ADR-0025).
            ...updateAttribution(actor),
          })
          .where(
            and(
              eq(routesTable.route_id, routeId),
              eq(routesTable.version, body.base_version),
            ),
          )
          .returning(),
        async () => {
          const [current] = await db
            .select({ version: routesTable.version })
            .from(routesTable)
            .where(eq(routesTable.route_id, routeId))
            .limit(1);
          return current?.version ?? null;
        },
        `Route ${routeId} not found`,
      );

      const attribution = await loadAttributionResolver(auth);

      const data: Route = {
        route_id: updated.route_id,
        name: updated.name,
        short_name: updated.short_name,
        color: updated.color,
        is_active: updated.is_active,
        fare_config_id: updated.fare_config_id,
        version: updated.version,
        created_at: iso(updated.created_at),
        updated_at: iso(updated.updated_at),
        created_by: attribution(updated.created_by),
        updated_by: attribution(updated.updated_by),
      };
      return {
        success: true,
        data: parseOperationResponse(updateRouteOperation, data),
      };
    },
  );

  app.delete(
    "/routes/:routeId",
    { config: { permission: "ROUTES_EDIT" } },
    async (request) => {
      const { routeId } = request.params as { routeId: string };
      const baseVersion = requireBaseVersion(request.query);

      // Hard delete: the directions → routes and stops → directions foreign keys
      // cascade (schema.ts), so one row removal clears the route's plotted
      // directions and stops from the database. The version predicate makes
      // the delete a claim about the state the caller read (ADR-0020).
      const deleted = await versionedWrite(
        await db
          .delete(routesTable)
          .where(
            and(
              eq(routesTable.route_id, routeId),
              eq(routesTable.version, baseVersion),
            ),
          )
          .returning({ route_id: routesTable.route_id }),
        async () => {
          const [current] = await db
            .select({ version: routesTable.version })
            .from(routesTable)
            .where(eq(routesTable.route_id, routeId))
            .limit(1);
          return current?.version ?? null;
        },
        `Route ${routeId} not found`,
      );

      const data: RouteDeleteResult = { route_id: deleted.route_id };
      return {
        success: true,
        data: parseOperationResponse(deleteRouteOperation, data),
      };
    },
  );
}
