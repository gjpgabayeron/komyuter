import { ApiError } from "@/lib/api";
import { toDraftStops } from "@/features/routes/stopPayload";
import type { DraftBase } from "@/lib/draft";
import type {
  AppliedEffects,
  CycleBase,
  Resolution,
  SaveCycleContext,
  SaveCycleDeps,
  SaveOutcome,
  SaveReason,
} from "./index";
import {
  buildDirectionWrite,
  buildSavePlan,
  diffDocuments,
} from "@/features/routes/workspace/editing";
import { isRouteMetaDirty, metaFromRoute } from "./rules";
import type { MetadataPatch } from "./rules";

type StopOutcome = Pick<
  SaveOutcome,
  | "status"
  | "reason"
  | "message"
  | "child"
  | "currentVersion"
  | "directionOwnershipLost"
  | "deleted"
>;

type DirectionHalfResult =
  | {
      kind: "saved";
      direction: import("@/features/routes/routesApi").DirectionSaveResult;
    }
  | { kind: "adopted"; directionId: string }
  | {
      kind: "stop";
      outcome: StopOutcome;
      direction?: import("@/features/routes/routesApi").DirectionSaveResult;
    };

function stop(
  status: StopOutcome["status"],
  reason?: SaveReason,
  extra: Partial<StopOutcome> = {},
): DirectionHalfResult {
  return { kind: "stop", outcome: { status, reason, ...extra } };
}

/**
 * The Save Cycle controller.
 *
 * Owns the base versions, seed key and metadata version; `save()` runs
 * detour → restriction → direction → metadata inside one ownership token and
 * returns a single outcome envelope carrying what already persisted.
 */
export class SaveCycle {
  private deps: SaveCycleDeps;
  private base: DraftBase | null = null;
  private baseMeta: CycleBase["baseMeta"] = null;
  private baseMetaVersion: number | null = null;
  private metaVersion: number | null = null;
  private baseSeedKey: string | null = null;

  constructor(deps: SaveCycleDeps, initial: Partial<CycleBase> = {}) {
    this.deps = deps;
    this.update(initial);
  }

  setDeps(deps: SaveCycleDeps): void {
    this.deps = deps;
  }

  state(): CycleBase {
    return {
      base: this.base,
      baseMeta: this.baseMeta,
      baseMetaVersion: this.baseMetaVersion,
      metaVersion: this.metaVersion,
      baseSeedKey: this.baseSeedKey,
    };
  }

  getBase(): DraftBase | null {
    return this.base;
  }

  update(patch: Partial<CycleBase>): void {
    if (patch.base !== undefined) this.base = patch.base;
    if (patch.baseMeta !== undefined) this.baseMeta = patch.baseMeta;
    if (patch.baseMetaVersion !== undefined) {
      this.baseMetaVersion = patch.baseMetaVersion;
    }
    if (patch.metaVersion !== undefined) this.metaVersion = patch.metaVersion;
    if (patch.baseSeedKey !== undefined) {
      this.baseSeedKey = patch.baseSeedKey;
    }
  }

  reset(): void {
    this.base = null;
    this.baseMeta = null;
    this.baseMetaVersion = null;
    this.metaVersion = null;
    this.baseSeedKey = null;
  }

  private finish(
    outcome: Omit<SaveOutcome, "next" | "applied">,
    applied: AppliedEffects,
  ): SaveOutcome {
    return { ...outcome, applied, next: this.state() };
  }

  async save(): Promise<SaveOutcome> {
    const deps = this.deps;
    const context = deps.context();
    const initial = deps.store.read();
    // The save plan (ADR-0039 §6): what this Save writes, from the document
    // diff — not from each editor's own dirty flag.
    const initialDocuments = deps.documents();
    const plan = buildSavePlan(
      initialDocuments.base,
      initialDocuments.working,
      initialDocuments.pathStopIds,
    );
    const startRouteId = initial.routeId;
    const startEpoch = initial.routeVisit;
    const stillOwned = (): boolean => {
      const live = deps.store.read();
      return live.routeId === startRouteId && live.routeVisit === startEpoch;
    };
    // A child half that reported `ok` must actually have cleared its diff: a
    // hook with no open dirty editor returns `ok` without writing, and the
    // route half must not mark a still-pending detour/restriction as saved.
    const pendingChanges = (kind: "detour" | "restriction"): boolean => {
      const docs = deps.documents();
      const patch = diffDocuments(docs.base, docs.working);
      const changes = kind === "detour" ? patch.detours : patch.restrictions;
      return (
        changes.creates.length > 0 ||
        changes.updates.length > 0 ||
        changes.deletes.length > 0
      );
    };
    const applied: AppliedEffects = {};

    // WP7: every positional write bumps the aggregate Direction Version. The
    // batch threads the bump from one step to the next so the half after it is
    // based on what the half before it actually wrote.
    let directionVersion = this.base?.version ?? null;
    // RA-10: a detour loop move can invalidate that detour's own ranges; the
    // warning must survive the route half of the same save.
    let detourWarnings: string[] = [];

    // The universal Save owns the detour half too: validate/save the open
    // alternative first, so a route save can never leave a dirty detour
    // silently behind.
    if (context.detourOpen || plan.hasDetourChanges) {
      if (directionVersion === null || directionVersion < 1) {
        return this.finish(
          { status: "refused", reason: "base-version-missing" },
          applied,
        );
      }
      const result = await deps.children.detour(directionVersion);
      if (!stillOwned()) return this.finish({ status: "superseded" }, applied);
      if (!result.ok) {
        if (result.conflictVersion != null && this.base) {
          this.update({
            base: { ...this.base, version: result.conflictVersion },
          });
          return this.finish(
            {
              status: "conflict",
              reason: "child-conflict",
              child: "detour",
              currentVersion: result.conflictVersion,
            },
            applied,
          );
        }
        return this.finish(
          { status: "refused", reason: "child-save-failed" },
          applied,
        );
      }
      if (pendingChanges("detour")) {
        return this.finish(
          { status: "refused", reason: "child-save-failed" },
          applied,
        );
      }
      directionVersion = result.directionVersion;
      detourWarnings = result.warningsAdded ?? [];
      if (this.base) {
        this.update({ base: { ...this.base, version: directionVersion } });
      }
      // M16: publish the detour warnings before the next half can fail.
      if (detourWarnings.length > 0) {
        deps.setWarnings((current) =>
          Array.from(new Set([...current, ...detourWarnings])),
        );
      }
    }

    if (context.restrictionDirty || plan.hasRestrictionChanges) {
      if (directionVersion === null || directionVersion < 1) {
        return this.finish(
          { status: "refused", reason: "base-version-missing" },
          applied,
        );
      }
      const result = await deps.children.restriction(directionVersion);
      if (!stillOwned()) return this.finish({ status: "superseded" }, applied);
      if (!result.ok) {
        if (result.conflictVersion != null && this.base) {
          this.update({
            base: { ...this.base, version: result.conflictVersion },
          });
          return this.finish(
            {
              status: "conflict",
              reason: "child-conflict",
              child: "restriction",
              currentVersion: result.conflictVersion,
            },
            applied,
          );
        }
        return this.finish(
          { status: "refused", reason: "child-save-failed" },
          applied,
        );
      }
      if (pendingChanges("restriction")) {
        return this.finish(
          { status: "refused", reason: "child-save-failed" },
          applied,
        );
      }
      directionVersion = result.directionVersion;
      if (this.base) {
        this.update({ base: { ...this.base, version: directionVersion } });
      }
      // RA-35/M21: a successful re-range answers only its own warning; the
      // other stale ranges must stay visible.
      const cleared = result.warningIdsCleared ?? [];
      if (cleared.length > 0) {
        deps.setWarnings((current) =>
          current.filter(
            (warning) => !cleared.some((id) => warning.includes(id)),
          ),
        );
      }
    }

    let savedDirection:
      import("@/features/routes/routesApi").DirectionSaveResult | undefined;
    if (initial.draftDirty || plan.hasDirectionChanges) {
      const dirResult = await this.saveDirectionHalf(context, false);
      if (dirResult.kind === "stop") {
        if (dirResult.direction) applied.direction = dirResult.direction;
        return this.finish(dirResult.outcome, applied);
      }
      if (dirResult.kind === "adopted") {
        applied.adoptedDirectionId = dirResult.directionId;
        return this.finish({ status: "adopted" }, applied);
      }
      savedDirection = dirResult.direction;
      applied.direction = savedDirection;
    }

    // M16/RA-10: the direction half rewrites the warning set from its own
    // response; re-union the detour warnings published before it.
    if (detourWarnings.length > 0) {
      deps.setWarnings((current) =>
        Array.from(new Set([...current, ...detourWarnings])),
      );
    }

    // W4: after the awaits, only the Route this batch started on may be
    // hydrated or asked to save metadata.
    if (stillOwned()) {
      const meta = initial.routeMeta;
      const current = context.routeQuery.data;
      if (current && meta && isRouteMetaDirty(meta, current)) {
        // H-A: send only the fields this batch changed, so a re-base at the
        // winner's version cannot overwrite fields the other Administrator
        // changed while this draft touched different ones (ADR-0020).
        const patch: MetadataPatch = plan.meta ?? {};
        if (Object.keys(patch).length > 0) {
          try {
            const updated = await deps.persistMetadata({
              patch,
              // W5: the Route Version frozen when the batch began. RA-24: a
              // conflict recorded the server's current version, so the retry
              // re-bases rather than resending the lost one. H4: otherwise
              // send the version the metadata base was read at.
              baseVersion:
                this.metaVersion ?? this.baseMetaVersion ?? current.version,
            });
            this.metaVersion = null;
            const updatedMeta = metaFromRoute(updated);
            this.update({
              baseMeta: updatedMeta,
              baseMetaVersion: updated.version,
              metaVersion: null,
            });
            applied.metadata = {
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
                return this.finish({ status: "superseded" }, applied);
              }
              // RA-24/H2: remember the version the metadata write lost
              // against, whether or not a Direction was saved in this batch.
              if (error.currentVersion != null) {
                this.update({ metaVersion: error.currentVersion });
              }
              return this.finish(
                {
                  status: "conflict",
                  reason: "metadata-conflict",
                  currentVersion: error.currentVersion,
                },
                applied,
              );
            }
            return this.finish(
              {
                status: "refused",
                reason: "save-failed",
                message: error instanceof Error ? error.message : undefined,
              },
              applied,
            );
          }
        } else {
          // Every local field already equals the base, so only the other
          // Administrator's fields differ. Adopt their row; a write here
          // would put this stale copy over their changes.
          const adopted = metaFromRoute(current);
          this.update({
            baseMeta: adopted,
            baseMetaVersion: current.version,
            metaVersion: null,
          });
          applied.metadata = {
            kind: "adopted",
            meta: adopted,
            version: current.version,
          };
        }
      }
      return this.finish({ status: "saved" }, applied);
    }

    return this.finish({ status: "saved" }, applied);
  }

  /**
   * The direction half: resolve the pending snap, validate the draft against
   * the live state, write the Direction, and — on a stale write — resolve the
   * conflict and retry at most once (ADR-0020).
   */
  private async saveDirectionHalf(
    context: SaveCycleContext,
    retried: boolean,
  ): Promise<DirectionHalfResult> {
    const deps = this.deps;
    // RA-05: capture ownership BEFORE the snap await. The admin can switch a
    // Route while that promise resolves; the save must then stop, not adopt
    // the incoming Route's state.
    const before = deps.store.read();
    const saveRouteId = before.routeId;
    const editingIdBefore = before.directionId;
    const saveEpoch = before.routeVisit;
    const stillOwned = (): boolean => {
      const live = deps.store.read();
      return (
        live.routeId === saveRouteId &&
        live.directionId === editingIdBefore &&
        live.routeVisit === saveEpoch
      );
    };
    await deps.store.resolvePendingSnap();
    if (!stillOwned()) return stop("superseded");
    // Save exactly what the admin sees (FR-008): road-snapped responses are
    // auto-committed the moment they land, so the draft polyline already is
    // the road-following path - never straight lines (FR-009).
    const store = deps.store.read();
    const { directionId: editingId } = store;
    const routeQuery = context.routeQuery;

    // Creating is not a save (W1, ADR-0020 §amendment). A null directionId is
    // only legal when the Route has no active Direction.
    if (editingId === null) {
      if (routeQuery.isPending || routeQuery.isError) {
        return stop("refused", "route-not-loaded");
      }
      // H9: the detail is ordered base-first (direction_kind ASC), so
      // `directions[0]` is the base. Never `find(is_active)`.
      const baseDirection = routeQuery.data?.directions[0] ?? null;
      if (baseDirection && !baseDirection.is_active) {
        return stop("refused", "base-direction-inactive");
      }
      if (baseDirection) {
        // RA-34: the cached seed plotted before the detail landed. Adopt the
        // work onto the base Direction that already exists.
        const routeMeta = routeQuery.data
          ? metaFromRoute(routeQuery.data)
          : null;
        const base: DraftBase = {
          version: baseDirection.version,
          stops: toDraftStops(baseDirection.stops),
          polyline: baseDirection.base_polyline,
          routeMeta,
        };
        this.update({
          base,
          baseMeta: routeMeta,
          baseMetaVersion: routeQuery.data?.version ?? null,
          baseSeedKey: `${saveRouteId}/${baseDirection.direction_id}`,
        });
        return { kind: "adopted", directionId: baseDirection.direction_id };
      }
    }

    const documents = deps.documents();
    const direction = buildDirectionWrite(
      documents.working,
      documents.pathStopIds,
    );
    if (!direction.ok) return stop("refused", direction.code);
    const { payload } = direction;

    // The Direction Version this save is based on (ADR-0020). A replace
    // without it would be last-write-wins; W5: the base is frozen at
    // seed/restore, never the live cache.
    const currentDirection = editingId
      ? routeQuery.data?.directions.find((d) => d.direction_id === editingId)
      : undefined;
    if (editingId && !currentDirection) {
      return stop("refused", "direction-missing");
    }
    const baseVersion = this.base?.version ?? 0;
    if (editingId && baseVersion < 1) {
      return stop("refused", "base-version-missing");
    }

    try {
      const result = await deps.persistDirection({
        editingId,
        payload,
        baseVersion,
      });
      // The write belongs to the Route/Direction it started on (W4). If the
      // admin left meanwhile, the server still has the new state and the
      // draft still belongs to the departed Route; the live workspace does not.
      if (!stillOwned()) {
        return {
          kind: "stop",
          outcome: {
            status: "saved",
            directionOwnershipLost: true,
          },
          direction: result,
        };
      }
      // W12: the warning outlives the toast. The caller refetches the stale
      // ranges so the restriction list reflects the new path.
      deps.setWarnings(() => result.restriction_warnings ?? []);
      const base: DraftBase = {
        version: result.version,
        stops: toDraftStops(result.stops),
        routeMeta: this.baseMeta,
        polyline: result.base_polyline,
      };
      this.update({
        base,
        baseSeedKey: `${saveRouteId}/${result.direction_id}`,
      });
      return { kind: "saved", direction: result };
    } catch (error) {
      if (error instanceof ApiError && error.code === "VERSION_CONFLICT") {
        // W4: a conflict for a Route the admin already left must not open the
        // resolver (or the banner) over the Route that is open now.
        if (!stillOwned()) return stop("superseded");
        const resolution: Resolution = await deps.resolveConflict();
        if (resolution === "retry" && !retried) {
          return this.saveDirectionHalf(context, true);
        }
        if (resolution === "blocked") return stop("conflict", "blocked");
        if (resolution === "resolved") return stop("conflict", "merge-opened");
        return stop("superseded");
      }
      if (error instanceof ApiError && error.code === "NOT_FOUND") {
        // M8: another Administrator hard-deleted the Route. Deletion is a
        // conflict shape, not a generic failure.
        if (!stillOwned()) return stop("superseded");
        return stop("deleted", undefined, {
          deleted: {
            routeExists: context.routes.some(
              (candidate) => candidate.route_id === saveRouteId,
            ),
            routeName: routeQuery.data?.name ?? saveRouteId ?? "this route",
          },
        });
      }
      if (error instanceof ApiError && error.code === "DIRECTION_EXISTS") {
        // The Route gained a Direction after this draft was seeded (or the
        // detail query was stale). Refresh it; a retry now edits rather than
        // creates.
        return stop("refused", "direction-exists", {
          message: error.message,
        });
      }
      if (error instanceof ApiError && error.code === "CONFLICT") {
        if (!stillOwned()) return stop("superseded");
        return stop("conflict", "direction-conflict");
      }
      return stop("refused", "save-failed", {
        message: error instanceof Error ? error.message : undefined,
      });
    }
  }
}
