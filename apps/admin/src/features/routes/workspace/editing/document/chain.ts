import {
  connectionsFromStops,
  edgeId,
  pathFromConnections,
  setStopLink,
  type ChainPath,
} from "@/lib/connections";
import {
  entityIdKey,
  type EntityId,
  type Polyline,
  type StopConnection,
  type StopLink,
} from "./types";

/**
 * Stop-chain helpers over the document model (ADR-0039, Phase 4).
 *
 * The document's `connections` are `StopConnection`s with `EntityId`
 * endpoints; the graph algorithms live in `@/lib/connections` keyed by
 * `entityIdKey` so they stay string-based and unchanged. These wrappers are
 * the only place that converts between the two.
 */

function keyOf(id: EntityId): string {
  return entityIdKey(id);
}

function keyedStops(stops: readonly StopLink[]) {
  return stops.map((stop) => ({
    id: keyOf(stop.id),
    location: stop.location,
  }));
}

function keyedConnections(
  connections: readonly StopConnection[],
  stops: readonly StopLink[],
) {
  const keys = new Set(stops.map((stop) => keyOf(stop.id)));
  return connections
    .filter((edge) => keys.has(keyOf(edge.from)) && keys.has(keyOf(edge.to)))
    .map((edge) => ({
      id: edge.id,
      from: keyOf(edge.from),
      to: keyOf(edge.to),
    }));
}

function unkeyConnections(
  connections: readonly { id: string; from: string; to: string }[],
  stops: readonly StopLink[],
): StopConnection[] {
  const byKey = new Map(stops.map((stop) => [keyOf(stop.id), stop.id]));
  const result: StopConnection[] = [];
  for (const edge of connections) {
    const from = byKey.get(edge.from);
    const to = byKey.get(edge.to);
    // An edge naming a stop that is not in the draft is dropped, never kept
    // dangling (a corrupt or stale draft must not crash the chain walk).
    if (from && to) result.push({ id: edge.id, from, to });
  }
  return result;
}

function unkeyIds(
  ids: readonly string[],
  stops: readonly StopLink[],
): EntityId[] {
  const byKey = new Map(stops.map((stop) => [keyOf(stop.id), stop.id]));
  const result: EntityId[] = [];
  for (const id of ids) {
    const resolved = byKey.get(id);
    if (resolved) result.push(resolved);
  }
  return result;
}

/** The consecutive chain for a stop list (loop closure included when the
 *  polyline ends on the first stop). */
export function chainConnections(
  stops: readonly StopLink[],
  polyline: Polyline | null,
): StopConnection[] {
  const polylineGeo = polyline
    ? { type: "LineString" as const, coordinates: [...polyline.coordinates] }
    : null;
  return unkeyConnections(
    connectionsFromStops(keyedStops(stops), polylineGeo),
    stops,
  );
}

/** The chain's main path (longest component), stop ids in route order. */
export function chainPath(
  connections: readonly StopConnection[],
  stops: readonly StopLink[],
): { stopIds: EntityId[]; closed: boolean; polyline: Polyline | null } {
  const path: ChainPath = pathFromConnections(
    keyedConnections(connections, stops),
    keyedStops(stops),
  );
  return {
    stopIds: unkeyIds(path.stopIds, stops),
    closed: path.closed,
    polyline: path.polyline ? { coordinates: path.polyline.coordinates } : null,
  };
}

/**
 * The stop ids a save writes and a snap snaps for: the chain's main path when
 * it has at least two stops, otherwise every stop in placement order (a draft
 * whose chain is too short is still saveable when its stops and path agree).
 */
export function chainStopIds(
  connections: readonly StopConnection[],
  stops: readonly StopLink[],
): EntityId[] {
  const path = chainPath(connections, stops);
  if (path.stopIds.length >= 2) return path.stopIds;
  return stops.map((stop) => stop.id);
}

/** The stops in saved order (see `chainStopIds`). */
export function chainStops(
  connections: readonly StopConnection[],
  stops: readonly StopLink[],
): StopLink[] {
  const ids = chainStopIds(connections, stops);
  const byKey = new Map(stops.map((stop) => [keyOf(stop.id), stop]));
  return ids
    .map((id) => byKey.get(keyOf(id)))
    .filter((stop): stop is StopLink => stop !== undefined);
}

export function sameConnections(
  a: readonly StopConnection[],
  b: readonly StopConnection[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  const key = (edge: StopConnection) =>
    `${keyOf(edge.from)}->${keyOf(edge.to)}`;
  const left = a.map(key).sort();
  const right = b.map(key).sort();
  return left.every((value, index) => value === right[index]);
}

export function sameConnectionList(
  a: readonly StopConnection[],
  b: readonly StopConnection[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every(
    (edge, index) =>
      edge.id === b[index].id &&
      keyOf(edge.from) === keyOf(b[index].from) &&
      keyOf(edge.to) === keyOf(b[index].to),
  );
}

/**
 * Forces a stop's predecessor (`from`) and/or successor (`to`) — the stop
 * property dropdowns. A re-selection of the current value is a no-op.
 */
export function rewireChain(
  connections: readonly StopConnection[],
  stops: readonly StopLink[],
  stopId: EntityId,
  patch: { readonly from?: EntityId | null; readonly to?: EntityId | null },
): readonly StopConnection[] {
  const validSide = (value: EntityId | null | undefined) =>
    value === undefined || value === null || typeof value === "object";
  if (
    !stops.some((stop) => keyOf(stop.id) === keyOf(stopId)) ||
    !validSide(patch.from) ||
    !validSide(patch.to) ||
    (patch.from === undefined && patch.to === undefined)
  ) {
    return [...connections];
  }
  let next = keyedConnections(connections, stops);
  const keyedStopsList = keyedStops(stops);
  const stopKey = keyOf(stopId);
  const applySide = (side: "from" | "to", otherId: EntityId | null) => {
    const path = pathFromConnections(next, keyedStopsList);
    const index = path.stopIds.indexOf(stopKey);
    const last = path.stopIds.length - 1;
    const closed = path.closed && path.stopIds.length >= 3;
    const currentFrom =
      closed && index === 0
        ? path.stopIds[last]
        : index > 0
          ? path.stopIds[index - 1]
          : (next.find((edge) => edge.to === stopKey)?.from ?? null);
    const currentTo =
      closed && index === last
        ? path.stopIds[0]
        : index >= 0 && index < last
          ? path.stopIds[index + 1]
          : (next.find((edge) => edge.from === stopKey)?.to ?? null);
    next = setStopLink(
      next,
      stopKey,
      side,
      otherId === null ? null : keyOf(otherId),
      currentFrom,
      currentTo,
    );
  };
  if (patch.from !== undefined) applySide("from", patch.from);
  if (patch.to !== undefined) applySide("to", patch.to);
  const rewired = unkeyConnections(next, stops);
  return sameConnectionList(rewired, connections) ? connections : rewired;
}

/** The edge id for a link between two stop ids. */
export function connectionId(from: EntityId, to: EntityId): string {
  return edgeId(keyOf(from), keyOf(to));
}

/** Connects `from` → `to` (dropping any existing edge between the same pair). */
export function linkStops(
  connections: readonly StopConnection[],
  from: EntityId,
  to: EntityId,
): StopConnection[] {
  const id = connectionId(from, to);
  const filtered = connections.filter(
    (edge) =>
      !(
        (keyOf(edge.from) === keyOf(from) && keyOf(edge.to) === keyOf(to)) ||
        (keyOf(edge.from) === keyOf(to) && keyOf(edge.to) === keyOf(from))
      ),
  );
  return [...filtered, { id, from, to }];
}

export function unlinkStop(
  connections: readonly StopConnection[],
  stopId: EntityId,
): StopConnection[] {
  const key = keyOf(stopId);
  return connections.filter(
    (edge) => keyOf(edge.from) !== key && keyOf(edge.to) !== key,
  );
}
