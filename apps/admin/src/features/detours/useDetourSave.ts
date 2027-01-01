import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { UpdateDetourPayload } from "@/features/routes/routesApi";
import {
  useCreateDetourMutation,
  useUpdateDetourMutation,
} from "@/features/routes/useRouteQueries";
import { useAuth } from "@/features/auth/auth";
import { ApiError } from "@/lib/api";
import { clearDetourDraft, clearDetourDraftFor } from "@/lib/draft";
import { usePlottingStore } from "@/lib/plottingStore";
import { routeKeys } from "@/lib/queryKeys";
import { useDetourStore } from "./detourStore";

/** What the detour half of a save did: the Direction Version it leaves behind. */
export type DetourSaveOutcome =
  | {
      ok: true;
      directionVersion: number;
      /** RA-10: ranges on this detour that the loop move invalidated. */
      restrictionWarnings?: string[];
    }
  | { ok: false; conflictVersion?: number };

/** The editor a save belongs to: Direction, saved detour (null while new), session. */
type SaveIdentity = {
  directionId: string;
  detourId: string | null;
  sessionId: number;
};

/**
 * The universal save's detour half. The right rail no longer owns a Save
 * button; the workspace Save calls this after validating the same draft the
 * panel edits. A successful save closes the detour and clears its draft.
 */
export function useDetourSave() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const target = useDetourStore((s) => s.target);
  const open = useDetourStore((s) => s.open);
  const touched = useDetourStore((s) => s.touched);
  const editDetourId = useDetourStore((s) => s.editDetourId);
  const editBaseline = useDetourStore((s) => s.editBaseline);
  const draftSessionId = useDetourStore((s) => s.draftSessionId);
  const isActive = useDetourStore((s) => s.isActive);
  const validateSave = useDetourStore((s) => s.validateSave);
  const setLastError = useDetourStore((s) => s.setLastError);

  const directionId = target?.directionId ?? null;
  const createMutation = useCreateDetourMutation(directionId ?? "");
  const updateMutation = useUpdateDetourMutation(directionId ?? "");
  const queryClient = useQueryClient();
  // L-16: these observers are keyed by the live Direction. A switch would read
  // them as "not pending" while the write they started is still in flight, so
  // the write holds the gate itself until it settles.
  const [writes, setWrites] = useState(0);
  const saving =
    createMutation.isPending || updateMutation.isPending || writes > 0;

  useEffect(() => {
    useDetourStore.getState().setSaving(saving);
  }, [saving]);

  /**
   * M-1: true while the store still shows the editor this save started from.
   * Every write after the first `await` (error, deleted, close, draft clear)
   * must prove it still owns the editor; a newer session may be on screen.
   */
  const ownsEditor = (expected: SaveIdentity) => {
    const live = useDetourStore.getState();
    return (
      live.target?.directionId === expected.directionId &&
      live.editDetourId === expected.detourId &&
      live.draftSessionId === expected.sessionId
    );
  };

  const closeAfterSave = (expected: SaveIdentity) => {
    const live = useDetourStore.getState();
    // R4/M-1: two new detours on the same Direction share `editDetourId ===
    // null`, and a saved detour can be reopened while its earlier save is still
    // in flight. The session id is what tells the save's own editor from a
    // newer one.
    const sameSession = ownsEditor(expected);
    if (sameSession && userId) {
      // R6/M-2: only the session that still owns the editor may clear its
      // draft. A per-detour key is unique per detour, not per session: a newer
      // editor on the same detour must keep the backup it has been writing.
      if (expected.detourId) {
        clearDetourDraftFor(userId, expected.directionId, expected.detourId);
      } else {
        clearDetourDraft(userId, expected.directionId);
      }
    }
    if (!sameSession) return;
    live.close();
  };

  const buildEditPatch = (
    baseline: NonNullable<typeof editBaseline>,
    expected: SaveIdentity,
  ): Omit<UpdateDetourPayload, "base_version"> | null => {
    const result = validateSave();
    if (!result.ok) {
      if (ownsEditor(expected)) setLastError(result.reason);
      return null;
    }
    const payload = result.payload;
    const patch: Omit<UpdateDetourPayload, "base_version"> = {};
    if (payload.label !== baseline.label) patch.label = payload.label;
    if (payload.commuter_instruction !== baseline.commuter_instruction) {
      patch.commuter_instruction = payload.commuter_instruction;
    }
    if ((payload.driver_instruction ?? null) !== baseline.driver_instruction) {
      patch.driver_instruction = payload.driver_instruction ?? null;
    }
    const loopChanged =
      JSON.stringify(payload.detour_polyline.coordinates) !==
      JSON.stringify(baseline.detour_polyline.coordinates);
    const entryChanged =
      JSON.stringify(payload.entry.coordinates) !==
      JSON.stringify(baseline.entry.coordinates);
    const exitChanged =
      JSON.stringify(payload.exit.coordinates) !==
      JSON.stringify(baseline.exit.coordinates);
    if (loopChanged || entryChanged || exitChanged) {
      patch.detour_polyline = payload.detour_polyline;
      patch.entry = payload.entry;
      patch.exit = payload.exit;
      patch.additional_distance_meters = payload.additional_distance_meters;
    }
    const stopsChanged =
      JSON.stringify(payload.detour_stops) !==
      JSON.stringify(
        baseline.detour_stops.map(
          ({
            detour_stop_id,
            name,
            location,
            type,
            is_guaranteed_service,
            landmark_hint,
            notes,
          }) => ({
            detour_stop_id,
            name,
            location,
            type,
            is_guaranteed_service,
            landmark_hint,
            notes,
          }),
        ),
      );
    if (stopsChanged) patch.detour_stops = payload.detour_stops;
    if (isActive !== baseline.is_active) patch.is_active = isActive;
    return Object.keys(patch).length > 0 ? patch : null;
  };

  const saveDetour = async (
    baseVersion: number,
  ): Promise<DetourSaveOutcome> => {
    if (!open || !target || !touched) {
      return { ok: true, directionVersion: baseVersion };
    }
    setWrites((count) => count + 1);
    try {
      return await runDetourSave(baseVersion);
    } finally {
      setWrites((count) => count - 1);
    }
  };

  const runDetourSave = async (
    baseVersion: number,
  ): Promise<DetourSaveOutcome> => {
    if (!open || !target || !touched) {
      return { ok: true, directionVersion: baseVersion };
    }
    // M-1: capture the editor before the request. A failure that lands after
    // the operator moved to another detour must not write onto the new one.
    const expected: SaveIdentity = {
      directionId: target.directionId,
      detourId: editDetourId,
      sessionId: draftSessionId,
    };
    // D5: the editor belongs to the Direction it opened on. If the workspace
    // moved, refuse rather than write the old Direction under the new Route.
    const liveDirectionId = usePlottingStore.getState().directionId;
    if (target.directionId !== liveDirectionId) {
      if (ownsEditor(expected)) {
        setLastError(
          "The route changed while this detour was open — reopen the detour.",
        );
      }
      return { ok: false };
    }

    if (editDetourId && editBaseline) {
      const patch = buildEditPatch(editBaseline, expected);
      // A touched draft that validates back to the baseline is already saved;
      // do not block the route half of the universal save.
      if (!patch) return { ok: true, directionVersion: baseVersion };
      try {
        const saved = await updateMutation.mutateAsync({
          detourId: editDetourId,
          patch: { ...patch, base_version: baseVersion },
        });
        await queryClient.invalidateQueries({
          queryKey: routeKeys.detours(target.directionId),
        });
        closeAfterSave(expected);
        return {
          ok: true,
          directionVersion: saved.direction_version ?? baseVersion,
          restrictionWarnings: saved.restriction_warnings ?? [],
        };
      } catch (error) {
        // D6: the detour was deleted by another Administrator. Surface an
        // actionable state instead of repeating the 404 on every save.
        if (error instanceof ApiError && error.code === "NOT_FOUND") {
          if (ownsEditor(expected)) {
            useDetourStore.getState().setDeleted(true);
            useDetourStore.getState().setLastError(null);
          }
          return { ok: false };
        }
        if (
          error instanceof ApiError &&
          error.code === "VERSION_CONFLICT" &&
          error.currentVersion != null
        ) {
          return { ok: false, conflictVersion: error.currentVersion };
        }
        if (ownsEditor(expected)) {
          setLastError(error instanceof Error ? error.message : "Save failed.");
        }
        return { ok: false };
      }
    }

    const result = validateSave();
    if (!result.ok) {
      if (ownsEditor(expected)) setLastError(result.reason);
      return { ok: false };
    }
    try {
      const saved = await createMutation.mutateAsync({
        ...result.payload,
        base_version: baseVersion,
      });
      await queryClient.invalidateQueries({
        queryKey: routeKeys.detours(target.directionId),
      });
      closeAfterSave(expected);
      return {
        ok: true,
        directionVersion: saved.direction_version ?? baseVersion,
        // A create response carries no restriction warnings (only an update does).
        restrictionWarnings: [],
      };
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.code === "VERSION_CONFLICT" &&
        error.currentVersion != null
      ) {
        return { ok: false, conflictVersion: error.currentVersion };
      }
      if (ownsEditor(expected)) {
        setLastError(error instanceof Error ? error.message : "Save failed.");
      }
      return { ok: false };
    }
  };

  return { saveDetour };
}
