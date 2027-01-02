import { describe, expect, it } from "vitest";
import {
  chainConnections,
  documentFingerprint,
  isDirty,
  reduce,
  serverId,
  sessionEpoch,
  type DirectionDocument,
  type EditingSession,
  type SessionState,
  type StopLink,
} from "@/features/routes/workspace/editing";

const POLYLINE = {
  coordinates: [
    [122.5, 10.7],
    [122.51, 10.7],
    [122.52, 10.7],
  ] as [number, number][],
};

function stop(value: string, lng = 122.5): StopLink {
  return {
    id: serverId(value),
    name: `Stop ${value}`,
    type: "major_stop",
    location: [lng, 10.7],
    isGuaranteedService: false,
    arMarkerEnabled: false,
    landmarkHint: null,
    notes: null,
    isActive: true,
  };
}

function makeDocument(
  overrides: Partial<DirectionDocument> = {},
): DirectionDocument {
  const stops = overrides.stops ?? [stop("s1", 122.5), stop("s2", 122.52)];
  return {
    id: "dir-1",
    version: 1,
    routeId: "route-1",
    label: "Base",
    meta: {
      name: "CPU–Tagbak",
      shortName: "CPU-Tagbak",
      color: "#1B6DB2",
      isActive: true,
      fareConfigId: null,
    },
    polyline: POLYLINE,
    stops,
    detours: [],
    connections: chainConnections(stops, POLYLINE),
    restrictions: [],
    ...overrides,
  };
}

const CLOSED: SessionState = { status: "closed", epoch: 0 };

function open(document: DirectionDocument = makeDocument()): SessionState {
  return reduce(CLOSED, { type: "OpenDocument", document, at: 1 }).state;
}

function sessionOf(state: SessionState): EditingSession {
  if (state.status !== "open") throw new Error("expected an open session");
  return state.session;
}

describe("plotting session: open and association", () => {
  it("associates a path with the chain order when the document has a path", () => {
    const session = sessionOf(open());
    expect(session.pathStopIds).toEqual([serverId("s1"), serverId("s2")]);
    expect(session.snap.status).toBe("idle");
    expect(session.snap.generation).toBe(0);
    expect(session.snapOwner).toBeNull();
  });

  it("leaves the association unknown when the document has no path", () => {
    const session = sessionOf(
      open(makeDocument({ polyline: { coordinates: [] } })),
    );
    expect(session.pathStopIds).toBeNull();
  });
});

describe("plotting session: placement and chain", () => {
  it("appends a placed stop and extends the chain from its last stop", () => {
    const state = open();
    const placed = reduce(state, {
      type: "PlaceStop",
      stop: stop("s3", 122.53),
      at: 10,
    });
    const session = sessionOf(placed.state);
    expect(session.working.stops.map((s) => s.id)).toEqual([
      serverId("s1"),
      serverId("s2"),
      serverId("s3"),
    ]);
    expect(session.working.connections).toHaveLength(2);
    expect(session.working.connections[1].to).toEqual(serverId("s3"));
    expect(session.pathStopIds).toBeNull();
    expect(session.history[session.historyIndex].label).toBe("Place stop");
  });

  it("slots a mid-route placement between the flanking stops", () => {
    const state = open();
    const placed = reduce(state, {
      type: "PlaceStop",
      stop: stop("mid", 122.51),
      at: 10,
    });
    const session = sessionOf(placed.state);
    expect(session.working.stops.map((s) => s.id)).toEqual([
      serverId("s1"),
      serverId("mid"),
      serverId("s2"),
    ]);
  });

  it("refuses a duplicate stop id without touching history", () => {
    const state = open();
    const result = reduce(state, {
      type: "PlaceStop",
      stop: stop("s1"),
      at: 10,
    });
    expect(result.state).toBe(state);
  });

  it("rewires a stop link and treats a re-selection as a no-op", () => {
    const state = open();
    const cut = reduce(state, {
      type: "SetStopLinks",
      id: serverId("s2"),
      patch: { from: null },
      at: 10,
    });
    const session = sessionOf(cut.state);
    expect(session.working.connections).toHaveLength(0);
    expect(session.pathStopIds).toBeNull();
    const again = reduce(cut.state, {
      type: "SetStopLinks",
      id: serverId("s2"),
      patch: { from: null },
      at: 11,
    });
    expect(again.state).toBe(cut.state);
  });

  it("preserves a custom chain on remove and reconnects around the gap", () => {
    const stops = [stop("s1", 122.5), stop("s2", 122.51), stop("s3", 122.52)];
    const state = open(
      makeDocument({ stops, connections: chainConnections(stops, POLYLINE) }),
    );
    const removed = reduce(state, {
      type: "RemoveStop",
      id: serverId("s2"),
      at: 10,
    });
    const session = sessionOf(removed.state);
    expect(session.working.stops.map((s) => s.id)).toEqual([
      serverId("s1"),
      serverId("s3"),
    ]);
    expect(session.working.connections).toHaveLength(1);
    expect(session.working.connections[0].from).toEqual(serverId("s1"));
    expect(session.working.connections[0].to).toEqual(serverId("s3"));
    expect(session.snap.status).toBe("idle");
  });
});

describe("plotting session: road snap", () => {
  it("requests a snap for the chain order and records the generation", () => {
    const state = open();
    const result = reduce(state, { type: "RequestSnap", at: 10 });
    const session = sessionOf(result.state);
    expect(session.snap.status).toBe("pending");
    expect(session.snap.generation).toBe(1);
    expect(session.snapOwner).toBe(session.historyIndex);
    const effect = result.effects.find((e) => e.type === "snap");
    expect(effect).toEqual({
      type: "snap",
      documentId: "dir-1",
      generation: 1,
      coordinates: [
        [122.5, 10.7],
        [122.52, 10.7],
      ],
    });
  });

  it("re-appends the first stop when the chain is closed", () => {
    const stops = [stop("s1", 122.5), stop("s2", 122.51), stop("s3", 122.52)];
    const closed = [
      ...chainConnections(stops, null),
      {
        id: "server:s3--server:s1",
        from: serverId("s3"),
        to: serverId("s1"),
      },
    ];
    const state = open(makeDocument({ stops, connections: closed }));
    const result = reduce(state, { type: "RequestSnap", at: 10 });
    const effect = result.effects.find((e) => e.type === "snap");
    if (!effect || effect.type !== "snap") throw new Error("no snap effect");
    expect(effect.coordinates).toHaveLength(4);
    expect(effect.coordinates[3]).toEqual([122.5, 10.7]);
  });

  it("merges an applied snap into the edit that owns it, once", () => {
    const placed = reduce(open(), {
      type: "PlaceStop",
      stop: stop("s3", 122.52),
      at: 10,
    }).state;
    const requested = reduce(placed, { type: "RequestSnap", at: 11 });
    const generation = sessionOf(requested.state).snap.generation;
    const epoch = sessionEpoch(requested.state);
    const snapped = {
      coordinates: [
        [122.5, 10.7],
        [122.51, 10.7],
        [122.52, 10.7],
      ] as [number, number][],
    };
    const applied = reduce(requested.state, {
      type: "SnapResult",
      epoch,
      generation,
      outcome: { snapped: true, polyline: snapped, distanceMeters: 120 },
      at: 12,
    });
    const session = sessionOf(applied.state);
    expect(session.working.polyline).toEqual(snapped);
    expect(session.history).toHaveLength(2);
    expect(session.history[session.historyIndex].label).toBe("Place stop");
    expect(session.history[session.historyIndex].document.polyline).toEqual(
      snapped,
    );
    expect(session.pathStopIds).toEqual([
      serverId("s1"),
      serverId("s2"),
      serverId("s3"),
    ]);
    expect(session.snap.status).toBe("applied");
    expect(session.snap.snapped).toBe(true);

    // A second identical answer is a no-op; a different one pushes its own
    // entry (the owner was consumed).
    const repeat = reduce(applied.state, {
      type: "SnapResult",
      epoch,
      generation,
      outcome: { snapped: true, polyline: snapped, distanceMeters: 120 },
      at: 13,
    });
    expect(sessionOf(repeat.state).history).toHaveLength(2);
  });

  it("drops a stale generation and a foreign epoch", () => {
    const requested = reduce(open(), { type: "RequestSnap", at: 11 });
    const stale = reduce(requested.state, {
      type: "SnapResult",
      epoch: sessionEpoch(requested.state),
      generation: 99,
      outcome: { snapped: false, warning: null },
      at: 12,
    });
    expect(stale.state).toBe(requested.state);
    const foreign = reduce(requested.state, {
      type: "SnapResult",
      epoch: 99,
      generation: 1,
      outcome: { snapped: false, warning: null },
      at: 12,
    });
    expect(foreign.state).toBe(requested.state);
  });

  it("never commits a straight-line fallback", () => {
    const requested = reduce(open(), { type: "RequestSnap", at: 11 });
    const fallback = reduce(requested.state, {
      type: "SnapResult",
      epoch: sessionEpoch(requested.state),
      generation: 1,
      outcome: { snapped: false, warning: "no_route" },
      at: 12,
    });
    const session = sessionOf(fallback.state);
    expect(session.snap.status).toBe("idle");
    expect(session.snap.snapped).toBe(false);
    expect(session.snap.warning).toBe("no_route");
    expect(session.working.polyline).toEqual(POLYLINE);
    expect(session.history).toHaveLength(1);
  });

  it("undo restores the pre-edit path and association and cancels the snap", () => {
    const placed = reduce(open(), {
      type: "PlaceStop",
      stop: stop("s3", 122.52),
      at: 10,
    }).state;
    const requested = reduce(placed, { type: "RequestSnap", at: 11 });
    const generation = sessionOf(requested.state).snap.generation;
    const applied = reduce(requested.state, {
      type: "SnapResult",
      epoch: sessionEpoch(requested.state),
      generation,
      outcome: {
        snapped: true,
        polyline: {
          coordinates: [
            [122.5, 10.7],
            [122.52, 10.7],
          ],
        },
        distanceMeters: 50,
      },
      at: 12,
    }).state;
    const undo = reduce(applied, { type: "Undo" });
    const session = sessionOf(undo.state);
    expect(session.working.polyline).toEqual(POLYLINE);
    expect(session.pathStopIds).toEqual([serverId("s1"), serverId("s2")]);
    expect(session.snap.status).toBe("idle");
    expect(undo.effects.some((e) => e.type === "cancelSnap")).toBe(true);
  });
});

describe("plotting session: replace and baseline", () => {
  it("replaces stops, path and association and cancels the snap", () => {
    const state = open();
    const stops = [stop("s9", 122.51)];
    const result = reduce(state, {
      type: "ReplaceStops",
      stops,
      connections: [],
      polyline: { coordinates: [[122.51, 10.7]] },
      pathStopIds: null,
      at: 10,
    });
    const session = sessionOf(result.state);
    expect(session.working.stops.map((s) => s.id)).toEqual([serverId("s9")]);
    expect(session.pathStopIds).toBeNull();
    expect(result.effects.some((e) => e.type === "cancelSnap")).toBe(true);
  });

  it("captures the working document as the saved base", () => {
    const placed = reduce(open(), {
      type: "PlaceStop",
      stop: stop("s3", 122.52),
      at: 10,
    }).state;
    expect(isDirty(sessionOf(placed))).toBe(true);
    const captured = reduce(placed, {
      type: "CaptureBaseline",
      version: 2,
      at: 11,
    });
    const session = sessionOf(captured.state);
    expect(isDirty(session)).toBe(false);
    expect(session.base.document.version).toBe(2);
    expect(session.base.fingerprint).toBe(documentFingerprint(session.working));
    expect(captured.effects).toEqual([
      { type: "clearDraft", documentId: "dir-1" },
    ]);
  });

  it("restores a stored draft with its valid association", () => {
    const base = makeDocument();
    const state = open(base);
    const working = makeDocument({
      stops: [stop("s1", 122.5), stop("s2", 122.52), stop("s3", 122.53)],
      connections: [],
    });
    const restored = reduce(state, {
      type: "RestoreSessionDraft",
      at: 20,
      payload: {
        documentId: "dir-1",
        baseVersion: 1,
        baseFingerprint: documentFingerprint(base),
        working: {
          ...working,
          connections: chainConnections(working.stops, POLYLINE),
        },
        selection: { kind: "none" },
        preview: {
          restrictionDraft: null,
          pendingRange: null,
          detourDraft: null,
        },
        pathStopIds: [serverId("s1"), serverId("s2"), serverId("s3")],
      },
    });
    const session = sessionOf(restored.state);
    expect(session.historyIndex).toBe(1);
    expect(session.pathStopIds).toEqual([
      serverId("s1"),
      serverId("s2"),
      serverId("s3"),
    ]);
  });
});
