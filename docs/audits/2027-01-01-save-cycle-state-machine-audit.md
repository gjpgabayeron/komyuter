---
status: active
date: 2027-01-01
---

# Save Cycle extraction state machine audit

> **Overall result: UNSOUND**
> Findings: 0 critical · 2 high · 2 medium · 2 low · 0 info

## Audit scope and method

- Machine(s) audited: **Save Cycle** — implicit flag-cluster / outcome-driven machine in the
  extracted `runSaveCycle` module and its provider adapter (form: enum/outcome-driven
  orchestration over explicit refs).
- Audit unit: the Save Cycle extraction on branch `feat/save-cycle-extraction` — commits
  `37bcee8` (plan), `75078c2` (module, adapter, tests) — audited as one machine because the
  module's outcome and the provider's `applySaveOutcome` are one aggregate lifecycle.
- Boundary — included: `apps/admin/src/features/routes/workspace/saveCycle/index.ts`,
  `rules.ts`, `cycle.ts`; `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx`
  (`saveAll`, `applySaveOutcome`, rebase helpers); `apps/admin/src/tests/save-cycle.test.ts`.
- Boundary — excluded: `beginResolution` / `applyMerged` merge logic (called through a port,
  unchanged by the extraction), draft storage (`lib/draft.ts`), the child save hooks
  (`useDetourSave`, `useRestrictionSave`), server handlers.
- External dependencies: `saveDetour` / `saveRestriction` ports, `saveDirection` /
  `updateMetadata` mutations, `resolveDirectionConflict` port, React state setters, sonner
  toasts, query cache invalidation.
- Source-of-truth hierarchy used: project docs (`docs/plans/save-cycle-extraction.md`,
  `docs/ROADMAP.md` candidate 1, ADR-0020) > tests (`save-cycle.test.ts`,
  `metadataConflictMerge.test.tsx`, workspace harness tests) > code patterns; the
  pre-extraction implementation (`git show 75078c2^:…RouteWorkspaceProvider.tsx`) is the
  behaviour-preservation intent the plan's Objective states.
- Mode: C — Audit + Document + Fix.
- Evidence commands run: `corepack pnpm --filter admin exec tsc --noEmit` → exit 0;
  `corepack pnpm --filter admin test` → 93 files / 852 tests passed (before this audit's
  fixes); `corepack pnpm exec eslint <changed files>` → 0 errors, 1 pre-existing
  `react-refresh/only-export-components` warning in the provider; `git status --short` at
  entry → clean.
- Verification baseline (Mode C): admin suite 93 files / 852 tests passed; admin `tsc`
  exit 0; eslint on the audited files 0 errors.
- Searched: the included files in full, the pre-extraction provider (`git show 75078c2^`),
  `metadataConflictMerge.test.tsx` and the workspace harness tests.
- Not searched: server-side direction/metadata save handlers (unchanged by the extraction),
  other admin features, `useDetourSave` / `useRestrictionSave` internals beyond their outcome
  shapes.

## Reconstructed state machine

### Save Cycle

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Refused: run [detourOpen and base.version < 1] / code base-version-missing
    Idle --> DetourHalf: run [detourOpen] / await saveDetour(base.version)
    Idle --> RestrictionHalf: run [not detourOpen and restrictionDirty]
    Idle --> DirectionHalf: run [neither child dirty and store.draftDirty]
    Idle --> MetadataHalf: run [no child and draft clean]
    DetourHalf --> Superseded: detour result [ownership lost]
    DetourHalf --> Conflict: detour failed [conflictVersion and base] / rebase base.version
    DetourHalf --> Refused: detour failed / code child-save-failed
    DetourHalf --> RestrictionHalf: detour ok [owned] / base.version = result.directionVersion, warnings.add
    DetourHalf --> DirectionHalf: detour ok and not restrictionDirty and draftDirty
    DetourHalf --> MetadataHalf: detour ok and no later half dirty
    RestrictionHalf --> Superseded: restriction result [ownership lost]
    RestrictionHalf --> Conflict: restriction failed [conflictVersion and base] / rebase base.version
    RestrictionHalf --> Refused: restriction failed / code child-save-failed
    RestrictionHalf --> DirectionHalf: restriction ok [owned] / warnings.clearId
    RestrictionHalf --> MetadataHalf: restriction ok and draft clean
    DirectionHalf --> Superseded: snap or conflict [ownership lost] / conflict retry exhausted
    DirectionHalf --> Refused: validation refusal or non-conflict error
    DirectionHalf --> Adopted: create draft [base direction exists and active] / base adopted
    DirectionHalf --> Conflict: VERSION_CONFLICT [resolved blocked or resolved mergeOpened] / DIRECTION CONFLICT
    DirectionHalf --> Deleted: NOT_FOUND [owned] / deleted session
    DirectionHalf --> Saved: saveDirection ok [owned] / warnings.replace, rebase base and seed key
    DirectionHalf --> Saved: saveDirection ok [ownership lost] / directionOwnershipLost
    Saved --> MetadataHalf: direction ok and owned and metadata dirty
    MetadataHalf --> Saved: metadata written or adopted, or clean
    MetadataHalf --> Superseded: metadata conflict [ownership lost]
    MetadataHalf --> Conflict: metadata CONFLICT or VERSION_CONFLICT [owned] / directionSaved flag
    MetadataHalf --> Refused: metadata other error / code save-failed
    Refused --> [*]
    Conflict --> [*]
    Superseded --> [*]
    Deleted --> [*]
    Adopted --> [*]
    Saved --> [*]
```

| #   | State                                     | Event                                                  | Guard                                              | Action / side effects                                                                                     | Next state (or rejection)             | Evidence                                | Certainty |
| --- | ----------------------------------------- | ------------------------------------------------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------- | --------- |
| 1   | Idle                                      | run                                                    | `detourOpen && (base.version null or < 1)`         | none                                                                                                      | Refused (`base-version-missing`)      | `saveCycle/cycle.ts:250-252`            | confirmed |
| 2   | Idle                                      | run                                                    | `detourOpen && base.version >= 1`                  | `await saveDetour(base.version)`                                                                          | DetourHalf                            | `saveCycle/cycle.ts:253-254`            | confirmed |
| 3   | DetourHalf                                | detour result                                          | `!stillOwned()`                                    | none                                                                                                      | Superseded                            | `saveCycle/cycle.ts:254`                | confirmed |
| 4   | DetourHalf                                | detour result                                          | `!ok && conflictVersion != null && base`           | `base.version = conflictVersion` (rebase)                                                                 | Conflict (`child: detour`)            | `saveCycle/cycle.ts:256-265`            | confirmed |
| 5   | DetourHalf                                | detour result                                          | `!ok` otherwise                                    | none                                                                                                      | Refused (`child-save-failed`)         | `saveCycle/cycle.ts:266`                | confirmed |
| 6   | DetourHalf                                | detour result                                          | `ok && stillOwned()`                               | `directionVersion = result.directionVersion`; `base.version = directionVersion`; `warnings.add(added)`    | RestrictionHalf / next half           | `saveCycle/cycle.ts:268-278`            | confirmed |
| 7   | RestrictionHalf                           | run                                                    | `restrictionDirty && directionVersion < 1`         | none                                                                                                      | Refused (`base-version-missing`)      | `saveCycle/cycle.ts:279-281`            | confirmed |
| 8   | RestrictionHalf                           | restriction result                                     | `!ok && conflictVersion != null && base`           | `base.version = conflictVersion` (rebase)                                                                 | Conflict (`child: restriction`)       | `saveCycle/cycle.ts:283-295`            | confirmed |
| 9   | RestrictionHalf                           | restriction result                                     | `!ok` otherwise                                    | none                                                                                                      | Refused (`child-save-failed`)         | `saveCycle/cycle.ts:295`                | confirmed |
| 10  | RestrictionHalf                           | restriction result                                     | `ok && stillOwned()`                               | `warnings.clearId` per `warningIdsCleared`; `base.version = directionVersion`                             | DirectionHalf / MetadataHalf          | `saveCycle/cycle.ts:296-305`            | confirmed |
| 11  | DirectionHalf                             | run                                                    | capture token, `await resolvePendingSnap()`, owned | ownership re-check                                                                                        | continue                              | `saveCycle/cycle.ts:35-57`              | confirmed |
| 12  | DirectionHalf                             | snap resolved                                          | `!stillOwned()`                                    | none                                                                                                      | Superseded                            | `saveCycle/cycle.ts:56`                 | confirmed |
| 13  | DirectionHalf                             | draft validated                                        | `editingId === null && query pending or error`     | none                                                                                                      | Refused (`route-not-loaded`)          | `saveCycle/cycle.ts:69-71`              | confirmed |
| 14  | DirectionHalf                             | draft validated                                        | `editingId === null && base direction inactive`    | none                                                                                                      | Refused (`base-direction-inactive`)   | `saveCycle/cycle.ts:77-79`              | confirmed |
| 15  | DirectionHalf                             | draft validated                                        | `editingId === null && base direction active`      | adopt base direction, seed key `${routeId}/${directionId}`                                                | Adopted                               | `saveCycle/cycle.ts:80-98`              | confirmed |
| 16  | DirectionHalf                             | draft validated                                        | `validateDirectionSave` fails                      | none                                                                                                      | Refused (validation code)             | `saveCycle/cycle.ts:101-107`            | confirmed |
| 17  | DirectionHalf                             | draft validated                                        | `editingId && current direction missing`           | none                                                                                                      | Refused (`direction-missing`)         | `saveCycle/cycle.ts:116-119`            | confirmed |
| 18  | DirectionHalf                             | draft validated                                        | `editingId && baseVersion < 1`                     | none                                                                                                      | Refused (`base-version-missing`)      | `saveCycle/cycle.ts:121-123`            | confirmed |
| 19  | DirectionHalf                             | `saveDirection` resolved                               | `!stillOwned()`                                    | none (caller clears draft)                                                                                | Saved (`directionOwnershipLost`)      | `saveCycle/cycle.ts:134-140`            | confirmed |
| 20  | DirectionHalf                             | `saveDirection` resolved                               | `stillOwned()`                                     | `warnings.replace(restriction_warnings)`; rebase `base`, `baseSeedKey`                                    | Saved (owned)                         | `saveCycle/cycle.ts:142-164`            | confirmed |
| 21  | DirectionHalf                             | `saveDirection` rejected `VERSION_CONFLICT`            | `!stillOwned()`                                    | none                                                                                                      | Superseded                            | `saveCycle/cycle.ts:166-167`            | confirmed |
| 22  | DirectionHalf                             | `saveDirection` rejected `VERSION_CONFLICT`            | owned, resolution `retry`, not retried             | `readBase()`; re-enter DirectionHalf with fresh base                                                      | DirectionHalf (retry once)            | `saveCycle/cycle.ts:168-176`            | confirmed |
| 23  | DirectionHalf                             | `saveDirection` rejected `VERSION_CONFLICT`            | owned, resolution `blocked`                        | none                                                                                                      | Conflict (`direction`, blocked)       | `saveCycle/cycle.ts:177-179`            | confirmed |
| 24  | DirectionHalf                             | `saveDirection` rejected `VERSION_CONFLICT`            | owned, resolution `resolved`                       | none (dialog opened by port)                                                                              | Conflict (`direction`, mergeOpened)   | `saveCycle/cycle.ts:180-181`            | confirmed |
| 25  | DirectionHalf                             | `saveDirection` rejected `VERSION_CONFLICT`            | owned, `retry` already retried or `stale`          | none                                                                                                      | Superseded                            | `saveCycle/cycle.ts:182`                | confirmed |
| 26  | DirectionHalf                             | `saveDirection` rejected `NOT_FOUND`                   | owned                                              | none                                                                                                      | Deleted (`routeExists`, `routeName`)  | `saveCycle/cycle.ts:184-198`            | confirmed |
| 27  | DirectionHalf                             | `saveDirection` rejected `DIRECTION_EXISTS`            | any                                                | none                                                                                                      | Refused (`direction-exists`, message) | `saveCycle/cycle.ts:199-205`            | confirmed |
| 28  | DirectionHalf                             | `saveDirection` rejected `CONFLICT`                    | owned                                              | none                                                                                                      | Conflict (`direction`)                | `saveCycle/cycle.ts:206-209`            | confirmed |
| 29  | DirectionHalf                             | `saveDirection` rejected other                         | any                                                | none                                                                                                      | Refused (`save-failed`, message)      | `saveCycle/cycle.ts:210-215`            | confirmed |
| 30  | MetadataHalf                              | start                                                  | `!stillOwned()`                                    | none                                                                                                      | Saved (no metadata)                   | `saveCycle/cycle.ts:374`, `445-456`     | confirmed |
| 31  | MetadataHalf                              | metadata dirty, patch non-empty                        | `stillOwned()`                                     | `await updateMetadata({patch, baseVersion})`                                                              | pending                               | `saveCycle/cycle.ts:378-392`            | confirmed |
| 32  | MetadataHalf                              | metadata update resolved                               | any                                                | `metaVersion = null`; rebase `metaVersion`, `baseMeta`, `baseMetaVersion`; metadata `written`             | Saved                                 | `saveCycle/cycle.ts:393-405`, `447-456` | confirmed |
| 33  | MetadataHalf                              | metadata update rejected `CONFLICT`/`VERSION_CONFLICT` | `!stillOwned()`                                    | none — **saved Direction result is not carried**                                                          | Superseded                            | `saveCycle/cycle.ts:406-413`            | confirmed |
| 34  | MetadataHalf                              | metadata update rejected `CONFLICT`/`VERSION_CONFLICT` | owned                                              | `metaVersion = currentVersion` rebase if present; conflict `directionSaved` only, **no Direction result** | Conflict (`metadata`)                 | `saveCycle/cycle.ts:414-425`            | confirmed |
| 35  | MetadataHalf                              | metadata update rejected other                         | any                                                | none — **saved Direction result is not carried**                                                          | Refused (`save-failed`)               | `saveCycle/cycle.ts:426-431`            | confirmed |
| 36  | MetadataHalf                              | metadata dirty, patch empty                            | `stillOwned()`                                     | adopt current row; rebase `baseMeta`, `baseMetaVersion`, `metaVersion`                                    | Saved (metadata adopted)              | `saveCycle/cycle.ts:433-444`            | confirmed |
| 37  | Saved                                     | adapter apply                                          | `directionOwnershipLost`                           | `clearDraft` for saved direction only                                                                     | terminal                              | `RouteWorkspaceProvider.tsx:1136-1144`  | confirmed |
| 38  | Saved                                     | adapter apply                                          | owned direction                                    | toast, store hydration, baseline capture, history clear, drafts clear, invalidate restrictions            | terminal                              | `RouteWorkspaceProvider.tsx:1145-1183`  | confirmed |
| 39  | Saved                                     | adapter apply                                          | metadata written / adopted                         | `setRouteMeta` if same route; draft clear when written                                                    | terminal                              | `RouteWorkspaceProvider.tsx:1184-1210`  | confirmed |
| 40  | Refused / Conflict / Superseded / Deleted | adapter apply                                          | non-saved outcome                                  | only `applyBaseRebase` / `applyMetaRebase`, then outcome-specific toast/dialog                            | terminal                              | `RouteWorkspaceProvider.tsx:1213-1347`  | confirmed |

## Layer verdicts

| Layer             | Verdict | Basis                                                                                                                                                                                   |
| ----------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Structural        | PASS    | Only low finding: dead optional `directionGone` field (`index.ts:170`).                                                                                                                 |
| Semantic / safety | FAIL    | `semantic-saved-metadata-conflict-direction-effects-dropped`, `semantic-saved-metadata-error-direction-effects-dropped`, `semantic-saved-metadata-superseded-direction-effects-dropped` |
| Verification      | FAIL    | `verification-metadata-failure-direction-effects-untested`, `verification-save-cycle-transition-observability-missing`                                                                  |

## Findings

### Structural findings

#### structural-deleted-route-direction-gone-dead-field: unused `directionGone` outcome field

- Severity: low
- Confidence: confirmed
- Evidence: `apps/admin/src/features/routes/workspace/saveCycle/index.ts:167-171` declares
  `directionGone?: boolean` on the `deleted` outcome; no producer sets it (`cycle.ts:184-198`)
  and no reader branches on it (`RouteWorkspaceProvider.tsx:1339-1346`).
- Affected: `Deleted` outcome (transition rows 26, 40).
- Impact: dead declaration; suggests a distinction the machine does not make, misleading the
  next reader of the outcome.
- Recommendation: remove the field.

### Semantic / safety findings

#### semantic-saved-metadata-conflict-direction-effects-dropped: metadata conflict drops the saved Direction's effects

- Severity: high
- Confidence: confirmed
- Evidence: `saveCycle/cycle.ts:310-366` holds the successful Direction write in local
  `savedDirection`; on a metadata conflict the cycle returns a `conflict` outcome carrying
  only `directionSaved: true` (`cycle.ts:420-425`). The provider applies Direction-saved
  effects (store hydration with saved stops/ids, baseline capture, history clear, draft
  clear, restriction invalidation, success/warning toasts) only in the `saved` branch
  (`RouteWorkspaceProvider.tsx:1136-1211`); the non-saved path (`:1213-1216`) and the
  metadata conflict branch (`:1298-1337`) apply only rebase values and set the conflict
  plate. Pre-extraction behaviour applied those effects inside `savePlot` before the metadata
  await (`git show 75078c2^:…RouteWorkspaceProvider.tsx:1090-1152`, called at `:1568`, before
  `updateMeta.mutateAsync` at `:1589`), which the plan's Objective states must not change
  (`docs/plans/save-cycle-extraction.md` §Objective).
- Affected: transition rows 32-34; `MetadataHalf` → `Conflict (metadata)`.
- Impact: the Direction is persisted server-side while the client still holds the old
  stops/polyline as unsaved edits, with `baseRef` re-based to the new version — the next
  save sends stale content against the new base and may overwrite or conflict, and the
  operator never sees "Route plotted and saved.".
- Recommendation: carry the saved `DirectionSaveResult` on the metadata conflict outcome and
  apply the ownership-guarded Direction-saved effects in the adapter before the conflict
  handling.

#### semantic-saved-metadata-error-direction-effects-dropped: non-conflict metadata failure drops the saved Direction's effects

- Severity: high
- Confidence: confirmed
- Evidence: `saveCycle/cycle.ts:426-431` returns `refused (save-failed)` without
  `savedDirection`, after `saveDirection` resolved at `:320`; provider's refused branch
  handles `save-failed` with a toast only (`RouteWorkspaceProvider.tsx:1236-1297`,
  `:1290-1292`) and never reaches the Direction-saved effects (`:1145-1183`). Pre-extraction
  behaviour: `git show 75078c2^:…RouteWorkspaceProvider.tsx:1090-1152` had already applied
  them before `updateMeta.mutateAsync` at `:1589`.
- Affected: transition rows 32, 35; `MetadataHalf` → `Refused (save-failed)`.
- Impact: same divergence as the conflict finding on any 5xx/network failure of the metadata
  write — server saved the Direction, client shows "Save failed." and keeps the pre-save
  draft.
- Recommendation: carry the saved `DirectionSaveResult` on the refusal outcome when the
  Direction half succeeded, and let the adapter apply its effects (ownership-guarded) before
  the error toast.

#### semantic-saved-metadata-superseded-direction-effects-dropped: ownership loss on metadata conflict drops the saved Direction's effects

- Severity: medium
- Confidence: confirmed
- Evidence: `saveCycle/cycle.ts:413` returns `superseded` on a metadata conflict after the
  Route visit changed, dropping `savedDirection`; provider `superseded` branch returns
  immediately (`RouteWorkspaceProvider.tsx:1217-1218`). Pre-extraction `savePlot`
  (`git show 75078c2^:…RouteWorkspaceProvider.tsx:1145-1151`) cleared the saved Route's draft
  slots before the metadata await.
- Affected: transition rows 32, 33; `MetadataHalf` → `Superseded`.
- Impact: the saved Direction leaves its draft slot behind in storage, so the old Route can
  keep offering a stale draft on its next open; recoverable by discarding the offer.
- Recommendation: carry the saved Direction result on the superseded outcome and clear the
  draft slot for the departed Route (never hydrating the newly open Route).

#### semantic-saved-toast-deferred-until-metadata: Direction-save feedback waits for the metadata write

- Severity: low
- Confidence: confirmed
- Evidence: `RouteWorkspaceProvider.tsx:1147` shows "Route plotted and saved." only after
  `runSaveCycle` resolves, i.e. after the metadata await (`saveCycle/cycle.ts:385`);
  pre-extraction `savePlot` toasted at `git show 75078c2^:…RouteWorkspaceProvider.tsx:1096`
  before the metadata write (`:1589`).
- Affected: transition rows 20, 32, 38.
- Impact: on a slow metadata write the success confirmation is delayed; no state corruption.
- Recommendation: defer — acceptable unless the adapter is restructured for the direction
  effects; not required for SOUND.

### Verification findings

#### verification-metadata-failure-direction-effects-untested: metadata failure transitions have no test pinning Direction-saved effects

- Severity: medium
- Confidence: confirmed
- Evidence: `apps/admin/src/tests/save-cycle.test.ts` covers refusal codes, ordering,
  ownership loss on a child, child conflict, metadata conflict re-base and retry-once, but
  none of the 17 tests assert the saved Direction result is carried on a metadata conflict,
  error, or superseded outcome; `apps/admin/src/tests/metadataConflictMerge.test.tsx:43-57`
  asserts only probe flags (`conflict`, `saveHalf`, `showSave`, `saving`), not store
  hydration. This gap is how the high findings above passed the 852-test suite.
- Affected: transition rows 33-35; `MetadataHalf` conflict/error/superseded paths.
- Impact: regressions in partial-failure composition are invisible to the suite.
- Recommendation: add unit tests asserting the Direction result and applied effects on
  metadata conflict, error, and superseded outcomes.

#### verification-save-cycle-transition-observability-missing: Save Cycle transitions are not logged

- Severity: low
- Confidence: confirmed
- Evidence: `saveCycle/cycle.ts` has no logging or tracing of outcome kind, half reached, or
  refusals; the only observable output is provider toasts (`RouteWorkspaceProvider.tsx:1236-1346`).
- Affected: all transitions (rows 1-40).
- Impact: tests and operator reports can only observe toasts and store state, not the half
  where a batch stopped.
- Recommendation: defer — an existing property of the client save flow, not introduced by
  the extraction.

## Cross-machine interactions

- The Save Cycle sits beside the child-save machines (`useDetourSave`, `useRestrictionSave`):
  their normalised outcomes (`warningsAdded`, `warningIdsCleared`) feed the cycle, and their
  own store side effects (closing the editor, clearing child drafts) still run inside the
  hooks, unchanged. No ordering defect found in the child → direction → metadata chain
  (transition rows 2-10, verified by `save-cycle.test.ts` "saves the halves in order and
  threads the direction version").
- `resolveDirectionConflict` calls the provider's `beginResolution`, which owns the resolver
  dialog and `deletedSession` for a soft-deleted Direction; the cycle maps its result to
  `conflict (blocked | mergeOpened)` and `superseded` (rows 22-25). No defect found.

## Fix loop and re-audit (Mode C only)

### Cycle log

| Cycle | Findings addressed                                                                                                                                                                                                                                                                                                                                                                                                                                     | Files changed                                                                                                                                                                                                                                                                                         | Verification (exact command → result)                                                                                                                                                                                                                                                                                                                                                                           | Delta re-audit result                                                                                                                                                                                      | Commit                                                                                                                                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `semantic-saved-metadata-conflict-direction-effects-dropped`, `semantic-saved-metadata-error-direction-effects-dropped`, `semantic-saved-metadata-superseded-direction-effects-dropped`, `structural-deleted-route-direction-gone-dead-field`, `verification-metadata-failure-direction-effects-untested`; loop discovery `semantic-superseded-rebase-applied-after-switch` (fresh slug, discovered while fixing and fixed in the same adapter change) | `apps/admin/src/features/routes/workspace/saveCycle/index.ts`, `apps/admin/src/features/routes/workspace/saveCycle/cycle.ts`, `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx`, `apps/admin/src/tests/save-cycle.test.ts`, `apps/admin/src/tests/metadataConflictMerge.test.tsx` | `corepack pnpm --filter admin exec tsc --noEmit` → exit 0; `corepack pnpm --filter admin exec vitest run src/tests/save-cycle.test.ts src/tests/metadataConflictMerge.test.tsx` → 2 files / 22 tests passed; `corepack pnpm --filter admin test` → 93 files / 856 tests passed (baseline 852); `corepack pnpm exec eslint <changed files>` → 0 errors, 1 pre-existing `react-refresh` warning; prettier applied | Delta re-audit: rows 33-35 now carry the saved Direction result; adapter applies its effects under the ownership guard; suites green. New finding `semantic-superseded-rebase-applied-after-switch` fixed. | Not committed — commit not authorized in this request. Prescribed grouping (one cycle commit): the five changed files above plus this document. Proposed subject: `fix(admin): carry saved direction effects across metadata failure` |

### Loop discovery (Cycle 1)

#### semantic-superseded-rebase-applied-after-switch: non-saved outcomes wrote base refs after the Route visit changed

- Severity: medium
- Confidence: confirmed
- Evidence: in `75078c2` the provider applied `applyBaseRebase` / `applyMetaRebase` for
  every non-saved outcome before the outcome switch
  (`RouteWorkspaceProvider.tsx:1213-1216`); after the Route visit changed (`routeVisit`
  bumped), those writes repopulated the refs the Route-switch effect had nulled
  (`RouteWorkspaceProvider.tsx` route-switch effect) with the departed Route's base.
- Affected: transition rows 30-40 when `stillOwned()` was false (`superseded`).
- Impact: the newly open Route could briefly hold the departed Route's base/seed key until
  its own baseline re-seeded; a subsequent save of the new Route could base on the stale
  value.
- Recommendation: guard every deferred rebase and save effect on the start ownership token.
  Fixed in Cycle 1: `applySaveOutcome` takes `startEpoch` and `isOwned()` gates both rebase
  writes and `applySavedDirection`'s store/draft effects; the departed Route's draft slot is
  still cleared.

### Final re-audit

- Loop exit: SOUND reached after full re-audit.
- Final rollup: **SOUND within audited scope and evidence** — 0 critical, 0 high, 0 medium
  open; 2 low residuals deferred (`semantic-saved-toast-deferred-until-metadata`,
  `verification-save-cycle-transition-observability-missing`).
- Resolved: `semantic-saved-metadata-conflict-direction-effects-dropped`,
  `semantic-saved-metadata-error-direction-effects-dropped`,
  `semantic-saved-metadata-superseded-direction-effects-dropped`,
  `structural-deleted-route-direction-gone-dead-field`,
  `verification-metadata-failure-direction-effects-untested` (all Cycle 1);
  `semantic-superseded-rebase-applied-after-switch` (Cycle 1 loop discovery).
- Residual findings deferred: `semantic-saved-toast-deferred-until-metadata` (low — toast
  timing, no state corruption; fixing needs a callback port or earlier adapter split, not
  required for SOUND); `verification-save-cycle-transition-observability-missing` (low —
  pre-existing client property, not introduced by the extraction).
- Final-state reconstruction (regenerated, final — the as-found reconstruction above is
  preserved verbatim): states and transitions are unchanged from the as-found diagram; the
  three metadata-failure transitions now carry the saved Direction result to the adapter, and
  the `deleted` outcome no longer declares `directionGone`.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Refused: detourOpen and base.version < 1 / base-version-missing
    Idle --> DetourHalf: detourOpen / await saveDetour
    Idle --> RestrictionHalf: restrictionDirty
    Idle --> DirectionHalf: draftDirty
    Idle --> MetadataHalf: clean draft
    DetourHalf --> Superseded: ownership lost
    DetourHalf --> Conflict: detour failed with conflictVersion / rebase base.version
    DetourHalf --> Refused: detour failed / child-save-failed
    DetourHalf --> RestrictionHalf: detour ok / version threaded, warnings.add
    DetourHalf --> DirectionHalf: detour ok and draftDirty
    DetourHalf --> MetadataHalf: detour ok and no later half dirty
    RestrictionHalf --> Superseded: ownership lost
    RestrictionHalf --> Conflict: restriction failed with conflictVersion / rebase base.version
    RestrictionHalf --> Refused: restriction failed / child-save-failed
    RestrictionHalf --> DirectionHalf: restriction ok / warnings.clearId
    RestrictionHalf --> MetadataHalf: restriction ok and draft clean
    DirectionHalf --> Superseded: snap or conflict ownership lost / retry exhausted
    DirectionHalf --> Refused: validation refusal or non-conflict error
    DirectionHalf --> Adopted: create draft with active base direction
    DirectionHalf --> Conflict: VERSION_CONFLICT resolved blocked or mergeOpened / DIRECTION CONFLICT
    DirectionHalf --> Deleted: NOT_FOUND owned
    DirectionHalf --> Saved: direction ok owned / warnings.replace, rebase base and seed key
    DirectionHalf --> Saved: direction ok ownership lost / directionOwnershipLost
    Saved --> MetadataHalf: direction ok owned and metadata dirty
    MetadataHalf --> Saved: metadata written, adopted, or clean
    MetadataHalf --> Superseded: metadata conflict ownership lost / direction carried
    MetadataHalf --> Conflict: metadata CONFLICT or VERSION_CONFLICT owned / direction carried
    MetadataHalf --> Refused: metadata other error / direction carried, save-failed
    Refused --> [*]
    Conflict --> [*]
    Superseded --> [*]
    Deleted --> [*]
    Adopted --> [*]
    Saved --> [*]
```

| #   | State                               | Event                              | Guard                       | Action / side effects                                                                                | Next state                                     | Evidence                                                         |
| --- | ----------------------------------- | ---------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------- |
| 1   | Idle                                | run                                | detourOpen, version < 1     | none                                                                                                 | Refused (base-version-missing)                 | `saveCycle/cycle.ts:250-252`                                     |
| 2   | Idle                                | run                                | detourOpen, version ≥ 1     | await saveDetour                                                                                     | DetourHalf                                     | `saveCycle/cycle.ts:253-254`                                     |
| 3   | DetourHalf                          | detour result                      | ownership lost              | none                                                                                                 | Superseded                                     | `saveCycle/cycle.ts:254`                                         |
| 4   | DetourHalf                          | detour result                      | conflictVersion + base      | rebase base.version                                                                                  | Conflict (child detour)                        | `saveCycle/cycle.ts:256-265`                                     |
| 5   | DetourHalf                          | detour result                      | other failure               | none                                                                                                 | Refused (child-save-failed)                    | `saveCycle/cycle.ts:266`                                         |
| 6   | DetourHalf                          | detour result                      | ok + owned                  | thread directionVersion; base.version; warnings.add                                                  | RestrictionHalf / DirectionHalf / MetadataHalf | `saveCycle/cycle.ts:268-278`                                     |
| 7   | RestrictionHalf                     | run                                | version < 1                 | none                                                                                                 | Refused (base-version-missing)                 | `saveCycle/cycle.ts:279-281`                                     |
| 8   | RestrictionHalf                     | restriction result                 | conflictVersion + base      | rebase base.version                                                                                  | Conflict (child restriction)                   | `saveCycle/cycle.ts:283-295`                                     |
| 9   | RestrictionHalf                     | restriction result                 | other failure               | none                                                                                                 | Refused (child-save-failed)                    | `saveCycle/cycle.ts:295`                                         |
| 10  | RestrictionHalf                     | restriction result                 | ok + owned                  | warnings.clearId; base.version                                                                       | DirectionHalf / MetadataHalf                   | `saveCycle/cycle.ts:296-305`                                     |
| 11  | DirectionHalf                       | run                                | owned after snap            | capture token, resolvePendingSnap, re-check                                                          | continue                                       | `saveCycle/cycle.ts:35-57`                                       |
| 12  | DirectionHalf                       | snap resolved                      | ownership lost              | none                                                                                                 | Superseded                                     | `saveCycle/cycle.ts:56`                                          |
| 13  | DirectionHalf                       | draft validated                    | create, query pending/error | none                                                                                                 | Refused (route-not-loaded)                     | `saveCycle/cycle.ts:69-71`                                       |
| 14  | DirectionHalf                       | draft validated                    | create, base inactive       | none                                                                                                 | Refused (base-direction-inactive)              | `saveCycle/cycle.ts:77-79`                                       |
| 15  | DirectionHalf                       | draft validated                    | create, base active         | adopt base direction                                                                                 | Adopted                                        | `saveCycle/cycle.ts:80-98`                                       |
| 16  | DirectionHalf                       | draft validated                    | validation fails            | none                                                                                                 | Refused (validation code)                      | `saveCycle/cycle.ts:101-107`                                     |
| 17  | DirectionHalf                       | draft validated                    | current direction missing   | none                                                                                                 | Refused (direction-missing)                    | `saveCycle/cycle.ts:116-119`                                     |
| 18  | DirectionHalf                       | draft validated                    | baseVersion < 1             | none                                                                                                 | Refused (base-version-missing)                 | `saveCycle/cycle.ts:121-123`                                     |
| 19  | DirectionHalf                       | saveDirection resolved             | ownership lost              | none (caller clears draft)                                                                           | Saved (directionOwnershipLost)                 | `saveCycle/cycle.ts:134-140`                                     |
| 20  | DirectionHalf                       | saveDirection resolved             | owned                       | warnings.replace; rebase base, baseSeedKey                                                           | Saved (owned)                                  | `saveCycle/cycle.ts:142-164`                                     |
| 21  | DirectionHalf                       | rejected VERSION_CONFLICT          | ownership lost              | none                                                                                                 | Superseded                                     | `saveCycle/cycle.ts:166-167`                                     |
| 22  | DirectionHalf                       | rejected VERSION_CONFLICT          | owned, retry, first time    | readBase; re-enter with fresh base                                                                   | DirectionHalf (retry once)                     | `saveCycle/cycle.ts:168-176`                                     |
| 23  | DirectionHalf                       | rejected VERSION_CONFLICT          | owned, blocked              | none                                                                                                 | Conflict (direction blocked)                   | `saveCycle/cycle.ts:177-179`                                     |
| 24  | DirectionHalf                       | rejected VERSION_CONFLICT          | owned, resolved             | none                                                                                                 | Conflict (direction mergeOpened)               | `saveCycle/cycle.ts:180-181`                                     |
| 25  | DirectionHalf                       | rejected VERSION_CONFLICT          | retry exhausted or stale    | none                                                                                                 | Superseded                                     | `saveCycle/cycle.ts:182`                                         |
| 26  | DirectionHalf                       | rejected NOT_FOUND                 | owned                       | none                                                                                                 | Deleted (routeExists, routeName)               | `saveCycle/cycle.ts:184-198`                                     |
| 27  | DirectionHalf                       | rejected DIRECTION_EXISTS          | any                         | none                                                                                                 | Refused (direction-exists, message)            | `saveCycle/cycle.ts:199-205`                                     |
| 28  | DirectionHalf                       | rejected CONFLICT                  | owned                       | none                                                                                                 | Conflict (direction)                           | `saveCycle/cycle.ts:206-209`                                     |
| 29  | DirectionHalf                       | rejected other                     | any                         | none                                                                                                 | Refused (save-failed, message)                 | `saveCycle/cycle.ts:210-215`                                     |
| 30  | MetadataHalf                        | start                              | not owned                   | none                                                                                                 | Saved (no metadata)                            | `saveCycle/cycle.ts:374`, `445-456`                              |
| 31  | MetadataHalf                        | metadata dirty, patch non-empty    | owned                       | await updateMetadata                                                                                 | pending                                        | `saveCycle/cycle.ts:378-392`                                     |
| 32  | MetadataHalf                        | metadata update resolved           | any                         | metaVersion null; rebase meta fields; metadata written                                               | Saved                                          | `saveCycle/cycle.ts:393-405`, `447-456`                          |
| 33  | MetadataHalf                        | rejected CONFLICT/VERSION_CONFLICT | ownership lost              | returns `superseded` **with saved direction**                                                        | Superseded                                     | `saveCycle/cycle.ts:406-413`                                     |
| 34  | MetadataHalf                        | rejected CONFLICT/VERSION_CONFLICT | owned                       | metaVersion rebase; conflict **with saved direction**                                                | Conflict (metadata)                            | `saveCycle/cycle.ts:414-425`                                     |
| 35  | MetadataHalf                        | rejected other                     | any                         | refused **with saved direction**                                                                     | Refused (save-failed)                          | `saveCycle/cycle.ts:426-431`                                     |
| 36  | MetadataHalf                        | metadata dirty, patch empty        | owned                       | adopt current row; rebase meta fields                                                                | Saved (metadata adopted)                       | `saveCycle/cycle.ts:433-444`                                     |
| 37  | Saved                               | adapter apply                      | directionOwnershipLost      | clear departed draft slot only                                                                       | terminal                                       | `RouteWorkspaceProvider.tsx` `applySaveOutcome` saved branch     |
| 38  | Saved                               | adapter apply                      | owned direction             | toast, store hydration, baseline capture, history clear, drafts clear, invalidate                    | terminal                                       | `RouteWorkspaceProvider.tsx` `applySavedDirection` owned branch  |
| 39  | Saved                               | adapter apply                      | metadata written/adopted    | setRouteMeta if same route; draft clear when written                                                 | terminal                                       | `RouteWorkspaceProvider.tsx` `applySaveOutcome` saved branch     |
| 40  | Refused/Conflict/Superseded/Deleted | adapter apply                      | non-saved outcome           | carried direction effects applied under ownership guard; rebase only when owned; outcome-specific UI | terminal                                       | `RouteWorkspaceProvider.tsx` `applySaveOutcome` non-saved branch |

## Coverage and limitations

- Not verifiable: none blocking. The pre-extraction behaviour is cited from `git show
75078c2^` rather than a running build; the extraction's intent (behaviour preservation) is
  stated in `docs/plans/save-cycle-extraction.md` §Objective.
- Inferred intent: none — all findings rest on the pre-extraction behaviour and the plan's
  Objective at hierarchy rung 2.
- Commands not run: root `corepack pnpm typecheck` (blocked by pnpm 12.14.0 refusing the
  pinned `packageManager: pnpm@12.11.2`); admin `tsc --noEmit` was run instead.
- Audit date: 2027-01-01
