import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  SaveDetourPayload,
  UpdateDetourPayload,
} from "@/features/routes/routesApi";
import {
  useCreateDetourMutation,
  useUpdateDetourMutation,
} from "@/features/routes/useRouteQueries";
import { useAuth } from "@/features/auth/auth";
import { ApiError } from "@/lib/api";
import { usePlottingStore } from "@/features/routes/workspace/plotting";
import { routeKeys } from "@/lib/queryKeys";
import {
  detourDraft,
  detourEditor,
  detourEditorId,
  detourFromWire,
  markDetourSaved,
  openSession,
  setDetourDeleted,
  setDetourError,
  setDetourSaving,
  useSessionStore,
  validateDetourDraft,
  type Detour,
  type DetourDraft,
  type DetourSavePayload,
} from "@/features/routes/workspace/editing";
import { clearDetourSessionDraft } from "./detourDraft";

/** What the detour half of a save did: the Direction Version it leaves behind. */
export type DetourSaveOutcome =
  | {
      ok: true;
      directionVersion: number;
      /** RA-10: ranges on this detour that the loop move invalidated. */
      restrictionWarnings?: string[];
    }
  | { ok: false; conflictVersion?: number };

/** The editor a save belongs to: Direction, draft and saved detour identity. */
type SaveIdentity = {
  directionId: string;
  editorId: number;
  editId: string | null;
};

function buildEditPatch(
  payload: DetourSavePayload,
  baseline: Detour,
  isActive: boolean,
): Omit<UpdateDetourPayload, "base_version"> | null {
  const patch: Omit<UpdateDetourPayload, "base_version"> = {};
  if (payload.label !== baseline.label) patch.label = payload.label;
  if ((payload.commuter_instruction ?? "") !== baseline.commuterInstruction) {
    patch.commuter_instruction = payload.commuter_instruction;
  }
  if ((payload.driver_instruction ?? null) !== baseline.driverInstruction) {
    patch.driver_instruction = payload.driver_instruction ?? null;
  }
  const loopChanged =
    JSON.stringify(payload.detour_polyline.coordinates) !==
    JSON.stringify(baseline.polyline.coordinates);
  const entryChanged =
    JSON.stringify(payload.entry.coordinates) !==
    JSON.stringify(baseline.entry);
  const exitChanged =
    JSON.stringify(payload.exit.coordinates) !== JSON.stringify(baseline.exit);
  if (loopChanged || entryChanged || exitChanged) {
    patch.detour_polyline = payload.detour_polyline;
    patch.entry = payload.entry;
    patch.exit = payload.exit;
    patch.additional_distance_meters = payload.additional_distance_meters;
  }
  const stopsChanged =
    JSON.stringify(payload.detour_stops) !==
    JSON.stringify(
      baseline.stops.map((stop) => ({
        detour_stop_id: stop.id.value,
        name: stop.name,
        location: { type: "Point" as const, coordinates: stop.location },
        type: stop.type,
        is_guaranteed_service: stop.isGuaranteedService,
        landmark_hint: stop.landmarkHint,
        notes: stop.notes,
      })),
    );
  if (stopsChanged) patch.detour_stops = [...payload.detour_stops];
  if (isActive !== baseline.isActive) patch.is_active = isActive;
  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * The universal save's detour half. The right rail no longer owns a Save
 * button; the workspace Save calls this after validating the same draft the
 * panel edits. A successful save commits the saved detour into the session
 * document (the transaction closes) and clears its draft.
 */
export function useDetourSave() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const directionId = useSessionStore(
    (state) => openSession(state.session)?.documentId ?? null,
  );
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
    setDetourSaving(saving);
  }, [saving]);

  /** M-1: true while the session still shows the editor this save started from. */
  const ownsEditor = (expected: SaveIdentity) => {
    const view = detourEditor();
    const session = openSession(useSessionStore.getState().session);
    return (
      view !== null &&
      session !== null &&
      session.documentId === expected.directionId &&
      detourEditorId() === expected.editorId
    );
  };

  const finishAfterSave = (
    expected: SaveIdentity,
    detour: Detour,
    directionVersion: number,
  ) => {
    const sameSession = ownsEditor(expected);
    // R6/M-2: only the session that still owns the editor may clear its draft.
    if (sameSession && userId) {
      clearDetourSessionDraft(userId, expected.directionId, expected.editId);
    }
    if (!sameSession) return;
    markDetourSaved(detour, directionVersion);
  };

  const validate = (draft: DetourDraft | null) => {
    const session = openSession(useSessionStore.getState().session);
    if (!session) {
      return {
        ok: false as const,
        reason: "The detour editor is not open.",
      };
    }
    return validateDetourDraft(draft, {
      basePolyline: session.working.polyline,
      existingLabels: session.working.detours.map(
        (candidate) => candidate.label,
      ),
    });
  };

  const saveDetour = async (
    baseVersion: number,
  ): Promise<DetourSaveOutcome> => {
    const view = detourEditor();
    if (!view || !view.dirty) {
      return { ok: true, directionVersion: baseVersion };
    }
    setWrites((count) => count + 1);
    try {
      return await runDetourSave(baseVersion, view);
    } finally {
      setWrites((count) => count - 1);
    }
  };

  const runDetourSave = async (
    baseVersion: number,
    view: NonNullable<ReturnType<typeof detourEditor>>,
  ): Promise<DetourSaveOutcome> => {
    const session = openSession(useSessionStore.getState().session);
    if (!session) return { ok: true, directionVersion: baseVersion };
    // M-1: capture the editor before the request. A failure that lands after
    // the operator moved to another detour must not write onto the new one.
    const expected: SaveIdentity = {
      directionId: session.documentId,
      editorId: detourEditorId(),
      editId: view.editDetourId?.value ?? null,
    };
    // D5: the editor belongs to the Direction it opened on. If the workspace
    // moved, refuse rather than write the old Direction under the new Route.
    const liveDirectionId = usePlottingStore.getState().directionId;
    if (expected.directionId !== liveDirectionId) {
      if (ownsEditor(expected)) {
        setDetourError(
          "The route changed while this detour was open — reopen the detour.",
        );
      }
      return { ok: false };
    }

    const draft = detourDraft();
    if (expected.editId !== null && draft?.baseline) {
      const result = validate(draft);
      if (!result.ok) {
        if (ownsEditor(expected)) setDetourError(result.reason);
        return { ok: false };
      }
      const patch = buildEditPatch(
        result.payload,
        draft.baseline,
        view.isActive,
      );
      // A dirty draft that validates back to the baseline is already saved;
      // do not block the route half of the universal save.
      if (!patch) return { ok: true, directionVersion: baseVersion };
      try {
        const saved = await updateMutation.mutateAsync({
          detourId: expected.editId,
          patch: { ...patch, base_version: baseVersion },
        });
        await queryClient.invalidateQueries({
          queryKey: routeKeys.detours(expected.directionId),
        });
        const directionVersion = saved.direction_version ?? baseVersion;
        finishAfterSave(expected, detourFromWire(saved), directionVersion);
        return {
          ok: true,
          directionVersion,
          restrictionWarnings: saved.restriction_warnings ?? [],
        };
      } catch (error) {
        // D6: the detour was deleted by another Administrator. Surface an
        // actionable state instead of repeating the 404 on every save.
        if (error instanceof ApiError && error.code === "NOT_FOUND") {
          if (ownsEditor(expected)) {
            setDetourDeleted(true);
            setDetourError(null);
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
          setDetourError(
            error instanceof Error ? error.message : "Save failed.",
          );
        }
        return { ok: false };
      }
    }

    const result = validate(draft);
    if (!result.ok) {
      if (ownsEditor(expected)) setDetourError(result.reason);
      return { ok: false };
    }
    try {
      const saved = await createMutation.mutateAsync({
        ...(result.payload as SaveDetourPayload),
        base_version: baseVersion,
      });
      await queryClient.invalidateQueries({
        queryKey: routeKeys.detours(expected.directionId),
      });
      const directionVersion = saved.direction_version ?? baseVersion;
      finishAfterSave(expected, detourFromWire(saved), directionVersion);
      return {
        ok: true,
        directionVersion,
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
        setDetourError(error instanceof Error ? error.message : "Save failed.");
      }
      return { ok: false };
    }
  };

  return { saveDetour };
}
