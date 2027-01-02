import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  beginDetourEdit,
  beginDetourNew,
  closeDetourEditor,
  commitDetourEdit,
  detourDraft,
  detourEditor,
  detourEditorId,
  detourMapClick,
  detourUi,
  dispatchSession,
  keepDetourAsNew,
  markDetourSaved,
  moveDetourStop,
  openSession,
  removeDetourStop,
  resetDetourUi,
  resetSessionStore,
  selectDetourStop,
  seedSessionDocument,
  serializeSession,
  serverId,
  sessionState,
  setDetourLabel,
  setLoopSnapper,
  updateDetourStop,
  validateDetourDraft,
  whenDetourLoopsSettled,
} from "@/features/routes/workspace/editing";
import { restoreDetourSessionDraft } from "@/features/detours/detourDraft";
import {
  existingDetour,
  identitySnap,
  makeDocument,
  seed,
} from "./support/detourSession";

beforeEach(() => {
  setLoopSnapper(identitySnap);
  seed();
});

afterEach(() => {
  setLoopSnapper(null);
  resetSessionStore();
  resetDetourUi(false);
});

async function placedNew() {
  beginDetourNew();
  detourMapClick([120.99, 14.61]);
  detourMapClick([121.0, 14.62]);
  detourMapClick([120.995, 14.65]);
  await whenDetourLoopsSettled();
  return detourEditor();
}

function historyLength(): number {
  return openSession(sessionState())?.history.length ?? 0;
}

function validationOptions() {
  const session = openSession(sessionState());
  return {
    basePolyline: session?.working.polyline ?? { coordinates: [] },
    existingLabels:
      session?.working.detours.map((detour) => detour.label) ?? [],
  };
}

describe("detour session — text coalescing and editor identity", () => {
  it("coalesces a label burst into one undo step (D4)", async () => {
    await placedNew();
    const before = historyLength();
    setDetourLabel("Market");
    setDetourLabel("Market bypass");
    setDetourLabel("Market bypass 2");
    expect(historyLength()).toBe(before + 1);
    expect(detourEditor()?.label).toBe("Market bypass 2");
  });

  it("coalesces a typed detour-stop field into one undo step (RA-31)", async () => {
    const view = await placedNew();
    const stopId = view!.stops[0].id;
    const before = historyLength();
    updateDetourStop(stopId, { name: "M" });
    updateDetourStop(stopId, { name: "Ma" });
    updateDetourStop(stopId, { name: "Mar" });
    expect(historyLength()).toBe(before + 1);
    expect(detourEditor()?.stops[0].name).toBe("Mar");
  });

  it("starts a fresh text history after opening another detour (M13)", async () => {
    await placedNew();
    setDetourLabel("First");
    closeDetourEditor();
    beginDetourNew();
    setDetourLabel("Second");
    // Cancel truncated the old transaction; the new label is its own entry.
    expect(historyLength()).toBe(2);
  });

  it("gives two new detours distinct editor identities (R4)", () => {
    beginDetourNew();
    const first = detourEditorId();
    closeDetourEditor();
    beginDetourNew();
    expect(detourEditorId()).not.toBe(first);
  });
});

describe("detour session — marker interactions", () => {
  it("moves a detour stop (drag) and rebuilds the loop in one history entry", async () => {
    const view = await placedNew();
    const stopId = view!.stops[0].id;
    const before = historyLength();
    moveDetourStop(stopId, [120.995, 14.652]);
    await whenDetourLoopsSettled();
    const after = detourEditor();
    expect(after?.stops[0].location).toEqual([120.995, 14.652]);
    expect(after?.loopStatus).toBe("ready");
    expect(historyLength()).toBe(before + 1);
  });

  it("selects a detour stop and clears the selection when a new one is placed", async () => {
    const view = await placedNew();
    const stopId = view!.stops[0].id;
    selectDetourStop(stopId);
    expect(detourEditor()?.selectedStopId).toEqual(stopId);

    detourMapClick([120.996, 14.655]);
    expect(detourEditor()?.selectedStopId).toBeNull();
    await whenDetourLoopsSettled();

    const removed = detourEditor()!.stops[0].id;
    selectDetourStop(removed);
    removeDetourStop(removed);
    expect(detourEditor()?.selectedStopId).toBeNull();
    expect(detourEditor()?.stops).toHaveLength(1);
  });
});

describe("detour session — deleted elsewhere (D6)", () => {
  it("keeps the work as a new detour and frees the deleted detour's label (RA-19)", () => {
    seed([
      existingDetour({
        stops: [
          {
            id: serverId("ds1"),
            name: "Detour stop",
            location: [120.995, 14.65],
            type: "waiting_area",
            isGuaranteedService: false,
            landmarkHint: null,
            notes: null,
          },
        ],
      }),
    ]);
    beginDetourEdit("d1");
    setDetourLabel("Flood bypass");

    keepDetourAsNew();
    const view = detourEditor();
    expect(view?.editDetourId).toBeNull();
    expect(view?.label).toBe("Flood bypass");
    // The deleted detour left the document, so the label validates again.
    const result = validateDetourDraft(detourDraft(), validationOptions());
    expect(result.ok).toBe(true);

    commitDetourEdit();
    const session = openSession(sessionState());
    expect(session?.working.detours).toHaveLength(1);
    expect(session?.working.detours[0].id.kind).toBe("local");
  });
});

describe("restoring a detour draft onto a moved route (L-14)", () => {
  it("projects the restored anchors onto the live polyline", async () => {
    await placedNew();
    const session = openSession(sessionState())!;
    const payload = JSON.parse(JSON.stringify(serializeSession(session)));

    closeDetourEditor();
    resetSessionStore();
    seedSessionDocument(makeDocument([]));
    expect(restoreDetourSessionDraft(payload)).toBe(true);
    const restored = detourEditor();
    expect(restored?.entry).toMatchObject({ index: 1 });
    expect(restored?.exit).toMatchObject({ index: 2 });
    expect(restored?.mode).toBe("waypoint");
  });

  it("rebuilds a stored loop whose keys no longer match the anchors", async () => {
    await placedNew();
    const session = openSession(sessionState())!;
    const payload = JSON.parse(JSON.stringify(serializeSession(session)));

    closeDetourEditor();
    resetSessionStore();
    seedSessionDocument(makeDocument([]));
    const draft = payload.preview.detourDraft;
    const stale = {
      ...payload,
      preview: {
        ...payload.preview,
        detourDraft: {
          ...draft,
          loopState: { ...draft.loopState, entryKey: "stale" },
        },
      },
    };
    expect(restoreDetourSessionDraft(stale)).toBe(true);
    expect(detourEditor()?.loopStatus).toBe("building");
    await whenDetourLoopsSettled();
    expect(detourEditor()?.loopStatus).toBe("ready");
  });

  it("adopts the saved direction version with the detour", () => {
    markDetourSaved(existingDetour(), 8);
    const session = openSession(sessionState());
    expect(session?.base.document.version).toBe(8);
    expect(session?.working.version).toBe(8);
  });

  it("drops a node the new path no longer reaches and returns to its phase", async () => {
    await placedNew();
    const session = openSession(sessionState())!;
    const payload = JSON.parse(JSON.stringify(serializeSession(session)));

    closeDetourEditor();
    resetSessionStore();
    // Same base fingerprint (the caller's guard) but the anchors are far from
    // the line: neither projects, so the editor reopens at the split phase.
    seedSessionDocument(makeDocument([]));
    const live = openSession(sessionState())!;
    const offRoute = {
      ...payload,
      baseFingerprint: live.base.fingerprint,
      preview: {
        ...payload.preview,
        detourDraft: {
          ...payload.preview.detourDraft,
          entry: { coordinate: [122.9, 10.9], index: 0, fraction: 0 },
          exit: { coordinate: [122.95, 10.95], index: 2, fraction: 0 },
        },
      },
    };
    expect(restoreDetourSessionDraft(offRoute)).toBe(true);
    const restored = detourEditor();
    expect(restored?.entry).toBeNull();
    expect(restored?.exit).toBeNull();
    expect(restored?.mode).toBe("entry");
    expect(restored?.dirty).toBe(true);
  });
});

describe("detour session — explicit loop-build state", () => {
  it("rebuilds the loop after undo instead of leaving the save stuck", async () => {
    setLoopSnapperFails();
    const view = await placedNew();
    expect(view?.loopStatus).toBe("error");

    // A later successful edit replaces the failed loop.
    setLoopSnapper(identitySnap);
    moveDetourStop(view!.stops[0].id, [120.995, 14.652]);
    await whenDetourLoopsSettled();
    expect(detourEditor()?.loopStatus).toBe("ready");

    // Undo restores the snapshot taken while the loop was building; the
    // runner rebuilds it for the current composition.
    dispatchSession({ type: "Undo" });
    expect(detourEditor()?.loopStatus).toBe("building");
    await whenDetourLoopsSettled();
    expect(detourEditor()?.loopStatus).toBe("ready");
    expect(validateDetourDraft(detourDraft(), validationOptions()).ok).toBe(
      true,
    );

    dispatchSession({ type: "Redo" });
    await whenDetourLoopsSettled();
    expect(detourEditor()?.loopStatus).toBe("ready");
  });

  it("refuses to save after the loop build fails", async () => {
    setLoopSnapperFails();
    await placedNew();
    const result = validateDetourDraft(detourDraft(), validationOptions());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/could not be built/i);
    }
    expect(detourUi().deleted).toBe(false);
  });
});

function setLoopSnapperFails(): void {
  setLoopSnapper(async () => {
    throw new Error("mapbox down");
  });
}
