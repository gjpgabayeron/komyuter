import type { z } from "zod";
import {
  directionKindSchema,
  restrictionKindSchema,
  stopTypeSchema,
} from "../schemas/domain";
import type * as domainSchemas from "../schemas/domain";

function enumTuple<T extends string>(schema: {
  options: readonly T[];
}): readonly [T, ...T[]] {
  return schema.options as unknown as readonly [T, ...T[]];
}

/** The enum value lists are owned by the shared zod enums (ADR-0037): the
 *  runtime tuples derive from the enum options and the TS unions infer. */
export const STOP_TYPE_VALUES = enumTuple(stopTypeSchema);
export type StopType = z.infer<typeof stopTypeSchema>;

/** Which direction of the pair a row is: the admin-plotted base or the
 *  auto-derived return (ADR-0011). */
export const DIRECTION_KIND_VALUES = enumTuple(directionKindSchema);
export type DirectionKind = z.infer<typeof directionKindSchema>;

export const RESTRICTION_KIND_VALUES = enumTuple(restrictionKindSchema);
export type RestrictionKind = z.infer<typeof restrictionKindSchema>;

/**
 * An Account named as the creator or the last writer of an entity (ADR-0025).
 *
 * A reference, not a snapshot: the name is the Account's current name, resolved
 * through the identity lookup the Accounts surface already uses. The wire never
 * carries an email for attribution.
 */
export interface AttributedAccount {
  userId: string;
  name: string;
}

/**
 * Attribution, or `null` when the write was never recorded. Rows that predate
 * the columns stay null rather than being assigned an actor the system did not
 * observe; the dashboard reads that as "Not recorded".
 */
export type Attribution = AttributedAccount | null;

// Wire entity and envelope types: every one is inferred from its shared
// schema (ADR-0037 §1). Do not hand-write a second copy.
export type Route = z.infer<typeof domainSchemas.routeSchema>;
export type RouteSummary = z.infer<typeof domainSchemas.routeSummarySchema>;
export type RouteDetail = z.infer<typeof domainSchemas.routeDetailSchema>;
export type RouteDeleteResult = z.infer<
  typeof domainSchemas.routeDeleteResultSchema
>;

export type Stop = z.infer<typeof domainSchemas.stopSchema>;
export type StopDeleteResult = z.infer<
  typeof domainSchemas.stopDeleteResultSchema
>;

export type Direction = z.infer<typeof domainSchemas.directionSchema>;
export type DirectionSummary = z.infer<
  typeof domainSchemas.directionSummarySchema
>;
export type DirectionDetail = z.infer<
  typeof domainSchemas.directionDetailSchema
>;
export type DirectionPayload = z.infer<
  typeof domainSchemas.directionPayloadSchema
>;
export type DirectionSaveResult = z.infer<
  typeof domainSchemas.directionSaveResultSchema
>;
export type DirectionCreateResult = z.infer<
  typeof domainSchemas.directionCreateResultSchema
>;
export type DirectionUpdateResult = z.infer<
  typeof domainSchemas.directionUpdateResultSchema
>;
export type DirectionDeleteResult = z.infer<
  typeof domainSchemas.directionDeleteResultSchema
>;

export type Detour = z.infer<typeof domainSchemas.detourSchema>;
export type DetourStop = z.infer<typeof domainSchemas.detourStopSchema>;
export type DetourSaveResult = z.infer<
  typeof domainSchemas.detourSaveResultSchema
>;
export type DetourUpdateResult = z.infer<
  typeof domainSchemas.detourUpdateResultSchema
>;
export type DetourDeleteResult = z.infer<
  typeof domainSchemas.detourDeleteResultSchema
>;

export type Restriction = z.infer<typeof domainSchemas.restrictionSchema>;
export type RestrictionSaveResult = z.infer<
  typeof domainSchemas.restrictionSaveResultSchema
>;
export type RestrictionDeleteResult = z.infer<
  typeof domainSchemas.restrictionDeleteResultSchema
>;

export type FareConfiguration = z.infer<
  typeof domainSchemas.fareConfigurationSchema
>;
export type FareConfigListItem = z.infer<
  typeof domainSchemas.fareConfigListItemSchema
>;
export type FareConfigDeleteResult = z.infer<
  typeof domainSchemas.fareConfigDeleteResultSchema
>;

// Wire input types inferred from the shared request schemas.
export type PlotStopInput = z.infer<typeof domainSchemas.plotStopSchema>;
export type DetourStopInput = z.infer<
  typeof domainSchemas.detourStopInputSchema
>;
