import { describe, expect, expectTypeOf, it } from "vitest";

import {
  ADMIN_OPERATIONS,
  createDirectionPlottedOperation,
  directionCreateLegacyRequestSchema,
  directionCreatePlottedRequestSchema,
  directionReplacePlottedRequestSchema,
  directionUpdateMetadataRequestSchema,
  parseOperationResponse,
  replaceDirectionPlottedOperation,
  type OperationBody,
} from "./index";

const point = {
  type: "Point" as const,
  coordinates: [122.5, 10.6] as [number, number],
};
const line = {
  type: "LineString" as const,
  coordinates: [
    [122.5, 10.6],
    [122.6, 10.7],
  ] as [number, number][],
};
const stop = { name: "Stop 1", type: "terminal" as const, location: point };

describe("operation contracts", () => {
  it("registers every in-scope admin operation with a unique id and a response schema", () => {
    const ids = ADMIN_OPERATIONS.map((operation) => operation.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const operation of ADMIN_OPERATIONS) {
      expect(operation.method).toMatch(/^(GET|POST|PUT|DELETE|PATCH)$/);
      expect(operation.path.startsWith("/api/admin/")).toBe(true);
      expect(typeof operation.response.parse).toBe("function");
    }
  });

  it("requires stops for the plotted create and replace contracts", () => {
    expect(
      directionCreatePlottedRequestSchema.safeParse({
        label: "Base",
        base_polyline: line,
      }).success,
    ).toBe(false);
    expect(
      directionCreatePlottedRequestSchema.safeParse({
        label: "Base",
        base_polyline: line,
        stops: [],
      }).success,
    ).toBe(false);
    expect(
      directionCreatePlottedRequestSchema.safeParse({
        label: "Base",
        base_polyline: line,
        stops: [stop],
      }).success,
    ).toBe(true);

    expect(
      directionReplacePlottedRequestSchema.safeParse({
        base_polyline: line,
        stops: [stop],
        base_version: 1,
      }).success,
    ).toBe(true);
    expect(
      directionReplacePlottedRequestSchema.safeParse({
        label: "Renamed",
        base_version: 1,
      }).success,
    ).toBe(false);
  });

  it("keeps the metadata-only replace branch free of geometry and stops", () => {
    expect(
      directionUpdateMetadataRequestSchema.safeParse({
        label: "Renamed",
        base_version: 1,
      }).success,
    ).toBe(true);
    expect(
      directionUpdateMetadataRequestSchema.safeParse({
        label: "Renamed",
        base_version: 1,
        stops: [stop],
      }).success,
    ).toBe(false);
    expect(
      directionCreateLegacyRequestSchema.safeParse({
        label: "Base",
        base_polyline: line,
      }).success,
    ).toBe(true);
    expect(
      directionCreateLegacyRequestSchema.safeParse({
        label: "Base",
        base_polyline: line,
        stops: [stop],
      }).success,
    ).toBe(false);
  });

  it("parses an operation response through its strict response schema", () => {
    expect(() =>
      parseOperationResponse(createDirectionPlottedOperation, {
        direction_id: "d1",
      }),
    ).toThrow();
    expect(() =>
      parseOperationResponse(createDirectionPlottedOperation, null),
    ).toThrow();
  });

  it("types the plotted bodies as requiring stops and base_version", () => {
    expectTypeOf<
      OperationBody<typeof createDirectionPlottedOperation>
    >().toMatchTypeOf<{ stops: unknown[] }>();
    expectTypeOf<
      OperationBody<typeof replaceDirectionPlottedOperation>
    >().toMatchTypeOf<{ stops: unknown[]; base_version: number }>();

    // @ts-expect-error a plotted create body must include stops
    const missingStops: OperationBody<typeof createDirectionPlottedOperation> =
      {
        label: "Base",
        base_polyline: line,
      };
    // @ts-expect-error a plotted replace body must include base_version
    const missingVersion: OperationBody<
      typeof replaceDirectionPlottedOperation
    > = {
      base_polyline: line,
      stops: [stop],
    };
    void missingStops;
    void missingVersion;
  });
});
