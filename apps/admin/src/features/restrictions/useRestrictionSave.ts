import { useEffect } from "react";
import { usePlottingStore } from "@/lib/plottingStore";
import {
  useCreateRestrictionMutation,
  useUpdateRestrictionMutation,
} from "@/features/routes/useRouteQueries";
import { useRestrictionStore } from "./restrictionStore";

/**
 * The universal Save's restriction half. The dedicated rail edits a draft;
 * this validates the two-vertex range and persists it through the existing
 * restriction endpoints. A successful save keeps the editor open on the saved
 * row and clears the dirty flag.
 */
export type RestrictionSaveOutcome =
  { ok: true; directionVersion: number } | { ok: false };

export function useRestrictionSave() {
  const directionId = usePlottingStore((s) => s.directionId);
  const editing = useRestrictionStore((s) => s.editing);
  const dirty = useRestrictionStore((s) => s.dirty);
  const selectedId = useRestrictionStore((s) => s.selectedId);
  const detourId = useRestrictionStore((s) => s.detourId);
  const fromIndex = useRestrictionStore((s) => s.fromIndex);
  const toIndex = useRestrictionStore((s) => s.toIndex);
  const kind = useRestrictionStore((s) => s.kind);
  const note = useRestrictionStore((s) => s.note);
  const isActive = useRestrictionStore((s) => s.isActive);
  const setLastError = useRestrictionStore((s) => s.setLastError);
  const setSaving = useRestrictionStore((s) => s.setSaving);

  const createMutation = useCreateRestrictionMutation(directionId ?? "");
  const updateMutation = useUpdateRestrictionMutation(directionId ?? "");
  const saving = createMutation.isPending || updateMutation.isPending;

  useEffect(() => {
    setSaving(saving);
  }, [saving, setSaving]);

  const saveRestriction = async (
    baseVersion: number,
  ): Promise<RestrictionSaveOutcome> => {
    if (!editing || !dirty) return { ok: true, directionVersion: baseVersion };
    if (directionId === null) {
      setLastError("Open a direction before saving restrictions.");
      return { ok: false };
    }
    if (fromIndex === null || toIndex === null) {
      setLastError("Pick both restriction points on the route.");
      return { ok: false };
    }
    if (fromIndex === toIndex) {
      setLastError("Pick two different vertices for the restriction.");
      return { ok: false };
    }

    const payload = {
      base_version: baseVersion,
      from_coord_index: fromIndex,
      to_coord_index: toIndex,
      kind,
      detour_id: detourId,
      note: note.trim() === "" ? null : note.trim(),
    };
    // R5 / RA-18: a save that lands after the operator moved on must not
    // overwrite the newer draft. Compare the whole draft identity, not just the
    // selection: a create has no id, and starting a new range also has none.
    const savingDraft = {
      editing,
      selectedId,
      fromIndex,
      toIndex,
      kind,
      detourId,
      note,
    };
    const stillSameDraft = () => {
      const live = useRestrictionStore.getState();
      return (
        live.editing === savingDraft.editing &&
        live.selectedId === savingDraft.selectedId &&
        live.fromIndex === savingDraft.fromIndex &&
        live.toIndex === savingDraft.toIndex &&
        live.kind === savingDraft.kind &&
        live.detourId === savingDraft.detourId &&
        live.note === savingDraft.note
      );
    };
    setLastError(null);
    try {
      const saved = selectedId
        ? await updateMutation.mutateAsync({
            restrictionId: selectedId,
            patch: { ...payload, is_active: isActive },
          })
        : await createMutation.mutateAsync(payload);
      if (stillSameDraft()) {
        useRestrictionStore.getState().markSaved(saved);
      }
      return {
        ok: true,
        directionVersion: saved.direction_version ?? baseVersion,
      };
    } catch (error) {
      setLastError(
        error instanceof Error ? error.message : "Restriction save failed.",
      );
      return { ok: false };
    }
  };

  return { saveRestriction };
}
