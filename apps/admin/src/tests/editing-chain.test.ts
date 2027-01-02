import { describe, expect, it } from "vitest";
import {
  chainConnections,
  chainPath,
  chainStopIds,
  chainStops,
  connectionId,
  diffDocuments,
  documentFingerprint,
  linkStops,
  rewireChain,
  serverId,
  unlinkStop,
  type DirectionDocument,
  type StopConnection,
  type StopLink,
} from "@/features/routes/workspace/editing";

function stop(value: string): StopLink {
  return {
    id: serverId(value),
    name: value.toUpperCase(),
    type: "major_stop",
    location: [122.5, 10.7],
    isGuaranteedService: false,
    arMarkerEnabled: false,
    landmarkHint: null,
    notes: null,
    isActive: true,
  };
}

const STOPS = [stop("s1"), stop("s2"), stop("s3")];

function edge(from: string, to: string): StopConnection {
  return {
    id: connectionId(serverId(from), serverId(to)),
    from: serverId(from),
    to: serverId(to),
  };
}

const STRAIGHT: StopConnection[] = [edge("s1", "s2"), edge("s2", "s3")];

function doc(overrides: Partial<DirectionDocument> = {}): DirectionDocument {
  return {
    id: "d1",
    version: 1,
    routeId: "r1",
    label: "To S3",
    meta: {
      name: "Route",
      shortName: "R",
      color: "#000",
      isActive: true,
      fareConfigId: null,
    },
    polyline: {
      coordinates: [
        [122.5, 10.7],
        [122.6, 10.8],
      ],
    },
    stops: STOPS,
    connections: STRAIGHT,
    detours: [],
    restrictions: [],
    ...overrides,
  };
}

describe("document chain", () => {
  it("derives the consecutive chain, closing the loop when the polyline does", () => {
    const straight = chainConnections(STOPS, {
      coordinates: [
        [122.5, 10.7],
        [122.6, 10.8],
      ],
    });
    expect(straight).toEqual(STRAIGHT);
    const closed = chainConnections(STOPS, {
      coordinates: [
        [122.5, 10.7],
        [122.6, 10.8],
        [122.5, 10.7],
      ],
    });
    expect(closed).toHaveLength(3);
    expect(closed[2]).toMatchObject({
      from: serverId("s3"),
      to: serverId("s1"),
    });
  });

  it("follows the chain order, not the placement order", () => {
    const reversed: StopConnection[] = [edge("s2", "s1"), edge("s3", "s2")];
    expect(chainStopIds(reversed, STOPS).map((id) => id.value)).toEqual([
      "s3",
      "s2",
      "s1",
    ]);
    expect(chainStops(reversed, STOPS).map((s) => s.name)).toEqual([
      "S3",
      "S2",
      "S1",
    ]);
    expect(chainPath(reversed, STOPS).closed).toBe(false);
  });

  it("falls back to the placement order when the chain is too short", () => {
    expect(chainStopIds([], STOPS).map((id) => id.value)).toEqual([
      "s1",
      "s2",
      "s3",
    ]);
    // A one-edge chain already orders its two stops.
    expect(
      chainStopIds(STRAIGHT.slice(0, 1), STOPS).map((id) => id.value),
    ).toEqual(["s1", "s2"]);
    // A chain that reaches only one stop falls back to the placement order.
    expect(
      chainStopIds([edge("s1", "s2")], [stop("s1"), stop("s3")]).map(
        (id) => id.value,
      ),
    ).toEqual(["s1", "s3"]);
  });

  it("rewires a stop's successor and predecessor, and is a no-op when unchanged", () => {
    const rewired = rewireChain(STRAIGHT, STOPS, serverId("s1"), {
      to: serverId("s3"),
    });
    // Rewiring s1's successor to s3 replaces s3's incoming edge (s2→s3), so
    // s2 leaves the chain rather than keeping a fork.
    expect(chainStopIds(rewired, STOPS).map((id) => id.value)).toEqual([
      "s1",
      "s3",
    ]);
    expect(
      rewireChain(rewired, STOPS, serverId("s1"), { to: serverId("s3") }),
    ).toBe(rewired);
    const detached = rewireChain(STRAIGHT, STOPS, serverId("s2"), {
      from: null,
    });
    expect(chainStopIds(detached, STOPS).map((id) => id.value)).toEqual([
      "s2",
      "s3",
    ]);
  });

  it("links and unlinks stops by endpoint pair", () => {
    const linked = linkStops(STRAIGHT, serverId("s1"), serverId("s3"));
    expect(linked).toHaveLength(3);
    expect(unlinkStop(STRAIGHT, serverId("s2"))).toEqual([]);
  });

  it("treats a rewire that changes the saved order as a direction change", () => {
    const base = doc();
    const rewired = doc({ connections: [edge("s1", "s3"), edge("s3", "s2")] });
    const patch = diffDocuments(base, rewired);
    expect(patch.direction?.to.stopOrder).toEqual([
      "server:s1",
      "server:s3",
      "server:s2",
    ]);
    expect(documentFingerprint(rewired)).not.toBe(documentFingerprint(base));
  });
});
