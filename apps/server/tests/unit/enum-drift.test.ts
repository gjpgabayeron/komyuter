import { describe, expect, it } from "vitest";
import {
  DIRECTION_KIND_VALUES,
  RESTRICTION_KIND_VALUES,
  STOP_TYPE_VALUES,
} from "@komyuter/shared";
import { directionKind, restrictionKind, stopType } from "../../src/db/schema";

describe("DB enum drift guard (ADR-0037)", () => {
  it("keeps every drizzle pgEnum label identical to the shared enum tuple", () => {
    expect(stopType.enumValues).toEqual([...STOP_TYPE_VALUES]);
    expect(directionKind.enumValues).toEqual([...DIRECTION_KIND_VALUES]);
    expect(restrictionKind.enumValues).toEqual([...RESTRICTION_KIND_VALUES]);
  });
});
