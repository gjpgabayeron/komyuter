import { ApiError } from "@/lib/api";
import { toDraftStops } from "@/features/routes/stopPayload";
import type { DraftBase } from "@/lib/draft";
import type { DirectionSaveResult } from "@/features/routes/routesApi";
import type {
  SaveCyclePorts,
  SaveCycleSnapshot,
  SaveCycleStoreState,
  SaveOutcome,
  SaveRebase,
  SavedMetadataEffect,
} from "./index";
import {
  isRouteMetaDirty,
  metaFromRoute,
  routeMetaPatch,
  validateDirectionSave,
} from "./rules";

function sameOwnership(
  snapshot: SaveCycleSnapshot,
  live: SaveCycleStoreState,
): boolean {
  return (
    live.routeId === snapshot.routeId &&
    live.routeVisit === snapshot.store.routeVisit
  );
}

/**
 * The direction half of the Save Cycle: resolve the pending snap, validate the
 * draft against the live state, write the Direction, and — on a stale write —
 * resolve the conflict and retry at most once (ADR-0020).
 */
async function saveDirectionHalf(
  snapshot: SaveCycleSnapshot,
  ports: SaveCyclePorts,
  retried: boolean,
): Promise<SaveOutcome> {
  // RA-05: capture ownership BEFORE the snap await. The admin can switch a
  // Route while that promise resolves; the save must then stop, not adopt
  // the incoming Route's state.
  const before = ports.live();
  const saveRouteId = before.routeId;
  const editingIdBefore = before.directionId;
  const saveEpoch = before.routeVisit;
  const stillOwned = (): boolean => {
    const live = ports.live();
    return (
      live.routeId === saveRouteId &&
      live.directionId === editingIdBefore &&
      live.routeVisit === saveEpoch
    );
  };
  await ports.resolvePendingSnap();
  if (!stillOwned()) return { kind: "superseded" };
  // Save exactly what the admin sees (FR-008): road-snapped responses are
  // auto-committed the moment they land, so the draft polyline already is
  // the road-following path - never straight lines (FR-009).
  const store = ports.live();
  const { stops, connections, polyline, directionId: editingId } = store;
  const routeQuery = snapshot.routeQuery;

  // Creating is not a save (W1, ADR-0020 §amendment). A null directionId is
  // only legal when the Route has no active Direction: the overview-cache
  // seed leaves it null until the detail query resolves, so a POST here used
  // to rewrite the Route's existing Direction as the derived return.
  if (editingId === null) {
    if (routeQuery.isPending || routeQuery.isError) {
      return { kind: "refused", code: "route-not-loaded" };
    }
    // H9: the detail is ordered base-first (direction_kind ASC), so
    // `directions[0]` is the base. Never `find(is_active)`: when the base is
    // deactivated the return row is the only active one, and attaching the
    // draft to it turns the next save into an attempt to replace a return.
    const baseDirection = routeQuery.data?.directions[0] ?? null;
    if (baseDirection && !baseDirection.is_active) {
      return { kind: "refused", code: "base-direction-inactive" };
    }
    if (baseDirection) {
      // RA-34: the cached seed plotted before the detail landed. Adopt the
      // work onto the base Direction that already exists instead of
      // stranding it: the draft becomes a replace against its version.
      const routeMeta = routeQuery.data ? metaFromRoute(routeQuery.data) : null;
      return {
        kind: "adopted",
        directionId: baseDirection.direction_id,
        base: {
          version: baseDirection.version,
          stops: toDraftStops(baseDirection.stops),
          polyline: baseDirection.base_polyline,
          routeMeta,
        },
        baseMeta: routeMeta,
        baseMetaVersion: routeQuery.data?.version ?? null,
        baseSeedKey: `${saveRouteId}/${baseDirection.direction_id}`,
      };
    }
  }

  const validation = validateDirectionSave({
    stops,
    connections,
    polyline,
    pathStopIds: store.pathStopIds,
  });
  if (!validation.ok) return { kind: "refused", code: validation.code };
  const { payload } = validation;

  // The Direction Version this save is based on (ADR-0020). A replace without
  // it would be last-write-wins, so a missing version stops the save rather
  // than guessing. W5: the base is frozen at seed/restore; never fall back to
  // the live cache, which a refetch may already have advanced.
  const currentDirection = editingId
    ? routeQuery.data?.directions.find((d) => d.direction_id === editingId)
    : undefined;
  if (editingId && !currentDirection) {
    return { kind: "refused", code: "direction-missing" };
  }
  const baseVersion = snapshot.base?.version ?? 0;
  if (editingId && baseVersion < 1) {
    return { kind: "refused", code: "base-version-missing" };
  }

  try {
    const result = await ports.saveDirection({
      editingId,
      payload,
      baseVersion,
    });
    // The write belongs to the Route/Direction it started on (W4). If the
    // admin left meanwhile, the server still has the new state and the draft
    // still belongs to the departed Route; the live workspace does not.
    if (!stillOwned()) {
      return {
        kind: "saved",
        direction: result,
        directionOwnershipLost: true,
        directionSaved: true,
      };
    }
    // W12: the warning outlives the toast. The caller refetches the stale
    // ranges so the restriction list reflects the new path.
    ports.warnings.replace(result.restriction_warnings ?? []);
    const base: DraftBase = {
      version: result.version,
      stops: toDraftStops(result.stops),
      routeMeta: snapshot.baseMeta,
      polyline: result.base_polyline,
    };
    return {
      kind: "saved",
      direction: result,
      directionSaved: true,
      rebase: {
        base,
        baseSeedKey: `${saveRouteId}/${result.direction_id}`,
        baseMeta: snapshot.baseMeta,
        baseMetaVersion: snapshot.baseMetaVersion,
        metaVersion: snapshot.metaVersion,
      },
    };
  } catch (error) {
    if (error instanceof ApiError && error.code === "VERSION_CONFLICT") {
      // W4: a conflict for a Route the admin already left must not open the
      // resolver (or the banner) over the Route that is open now.
      if (!stillOwned()) return { kind: "superseded" };
      const resolution = await ports.resolveDirectionConflict();
      if (resolution === "retry" && !retried) {
        // A clean merge re-based the base refs; read them back before the
        // single retry, exactly as the recursive call did when baseRef was
        // read fresh on every invocation.
        const fresh = ports.readBase();
        return saveDirectionHalf({ ...snapshot, ...fresh }, ports, true);
      }
      if (resolution === "blocked") {
        return { kind: "conflict", half: "direction", blocked: true };
      }
      if (resolution === "resolved") {
        return { kind: "conflict", half: "direction", mergeOpened: true };
      }
      return { kind: "superseded" };
    }
    if (error instanceof ApiError && error.code === "NOT_FOUND") {
      // M8: another Administrator hard-deleted the Route. Deletion is a
      // conflict shape, not a generic failure.
      if (!stillOwned()) return { kind: "superseded" };
      return {
        kind: "deleted",
        routeExists: snapshot.routes.some(
          (candidate) => candidate.route_id === saveRouteId,
        ),
        routeName: routeQuery.data?.name ?? saveRouteId ?? "this route",
      };
    }
    if (error instanceof ApiError && error.code === "DIRECTION_EXISTS") {
      // The Route gained a Direction after this draft was seeded (or the
      // detail query was stale). Refresh it; a retry now edits rather than
      // creates.
      return {
        kind: "refused",
        code: "direction-exists",
        message: error.message,
      };
    }
    if (error instanceof ApiError && error.code === "CONFLICT") {
      if (!stillOwned()) return { kind: "superseded" };
      return { kind: "conflict", half: "direction" };
    }
    return {
      kind: "refused",
      code: "save-failed",
      message: error instanceof Error ? error.message : undefined,
    };
  }
}

/**
 * Run the whole Save Cycle once: detour → restriction → direction → metadata,
 * threading the Direction Version from each half to the next and applying the
 * ownership token captured at the start.
 */
export async function runSaveCycle(
  snapshot: SaveCycleSnapshot,
  ports: SaveCyclePorts,
): Promise<SaveOutcome> {
  let base: DraftBase | null = snapshot.base;
  let baseMeta = snapshot.baseMeta;
  let baseMetaVersion = snapshot.baseMetaVersion;
  let metaVersion = snapshot.metaVersion;
  const rebase: SaveRebase = {};
  const withRebase = (outcome: SaveOutcome): SaveOutcome =>
    Object.keys(rebase).length > 0
      ? ({ ...outcome, rebase: { ...rebase } } as SaveOutcome)
      : outcome;
  const stillOwned = (): boolean => sameOwnership(snapshot, ports.live());

  // WP7: every positional write bumps the aggregate Direction Version. The
  // batch threads the bump from one step to the next so the half after it is
  // based on what the half before it actually wrote.
  let directionVersion = base?.version ?? null;
  // RA-10: a detour loop move can invalidate that detour's own ranges; the
  // warning must survive the route half of the same save.
  let detourWarnings: string[] = [];

  // The universal Save owns the detour half too: validate/save the open
  // alternative first, so a route save can never leave a dirty detour
  // silently behind.
  if (snapshot.detourOpen) {
    if (directionVersion === null || directionVersion < 1) {
      return withRebase({ kind: "refused", code: "base-version-missing" });
    }
    const result = await ports.saveDetour(directionVersion);
    if (!stillOwned()) return withRebase({ kind: "superseded" });
    if (!result.ok) {
      if (result.conflictVersion != null && base) {
        base = { ...base, version: result.conflictVersion };
        rebase.base = base;
        return withRebase({
          kind: "conflict",
          half: "child",
          child: "detour",
          currentVersion: result.conflictVersion,
        });
      }
      return withRebase({ kind: "refused", code: "child-save-failed" });
    }
    directionVersion = result.directionVersion;
    detourWarnings = result.warningsAdded ?? [];
    if (base) {
      base = { ...base, version: directionVersion };
      rebase.base = base;
    }
    // M16: publish the detour warnings before the next half can fail.
    if (detourWarnings.length > 0) ports.warnings.add(detourWarnings);
  }

  if (snapshot.restrictionDirty) {
    if (directionVersion === null || directionVersion < 1) {
      return withRebase({ kind: "refused", code: "base-version-missing" });
    }
    const result = await ports.saveRestriction(directionVersion);
    if (!stillOwned()) return withRebase({ kind: "superseded" });
    if (!result.ok) {
      if (result.conflictVersion != null && base) {
        base = { ...base, version: result.conflictVersion };
        rebase.base = base;
        return withRebase({
          kind: "conflict",
          half: "child",
          child: "restriction",
          currentVersion: result.conflictVersion,
        });
      }
      return withRebase({ kind: "refused", code: "child-save-failed" });
    }
    directionVersion = result.directionVersion;
    if (base) {
      base = { ...base, version: directionVersion };
      rebase.base = base;
    }
    // RA-35/M21: a successful re-range answers only its own warning; the
    // other stale ranges must stay visible.
    for (const id of result.warningIdsCleared ?? []) ports.warnings.clearId(id);
  }

  let directionSaved = false;
  let savedDirection: DirectionSaveResult | undefined;

  if (snapshot.store.draftDirty) {
    // WP7: the child halves may have bumped the base version; the direction
    // half must save against the version they actually wrote.
    const dirSnapshot: SaveCycleSnapshot = {
      ...snapshot,
      base,
      baseMeta,
      baseMetaVersion,
      metaVersion,
    };
    const dirOutcome = await saveDirectionHalf(dirSnapshot, ports, false);
    if (dirOutcome.kind !== "saved" || !dirOutcome.direction) {
      return withRebase(dirOutcome);
    }
    directionSaved = true;
    savedDirection = dirOutcome.direction;
    if (dirOutcome.rebase?.base !== undefined) {
      base = dirOutcome.rebase.base;
      rebase.base = dirOutcome.rebase.base;
    }
    if (dirOutcome.rebase?.baseSeedKey !== undefined) {
      rebase.baseSeedKey = dirOutcome.rebase.baseSeedKey;
    }
    // A retry after a clean merge may have re-based the metadata refs through
    // the resolution port; only a changed value is written back to the caller.
    if (
      dirOutcome.rebase?.baseMeta !== undefined &&
      dirOutcome.rebase.baseMeta !== snapshot.baseMeta
    ) {
      baseMeta = dirOutcome.rebase.baseMeta;
      rebase.baseMeta = dirOutcome.rebase.baseMeta;
    }
    if (
      dirOutcome.rebase?.baseMetaVersion !== undefined &&
      dirOutcome.rebase.baseMetaVersion !== snapshot.baseMetaVersion
    ) {
      baseMetaVersion = dirOutcome.rebase.baseMetaVersion;
      rebase.baseMetaVersion = dirOutcome.rebase.baseMetaVersion;
    }
    if (
      dirOutcome.rebase?.metaVersion !== undefined &&
      dirOutcome.rebase.metaVersion !== snapshot.metaVersion
    ) {
      metaVersion = dirOutcome.rebase.metaVersion;
      rebase.metaVersion = dirOutcome.rebase.metaVersion;
    }
    if (dirOutcome.directionOwnershipLost) {
      // M16/RA-10 still re-unions the detour warnings before the batch ends.
      if (detourWarnings.length > 0) ports.warnings.add(detourWarnings);
      return withRebase({
        kind: "saved",
        direction: savedDirection,
        directionOwnershipLost: true,
        directionSaved: true,
      });
    }
  }

  // M16/RA-10: the direction half rewrites the warning set from its own
  // response; re-union the detour warnings published before it.
  if (detourWarnings.length > 0) ports.warnings.add(detourWarnings);

  // W4: after the awaits, only the Route this batch started on may be
  // hydrated or asked to save metadata.
  if (stillOwned()) {
    const meta = snapshot.store.routeMeta;
    const current = snapshot.routeQuery.data;
    let metadata: SavedMetadataEffect | undefined;
    if (current && meta && isRouteMetaDirty(meta, current)) {
      // H-A: send only the fields this batch changed, so a re-base at the
      // winner's version cannot overwrite fields the other Administrator
      // changed while this draft touched different ones (ADR-0020).
      const patch = routeMetaPatch(meta, baseMeta, current);
      if (Object.keys(patch).length > 0) {
        try {
          const updated = await ports.updateMetadata({
            patch,
            // W5: the Route Version frozen when the batch began. RA-24: a
            // conflict recorded the server's current version, so the retry
            // re-bases rather than resending the lost one. H4: otherwise send
            // the version the metadata base was read at.
            baseVersion: metaVersion ?? baseMetaVersion ?? current.version,
          });
          metaVersion = null;
          const updatedMeta = metaFromRoute(updated);
          baseMeta = updatedMeta;
          baseMetaVersion = updated.version;
          rebase.metaVersion = null;
          rebase.baseMeta = updatedMeta;
          rebase.baseMetaVersion = updated.version;
          metadata = {
            kind: "written",
            meta: updatedMeta,
            version: updated.version,
            updated,
          };
        } catch (error) {
          if (
            error instanceof ApiError &&
            (error.code === "CONFLICT" || error.code === "VERSION_CONFLICT")
          ) {
            // W4: a batch that outlived its Route must not raise a conflict
            // plate over the Route that is open now.
            if (!stillOwned()) {
              return withRebase({
                kind: "superseded",
                direction: savedDirection,
              });
            }
            // RA-24/H2: remember the version the metadata write lost
            // against, whether or not a Direction was saved in this batch.
            if (error.currentVersion != null) {
              metaVersion = error.currentVersion;
              rebase.metaVersion = error.currentVersion;
            }
            return withRebase({
              kind: "conflict",
              half: "metadata",
              directionSaved,
              currentVersion: error.currentVersion,
              direction: savedDirection,
            });
          }
          return withRebase({
            kind: "refused",
            code: "save-failed",
            message: error instanceof Error ? error.message : undefined,
            direction: savedDirection,
          });
        }
      } else {
        // Every local field already equals the base, so only the other
        // Administrator's fields differ. Adopt their row; a write here would
        // put this stale copy over their changes.
        metaVersion = null;
        const adopted = metaFromRoute(current);
        baseMeta = adopted;
        baseMetaVersion = current.version;
        rebase.metaVersion = null;
        rebase.baseMeta = adopted;
        rebase.baseMetaVersion = current.version;
        metadata = { kind: "adopted", meta: adopted, version: current.version };
      }
    }
    return withRebase({
      kind: "saved",
      direction: savedDirection,
      metadata,
      directionSaved,
    });
  }

  return withRebase({
    kind: "saved",
    direction: savedDirection,
    directionSaved,
  });
}
