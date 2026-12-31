import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useParams, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { ApiError } from "@/lib/api";
import { registerWorkspaceBridge } from "@/lib/workspaceBridge";
import {
  bindSnapFetcher,
  cancelPendingSnap,
  deriveUiState,
  usePlottingStore,
  type RouteMetaDraft,
  type SnapState,
  type WorkspaceUiState,
} from "@/lib/plottingStore";
import { clearSelection } from "@/lib/selection";
import {
  clearDraft,
  createDebouncedDraftWriter,
  DRAFT_SCHEMA_VERSION,
  listDrafts,
  loadDraft,
} from "@/lib/draft";
import { writesDraft } from "@/lib/capabilities";
import { useAuth } from "@/features/auth/auth";
import { useCapabilities } from "@/features/auth/useCapabilities";
import { useDetourStore } from "@/features/detours/detourStore";
import { useDetourPreviewStore } from "@/features/detours/detourPreviewStore";
import { useDetourSave } from "@/features/detours/useDetourSave";
import { useRestrictionStore } from "@/features/restrictions/restrictionStore";
import { useRestrictionSave } from "@/features/restrictions/useRestrictionSave";
import type { DraftBase, DraftPayload, DraftSummary } from "@/lib/draft";
import type { DraftStop } from "@/lib/plottingStore";
import { connectionsFromStops } from "@/lib/connections";
import type {
  DirectionEntity,
  DirectionSaveResult,
  RouteDetail,
} from "@/features/routes/routesApi";
import { getRoute, snapPreview } from "@/features/routes/routesApi";
import { toDraftStops } from "@/features/routes/stopPayload";
import {
  isRouteMetaDirty,
  runSaveCycle,
  type SaveCycleSnapshot,
  type SaveCycleStoreState,
  type SaveOutcome,
  type SaveRebase,
} from "./saveCycle";
import {
  mergeSnapshots,
  carryChoices,
  resolveMerge,
  resolveMeta,
  type MergeChoices,
  type MergeOutcome,
} from "@/lib/merge";
import {
  anchorsToStops,
  baseSnapshot,
  draftSnapshot,
  entityToDraftStop,
  fieldsToRouteMeta,
  polylinePair,
  routeMetaFromRoute,
  serverSnapshot,
} from "@/features/routes/conflict/mergeInputs";
import { ConflictResolverDialog } from "@/features/routes/conflict/ConflictResolverDialog";
import { DeletedDirectionDialog } from "@/features/routes/conflict/DeletedDirectionDialog";
import {
  buildConflictPreview,
  listChanges,
  mergeInvalidatesPath,
  summarizeMerge,
  type ChangeEntry,
  type MergeSummary,
} from "@/lib/conflictPreview";
import type { MergeSnapshot } from "@/lib/merge";
import { queryClient } from "@/lib/queryClient";
import { routeKeys } from "@/lib/queryKeys";
import { ROUTE_COLORS } from "@/features/routes/routeColors";
import {
  useReplaceDirectionMutation,
  useRouteQuery,
  useRoutesQuery,
  useSaveDirectionMutation,
  useUpdateRouteMutation,
} from "@/features/routes/useRouteQueries";
import { LeaveConfirmDialog } from "@/features/routes/dialogs/LeaveConfirmDialog";
import { LoadLatestDialog } from "@/features/routes/dialogs/LoadLatestDialog";
import { NavConfirmDialog } from "@/features/routes/dialogs/NavConfirmDialog";
import { NewRouteDialog } from "@/features/routes/NewRouteDialog";

/** How long the transient status notices stay visible before auto-dismissing
 *  (the "Saved just now" lifecycle plate and the "Draft restored"
 *  confirmation). 4 s matches the sonner toast default. */
const STATUS_NOTICE_MS = 4_000;

/** H4: value equality for the metadata draft, so a refetch can be told apart
 *  from a local edit without comparing against the (possibly newer) query. */
function sameRouteMeta(
  a: RouteMetaDraft | null,
  b: RouteMetaDraft | null,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.name === b.name &&
    a.shortName === b.shortName &&
    a.color === b.color &&
    a.isActive === b.isActive &&
    (a.fareConfigId ?? null) === (b.fareConfigId ?? null)
  );
}

interface RouteWorkspaceValue {
  /** The derived four-state machine (empty / overview / focus / edit). */
  uiState: WorkspaceUiState;
  hasRoute: boolean;
  showSave: boolean;
  saving: boolean;
  snap: SnapState;
  showSnapWarning: boolean;
  /** The Account's Drafts, newest first (the restore surface is a list). */
  draftOffers: DraftSummary[];
  /** A save conflict is active. */
  conflict: boolean;
  /** Who last wrote the Direction (ADR-0025), when recorded. */
  conflictOwner: string | null;
  /** A save just completed — transient "Saved just now" notice. */
  justSaved: boolean;
  /** A draft was just restored — transient confirmation. */
  draftRestored: boolean;
  /** Open the "create route" dialog (left-column / empty-state CTA). */
  openNewRoute: () => void;
  /** True while a workspace-owned dialog is open (Esc defers to it). */
  anyDialogOpen: boolean;
  /** Esc / Back — leave the editor (styled confirm when dirty). */
  requestCloseEdit: (after?: () => void) => void;
  /** Single consolidated save: plotting draft then route metadata. */
  saveAll: () => Promise<void>;
  restoreDraft: (entry: DraftSummary) => void;
  discardDraft: (entry: DraftSummary) => void;
  /** Which half of the save succeeded before a conflict (null when neither). */
  /** Which half a conflict left unsaved: `metadata` means the Direction
   *  itself was saved first. `null` means nothing was written, so the banner
   *  must not claim the Direction was saved (W7). */
  saveHalf: "metadata" | null;
  /** Ranges that no longer match the saved Direction path (W12). */
  restrictionWarnings: string[];
  onLoadLatest: () => void;
  onDismissConflict: () => void;
  onDismissRestrictionWarnings: () => void;
}

const RouteWorkspaceContext = createContext<RouteWorkspaceValue | null>(null);

/**
 * Owns the RouteWorkspace orchestration — route queries, the four-state
 * derivation, draft persistence (FR-014), the save/draft/conflict lifecycle,
 * the unsaved-changes navigation guards, and the styled dialogs (FR-007).
 * The page consumes a stable `useRouteWorkspace()` API instead of hosting
 * this logic inline, so the page stays a thin assembly and the behavior is
 * testable in isolation.
 */
export function RouteWorkspaceProvider({ children }: { children: ReactNode }) {
  const { routeId: routeParam } = useParams<{ routeId: string }>();
  const navigate = useNavigate();
  // The Draft lifecycle is a write to the admin's unsaved work, so a read-only
  // Account neither writes it nor is offered a restore (ticket #47: an existing
  // Draft is left untouched). See `lib/capabilities`.
  const capabilities = useCapabilities();
  const canWriteDraft = writesDraft(capabilities);
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const routeId = usePlottingStore((s) => s.routeId);
  const directionId = usePlottingStore((s) => s.directionId);
  const focusedRouteId = usePlottingStore((s) => s.focusedRouteId);
  const snap = usePlottingStore((s) => s.snap);
  const draftDirty = usePlottingStore((s) => s.draftDirty);
  const detourTouched = useDetourStore((s) => s.open && s.touched);
  const restrictionDirty = useRestrictionStore((s) => s.editing && s.dirty);
  const { saveDetour } = useDetourSave();
  const { saveRestriction } = useRestrictionSave();
  const routeMeta = usePlottingStore((s) => s.routeMeta);
  const saving = usePlottingStore((s) => s.saving);
  const conflictPreview = usePlottingStore((s) => s.conflictPreview);

  const [newRouteOpen, setNewRouteOpen] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [draftOffers, setDraftOffers] = useState<DraftSummary[]>([]);
  const [conflictSession, setConflictSession] = useState<{
    outcome: MergeOutcome;
    route: RouteDetail;
    direction: DirectionEntity;
    names: Record<string, string>;
    summary: MergeSummary;
    changes: ChangeEntry[];
    mine: MergeSnapshot;
    theirs: MergeSnapshot;
    base: MergeSnapshot;
  } | null>(null);
  const [deletedSession, setDeletedSession] = useState<{
    routeExists: boolean;
    routeName: string;
  } | null>(null);
  const [saveHalf, setSaveHalf] = useState<"metadata" | null>(null);
  /** W12: warnings survive the toast so the stale ranges stay named. */
  const [restrictionWarnings, setRestrictionWarnings] = useState<string[]>([]);
  /** W10: one Save at a time, regardless of how the shot was fired. */
  const saveInFlightRef = useRef(false);
  const lastChoicesRef = useRef<MergeChoices>({});
  const [justSaved, setJustSaved] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [loadLatestOpen, setLoadLatestOpen] = useState(false);
  const [navConfirmOpen, setNavConfirmOpen] = useState(false);

  const routeQuery = useRouteQuery(routeId);
  const routesQuery = useRoutesQuery();

  const routes = useMemo(() => routesQuery.data ?? [], [routesQuery.data]);
  const routesLoaded = !routesQuery.isLoading && !routesQuery.isError;

  // --- The four-state machine (pure selector; contract §2) ---
  const uiState = deriveUiState({
    loaded: routesLoaded,
    routeCount: routes.length,
    routeId,
    focusedRouteId,
  });

  // --- Navigation side effects (WP8) ---
  // Capture where an edit began: a focus plate click starts an edit with the
  // route still focused, so Back can return there (N5).
  useEffect(() => {
    return usePlottingStore.subscribe((state, previous) => {
      if (previous.routeId === null && state.routeId !== null) {
        editOriginRef.current = {
          routeId: state.routeId,
          focused: previous.focusedRouteId === state.routeId,
        };
      }
    });
  }, []);

  // D5: the detour editor targets one Direction. A Route switch must close it
  // rather than leave a save pointed at the previous Route. The restriction
  // editor is re-scoped the same way (R3).
  useEffect(() => {
    const previous = previousRouteRef.current;
    previousRouteRef.current = routeId;
    if (previous === routeId) return;
    if (useDetourStore.getState().open) useDetourStore.getState().close();
    // RA-06: a preview pins one saved alternative; it cannot outlive the Route
    // whose Direction it belongs to.
    useDetourPreviewStore.getState().hide();
    useRestrictionStore.getState().exit();
    // H3/H4/M1: every conflict artefact and frozen base belongs to the Route
    // that produced it. Carrying any of them across a switch lets Apply merge
    // Route A's work into Route B, or sends A's metadata version to B.
    setConflictSession(null);
    setDeletedSession(null);
    setSaveHalf(null);
    setRestrictionWarnings([]);
    setConflict(false);
    usePlottingStore.getState().setConflictPreview(null);
    metaVersionRef.current = null;
    baseMetaVersionRef.current = null;
    baseMetaRef.current = null;
    baseRef.current = null;
    baseSeedKeyRef.current = null;
    // N5: Back out of an edit returns to the focus it started from.
    const origin = editOriginRef.current;
    if (routeId === null && origin && origin.routeId === previous) {
      editOriginRef.current = null;
      if (
        origin.focused &&
        routes.some((route) => route.route_id === origin.routeId)
      ) {
        usePlottingStore.getState().setFocusedRouteId(origin.routeId);
      }
    }
  }, [routeId, routes]);

  // N5: a focused Route that disappeared (deleted here or elsewhere) must not
  // leave a plate pointing at nothing.
  useEffect(() => {
    if (!focusedRouteId || !routesLoaded) return;
    if (!routes.some((route) => route.route_id === focusedRouteId)) {
      usePlottingStore.getState().setFocusedRouteId(null);
    }
  }, [focusedRouteId, routes, routesLoaded]);

  // URL param seeds the store; the store then owns the transition. The URL
  // follows it below, so refresh and copied links identify the editing screen.
  // N3: the ref is cleared synchronously before a confirmed navigation, so the
  // patched history below cannot intercept the navigation it just approved.
  const pendingAfterLeaveRef = useRef<(() => void) | null>(null);
  const bypassGuardRef = useRef(false);
  const urlChangeRef = useRef(false);
  const pendingUrlTargetRef = useRef<string | null>(null);
  const previousRouteRef = useRef<string | null>(routeId);
  const editOriginRef = useRef<{ routeId: string; focused: boolean } | null>(
    null,
  );
  const closeEdit = (after?: () => void) => {
    usePlottingStore.getState().openRoute(null);
    after?.();
  };
  const requestCloseEdit = (after?: () => void) => {
    if (showSave) {
      pendingAfterLeaveRef.current = after ?? null;
      setLeaveConfirmOpen(true);
      return;
    }
    closeEdit(after);
  };
  const confirmLeaveEdit = () => {
    const after = pendingAfterLeaveRef.current;
    pendingAfterLeaveRef.current = null;
    setLeaveConfirmOpen(false);
    // N3: `after` often navigates in this same tick. The render that would set
    // `dirtyRef` has not happened yet, so clear it now — one confirmation must
    // produce exactly one navigation.
    dirtyRef.current = false;
    closeEdit(after ?? undefined);
  };

  // The bridge is registered once per navigation context; the ref keeps the
  // latest guard (and its `showSave`) without re-registering every render.
  const requestCloseEditRef = useRef(requestCloseEdit);
  requestCloseEditRef.current = requestCloseEdit;

  // Bind the snap network call once (the store owns the debounce orchestration).
  useEffect(() => {
    bindSnapFetcher((coordinates) => snapPreview(coordinates));
    return () => {
      bindSnapFetcher(null);
      // Never let a debounced snap timer fire after unmount (snapFetcher is
      // null by then) — a stray fetch would reject unhandled.
      cancelPendingSnap();
    };
  }, []);

  // --- FR-014 / M2c: the Account's client-local Drafts (24 h TTL) ---
  const draftWriterRef = useRef<ReturnType<
    typeof createDebouncedDraftWriter
  > | null>(null);
  // The ancestor a three-way merge needs: the last known loaded state + Version.
  const baseRef = useRef<DraftBase | null>(null);
  const baseMetaRef = useRef<DraftBase["routeMeta"]>(null);
  /** H4/H2: the Route Version the metadata half was read at. Kept separate
   *  from `baseRef.version` (the Direction Version) so a remote metadata edit
   *  cannot be silently overwritten with the refetched version. */
  const baseMetaVersionRef = useRef<number | null>(null);
  /** W5: the Route/Direction the frozen base belongs to. A new seed (or a
   *  merge) advances it; a cache refetch never does. */
  const baseSeedKeyRef = useRef<string | null>(null);
  // RA-24: the Route Version the next metadata write must send. A metadata
  // conflict records the server's current version here, so a retry re-bases
  // instead of resending the version that already lost.
  const metaVersionRef = useRef<number | null>(null);
  const pendingRestoreRef = useRef<DraftPayload | null>(null);
  // M-11: the route-visit epoch that asked for the pending restore, captured
  // right before opening the target.
  const pendingRestoreEpochRef = useRef<number | null>(null);
  const restoredRef = useRef<string | null>(null);

  // M-7: one definition of "the live draft differs from its base". The offer
  // filter and the restore guard must not disagree about whether work is at
  // risk.
  const isLiveDraftDirty = () => {
    const live = usePlottingStore.getState();
    const liveMeta =
      live.routeMeta !== null &&
      baseMetaRef.current !== null &&
      !sameRouteMeta(live.routeMeta, baseMetaRef.current);
    return live.draftDirty || liveMeta;
  };

  const refreshDrafts = () => {
    if (!userId || !canWriteDraft) {
      setDraftOffers([]);
      return;
    }
    // M6: suppress the live slot only while the live draft is actually dirty.
    // R1: an open-but-clean Route must still be offered its own saved draft,
    // or reopening after a reload silently strands the work until the TTL.
    const live = usePlottingStore.getState();
    const liveDirty = isLiveDraftDirty();
    setDraftOffers(
      listDrafts(userId).filter(
        (draft) =>
          !(
            liveDirty &&
            draft.routeId === live.routeId &&
            draft.directionId === live.directionId
          ),
      ),
    );
  };

  // Capture the loaded Route metadata as the metadata half of the base.
  // H4: a refetch is not a local edit. When the draft still equals the base,
  // follow the server and refresh the visible fields, so a colleague's change
  // does not turn into phantom dirty state. When the operator has edited the
  // fields, keep them (and the old base version), so the save conflicts instead
  // of silently overwriting the colleague's change.
  useEffect(() => {
    if (!routeQuery.data) return;
    // On a deep link the URL opens the Route *after* this effect would first
    // run, and the open resets the store. Seeding then would freeze the base
    // against a Route that is not open yet (and the next render would drop it).
    // Wait until the store has actually opened this Route.
    if (routeId !== routeQuery.data.route_id) return;
    const loaded = routeMetaFromRoute(routeQuery.data);
    const storeMeta = usePlottingStore.getState().routeMeta;
    const hasLocalEdits =
      storeMeta !== null &&
      baseMetaRef.current !== null &&
      !sameRouteMeta(storeMeta, baseMetaRef.current);
    if (hasLocalEdits) return;
    baseMetaRef.current = loaded;
    baseMetaVersionRef.current = routeQuery.data.version;
    if (storeMeta === null || !sameRouteMeta(storeMeta, loaded)) {
      usePlottingStore.getState().setRouteMeta(loaded);
    }
  }, [routeQuery.data, routeId]);

  // Persist the Draft whenever there are unsaved changes and a route is open.
  // The Draft is never sent to the server.
  useEffect(() => {
    if (!canWriteDraft || !userId) return;
    const writer = createDebouncedDraftWriter(userId);
    draftWriterRef.current = writer;

    const unsubscribe = usePlottingStore.subscribe((state, prevState) => {
      if (state.routeId === null) return;
      // W5: freeze the base once per seeded Route/Direction. A refetch may
      // replace the cached detail, but the version this Draft was loaded from
      // (and will be saved against) must not move under it. This runs before
      // the dirty check so a metadata-only Draft also has a base (M4).
      const seedKey = `${state.routeId}/${state.directionId}`;
      if (state.savedBaseline && baseSeedKeyRef.current !== seedKey) {
        baseSeedKeyRef.current = seedKey;
        baseRef.current = {
          // RA-01: the baseline carries its own version. Reading the live
          // query here could pair a refetched version with older content.
          version: state.savedBaseline.version ?? 0,
          stops: state.savedBaseline.stops,
          polyline: state.savedBaseline.polyline,
          // The ancestor is the metadata the Route was loaded with. Using the
          // live (possibly edited) draft here would hide a metadata-only change
          // from saveDraft's empty-draft check.
          routeMeta: baseMetaRef.current,
        };
      }

      // M4: route metadata is part of the Draft even when no stop changed.
      const metaChanged =
        state.routeMeta !== null &&
        baseMetaRef.current !== null &&
        !sameRouteMeta(state.routeMeta, baseMetaRef.current);
      const dirtyNow = state.draftDirty || metaChanged;
      const prevMetaChanged =
        prevState.routeMeta !== null &&
        baseMetaRef.current !== null &&
        !sameRouteMeta(prevState.routeMeta, baseMetaRef.current);
      // M-7: once this Route's own draft becomes dirty its saved slot must
      // stop being offered as restorable — the operator is already editing it.
      if (dirtyNow && !(prevState.draftDirty || prevMetaChanged)) {
        refreshDrafts();
      }
      if (dirtyNow) {
        writer.save({
          routeId: state.routeId,
          directionId: state.directionId,
          stops: state.stops,
          polyline: state.polyline,
          connections: state.connections,
          history: state.history,
          routeMeta: state.routeMeta,
          pathStopIds: state.pathStopIds,
          schemaVersion: DRAFT_SCHEMA_VERSION,
          base: baseRef.current,
        });
        return;
      }
      // Just became clean (undo back to the baseline / save / metadata reverted)
      // — drop the stored Draft so a stale copy is never offered again. N2: a
      // slot change (route switch / foreign restore) also turns the draft clean,
      // but that must never clear the slot the writer did not write.
      if (
        (prevState.draftDirty || prevMetaChanged) &&
        prevState.routeId === state.routeId &&
        prevState.directionId === state.directionId
      ) {
        clearDraft(userId, state.routeId, state.directionId);
        writer.cancel();
        refreshDrafts();
      }
    });

    // Flush a pending write before the tab goes away.
    const flush = () => writer.flush();
    window.addEventListener("beforeunload", flush);
    return () => {
      unsubscribe();
      window.removeEventListener("beforeunload", flush);
      writer.flush();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canWriteDraft, userId]);

  // Offer this Account's Drafts once the route and capabilities are known.
  useEffect(() => {
    if (!canWriteDraft) return;
    if (routeId === null || !routeQuery.data || !userId) return;
    refreshDrafts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeQuery.data, routeId, capabilities, canWriteDraft, userId]);

  // Auto-dismiss the transient status notices ("Saved just now" after a save,
  // "Draft restored" after a restore) — no manual dismissal (US4 refinement).
  useEffect(() => {
    if (!justSaved && !draftRestored) return;
    const t = window.setTimeout(() => {
      setJustSaved(false);
      setDraftRestored(false);
    }, STATUS_NOTICE_MS);
    return () => window.clearTimeout(t);
  }, [justSaved, draftRestored]);

  const applyDraft = (draft: DraftPayload) => {
    if (!userId) return;
    restoredRef.current = `${draft.routeId}/${draft.directionId}`;
    baseRef.current = draft.base;
    // W5: the restored draft's base is the frozen ancestor; mark the seed key
    // so the subscription never re-derives it from a later cache refresh.
    baseSeedKeyRef.current = `${draft.routeId}/${draft.directionId}`;
    if (draft.base?.routeMeta) baseMetaRef.current = draft.base.routeMeta;
    usePlottingStore.getState().restoreDraft(draft);
    clearDraft(userId, draft.routeId, draft.directionId);
    refreshDrafts();
    setDraftRestored(true);
  };

  const restoreDraft = (entry: DraftSummary) => {
    if (!userId) return;
    const draft = loadDraft(userId, entry.routeId, entry.directionId);
    if (!draft) {
      refreshDrafts();
      return;
    }
    if (entry.routeId !== routeId) {
      // Another route's Draft: open that route, restore once it has loaded.
      // N2: that is still a leave, so the outgoing Draft must meet the same
      // confirmation; its writer flushes only after the guard says yes.
      pendingRestoreRef.current = draft;
      if (showSave) {
        requestCloseEdit(() => {
          // M-11: capture the visit after the leave sequence has closed the
          // outgoing Route; the open below must be its next epoch.
          pendingRestoreEpochRef.current =
            usePlottingStore.getState().routeVisit;
          usePlottingStore.getState().openRoute(entry.routeId);
        });
        return;
      }
      pendingRestoreEpochRef.current = usePlottingStore.getState().routeVisit;
      usePlottingStore.getState().openRoute(entry.routeId);
      return;
    }
    // M-7: offers are filtered while the live draft is dirty, but a stale
    // offer (or a direct call) must never replace work that is not saved.
    if (isLiveDraftDirty()) {
      toast("Save or discard the current edits before restoring this draft.");
      return;
    }
    applyDraft(draft);
  };

  // Restore a Draft that lives on another route, after that route has loaded.
  useEffect(() => {
    const pending = pendingRestoreRef.current;
    if (!pending || !routeQuery.data) return;
    if (routeQuery.data.route_id !== pending.routeId) return;
    const requestedEpoch = pendingRestoreEpochRef.current;
    // M-11: adopt only on the visit that asked for it. If the operator moved
    // again, or edited the target before its detail arrived, the saved draft
    // stays in storage instead of overwriting the live work.
    if (
      routeId !== pending.routeId ||
      requestedEpoch === null ||
      usePlottingStore.getState().routeVisit !== requestedEpoch + 1 ||
      isLiveDraftDirty()
    ) {
      pendingRestoreRef.current = null;
      pendingRestoreEpochRef.current = null;
      return;
    }
    pendingRestoreRef.current = null;
    pendingRestoreEpochRef.current = null;
    const t = window.setTimeout(() => applyDraft(pending), 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeQuery.data, routeId]);

  const discardDraft = (entry: DraftSummary) => {
    if (!userId) return;
    clearDraft(userId, entry.routeId, entry.directionId);
    restoredRef.current = `${entry.routeId}/${entry.directionId}`;
    // M6: the writer is account-scoped. Cancelling it here would also drop the
    // pending autosave of the Route the operator is working on right now.
    refreshDrafts();
  };

  // --- Save Conflict (ADR-0020 §3-5, ticket #55) ---
  const rememberNames = (
    direction: DirectionEntity,
    mine: readonly DraftStop[],
  ): Record<string, string> => {
    const names: Record<string, string> = {};
    for (const stop of [...direction.stops, ...mine]) {
      for (const who of [stop.created_by, stop.updated_by]) {
        if (who) names[who.userId] = who.name;
      }
    }
    return names;
  };

  const applyMerged = (
    session: {
      outcome: MergeOutcome;
      route: RouteDetail;
      direction: DirectionEntity;
      base: MergeSnapshot;
      summary: MergeSummary;
    },
    choices: MergeChoices,
    notice?: string,
  ) => {
    lastChoicesRef.current = choices;
    const store = usePlottingStore.getState();
    // H3: the resolver can outlive the Route that produced it. Never write the
    // old session's stops/version into whatever Route is open now.
    if (
      session.route.route_id !== store.routeId ||
      session.direction.direction_id !== store.directionId
    ) {
      setConflictSession(null);
      setConflict(false);
      usePlottingStore.getState().setConflictPreview(null);
      refreshDrafts();
      toast.error(
        "That conflict belongs to a route you have left. Your draft is unchanged.",
      );
      return;
    }
    const anchors = resolveMerge(session.outcome, choices);
    const stops = anchorsToStops(anchors);
    const routeMeta = fieldsToRouteMeta(
      resolveMeta(session.outcome, choices),
      store.routeMeta,
    );
    // The polyline is derived, not a merge input: a resolved stop list with new
    // positions makes the saved path stale, and the workspace re-snaps.
    const pathStale = mergeInvalidatesPath(session.base, { anchors });
    const polyline = pathStale ? null : store.polyline;
    const base: DraftBase = {
      version: session.direction.version,
      stops: session.direction.stops.map(entityToDraftStop),
      routeMeta: routeMetaFromRoute(session.route),
      polyline: session.direction.base_polyline,
    };
    baseRef.current = base;
    baseMetaRef.current = base.routeMeta;
    baseMetaVersionRef.current = session.route.version;
    baseSeedKeyRef.current = `${store.routeId}/${store.directionId}`;

    // The merged result becomes the Draft — still unsaved. W9: the undo stack
    // cannot cross this boundary, or Undo would silently revert the colleague's
    // accepted change without a fresh base to save against.
    usePlottingStore.getState().restoreDraft({
      schemaVersion: DRAFT_SCHEMA_VERSION,
      routeId: store.routeId,
      directionId: store.directionId,
      stops,
      polyline,
      connections: connectionsFromStops(stops, polyline),
      history: { past: [], future: [] },
      routeMeta,
      pathStopIds: pathStale ? null : store.pathStopIds,
      base,
    });
    if (pathStale) usePlottingStore.getState().requestSnapPreview();

    setConflictSession(null);
    setConflict(false);
    usePlottingStore.getState().setConflictPreview(null);
    refreshDrafts();
    const count =
      session.summary.total === 0
        ? "the latest version"
        : `${session.summary.total} ${session.summary.total === 1 ? "change" : "changes"}`;
    toast.success(
      notice ??
        `Merged ${count} — ${pathStale ? "the path is re-snapping from the merged stops." : "review, then save."}`,
    );
  };

  /**
   * A stale save: refetch the Direction, merge it with the Draft, and either
   * apply a clean merge silently and retry the save, or open the resolver.
   * Returns "blocked" when the Draft has no base (a pre-M2c Draft), where only
   * the two-way choice exists.
   */
  const beginResolution = async (): Promise<
    "retry" | "resolved" | "blocked" | "stale"
  > => {
    if (!routeId) return "blocked";
    const base = baseRef.current;
    if (!base) return "blocked";
    // RA-03: the fetch below is an await. Capture what this resolution owns,
    // and refuse to apply a merge to whatever Route is open when it lands.
    const ownerRouteId = routeId;
    const ownerDirectionId = usePlottingStore.getState().directionId;
    const ownerEpoch = usePlottingStore.getState().routeVisit;
    const stillOwned = (): boolean => {
      const live = usePlottingStore.getState();
      return (
        live.routeId === ownerRouteId &&
        live.directionId === ownerDirectionId &&
        usePlottingStore.getState().routeVisit === ownerEpoch
      );
    };

    let fresh: RouteDetail;
    try {
      fresh = await queryClient.fetchQuery({
        queryKey: routeKeys.detail(routeId),
        queryFn: () => getRoute(routeId),
        staleTime: 0,
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === "NOT_FOUND") {
        if (!stillOwned()) return "stale";
        // Deletion is a conflict shape, not a terminal error (ADR-0020 risk).
        const routeExists = (routesQuery.data ?? []).some(
          (candidate) => candidate.route_id === routeId,
        );
        setDeletedSession({
          routeExists,
          routeName: routeQuery.data?.name ?? routeId,
        });
        return "resolved";
      }
      throw error;
    }
    if (!stillOwned()) return "stale";
    const direction = fresh.directions[0];
    if (!direction) return "blocked";
    if (!direction.is_active) {
      // A Direction is deleted softly; the workspace treats that as gone.
      setDeletedSession({
        routeExists: (routesQuery.data ?? []).some(
          (candidate) => candidate.route_id === routeId,
        ),
        routeName: fresh.name,
      });
      return "resolved";
    }

    const store = usePlottingStore.getState();
    const baseSnap = baseSnapshot(base)!;
    const mine = draftSnapshot(store.stops, store.routeMeta, store.polyline);
    const theirs = serverSnapshot(fresh, direction, direction.base_polyline);
    const outcome = mergeSnapshots(
      baseSnap,
      mine.snapshot,
      theirs.snapshot,
      polylinePair(mine.polyline, theirs.polyline),
    );
    const summary = summarizeMerge(baseSnap, mine.snapshot, theirs.snapshot);

    const session = {
      outcome,
      route: fresh,
      direction,
      names: rememberNames(direction, store.stops),
      summary,
      base: baseSnap,
      changes: listChanges(baseSnap, mine.snapshot, theirs.snapshot, outcome),
      mine: mine.snapshot,
      theirs: theirs.snapshot,
    };

    if (outcome.conflicts.length === 0) {
      applyMerged(session, {});
      return "retry";
    }

    // The map preview is built from the same three snapshots — no second read.
    usePlottingStore
      .getState()
      .setConflictPreview(
        buildConflictPreview(
          outcome,
          mine.snapshot.anchors,
          theirs.snapshot.anchors,
          mine.polyline,
          theirs.polyline,
        ),
      );
    setConflictSession(session);
    return "resolved";
  };

  const createSave = useSaveDirectionMutation(routeId ?? "");
  const replaceSave = useReplaceDirectionMutation(directionId ?? "");
  const updateMeta = useUpdateRouteMutation(routeId ?? "");

  /**
   * L-21: a save whose base version is unknown cannot be written without
   * last-write-wins. The only honest way out is the server's current state, so
   * the refusal offers the same Load Latest the conflict resolver does instead
   * of a dead-end toast the operator can only stare at.
   */
  const offerReload = () => {
    toast.error("Reload the route before saving.", {
      action: { label: "Load latest", onClick: () => setLoadLatestOpen(true) },
    });
  };

  const route = routeQuery.data;
  const metaDirty =
    route !== undefined &&
    routeMeta !== null &&
    isRouteMetaDirty(routeMeta, route);
  /** Load-latest recovery for a save conflict: refetch the server detail and
   *  replace the local drafting draft with it (after an explicit confirm — the
   *  admin's unsaved edits are discarded). Reuses the same seed the load
   *  effect uses, so the surface returns to a consistent, saved state. */
  const loadLatest = async () => {
    if (routeId === null) return;
    // RA-04: the fetch is an await, and this used to write the global store
    // unconditionally afterwards. Capture the Route it belongs to; if the
    // admin leaves, discard the answer instead of re-seeding the new Route.
    const ownerRouteId = routeId;
    const ownerEpoch = usePlottingStore.getState().routeVisit;
    setLoadLatestOpen(false);
    let detail: RouteDetail;
    try {
      detail = await queryClient.fetchQuery({
        queryKey: routeKeys.detail(ownerRouteId),
        queryFn: () => getRoute(ownerRouteId),
      });
    } catch {
      toast.error("Could not load the latest version. Try again in a moment.");
      return;
    }
    if (
      usePlottingStore.getState().routeId !== ownerRouteId ||
      usePlottingStore.getState().routeVisit !== ownerEpoch
    )
      return;
    const base = detail.directions[0];
    if (!base) {
      toast.error("This route has no direction to load.");
      return;
    }
    const routeMeta = {
      name: detail.name,
      shortName: detail.short_name,
      color: detail.color ?? ROUTE_COLORS[0],
      isActive: detail.is_active,
      fareConfigId: detail.fare_config_id ?? null,
    };
    // W6: Load Latest is a re-seed, not a partial patch. The base, the cached
    // detail and the stored Draft must all move together, or the next save
    // would send a version the admin never saw.
    baseRef.current = {
      version: base.version,
      stops: toDraftStops(base.stops),
      routeMeta,
      polyline: base.base_polyline,
    };
    baseMetaRef.current = routeMeta;
    baseMetaVersionRef.current = detail.version;
    baseSeedKeyRef.current = `${routeId}/${base.direction_id}`;
    metaVersionRef.current = null;
    queryClient.setQueryData(routeKeys.detail(routeId), detail);
    // RA-02: the loaded Direction's geometry/version changed for every reader.
    void queryClient.invalidateQueries({
      queryKey: routeKeys.directions(routeId),
    });
    if (userId) clearDraft(userId, routeId, base.direction_id);
    // T8: the pre-create slot is superseded by the loaded Direction too.
    if (userId) clearDraft(userId, routeId, null);
    draftWriterRef.current?.cancel();

    const store = usePlottingStore.getState();
    store.setDirectionId(base.direction_id);
    store.setStops(toDraftStops(base.stops), base.base_polyline);
    store.setPolyline(base.base_polyline);
    store.captureSavedBaseline(base.version);
    store.clearHistory();
    store.setRouteMeta(routeMeta);
    store.setConflictPreview(null);
    setRestrictionWarnings([]);
    setConflict(false);
  };

  const showSave =
    routeId !== null &&
    canWriteDraft &&
    (draftDirty || metaDirty || detourTouched || restrictionDirty);

  // The shell header is outside this provider. It requests navigation through
  // this bridge so a dirty draft always meets the same leave confirmation.
  useEffect(() => {
    registerWorkspaceBridge({
      switchRoute: (nextRouteId) =>
        requestCloseEditRef.current(() =>
          usePlottingStore.getState().openRoute(nextRouteId),
        ),
      openNewRoute: () =>
        requestCloseEditRef.current(() => setNewRouteOpen(true)),
      goOverview: () => requestCloseEditRef.current(() => navigate("/routes")),
    });
    return () => registerWorkspaceBridge(null);
  }, [navigate]);

  // --- FR-014: unsaved-changes navigation guard ---
  // Dirty state read at event time (not captured in closures).
  const dirtyRef = useRef(false);
  dirtyRef.current = showSave;

  // The detour editor holds unsaved work too (US4): its composition is
  // drafted to localStorage continuously, but the native prompt still
  // protects the tab-close path on top of the restore offer.
  const detourOpenRef = useRef(false);
  detourOpenRef.current = useDetourStore.getState().open;

  // --- N4: the URL mirrors the open Route, and Back/Forward is guarded ---
  // The address bar, refresh and copied links identify the editing screen; a
  // URL change while dirty meets the same leave confirmation as a route
  // switch. The store still owns selection; the URL is its projection.
  const previousRouteParamRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const param = routeParam ?? null;
    if (
      previousRouteParamRef.current !== undefined &&
      previousRouteParamRef.current === param
    ) {
      return;
    }
    previousRouteParamRef.current = param;
    if (param === usePlottingStore.getState().routeId) return;
    // N4: a Back/Forward or typed address that would discard unsaved work asks
    // first. The browser has already moved; put the URL back on the Route that
    // is still open until the admin decides, then honour the destination.
    if (dirtyRef.current && routeId !== null) {
      urlChangeRef.current = true;
      pendingUrlTargetRef.current = param;
      pendingAfterLeaveRef.current = () => {
        const target = pendingUrlTargetRef.current;
        pendingUrlTargetRef.current = null;
        bypassGuardRef.current = true;
        navigate(target ? `/routes/${target}` : "/routes");
        usePlottingStore.getState().openRoute(target);
      };
      setLeaveConfirmOpen(true);
      bypassGuardRef.current = true;
      navigate(`/routes/${routeId}`, { replace: true });
      return;
    }
    // N4: tell the projection effect this store change came FROM the URL, so
    // it does not fight the address back to the previous (null) Route. Without
    // this the two effects oscillate on a deep link: the mirror would navigate
    // to "/routes" before `openRoute` re-rendered, then the URL effect would
    // close the Route again.
    urlChangeRef.current = true;
    usePlottingStore.getState().openRoute(param);
  }, [routeParam, routeId, navigate]);

  // The projection half: whenever the store opens or closes a Route, replace
  // the address with it. `replace` keeps Back meaning "leave the workspace",
  // not "walk through every Route you clicked".
  useEffect(() => {
    const param = routeParam ?? null;
    if (routeId === param) {
      urlChangeRef.current = false;
      return;
    }
    if (urlChangeRef.current) {
      urlChangeRef.current = false;
      return;
    }
    bypassGuardRef.current = true;
    navigate(routeId ? `/routes/${routeId}` : "/routes", { replace: true });
  }, [routeId, routeParam, navigate]);

  // Tab close / refresh: ask before the page unloads.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current && !detourOpenRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  // In-app navigation (sidebar links, navigate()): BrowserRouter's history
  // calls the patched pushState/replaceState at click time, so intercepting
  // them asks before leaving — via the styled dialog (FR-007), never the
  // browser's default confirm. Back/forward buttons bypass this — the draft
  // keeps the work recoverable either way. Tab close still uses the native
  // beforeunload prompt (it cannot be styled).
  const originalNavRef = useRef<{
    push: typeof window.history.pushState;
    replace: typeof window.history.replaceState;
  } | null>(null);
  const pendingNavRef = useRef<{
    push: boolean;
    data: unknown;
    url?: string | URL | null;
  } | null>(null);
  const confirmLeaveNav = () => {
    setNavConfirmOpen(false);
    const pending = pendingNavRef.current;
    pendingNavRef.current = null;
    if (!pending) return;
    // Accepting the leave ends the edit the guard was protecting: otherwise the
    // workspace stays dirty and its URL projection re-opens the edit and asks
    // again (RA-09).
    dirtyRef.current = false;
    bypassGuardRef.current = true;
    // H1: drive React Router, not `window.history` directly. A direct
    // pushState changes the address bar but never notifies the router, so the
    // projection effect below immediately overwrote the target with `/routes`.
    // Mark the store change as URL-driven so the projection does not fight the
    // destination while `openRoute(null)` ends the edit.
    urlChangeRef.current = true;
    usePlottingStore.getState().openRoute(null);
    navigate(pending.url ? String(pending.url) : "/routes", {
      replace: !pending.push,
      state: pending.data,
    });
  };
  const cancelLeaveNav = () => {
    pendingNavRef.current = null;
    setNavConfirmOpen(false);
  };
  useEffect(() => {
    const originalPush = window.history.pushState;
    const originalReplace = window.history.replaceState;
    originalNavRef.current = { push: originalPush, replace: originalReplace };
    window.history.pushState = ((
      data: unknown,
      unused: string,
      url?: string | URL | null,
    ) => {
      if (dirtyRef.current && !bypassGuardRef.current) {
        pendingNavRef.current = { push: true, data, url };
        setNavConfirmOpen(true);
        return;
      }
      bypassGuardRef.current = false;
      originalPush.call(window.history, data, unused, url);
    }) as typeof window.history.pushState;
    window.history.replaceState = ((
      data: unknown,
      unused: string,
      url?: string | URL | null,
    ) => {
      if (dirtyRef.current && !bypassGuardRef.current) {
        pendingNavRef.current = { push: false, data, url };
        setNavConfirmOpen(true);
        return;
      }
      bypassGuardRef.current = false;
      originalReplace.call(window.history, data, unused, url);
    }) as typeof window.history.replaceState;
    return () => {
      window.history.pushState = originalPush;
      window.history.replaceState = originalReplace;
      originalNavRef.current = null;
    };
  }, []);

  const liveSaveState = (): SaveCycleStoreState => {
    const live = usePlottingStore.getState();
    return {
      routeId: live.routeId,
      directionId: live.directionId,
      routeVisit: live.routeVisit,
      stops: live.stops,
      connections: live.connections,
      polyline: live.polyline,
      pathStopIds: live.pathStopIds,
      routeMeta: live.routeMeta,
      draftDirty: live.draftDirty,
    };
  };

  const applyBaseRebase = (rebase: SaveRebase | undefined): void => {
    if (!rebase) return;
    if (rebase.base !== undefined) baseRef.current = rebase.base;
    if (rebase.baseSeedKey !== undefined) {
      baseSeedKeyRef.current = rebase.baseSeedKey;
    }
  };

  const applyMetaRebase = (rebase: SaveRebase | undefined): void => {
    if (!rebase) return;
    if (rebase.baseMeta !== undefined) baseMetaRef.current = rebase.baseMeta;
    if (rebase.baseMetaVersion !== undefined) {
      baseMetaVersionRef.current = rebase.baseMetaVersion;
    }
    if (rebase.metaVersion !== undefined) {
      metaVersionRef.current = rebase.metaVersion;
    }
  };

  const applySavedDirection = (
    startRouteId: string | null,
    result: DirectionSaveResult,
    rebase: SaveRebase | undefined,
    owned: boolean,
  ): void => {
    toast.success("Route plotted and saved.");
    const restrictionWarnings = result.restriction_warnings ?? [];
    if (restrictionWarnings.length > 0) {
      toast.warning(
        `Saved, but ${restrictionWarnings.length} restriction${
          restrictionWarnings.length === 1 ? "" : "s"
        } no longer match the new path. Re-range them: ${restrictionWarnings.join(" ")}`,
        { duration: 12000 },
      );
    }
    if (!owned) {
      // The visitor left after the write: the departed Route's draft slot is
      // the only thing that still belongs to this save.
      if (userId && startRouteId) {
        clearDraft(userId, startRouteId, result.direction_id);
      }
      return;
    }
    // Reflect the persisted state in the draft and clear any pending edits.
    const store = usePlottingStore.getState();
    store.setDirectionId(result.direction_id);
    store.setStops(toDraftStops(result.stops), result.base_polyline);
    applyBaseRebase(rebase);
    void queryClient.invalidateQueries({
      queryKey: routeKeys.restrictions(result.direction_id),
    });
    store.captureSavedBaseline(result.version);
    store.setSnap({
      status: "idle",
      polyline: null,
      distanceMeters: null,
      snapped: false,
      warning: null,
    });
    store.setSelection(clearSelection);
    store.clearHistory();
    // RA-33: the create slot (directionId === null) is superseded by the
    // Direction this save created.
    if (userId) clearDraft(userId, store.routeId, null);
    if (userId) clearDraft(userId, store.routeId, store.directionId);
    draftWriterRef.current?.cancel();
    refreshDrafts();
    setConflict(false);
    setSaveHalf(null);
  };

  /** Applies one Save Cycle outcome to the workspace (the adapter half). */
  const applySaveOutcome = (
    startRouteId: string | null,
    startEpoch: number,
    outcome: SaveOutcome,
  ): void => {
    const isOwned = (): boolean => {
      const live = usePlottingStore.getState();
      return live.routeId === startRouteId && live.routeVisit === startEpoch;
    };
    if (outcome.kind === "saved") {
      const owned = isOwned();
      if (outcome.direction && outcome.directionOwnershipLost) {
        // The Direction write succeeded but the visitor had already left;
        // only the departed draft slot is cleared (no toast, no store write).
        if (userId && startRouteId) {
          clearDraft(userId, startRouteId, outcome.direction.direction_id);
        }
        return;
      }
      if (outcome.direction) {
        applySavedDirection(
          startRouteId,
          outcome.direction,
          outcome.rebase,
          owned,
        );
      } else if (owned) {
        applyBaseRebase(outcome.rebase);
        applyMetaRebase(outcome.rebase);
      }
      if (outcome.metadata) {
        const metadata = outcome.metadata;
        if (owned) applyMetaRebase(outcome.rebase);
        if (usePlottingStore.getState().routeId === startRouteId) {
          usePlottingStore.getState().setRouteMeta(metadata.meta);
        }
        // M4: the metadata-only slot is now the persisted content.
        if (metadata.kind === "written" && userId && startRouteId) {
          clearDraft(
            userId,
            startRouteId,
            usePlottingStore.getState().directionId,
          );
          draftWriterRef.current?.cancel();
          refreshDrafts();
        }
      } else if (outcome.direction && owned) {
        applyMetaRebase(outcome.rebase);
      }
      if (usePlottingStore.getState().routeId === startRouteId) {
        usePlottingStore.getState().setDraftDirty(false);
        usePlottingStore.getState().requestFit();
        setJustSaved(true);
        setSaveHalf(null);
        setConflict(false);
        usePlottingStore.getState().setConflictPreview(null);
      }
      return;
    }
    // Non-saved outcomes: a saved Direction result is carried when the
    // metadata half failed after the Direction half persisted. Apply its
    // effects before the conflict/refusal handling, exactly as the old
    // savePlot sequence did; ownership guards the deferred writes.
    const owned = isOwned();
    if ("direction" in outcome && outcome.direction) {
      applySavedDirection(
        startRouteId,
        outcome.direction,
        outcome.rebase,
        owned,
      );
    }
    if (owned) {
      applyBaseRebase(outcome.rebase);
      applyMetaRebase(outcome.rebase);
    }
    switch (outcome.kind) {
      case "superseded":
        return;
      case "adopted": {
        baseRef.current = outcome.base;
        baseMetaRef.current = outcome.baseMeta;
        baseMetaVersionRef.current = outcome.baseMetaVersion;
        baseSeedKeyRef.current = outcome.baseSeedKey;
        usePlottingStore.getState().setDirectionId(outcome.directionId);
        if (userId && startRouteId) clearDraft(userId, startRouteId, null);
        toast.message(
          "This route already has a direction. Your draft is now attached to it — review and save again.",
        );
        if (startRouteId) {
          void queryClient.invalidateQueries({
            queryKey: routeKeys.detail(startRouteId),
          });
        }
        return;
      }
      case "refused": {
        switch (outcome.code) {
          case "route-not-loaded":
            toast.error(
              "The route hasn't finished loading. Reload the route before saving.",
            );
            return;
          case "base-direction-inactive":
            toast.error(
              "This route's base direction is deactivated. Reload the route before saving.",
            );
            return;
          case "too-few-stops":
            toast.error(
              "A route needs at least 2 stops (a start and an end stop).",
            );
            return;
          case "no-polyline":
            toast.error(
              "The road-following path hasn't loaded yet — wait a moment, then save again.",
            );
            return;
          case "path-start-mismatch":
            toast.error("The path must start on a stop.");
            return;
          case "path-end-mismatch":
            toast.error(
              "The path must end on a stop (or return to the start stop for a loop).",
            );
            return;
          case "path-covers-mismatch":
            toast.error(
              "The road-following path doesn't match the current stops — undo or adjust, then save again.",
            );
            return;
          case "path-stop-order-mismatch":
            toast.error(
              "The path hasn't caught up with your latest stop order yet — wait a moment, then save again.",
            );
            return;
          case "direction-missing":
          case "base-version-missing":
            offerReload();
            return;
          case "direction-exists":
            toast.error(
              outcome.message ?? "This route already has a direction.",
            );
            if (startRouteId) {
              void queryClient.invalidateQueries({
                queryKey: routeKeys.detail(startRouteId),
              });
            }
            return;
          case "save-failed":
            toast.error(outcome.message ?? "Save failed.");
            return;
          case "child-save-failed":
            return;
        }
        return;
      }
      case "conflict": {
        if (outcome.half === "child") {
          toast.error(
            outcome.child === "restriction"
              ? "The direction moved while this restriction was open. Review it, then save again."
              : "The direction moved while this detour was open. Review it, then save again.",
          );
          return;
        }
        if (outcome.half === "direction") {
          if (outcome.mergeOpened) return;
          if (outcome.blocked) {
            setConflict(true);
            toast.error(
              "This route moved and your Draft has no base to merge from. Reload to see the latest.",
            );
            return;
          }
          setConflict(true);
          toast.error(
            "Another Administrator edited this route. Your work is still here — reload to see the latest, or adjust and save again.",
          );
          return;
        }
        // W7: only a completed Direction save lets the notice say so.
        setSaveHalf(outcome.directionSaved ? "metadata" : null);
        setConflict(true);
        // RA-24: remember the version the metadata write lost against, so the
        // next Save re-bases instead of resending the stale one.
        if (outcome.currentVersion != null && startRouteId) {
          void queryClient.invalidateQueries({
            queryKey: routeKeys.detail(startRouteId),
          });
        }
        toast.error(
          outcome.directionSaved
            ? "Your direction was saved. The route's details changed elsewhere — your edits are still here."
            : "Another Administrator edited this route. Your work is still here — adjust and save again, or load the latest.",
        );
        return;
      }
      case "deleted": {
        setDeletedSession({
          routeExists: outcome.routeExists,
          routeName: outcome.routeName,
        });
        setConflict(false);
        return;
      }
    }
  };

  /** Single consolidated save: detour, restriction, plotting draft, metadata. */
  const saveAll = async () => {
    // Nothing to save without the editing Permission — the affordance is not
    // mounted, and the shortcut is inactive, so this is belt and braces.
    if (!canWriteDraft) return;
    // W10: a second Save while one is in flight is a no-op, not a second write.
    if (saveInFlightRef.current) return;
    // W11: Ctrl+S on a clean workspace must not claim it just saved something.
    if (!showSave) return;
    saveInFlightRef.current = true;
    const startStore = usePlottingStore.getState();
    const startRouteId = startStore.routeId;
    const startEpoch = startStore.routeVisit;
    const snapshot: SaveCycleSnapshot = {
      routeId: startRouteId,
      store: liveSaveState(),
      routeQuery: {
        isPending: routeQuery.isPending,
        isError: routeQuery.isError,
        data: routeQuery.data,
      },
      routes: routesQuery.data ?? [],
      detourOpen: useDetourStore.getState().open,
      restrictionDirty,
      base: baseRef.current,
      baseMeta: baseMetaRef.current,
      baseMetaVersion: baseMetaVersionRef.current,
      metaVersion: metaVersionRef.current,
    };
    setSaveHalf(null);
    usePlottingStore.getState().setSaving(true);
    try {
      const outcome = await runSaveCycle(snapshot, {
        live: liveSaveState,
        resolvePendingSnap: async () => {
          await usePlottingStore.getState().resolvePendingSnap();
        },
        saveDetour: async (baseVersion) => {
          const result = await saveDetour(baseVersion);
          return result.ok
            ? {
                ok: true,
                directionVersion: result.directionVersion,
                warningsAdded: result.restrictionWarnings ?? [],
              }
            : { ok: false, conflictVersion: result.conflictVersion };
        },
        saveRestriction: async (baseVersion) => {
          const result = await saveRestriction(baseVersion);
          return result.ok
            ? {
                ok: true,
                directionVersion: result.directionVersion,
                warningIdsCleared: result.restrictionId
                  ? [result.restrictionId]
                  : [],
              }
            : { ok: false, conflictVersion: result.conflictVersion };
        },
        saveDirection: async (request) =>
          request.editingId
            ? replaceSave.mutateAsync({
                ...request.payload,
                base_version: request.baseVersion,
              })
            : createSave.mutateAsync(request.payload),
        updateMetadata: (request) =>
          updateMeta.mutateAsync({
            ...request.patch,
            base_version: request.baseVersion,
          }),
        resolveDirectionConflict: () => beginResolution(),
        readBase: () => ({
          base: baseRef.current,
          baseMeta: baseMetaRef.current,
          baseMetaVersion: baseMetaVersionRef.current,
          metaVersion: metaVersionRef.current,
        }),
        warnings: {
          add: (warnings) =>
            setRestrictionWarnings((current) =>
              Array.from(new Set([...current, ...warnings])),
            ),
          clearId: (id) =>
            setRestrictionWarnings((current) =>
              current.filter((warning) => !warning.includes(id)),
            ),
          replace: (warnings) => setRestrictionWarnings(warnings),
        },
      });
      applySaveOutcome(startRouteId, startEpoch, outcome);
    } finally {
      saveInFlightRef.current = false;
      usePlottingStore.getState().setSaving(false);
    }
  };
  const showSnapWarning = !snap.snapped && snap.warning !== null;
  const hasRoute = routeId !== null;

  // While any workspace-owned dialog is open, Esc belongs to the dialog
  // (it closes itself); the workspace's Esc steps back only when nothing
  // else claims it. Child dialogs (route delete, stop delete) are detected
  // via the DOM — any open role=dialog/alertdialog owns Esc.
  const anyDialogOpen =
    leaveConfirmOpen || loadLatestOpen || navConfirmOpen || newRouteOpen;

  // The value object is intentionally NOT memoized, unlike the AuthProvider
  // pattern (features/auth/auth.tsx, which wraps its actions in useCallback
  // and memoizes the value). Here the sole consumer is the provider's direct
  // child (RouteWorkspaceInner), which re-renders on every provider state
  // change regardless — so memoizing would buy nothing today. If a
  // memoized/deep consumer ever appears, wrap the actions in useCallback and
  // the value in useMemo as a unit.
  const onLoadLatest = (): void => {
    setConflictSession(null);
    usePlottingStore.getState().setConflictPreview(null);
    setLoadLatestOpen(true);
  };

  const value: RouteWorkspaceValue = {
    uiState,
    hasRoute,
    showSave,
    saving,
    snap,
    showSnapWarning,
    draftOffers,
    conflict,
    conflictOwner: routeQuery.data?.directions[0]?.updated_by?.name ?? null,
    saveHalf,
    restrictionWarnings,
    justSaved,
    draftRestored,
    openNewRoute: () => requestCloseEdit(() => setNewRouteOpen(true)),
    anyDialogOpen,
    requestCloseEdit,
    saveAll,
    restoreDraft,
    discardDraft,
    onLoadLatest,
    onDismissConflict: () => setConflict(false),
    onDismissRestrictionWarnings: () => setRestrictionWarnings([]),
  };

  return (
    <RouteWorkspaceContext.Provider value={value}>
      {children}

      {/* Styled dialogs (FR-007 — never window.confirm). */}
      <LeaveConfirmDialog
        open={leaveConfirmOpen}
        onOpenChange={(open) => {
          setLeaveConfirmOpen(open);
          if (!open) {
            pendingAfterLeaveRef.current = null;
            pendingRestoreRef.current = null;
            pendingRestoreEpochRef.current = null;
            pendingUrlTargetRef.current = null;
          }
        }}
        onLeave={confirmLeaveEdit}
      />
      <LoadLatestDialog
        open={loadLatestOpen}
        onOpenChange={setLoadLatestOpen}
        onLoadLatest={() => void loadLatest()}
      />
      <NavConfirmDialog
        open={navConfirmOpen}
        // Dismissing the plate (Esc, an overlay click, the close button) is the
        // same answer as Stay: the pending navigation is abandoned rather than
        // left armed for a later confirmation to carry out.
        onOpenChange={(open) => {
          if (open) setNavConfirmOpen(true);
          else cancelLeaveNav();
        }}
        onStay={cancelLeaveNav}
        onLeaveAnyway={confirmLeaveNav}
      />
      <ConflictResolverDialog
        open={conflictSession !== null}
        outcome={conflictSession?.outcome ?? null}
        routeLabel={conflictSession?.route.name ?? ""}
        changes={conflictSession?.changes ?? []}
        preview={conflictPreview}
        mine={conflictSession?.mine ?? null}
        theirs={conflictSession?.theirs ?? null}
        initialChoices={
          conflictSession
            ? carryChoices(
                conflictSession.outcome.conflicts,
                lastChoicesRef.current,
              )
            : {}
        }
        accountName={(accountId) => {
          if (!accountId) return "Not recorded";
          if (accountId === userId) return "You";
          return conflictSession?.names[accountId] || "Another Administrator";
        }}
        onApply={(choices) => {
          if (conflictSession) applyMerged(conflictSession, choices);
        }}
        onCancel={() => {
          setConflictSession(null);
          usePlottingStore.getState().setConflictPreview(null);
        }}
      />
      <DeletedDirectionDialog
        open={deletedSession !== null}
        routeExists={deletedSession?.routeExists ?? false}
        routeLabel={deletedSession?.routeName ?? ""}
        onKeepDraft={() => setDeletedSession(null)}
        onSaveAsNew={() => {
          setDeletedSession(null);
          usePlottingStore.getState().setDirectionId(null);
          toast.success(
            "Your Draft is kept — save it to create a new direction.",
          );
        }}
      />
      <NewRouteDialog open={newRouteOpen} onOpenChange={setNewRouteOpen} />
    </RouteWorkspaceContext.Provider>
  );
}

/** Reads the RouteWorkspace orchestration (state + actions). Must be used
 *  inside a `<RouteWorkspaceProvider>`. */
export function useRouteWorkspace(): RouteWorkspaceValue {
  const ctx = useContext(RouteWorkspaceContext);
  if (!ctx) {
    throw new Error(
      "useRouteWorkspace must be used within RouteWorkspaceProvider",
    );
  }
  return ctx;
}
