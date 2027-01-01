import type { Restriction, RestrictionKind } from "@komyuter/shared";
import { create } from "zustand";

import { normalizeRange } from "./restrictionHelpers";

export const DEFAULT_RESTRICTION_KIND: RestrictionKind = "both";

export type RestrictionMode = "idle" | "picking";

export interface RestrictionEditorState {
  /** Dedicated restriction-editing mode owns both rails while true. */
  editing: boolean;
  /** True when the current editor differs from the saved restriction. */
  dirty: boolean;
  /** True while a restriction save is in flight. */
  saving: boolean;
  /** `picking` means map clicks belong to the range; `idle` means they do not. */
  mode: RestrictionMode;
  /** Null = Main route; otherwise the alternative route being edited. */
  detourId: string | null;
  /** The saved restriction being edited; null while creating. */
  selectedId: string | null;
  fromIndex: number | null;
  toIndex: number | null;
  kind: RestrictionKind;
  note: string;
  isActive: boolean;
  lastError: string | null;
  /** R3: a pending transition out of a dirty range awaits confirmation. */
  discardPrompt: null | "exit" | "enter" | "new" | "select";
  /** R3: the transition to run once the operator confirms discarding. */
  pendingAction: (() => void) | null;
  enter: (detourId?: string | null) => void;
  exit: () => void;
  startNew: () => void;
  /** Loads a saved restriction into the editor without entering pick mode. */
  select: (restriction: Restriction) => void;
  /** Clears the range but keeps the selected restriction, ready for two clicks. */
  beginRerange: () => void;
  /** A map click's vertex index. First sets `from`, second sets `to` (sorted). */
  pick: (index: number) => void;
  /** Moves one endpoint to a snapped polyline vertex (draggable markers). */
  moveEndpoint: (role: "start" | "end", index: number) => void;
  setKind: (kind: RestrictionKind) => void;
  setNote: (note: string) => void;
  setActive: (isActive: boolean) => void;
  setLastError: (message: string | null) => void;
  setSaving: (saving: boolean) => void;
  markSaved: (restriction: Restriction) => void;
  reset: () => void;
  /** R3: transitions that ask before discarding a dirty range. */
  requestExit: (after?: () => void) => void;
  requestEnter: (detourId?: string | null) => void;
  requestStartNew: () => void;
  requestSelect: (restriction: Restriction) => void;
  confirmDiscard: () => void;
  cancelDiscard: () => void;
}

const IDLE = {
  mode: "idle" as const,
  detourId: null as string | null,
  selectedId: null,
  fromIndex: null,
  toIndex: null,
  kind: DEFAULT_RESTRICTION_KIND,
  note: "",
  isActive: true,
  lastError: null,
  dirty: false,
  discardPrompt: null as RestrictionEditorState["discardPrompt"],
  pendingAction: null as (() => void) | null,
};

export const useRestrictionStore = create<RestrictionEditorState>(
  (set, get) => ({
    ...IDLE,
    editing: false,
    saving: false,

    // L-15: entering or leaving an editor is not the end of a write. A range
    // whose save is in flight still owns the request gates until it settles,
    // so the transition carries `saving` instead of clearing it.
    enter: (detourId = null) =>
      set({ ...IDLE, detourId, editing: true, saving: get().saving }),

    exit: () => set({ ...IDLE, editing: false, saving: get().saving }),

    startNew: () =>
      set({
        ...IDLE,
        detourId: get().detourId,
        editing: true,
        mode: "picking",
        dirty: true,
      }),

    select: (restriction) =>
      set({
        ...IDLE,
        editing: true,
        detourId: restriction.detour_id,
        selectedId: restriction.restriction_id,
        fromIndex: restriction.from_coord_index,
        toIndex: restriction.to_coord_index,
        kind: restriction.kind,
        note: restriction.note ?? "",
        isActive: restriction.is_active,
      }),

    beginRerange: () => {
      if (get().selectedId === null) return;
      set({
        mode: "picking",
        fromIndex: null,
        toIndex: null,
        dirty: true,
        lastError: null,
      });
    },

    pick: (index) =>
      set((state) => {
        if (state.mode !== "picking") return state;
        if (state.fromIndex === null) {
          return { fromIndex: index, toIndex: null, dirty: true };
        }
        if (state.toIndex === null) {
          // R1: the same vertex twice is not a range. Stay in picking so the
          // next click is accepted instead of stranding the editor.
          if (index === state.fromIndex) {
            return {
              lastError: "Pick a second, different point.",
            };
          }
          const range = normalizeRange(state.fromIndex, index);
          return {
            fromIndex: range.from,
            toIndex: range.to,
            mode: "idle",
            dirty: true,
            lastError: null,
          };
        }
        return state;
      }),

    setKind: (kind) => set({ kind, dirty: true }),
    setNote: (note) => set({ note, dirty: true }),
    setActive: (isActive) => set({ isActive, dirty: true }),

    moveEndpoint: (role, index) =>
      set((state) => {
        let from = state.fromIndex;
        let to = state.toIndex;
        if (role === "start") from = index;
        else to = index;
        if (from !== null && to !== null) {
          const range = normalizeRange(from, to);
          from = range.from;
          to = range.to;
        }
        return {
          fromIndex: from,
          toIndex: to,
          // M15: dragging the first endpoint must not end the picking mode —
          // the operator still has to place the second point.
          mode: from !== null && to !== null ? "idle" : state.mode,
          dirty: true,
          lastError: null,
        };
      }),

    setLastError: (lastError) => set({ lastError }),
    setSaving: (saving) => set({ saving }),

    markSaved: (restriction) =>
      set({
        editing: true,
        detourId: restriction.detour_id,
        selectedId: restriction.restriction_id,
        fromIndex: restriction.from_coord_index,
        toIndex: restriction.to_coord_index,
        kind: restriction.kind,
        note: restriction.note ?? "",
        isActive: restriction.is_active,
        mode: "idle",
        dirty: false,
        lastError: null,
      }),

    reset: () => set({ ...IDLE, editing: false, saving: false }),

    requestExit: (after?: () => void) => {
      if (get().saving) return; // RA-18: no draft transition mid-save
      if (get().dirty) {
        set({
          discardPrompt: "exit",
          pendingAction: () => {
            get().exit();
            after?.();
          },
        });
        return;
      }
      get().exit();
      after?.();
    },
    requestEnter: (detourId = null) => {
      if (get().saving) return; // RA-18
      if (get().dirty) {
        set({
          discardPrompt: "enter",
          pendingAction: () => get().enter(detourId),
        });
        return;
      }
      get().enter(detourId);
    },
    requestStartNew: () => {
      if (get().saving) return; // RA-18: no draft transition mid-save
      if (get().dirty) {
        set({
          discardPrompt: "new",
          pendingAction: () => get().startNew(),
        });
        return;
      }
      get().startNew();
    },
    requestSelect: (restriction) => {
      if (get().saving) return; // RA-18
      if (get().dirty) {
        set({
          discardPrompt: "select",
          pendingAction: () => get().select(restriction),
        });
        return;
      }
      get().select(restriction);
    },
    confirmDiscard: () => {
      const action = get().pendingAction;
      set({ discardPrompt: null, pendingAction: null });
      action?.();
    },
    cancelDiscard: () => set({ discardPrompt: null, pendingAction: null }),
  }),
);
