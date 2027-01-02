import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addStop,
  beginDetourEdit,
  dispatchSession,
  openSession,
  resetSessionStore,
  serializeSession,
  sessionState,
  type SerializedSession,
  type StopLink,
} from "@/features/routes/workspace/editing";
import { existingDetour, makeDocument, seed } from "./support/detourSession";

function stop(id: string, name: string): StopLink {
  return {
    id: { kind: "local", value: id },
    name,
    type: "waiting_area",
    location: [120.98, 14.6],
    isGuaranteedService: false,
    arMarkerEnabled: false,
    landmarkHint: null,
    notes: null,
    isActive: true,
  };
}

function session() {
  return openSession(sessionState());
}

/** A draft of the seeded document with one added stop, as the provider saves. */
function storedDraft(): SerializedSession {
  addStop(stop("a", "A"));
  const live = session();
  if (!live) throw new Error("no session");
  return serializeSession(live);
}

beforeEach(() => {
  seed();
});

afterEach(() => {
  resetSessionStore();
});

describe("restoring a session draft (Phase 4)", () => {
  it("adopts the stored working copy, selection and preview on a matching base", () => {
    const payload = storedDraft();
    const withSelection: SerializedSession = {
      ...payload,
      selection: { kind: "stop", id: { kind: "local", value: "a" } },
    };
    seed();
    expect(session()?.working.stops).toHaveLength(0);

    dispatchSession({
      type: "RestoreSessionDraft",
      payload: withSelection,
      at: 10,
    });

    const restored = session();
    expect(restored?.working.stops.map((s) => s.name)).toEqual(["A"]);
    expect(restored?.selection).toEqual({
      kind: "stop",
      id: { kind: "local", value: "a" },
    });
    expect(restored?.preview).toEqual(payload.preview);
    expect(restored?.history).toHaveLength(2);
    expect(restored?.historyIndex).toBe(1);
    expect(restored?.history[0].document).toBe(restored?.base.document);
  });

  it("undoes a restored draft back to the server document", () => {
    const payload = storedDraft();
    seed();
    dispatchSession({
      type: "RestoreSessionDraft",
      payload,
      at: 10,
    });
    dispatchSession({ type: "Undo" });
    expect(session()?.working.stops).toHaveLength(0);
    expect(session()?.historyIndex).toBe(0);
  });

  it("refuses a draft whose base moved on the server", () => {
    const payload = storedDraft();
    seed([existingDetour()]);
    dispatchSession({
      type: "RestoreSessionDraft",
      payload,
      at: 10,
    });
    expect(session()?.working.stops).toHaveLength(0);
    expect(session()?.working.detours).toHaveLength(1);
    expect(session()?.history).toHaveLength(1);
  });

  it("refuses another document's draft and a draft over an open transaction", () => {
    const payload = storedDraft();
    seed();
    dispatchSession({
      type: "RestoreSessionDraft",
      payload: { ...payload, documentId: "dir-2" },
      at: 10,
    });
    expect(session()?.working.stops).toHaveLength(0);

    beginDetourEdit(existingDetour().id.value);
    seed([existingDetour()]);
    expect(beginDetourEdit(existingDetour().id.value)).toBe(true);
    dispatchSession({
      type: "RestoreSessionDraft",
      payload: {
        ...serializeSession(session()!),
        working: makeDocument([existingDetour()]),
      },
      at: 10,
    });
    expect(session()?.transaction).not.toBeNull();
  });

  it("preserves the live base when a legacy draft restores under a matching session half", () => {
    const payload = storedDraft();
    seed();
    const live = session()!;
    const legacy = { ...makeDocument(), label: "", stops: [] };
    dispatchSession({
      type: "RestoreLegacyDraft",
      document: legacy,
      base: null,
      pathStopIds: null,
      preserveBase: true,
      at: 5,
    });
    dispatchSession({
      type: "RestoreSessionDraft",
      payload,
      at: 10,
    });
    const restored = session();
    expect(restored?.base.document).toEqual(live.base.document);
    expect(restored?.base.fingerprint).toBe(payload.baseFingerprint);
    expect(restored?.working.stops.map((s) => s.name)).toEqual(["A"]);
  });

  it("restores a preview-only draft when the working copy already matches", () => {
    const payload = storedDraft();
    seed();
    dispatchSession({ type: "RestoreSessionDraft", payload, at: 10 });
    const withPreview: SerializedSession = {
      ...payload,
      selection: { kind: "stop", id: { kind: "local", value: "a" } },
      preview: {
        ...payload.preview,
        pendingRange: { fromIndex: 0, toIndex: 1 },
      },
    };
    dispatchSession({
      type: "RestoreSessionDraft",
      payload: withPreview,
      at: 20,
    });
    const restored = session();
    expect(restored?.preview.pendingRange).toEqual({
      fromIndex: 0,
      toIndex: 1,
    });
    expect(restored?.selection).toEqual({
      kind: "stop",
      id: { kind: "local", value: "a" },
    });
  });

  it("leaves a session alone when the draft equals the working copy", () => {
    const payload = storedDraft();
    dispatchSession({
      type: "RestoreSessionDraft",
      payload,
      at: 10,
    });
    const before = session();
    dispatchSession({
      type: "RestoreSessionDraft",
      payload,
      at: 20,
    });
    expect(session()).toBe(before);
  });
});
