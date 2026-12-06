import { and, eq, sql } from "drizzle-orm";
import { notFound, validationError, versionConflict } from "./errors";
import type { AppDeps } from "./app";
import { directions as directionsTable } from "../db/schema";

type Db = AppDeps["db"];
/** A Drizzle transaction — the same query surface as `db`, scoped to the tx. */
export type DbTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * The version a delete is based on (ADR-0020). Deletes carry it in the query
 * string; a missing or malformed value is a validation refusal rather than an
 * implied fresh base, because a delete with no base is last-write-wins.
 */
export function requireBaseVersion(query: unknown): number {
  const raw = (query as { base_version?: unknown } | undefined)?.base_version;
  const parsed = typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw validationError("base_version is required");
  }
  return parsed;
}

/**
 * The same requirement for a body-carried write (detour/restriction saves).
 * Optional in the schema so body validation cannot outrank the Permission
 * check (the handler runs after the guard has answered); required here.
 */
export function requireBodyBaseVersion(body: {
  base_version?: number;
}): number {
  if (body.base_version === undefined) {
    throw validationError("base_version is required");
  }
  return body.base_version;
}

/**
 * The refusal every versioned write shares (ADR-0020: "the check belongs in the
 * shared save helper rather than being repeated per route").
 *
 * The caller runs one compare-and-swap and hands over the rows it returned:
 * exactly one means the base matched. Zero means the row is gone or the base is
 * stale, and the current version decides which — a read is only paid on the
 * failure path.
 */
export async function versionedWrite<T>(
  rows: readonly T[],
  readCurrent: () => Promise<number | null>,
  missingMessage?: string,
): Promise<T> {
  if (rows.length > 0) return rows[0];

  const current = await readCurrent();
  if (current === null) {
    throw notFound(missingMessage ?? "Not found");
  }
  throw versionConflict(current);
}

/**
 * The aggregate Direction Version (ADR-0020 §M2d amendment): the base polyline
 * and stops, its detours and its restrictions are one editable surface. Every
 * positional write — including a detour or restriction write — compare-and-swaps
 * this column and bumps it, so a save based on any older read is refused.
 *
 * The bump deliberately does not move the Direction's `updated_by`: the person
 * edited a child, not the Direction's own geometry. Returns the new version.
 */
export async function bumpDirectionVersion(
  tx: DbTransaction,
  directionId: string,
  baseVersion: number,
): Promise<number> {
  const bumped = await versionedWrite(
    await tx
      .update(directionsTable)
      .set({ version: sql`${directionsTable.version} + 1` })
      .where(
        and(
          eq(directionsTable.direction_id, directionId),
          eq(directionsTable.version, baseVersion),
        ),
      )
      .returning({ version: directionsTable.version }),
    async () => {
      const [current] = await tx
        .select({ version: directionsTable.version })
        .from(directionsTable)
        .where(eq(directionsTable.direction_id, directionId))
        .limit(1);
      return current?.version ?? null;
    },
    `Direction ${directionId} not found`,
  );
  return bumped.version;
}

/** Read a Direction's current version, for a genuinely empty write. */
export async function readDirectionVersion(
  db: Db | DbTransaction,
  directionId: string,
): Promise<number> {
  const [current] = await db
    .select({ version: directionsTable.version })
    .from(directionsTable)
    .where(eq(directionsTable.direction_id, directionId))
    .limit(1);
  if (!current) throw notFound(`Direction ${directionId} not found`);
  return current.version;
}
