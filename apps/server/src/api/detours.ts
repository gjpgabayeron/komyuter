import { and, eq } from "drizzle-orm";
import { createDetourSchema, updateDetourSchema } from "@komyuter/shared";
import type {
  Detour,
  DetourDeleteResult,
  DetourSaveResult,
  DetourStopInput,
  DetourUpdateResult,
  GeoLineString,
} from "@komyuter/shared";
import {
  createDetourOperation,
  deleteDetourOperation,
  listDetoursOperation,
  parseOperationResponse,
  updateDetourOperation,
} from "@komyuter/shared/contracts";
import type { AppDeps, AppInstance } from "./app";
import {
  directions as directionsTable,
  detours as detoursTable,
  detourStops as detourStopsTable,
  restrictions as restrictionsTable,
} from "../db/schema";
import {
  asLineStringFromGeoJSON,
  asPointFromGeoJSON,
  asGeoJSON,
} from "../db/queries";
import { notFound, validationError } from "./errors";
import { uuidId } from "../domain/ids";
import {
  assertDetourGeometry,
  findStaleRestrictionWarnings,
  loadBasePolyline,
} from "../domain/validation";
import { loadDetours, loadDetourStopsByDetour } from "../domain/entities";
import { actorId } from "./auth";
import {
  createAttribution,
  loadAttributionResolver,
  updateAttribution,
} from "../domain/attribution";
import {
  bumpDirectionVersion,
  readDirectionVersion,
  requireBaseVersion,
  requireBodyBaseVersion,
  type DbTransaction,
} from "./version";

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** Inserts a detour's stop list (ordered by array position), stamped with the
 *  acting Account — a detour stop is created by the same write as its detour. */
async function insertDetourStops(
  tx: DbTransaction,
  detourId: string,
  actor: string,
  stops: DetourStopInput[],
): Promise<void> {
  if (stops.length === 0) return;
  await tx.insert(detourStopsTable).values(
    stops.map((stop, index) => ({
      detour_stop_id: uuidId("dstp"),
      detour_id: detourId,
      stop_order: index,
      name: stop.name,
      location: asPointFromGeoJSON(stop.location) as unknown as string,
      type: stop.type ?? "waiting_area",
      is_guaranteed_service: stop.is_guaranteed_service ?? false,
      landmark_hint: stop.landmark_hint ?? null,
      notes: stop.notes ?? null,
      // Every detour stop this write creates carries the same actor.
      ...createAttribution(actor),
    })),
  );
}

/**
 * Replaces a detour's stop list in one transaction. A stop that comes back with
 * its `detour_stop_id` keeps that row's creator and creation time — the replace
 * is a positional write, not a delete/recreate of the rider-facing stop (D1).
 * The rows are dropped and re-inserted rather than updated in place so the
 * `(detour_id, stop_order)` unique index cannot collide mid-reorder.
 */
async function replaceDetourStops(
  tx: DbTransaction,
  detourId: string,
  actor: string,
  stops: DetourStopInput[],
): Promise<void> {
  const existing = await tx
    .select({
      detour_stop_id: detourStopsTable.detour_stop_id,
      created_by: detourStopsTable.created_by,
      created_at: detourStopsTable.created_at,
    })
    .from(detourStopsTable)
    .where(eq(detourStopsTable.detour_id, detourId));
  const kept = new Map(existing.map((row) => [row.detour_stop_id, row]));

  await tx
    .delete(detourStopsTable)
    .where(eq(detourStopsTable.detour_id, detourId));

  if (stops.length === 0) return;
  await tx.insert(detourStopsTable).values(
    stops.map((stop, index) => {
      const previous = stop.detour_stop_id
        ? kept.get(stop.detour_stop_id)
        : undefined;
      return {
        detour_stop_id: previous?.detour_stop_id ?? uuidId("dstp"),
        detour_id: detourId,
        stop_order: index,
        name: stop.name,
        location: asPointFromGeoJSON(stop.location) as unknown as string,
        type: stop.type ?? "waiting_area",
        is_guaranteed_service: stop.is_guaranteed_service ?? false,
        landmark_hint: stop.landmark_hint ?? null,
        notes: stop.notes ?? null,
        ...(previous
          ? {
              created_by: previous.created_by,
              created_at: previous.created_at,
              updated_by: actor,
            }
          : createAttribution(actor)),
      };
    }),
  );
}

/** Detour labels are the rider-facing identity of an alternative route — they
 *  must be unique within the direction. The guard counts every REMAINING row;
 *  permanently deleting a detour frees its label for reuse. */
async function assertDetourLabelAvailable(
  db: AppDeps["db"],
  directionId: string,
  label: string,
  excludeDetourId?: string,
): Promise<void> {
  const rows = await db
    .select({ label: detoursTable.label, detour_id: detoursTable.detour_id })
    .from(detoursTable)
    .where(eq(detoursTable.direction_id, directionId));
  const clash = rows.find(
    (row) => row.detour_id !== excludeDetourId && row.label === label.trim(),
  );
  if (clash) {
    throw validationError(
      `A detour named "${label.trim()}" already exists for this direction`,
    );
  }
}

export async function registerDetours(
  app: AppInstance,
  deps: AppDeps,
): Promise<void> {
  const { db, auth } = deps;

  app.get("/directions/:directionId/detours", async (request) => {
    const { directionId } = request.params as { directionId: string };
    const [direction] = await db
      .select({ direction_id: directionsTable.direction_id })
      .from(directionsTable)
      .where(eq(directionsTable.direction_id, directionId))
      .limit(1);
    if (!direction) {
      throw notFound(`Direction ${directionId} not found`);
    }
    const data: Detour[] = await loadDetours(
      db,
      directionId,
      await loadAttributionResolver(auth),
    );
    return {
      success: true,
      data: parseOperationResponse(listDetoursOperation, data),
    };
  });

  app.post(
    "/directions/:directionId/detours",
    {
      schema: { body: createDetourSchema },
      config: { permission: "ROUTES_EDIT" },
    },
    async (request, reply) => {
      const { directionId } = request.params as { directionId: string };
      const body = request.body;
      // The actor is the guard's Account — a client-supplied actor is not read.
      const actor = actorId(request);
      // Every positional write is based on the aggregate Direction Version.
      const baseVersion = requireBodyBaseVersion(body);

      const [direction] = await db
        .select({ direction_id: directionsTable.direction_id })
        .from(directionsTable)
        .where(eq(directionsTable.direction_id, directionId))
        .limit(1);
      if (!direction) {
        throw notFound(`Direction ${directionId} not found`);
      }

      const basePolyline = await loadBasePolyline(db, directionId);
      assertDetourGeometry(
        basePolyline,
        body.detour_polyline,
        body.entry,
        body.exit,
      );
      await assertDetourLabelAvailable(db, directionId, body.label);

      const detourId = uuidId("detour");
      const { inserted, directionVersion } = await db.transaction(
        async (tx) => {
          const nextVersion = await bumpDirectionVersion(
            tx,
            directionId,
            baseVersion,
          );
          const [row] = await tx
            .insert(detoursTable)
            .values({
              detour_id: detourId,
              direction_id: directionId,
              label: body.label.trim(),
              entry: asPointFromGeoJSON(body.entry) as unknown as string,
              exit: asPointFromGeoJSON(body.exit) as unknown as string,
              detour_polyline: asLineStringFromGeoJSON(
                body.detour_polyline,
              ) as unknown as string,
              additional_distance_meters:
                body.additional_distance_meters ?? null,
              commuter_instruction: body.commuter_instruction,
              driver_instruction: body.driver_instruction ?? null,
              // A create is both the first and the last write (ADR-0025 §3).
              ...createAttribution(actor),
            })
            .returning();

          // Detour stops (ordered): created atomically with the detour,
          // stamped with the same actor as the detour itself.
          if (body.detour_stops && body.detour_stops.length > 0) {
            await insertDetourStops(tx, detourId, actor, body.detour_stops);
          }
          return { inserted: row, directionVersion: nextVersion };
        },
      );

      const attribution = await loadAttributionResolver(auth);
      // Re-read the stops so the response carries their Attribution, resolved
      // through the same per-request resolver as every other read.
      const stopsByDetour = await loadDetourStopsByDetour(
        db,
        [detourId],
        attribution,
      );

      const data: DetourSaveResult = {
        detour_id: inserted.detour_id,
        direction_id: inserted.direction_id,
        label: inserted.label,
        entry: body.entry,
        exit: body.exit,
        detour_polyline: body.detour_polyline,
        additional_distance_meters: inserted.additional_distance_meters,
        commuter_instruction: inserted.commuter_instruction,
        driver_instruction: inserted.driver_instruction,
        is_active: inserted.is_active,
        created_at: iso(inserted.created_at),
        updated_at: iso(inserted.updated_at),
        created_by: attribution(inserted.created_by),
        updated_by: attribution(inserted.updated_by),
        detour_stops: stopsByDetour.get(detourId) ?? [],
        direction_version: directionVersion,
      };
      return reply.code(201).send({
        success: true,
        data: parseOperationResponse(createDetourOperation, data),
      });
    },
  );

  app.put(
    "/detours/:detourId",
    {
      schema: { body: updateDetourSchema },
      config: { permission: "ROUTES_EDIT" },
    },
    async (request) => {
      const { detourId } = request.params as { detourId: string };
      const body = request.body;
      // The actor is the guard's Account — a client-supplied actor is not read.
      const actor = actorId(request);
      const attribution = await loadAttributionResolver(auth);
      const baseVersion = requireBodyBaseVersion(body);

      const [existing] = await db
        .select()
        .from(detoursTable)
        .where(eq(detoursTable.detour_id, detourId))
        .limit(1);
      if (!existing) {
        throw notFound(`Detour ${detourId} not found`);
      }

      if (
        body.detour_polyline !== undefined ||
        body.entry !== undefined ||
        body.exit !== undefined
      ) {
        const basePolyline = await loadBasePolyline(db, existing.direction_id);

        // FR-023: revalidate the loop against the CURRENT entry/exit even when
        // only one of the three geometry fields is being replaced, so a partial
        // edit can never drift the loop's endpoints off its detour (SC-014).
        const current = (
          await loadDetours(db, existing.direction_id, attribution)
        ).find((detour) => detour.detour_id === detourId);
        if (!current) {
          throw validationError(`Detour ${detourId} not found`);
        }
        assertDetourGeometry(
          basePolyline,
          body.detour_polyline ?? current.detour_polyline,
          body.entry ?? current.entry,
          body.exit ?? current.exit,
        );
      }

      if (body.label !== undefined)
        await assertDetourLabelAvailable(
          db,
          existing.direction_id,
          body.label,
          detourId,
        );

      // RA-10: a restriction scoped to this detour indexes into the detour
      // loop, not the base polyline. Replacing the loop can move the stretch a
      // range covers, so the same stale-range check the base save performs is
      // applied here and returned to the editor (W12's plate then shows it).
      let restrictionWarnings: string[] = [];
      if (body.detour_polyline !== undefined) {
        const detourRestrictions = await db
          .select({
            restriction_id: restrictionsTable.restriction_id,
            from_coord_index: restrictionsTable.from_coord_index,
            to_coord_index: restrictionsTable.to_coord_index,
          })
          .from(restrictionsTable)
          .where(
            and(
              eq(restrictionsTable.detour_id, detourId),
              eq(restrictionsTable.is_active, true),
            ),
          );
        // The row's geometry is stored as geometry, not JSON; ask PostGIS for
        // the GeoJSON the comparison needs.
        const [loopRow] = await db
          .select({ polyline: asGeoJSON(detoursTable.detour_polyline) })
          .from(detoursTable)
          .where(eq(detoursTable.detour_id, detourId))
          .limit(1);
        restrictionWarnings = findStaleRestrictionWarnings(
          existing.direction_id,
          (loopRow?.polyline as GeoLineString | undefined) ?? null,
          body.detour_polyline,
          detourRestrictions,
        );
      }

      const patch: Record<string, unknown> = {};
      if (body.label !== undefined) patch.label = body.label.trim();
      if (body.entry !== undefined)
        patch.entry = asPointFromGeoJSON(body.entry) as unknown as string;
      if (body.exit !== undefined)
        patch.exit = asPointFromGeoJSON(body.exit) as unknown as string;
      if (body.detour_polyline !== undefined)
        patch.detour_polyline = asLineStringFromGeoJSON(
          body.detour_polyline,
        ) as unknown as string;
      if (body.additional_distance_meters !== undefined)
        patch.additional_distance_meters = body.additional_distance_meters;
      if (body.commuter_instruction !== undefined)
        patch.commuter_instruction = body.commuter_instruction;
      if (body.driver_instruction !== undefined)
        patch.driver_instruction = body.driver_instruction;
      if (body.is_active !== undefined) patch.is_active = body.is_active;

      // Only the last writer moves: the creator is written once (ADR-0025).
      // The stamp travels with a write, never with a request: an empty body —
      // no detour field and no detour_stops — changes nothing, so it must not
      // reattribute the row, bump `updated_at` or bump the Direction Version.
      // A detour_stops-only replace IS a write, so it still moves both stamps.
      const writesDetourFields = Object.keys(patch).length > 0;
      const writesStops = body.detour_stops !== undefined;

      const directionVersion =
        writesDetourFields || writesStops
          ? await db.transaction(async (tx) => {
              const nextVersion = await bumpDirectionVersion(
                tx,
                existing.direction_id,
                baseVersion,
              );
              await tx
                .update(detoursTable)
                .set({ ...patch, ...updateAttribution(actor) })
                .where(eq(detoursTable.detour_id, detourId));
              if (writesStops) {
                await replaceDetourStops(
                  tx,
                  detourId,
                  actor,
                  body.detour_stops ?? [],
                );
              }
              return nextVersion;
            })
          : await readDirectionVersion(db, existing.direction_id);

      const detours = await loadDetours(db, existing.direction_id, attribution);
      const updated = detours.find((d) => d.detour_id === detourId);
      const data: DetourUpdateResult = {
        ...updated!,
        direction_version: directionVersion,
        restriction_warnings: restrictionWarnings,
      };
      return {
        success: true,
        data: parseOperationResponse(updateDetourOperation, data),
      };
    },
  );

  app.delete(
    "/detours/:detourId",
    { config: { permission: "ROUTES_EDIT" } },
    async (request) => {
      const { detourId } = request.params as { detourId: string };
      const baseVersion = requireBaseVersion(request.query);

      const [existing] = await db
        .select()
        .from(detoursTable)
        .where(eq(detoursTable.detour_id, detourId))
        .limit(1);
      if (!existing) {
        throw notFound(`Detour ${detourId} not found`);
      }

      const directionVersion = await db.transaction(async (tx) => {
        const nextVersion = await bumpDirectionVersion(
          tx,
          existing.direction_id,
          baseVersion,
        );
        // DESTRUCTIVE delete (product decision: no soft-remove tier for
        // detours). The row is removed permanently; its label becomes free for
        // reuse and the direction's detour list contracts (no archived rows).
        await tx
          .delete(detoursTable)
          .where(eq(detoursTable.detour_id, detourId));
        return nextVersion;
      });

      const data: DetourDeleteResult = {
        detour_id: detourId,
        direction_version: directionVersion,
      };
      return {
        success: true,
        data: parseOperationResponse(deleteDetourOperation, data),
      };
    },
  );
}
