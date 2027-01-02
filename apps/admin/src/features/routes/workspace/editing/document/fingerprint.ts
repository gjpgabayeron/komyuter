import type {
  Detour,
  DetourStop,
  DirectionDocument,
  Polyline,
  Restriction,
  RestrictionScope,
  RouteMeta,
  StopConnection,
  StopLink,
} from "./types";

/**
 * Canonical content keys and the document fingerprint (ADR-0039 §4).
 *
 * Every entity is projected to an explicit array in a fixed field order, so
 * key order on the object cannot change the result and adding an unlisted
 * field cannot silently change it. `documentFingerprint` is the one answer to
 * "is the working copy different from the base?" — dirty, drafts, leave
 * guards and save enablement all compare it.
 *
 * The direction `id` and the server `version` are excluded: the fingerprint
 * is content identity, and the version is the concurrency token carried
 * separately by the session base and the draft.
 */

function metaKey(meta: RouteMeta): unknown {
  return [
    meta.name,
    meta.shortName,
    meta.color,
    meta.isActive,
    meta.fareConfigId,
  ];
}

function stopKey(stop: StopLink): unknown {
  return [
    stop.id.kind,
    stop.id.value,
    stop.name,
    stop.type,
    stop.location,
    stop.isGuaranteedService,
    stop.arMarkerEnabled,
    stop.landmarkHint,
    stop.notes,
    stop.isActive,
  ];
}

/** The edge id is incidental (derived from the endpoints by the chain
 *  helpers), so only the directed endpoints are content. */
function connectionKey(edge: StopConnection): unknown {
  return [edge.from.kind, edge.from.value, edge.to.kind, edge.to.value];
}

/** Connections are an unordered set: the same links in another array order
 *  are the same chain. Sorted so the key is canonical. */
function sortedConnectionKeys(
  connections: readonly StopConnection[],
): string[] {
  return connections.map((edge) => JSON.stringify(connectionKey(edge))).sort();
}

function detourStopKey(stop: DetourStop): unknown {
  return [
    stop.id.kind,
    stop.id.value,
    stop.name,
    stop.type,
    stop.location,
    stop.isGuaranteedService,
    stop.landmarkHint,
    stop.notes,
  ];
}

function scopeKey(scope: RestrictionScope): unknown {
  return scope.kind === "route"
    ? ["route"]
    : ["detour", scope.detourId.kind, scope.detourId.value];
}

function detourKey(detour: Detour): unknown {
  return [
    detour.id.kind,
    detour.id.value,
    detour.label,
    detour.entry,
    detour.exit,
    detour.polyline.coordinates,
    detour.stops.map(detourStopKey),
    detour.commuterInstruction,
    detour.driverInstruction,
    detour.isActive,
  ];
}

function restrictionKey(restriction: Restriction): unknown {
  return [
    restriction.id.kind,
    restriction.id.value,
    scopeKey(restriction.scope),
    restriction.fromIndex,
    restriction.toIndex,
    restriction.kind,
    restriction.note,
    restriction.isActive,
  ];
}

function documentKey(document: DirectionDocument): unknown {
  return [
    document.routeId,
    document.label,
    metaKey(document.meta),
    document.polyline.coordinates,
    document.stops.map(stopKey),
    sortedConnectionKeys(document.connections),
    document.detours.map(detourKey),
    document.restrictions.map(restrictionKey),
  ];
}

/** The canonical content string of a document (no id, no version). */
export function canonicalDocument(document: DirectionDocument): string {
  return JSON.stringify(documentKey(document));
}

/** 64-bit FNV-1a over the canonical string, 16 hex characters. */
function fnv1a64(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

export function documentFingerprint(document: DirectionDocument): string {
  return fnv1a64(canonicalDocument(document));
}

/** Canonical keys for entity-level equality (used by `diffDocuments`). */
export function metaContentKey(meta: RouteMeta): string {
  return JSON.stringify(metaKey(meta));
}

export function polylineContentKey(polyline: Polyline): string {
  return JSON.stringify(polyline.coordinates);
}

export function stopContentKey(stop: StopLink): string {
  return JSON.stringify(stopKey(stop));
}

export function connectionsContentKey(
  connections: readonly StopConnection[],
): string {
  return JSON.stringify(sortedConnectionKeys(connections));
}

export function detourContentKey(detour: Detour): string {
  return JSON.stringify(detourKey(detour));
}

export function restrictionContentKey(restriction: Restriction): string {
  return JSON.stringify(restrictionKey(restriction));
}
