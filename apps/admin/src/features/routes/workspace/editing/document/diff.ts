import {
  connectionsContentKey,
  detourContentKey,
  metaContentKey,
  polylineContentKey,
  restrictionContentKey,
  stopContentKey,
} from "./fingerprint";
import { chainStopIds } from "./chain";
import {
  emptyEntityChanges,
  entityIdKey,
  type DirectionDocument,
  type DirectionFields,
  type DocumentPatch,
  type EntityChanges,
  type EntityId,
  type OrderedChanges,
} from "./types";

/**
 * The difference between the base document and the working document — the
 * unit the save plan executes (ADR-0039 §6).
 *
 * Entities are matched by `EntityId` (`kind` + `value`): a `local` id is a
 * create, a `server` id missing from the working copy is a delete, and a
 * server id present in both with different content is an update. Stops are
 * ordered, so a change in the relative order of the common ids is reported as
 * `stops.reordered`; the save plan decides whether that means rewriting the
 * direction (the wire carries stops inside the direction payload).
 */
function diffEntities<T>(
  baseItems: readonly T[],
  workingItems: readonly T[],
  idOf: (item: T) => EntityId,
  contentKey: (item: T) => string,
): EntityChanges<T> {
  const baseById = new Map(
    baseItems.map((item) => [entityIdKey(idOf(item)), item]),
  );
  const workingKeys = new Set<string>();
  const creates: T[] = [];
  const updates: T[] = [];
  for (const item of workingItems) {
    const key = entityIdKey(idOf(item));
    workingKeys.add(key);
    const before = baseById.get(key);
    if (!before) {
      creates.push(item);
    } else if (contentKey(before) !== contentKey(item)) {
      updates.push(item);
    }
  }
  const deletes: EntityId[] = [];
  for (const item of baseItems) {
    const id = idOf(item);
    if (!workingKeys.has(entityIdKey(id))) deletes.push(id);
  }
  return { creates, updates, deletes };
}

function diffOrderedEntities<T>(
  baseItems: readonly T[],
  workingItems: readonly T[],
  idOf: (item: T) => EntityId,
  contentKey: (item: T) => string,
): OrderedChanges<T> {
  const changes = diffEntities(baseItems, workingItems, idOf, contentKey);
  const baseKeys = new Set(baseItems.map((item) => entityIdKey(idOf(item))));
  const workingKeys = new Set(
    workingItems.map((item) => entityIdKey(idOf(item))),
  );
  const commonBase = baseItems
    .map((item) => entityIdKey(idOf(item)))
    .filter((key) => workingKeys.has(key));
  const commonWorking = workingItems
    .map((item) => entityIdKey(idOf(item)))
    .filter((key) => baseKeys.has(key));
  const reordered = commonBase.some(
    (key, index) => key !== commonWorking[index],
  );
  return { ...changes, reordered };
}

function directionFields(document: DirectionDocument): DirectionFields {
  return {
    label: document.label,
    polyline: document.polyline,
    stopOrder: chainStopIds(document.connections, document.stops).map(
      (id) => `${id.kind}:${id.value}`,
    ),
  };
}

function samePolyline(
  a: DirectionFields["polyline"],
  b: DirectionFields["polyline"],
): boolean {
  if (a === b) return true;
  return polylineContentKey(a) === polylineContentKey(b);
}

export function diffDocuments(
  base: DirectionDocument,
  working: DirectionDocument,
): DocumentPatch {
  const metaChanged =
    metaContentKey(base.meta) !== metaContentKey(working.meta);
  const baseDirection = directionFields(base);
  const workingDirection = directionFields(working);
  const directionChanged =
    base.label !== working.label ||
    !samePolyline(base.polyline, working.polyline) ||
    baseDirection.stopOrder.join("|") !==
      workingDirection.stopOrder.join("|") ||
    connectionsContentKey(base.connections) !==
      connectionsContentKey(working.connections);
  const stops = diffOrderedEntities(
    base.stops,
    working.stops,
    (stop) => stop.id,
    stopContentKey,
  );
  const detours = diffEntities(
    base.detours,
    working.detours,
    (detour) => detour.id,
    detourContentKey,
  );
  const restrictions = diffEntities(
    base.restrictions,
    working.restrictions,
    (restriction) => restriction.id,
    restrictionContentKey,
  );
  const empty = <T>(changes: EntityChanges<T>) =>
    changes.creates.length === 0 &&
    changes.updates.length === 0 &&
    changes.deletes.length === 0;
  const isEmpty =
    !metaChanged &&
    !directionChanged &&
    empty(stops) &&
    !stops.reordered &&
    empty(detours) &&
    empty(restrictions);
  const patch: DocumentPatch = {
    meta: metaChanged ? { from: base.meta, to: working.meta } : null,
    direction: directionChanged
      ? { from: baseDirection, to: workingDirection }
      : null,
    stops,
    detours,
    restrictions,
    isEmpty,
  };
  return patch;
}

/** Exposed for tests and for the save-plan adapter's "nothing to do" checks. */
export function emptyChanges<T>(): EntityChanges<T> {
  return emptyEntityChanges<T>();
}
