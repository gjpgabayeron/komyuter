import { beforeEach, describe, expect, it } from "vitest";
import type { Restriction } from "@komyuter/shared";

import {
  DEFAULT_RESTRICTION_KIND,
  useRestrictionStore,
} from "@/features/restrictions/restrictionStore";

const saved: Restriction = {
  restriction_id: "r-1",
  direction_id: "d-1",
  detour_id: null,
  from_coord_index: 3,
  to_coord_index: 7,
  kind: "no_unloading",
  note: "Bridge works",
  is_active: true,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  created_by: null,
  updated_by: null,
};

describe("restriction editor store", () => {
  beforeEach(() => useRestrictionStore.getState().reset());

  it("starts a new restriction in pick mode with the both default", () => {
    useRestrictionStore.getState().startNew();
    const state = useRestrictionStore.getState();
    expect(state.mode).toBe("picking");
    expect(state.selectedId).toBeNull();
    expect(state.fromIndex).toBeNull();
    expect(state.toIndex).toBeNull();
    expect(state.kind).toBe(DEFAULT_RESTRICTION_KIND);
  });

  it("sets from with the first click and to with the second", () => {
    useRestrictionStore.getState().startNew();
    useRestrictionStore.getState().pick(5);
    expect(useRestrictionStore.getState().fromIndex).toBe(5);
    expect(useRestrictionStore.getState().toIndex).toBeNull();
    useRestrictionStore.getState().pick(9);
    expect(useRestrictionStore.getState().fromIndex).toBe(5);
    expect(useRestrictionStore.getState().toIndex).toBe(9);
    expect(useRestrictionStore.getState().mode).toBe("idle");
  });

  it("sorts a backwards second click", () => {
    useRestrictionStore.getState().startNew();
    useRestrictionStore.getState().pick(9);
    useRestrictionStore.getState().pick(4);
    expect(useRestrictionStore.getState().fromIndex).toBe(4);
    expect(useRestrictionStore.getState().toIndex).toBe(9);
  });

  it("ignores a third click once the range is complete", () => {
    useRestrictionStore.getState().startNew();
    useRestrictionStore.getState().pick(1);
    useRestrictionStore.getState().pick(2);
    useRestrictionStore.getState().pick(8);
    const state = useRestrictionStore.getState();
    expect(state.fromIndex).toBe(1);
    expect(state.toIndex).toBe(2);
    expect(state.mode).toBe("idle");
  });

  it("ignores picks while idle", () => {
    useRestrictionStore.getState().pick(4);
    expect(useRestrictionStore.getState().fromIndex).toBeNull();
  });

  it("loads a saved restriction into the editor", () => {
    useRestrictionStore.getState().select(saved);
    const state = useRestrictionStore.getState();
    expect(state.mode).toBe("idle");
    expect(state.selectedId).toBe("r-1");
    expect(state.fromIndex).toBe(3);
    expect(state.toIndex).toBe(7);
    expect(state.kind).toBe("no_unloading");
    expect(state.note).toBe("Bridge works");
  });

  it("keeps the selection while re-ranging and clears the old range", () => {
    useRestrictionStore.getState().select(saved);
    useRestrictionStore.getState().beginRerange();
    const state = useRestrictionStore.getState();
    expect(state.selectedId).toBe("r-1");
    expect(state.mode).toBe("picking");
    expect(state.fromIndex).toBeNull();
    expect(state.toIndex).toBeNull();
  });

  it("does not re-range without a selection", () => {
    useRestrictionStore.getState().beginRerange();
    expect(useRestrictionStore.getState().mode).toBe("idle");
  });

  it("resets to the idle defaults", () => {
    useRestrictionStore.getState().select(saved);
    useRestrictionStore.getState().setNote("changed");
    useRestrictionStore.getState().reset();
    expect(useRestrictionStore.getState()).toMatchObject({
      mode: "idle",
      selectedId: null,
      fromIndex: null,
      toIndex: null,
      kind: DEFAULT_RESTRICTION_KIND,
      note: "",
    });
  });
});

describe("restriction editor — M2d hardening (R1, R2, R3)", () => {
  beforeEach(() => useRestrictionStore.getState().reset());

  it("keeps picking after the same vertex is chosen twice (R1)", () => {
    const store = useRestrictionStore;
    store.getState().enter();
    store.getState().startNew();
    store.getState().pick(3);
    store.getState().pick(3);

    expect(store.getState().mode).toBe("picking");
    expect(store.getState().toIndex).toBeNull();
    expect(store.getState().lastError).toMatch(/different point/i);

    store.getState().pick(5);
    expect(store.getState().mode).toBe("idle");
    expect(store.getState().fromIndex).toBe(3);
    expect(store.getState().toIndex).toBe(5);
  });

  it("keeps picking after the first draft endpoint is dragged (M15)", () => {
    const store = useRestrictionStore;
    store.getState().enter();
    store.getState().startNew();
    store.getState().pick(3);
    expect(store.getState().mode).toBe("picking");

    store.getState().moveEndpoint("start", 4);

    expect(store.getState().mode).toBe("picking");
    expect(store.getState().fromIndex).toBe(4);
    expect(store.getState().toIndex).toBeNull();
  });

  it("never begins a new range from a map pick after completion (R2)", () => {
    const store = useRestrictionStore;
    store.getState().enter();
    store.getState().startNew();
    store.getState().pick(2);
    store.getState().pick(8);
    const completed = store.getState();

    store.getState().pick(11);
    expect(store.getState().fromIndex).toBe(completed.fromIndex);
    expect(store.getState().toIndex).toBe(completed.toIndex);
    expect(store.getState().mode).toBe("idle");
  });

  it("asks before discarding a dirty range and can cancel (R3)", () => {
    const store = useRestrictionStore;
    store.getState().enter();
    store.getState().startNew();
    store.getState().pick(1);

    store.getState().requestExit();
    expect(store.getState().discardPrompt).toBe("exit");
    expect(store.getState().editing).toBe(true);

    store.getState().cancelDiscard();
    expect(store.getState().discardPrompt).toBeNull();
    expect(store.getState().editing).toBe(true);

    store.getState().requestExit();
    store.getState().confirmDiscard();
    expect(store.getState().editing).toBe(false);
    expect(store.getState().dirty).toBe(false);
  });

  it("switches a clean range without a prompt (R3)", () => {
    const store = useRestrictionStore;
    store.getState().enter();
    store.getState().requestSelect(saved);

    expect(store.getState().discardPrompt).toBeNull();
    expect(store.getState().selectedId).toBe("r-1");
  });
});

describe("the editor transition and a write in flight (L-15)", () => {
  it("keeps saving across an enter and an exit", () => {
    const store = useRestrictionStore;
    store.getState().setSaving(true);

    store.getState().enter();
    expect(store.getState().saving).toBe(true);
    expect(store.getState().editing).toBe(true);

    store.getState().exit();
    expect(store.getState().saving).toBe(true);
    expect(store.getState().editing).toBe(false);
  });

  it("still resets the gate for the next Account", () => {
    const store = useRestrictionStore;
    store.getState().setSaving(true);
    store.getState().reset();
    expect(store.getState().saving).toBe(false);
  });
});
