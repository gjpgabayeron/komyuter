import type {
  CoordinatePair,
  RestrictionKind,
  StopType,
} from "@komyuter/shared";

/**
 * The editing document model (ADR-0039).
 *
 * One `DirectionDocument` is the unit an editing session works on: the route
 * metadata, the base polyline, the ordered stop chain, the detours and the
 * restrictions, all as immutable value objects. Editing replaces references
 * (so dirtiness is reference/equality comparison, never a JSON signature) and
 * derived geometry is memoized outside the values by object identity.
 *
 * Field names are the admin's, not the wire's; the Phase 1/2 adapters map the
 * wire entities (`packages/shared/src/schemas/domain.ts`) into this model.
 */

/** `[longitude, latitude]` everywhere (ADR-0013). */
export type LonLat = CoordinatePair;

export interface Polyline {
  readonly coordinates: readonly LonLat[];
}

/**
 * Stable identity of an entity in the document: `server` ids came from the
 * database, `local` ids were minted in the session (new stop, detour or
 * restriction) and become server ids when a save returns them.
 */
export type EntityId =
  | { readonly kind: "server"; readonly value: string }
  | { readonly kind: "local"; readonly value: string };

export function serverId(value: string): EntityId {
  return { kind: "server", value };
}

export function localId(value: string): EntityId {
  return { kind: "local", value };
}

/** Map key for an entity id (kind + value, never the value alone). */
export function entityIdKey(id: EntityId): string {
  return `${id.kind}:${id.value}`;
}

export function sameEntityId(a: EntityId, b: EntityId): boolean {
  return a.kind === b.kind && a.value === b.value;
}

/** Route-level metadata the save plan persists with the direction. */
export interface RouteMeta {
  readonly name: string;
  readonly shortName: string;
  readonly color: string;
  readonly isActive: boolean;
  readonly fareConfigId: string | null;
}

/** One stop on the base chain. Chain order is the array order, not a field. */
export interface StopLink {
  readonly id: EntityId;
  readonly name: string;
  readonly type: StopType;
  readonly location: LonLat;
  readonly isGuaranteedService: boolean;
  readonly arMarkerEnabled: boolean;
  readonly landmarkHint: string | null;
  readonly notes: string | null;
  readonly isActive: boolean;
}

/** A stop owned by a detour (never part of the base chain). */
export interface DetourStop {
  readonly id: EntityId;
  readonly name: string;
  readonly type: StopType;
  readonly location: LonLat;
  readonly isGuaranteedService: boolean;
  readonly landmarkHint: string | null;
  readonly notes: string | null;
}

export interface Detour {
  readonly id: EntityId;
  readonly label: string;
  readonly entry: LonLat;
  readonly exit: LonLat;
  readonly polyline: Polyline;
  readonly stops: readonly DetourStop[];
  readonly commuterInstruction: string;
  readonly driverInstruction: string | null;
  readonly isActive: boolean;
}

/** `null` detour id on the wire is the `route` scope. */
export type RestrictionScope =
  | { readonly kind: "route" }
  | { readonly kind: "detour"; readonly detourId: EntityId };

export interface Restriction {
  readonly id: EntityId;
  readonly scope: RestrictionScope;
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly kind: RestrictionKind;
  readonly note: string | null;
  readonly isActive: boolean;
}

export interface DirectionDocument {
  readonly id: string;
  /** Server concurrency token (ADR-0020). Not part of the content fingerprint. */
  readonly version: number;
  readonly routeId: string;
  readonly label: string;
  readonly meta: RouteMeta;
  readonly polyline: Polyline;
  readonly stops: readonly StopLink[];
  readonly detours: readonly Detour[];
  readonly restrictions: readonly Restriction[];
}

/** The direction-level fields a save persists together. */
export interface DirectionFields {
  readonly label: string;
  readonly polyline: Polyline;
}

export interface EntityChanges<T> {
  readonly creates: readonly T[];
  readonly updates: readonly T[];
  readonly deletes: readonly EntityId[];
}

/** Ordered entities (the stop chain) also report a pure reorder. */
export interface OrderedChanges<T> extends EntityChanges<T> {
  readonly reordered: boolean;
}

/**
 * The difference between the base and the working document — the unit the save
 * plan executes (ADR-0039 §6). `updates` carry the working entity; the plan
 * reads the base version from the base document.
 */
export interface DocumentPatch {
  readonly meta: { readonly from: RouteMeta; readonly to: RouteMeta } | null;
  readonly direction: {
    readonly from: DirectionFields;
    readonly to: DirectionFields;
  } | null;
  readonly stops: OrderedChanges<StopLink>;
  readonly detours: EntityChanges<Detour>;
  readonly restrictions: EntityChanges<Restriction>;
  /** True when the patch changes nothing on the server. */
  readonly isEmpty: boolean;
}

export function emptyEntityChanges<T>(): EntityChanges<T> {
  return { creates: [], updates: [], deletes: [] };
}

export function emptyPatch(): DocumentPatch {
  return {
    meta: null,
    direction: null,
    stops: { ...emptyEntityChanges<StopLink>(), reordered: false },
    detours: emptyEntityChanges<Detour>(),
    restrictions: emptyEntityChanges<Restriction>(),
    isEmpty: true,
  };
}
