import { useEffect, useState } from "react";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import { ApiError } from "@/lib/api";
import {
  useCreateRestrictionMutation,
  useUpdateRestrictionMutation,
} from "@/features/routes/useRouteQueries";
import {
  markRestrictionSaved,
  openSession,
  restrictionEditor,
  sessionState,
  setRestrictionError,
  setRestrictionSaving,
} from "@/features/routes/workspace/editing";

/**
 * The universal Save's restriction half. The dedicated rail edits a draft;
 * this validates the two-vertex range and persists it through the existing
 * restriction endpoints. The editor state is read from the editing session
 * and the saved row is applied back to it through `MarkRestrictionSaved`.
 */
export type RestrictionSaveOutcome =
  | { ok: true; directionVersion: number; restrictionId?: string }
  | { ok: false; conflictVersion?: number };

export function useRestrictionSave() {
  const directionId = usePlottingStore((s) => s.directionId);

  const createMutation = useCreateRestrictionMutation(directionId ?? "");
  const updateMutation = useUpdateRestrictionMutation(directionId ?? "");
  // L-16: the observers below belong to the live Direction, so a switch would
  // report "not pending" while the write it started is still in flight. The
  // write itself holds the gate until it settles.
  const [writes, setWrites] = useState(0);
  const saving =
    createMutation.isPending || updateMutation.isPending || writes > 0;

  useEffect(() => {
    setRestrictionSaving(saving);
  }, [saving]);

  async function runRestrictionSave(
    baseVersion: number,
  ): Promise<RestrictionSaveOutcome> {
    const live = restrictionEditor();
    if (!live.editing || !live.dirty) {
      return { ok: true, directionVersion: baseVersion };
    }
    if (directionId === null) {
      setRestrictionError("Open a direction before saving restrictions.");
      return { ok: false };
    }
    const session = openSession(sessionState());
    if (!session || session.documentId !== directionId) {
      return { ok: false };
    }
    const expected = { documentId: session.documentId, epoch: session.epoch };
    const ownsSession = () => {
      const liveSession = openSession(sessionState());
      return (
        liveSession !== null &&
        liveSession.documentId === expected.documentId &&
        liveSession.epoch === expected.epoch
      );
    };
    if (live.fromIndex === null || live.toIndex === null) {
      setRestrictionError("Pick both restriction points on the route.");
      return { ok: false };
    }
    if (live.fromIndex === live.toIndex) {
      setRestrictionError("Pick two different vertices for the restriction.");
      return { ok: false };
    }
    const payload = {
      base_version: baseVersion,
      from_coord_index: live.fromIndex,
      to_coord_index: live.toIndex,
      kind: live.kind,
      detour_id: live.detourId,
      note: live.note.trim() === "" ? null : live.note.trim(),
      is_active: live.isActive,
    };
    const savingDraft = {
      selectedId: live.selectedId,
      fromIndex: live.fromIndex,
      toIndex: live.toIndex,
      kind: live.kind,
      detourId: live.detourId,
      note: live.note,
      isActive: live.isActive,
    };
    const stillSameDraft = () => {
      const now = restrictionEditor();
      return (
        ownsSession() &&
        now.editing &&
        now.selectedId === savingDraft.selectedId &&
        now.fromIndex === savingDraft.fromIndex &&
        now.toIndex === savingDraft.toIndex &&
        now.kind === savingDraft.kind &&
        now.detourId === savingDraft.detourId &&
        now.note === savingDraft.note &&
        now.isActive === savingDraft.isActive
      );
    };
    setRestrictionError(null);
    try {
      const saved = live.selectedId
        ? await updateMutation.mutateAsync({
            restrictionId: live.selectedId,
            patch: payload,
          })
        : await createMutation.mutateAsync(payload);
      if (stillSameDraft()) {
        markRestrictionSaved(saved, saved.direction_version ?? baseVersion);
      }
      return {
        ok: true,
        directionVersion: saved.direction_version ?? baseVersion,
        restrictionId: saved.restriction_id,
      };
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.code === "VERSION_CONFLICT" &&
        error.currentVersion != null
      ) {
        return { ok: false, conflictVersion: error.currentVersion };
      }
      if (stillSameDraft()) {
        setRestrictionError(
          error instanceof Error ? error.message : "Restriction save failed.",
        );
      }
      return { ok: false };
    }
  }

  function saveRestriction(
    baseVersion: number,
  ): Promise<RestrictionSaveOutcome> {
    setWrites((count) => count + 1);
    return runRestrictionSave(baseVersion).finally(() => {
      setWrites((count) => count - 1);
    });
  }

  return { saveRestriction };
}
