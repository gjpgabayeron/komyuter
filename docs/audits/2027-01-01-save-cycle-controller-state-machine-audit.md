---
status: active
date: 2027-01-01
---

# Save Cycle controller state machine audit

> **Overall result: CONDITIONAL**
> Findings: 0 critical · 0 high · 1 medium · 0 low? — see counts below: 0 critical · 0 high · 1 medium · 3 low · 0 info

## Audit scope and method

- Machine(s) audited: **Save Cycle controller** — `SaveCycle.save()` and its provider adapter,
  after the controller redesign in commit `64a5dbc` (plan `a4f8eaa`). Form: enum/outcome-driven
  stateful controller over explicit base fields and an outcome envelope.
- Audit unit: the redesigned Save Cycle controller and its adapter; the child save hooks,
  `rules.ts`, draft storage, `beginResolution` and server code are unchanged by the redesign and
  stay outside the unit.
- Boundary — included: `apps/admin/src/features/routes/workspace/saveCycle/index.ts`,
  `cycle.ts`, `rules.ts`; `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx`
  (`cycleRef` seeding sites, `saveDeps`, `applySaveOutcome`, `applySavedDirection`,
  `applyMetadataEffect`, `saveAll`); `apps/admin/src/tests/save-cycle.test.ts`.
- Boundary — excluded: `useDetourSave` / `useRestrictionSave`, `lib/draft.ts`,
  `beginResolution` / `applyMerged` merge logic, server handlers, the workspace page/header.
- External dependencies: persist direction/metadata ports, child save ports, conflict-resolution
  port, `setWarnings` updater, React query cache, sonner toasts.
- Source-of-truth hierarchy used: project docs (`docs/plans/save-cycle-controller-redesign.md`,
  `docs/plans/save-cycle-extraction.md`, `docs/audits/2027-01-01-save-cycle-state-machine-audit.md`,
  ADR-0020) > tests (`save-cycle.test.ts`, workspace harness tests) > code patterns; the
  previously audited behaviour (`c9bcd46`) is the behaviour-preservation intent.
- Mode: C — Audit + Document + Fix.
- Evidence commands run: `corepack pnpm --filter admin exec tsc --noEmit` → exit 0;
  `corepack pnpm --filter admin test` → 93 files / 858 tests passed; `corepack pnpm exec eslint
<changed files>` → 0 errors, 1 pre-existing `react-refresh` warning; `git status --short` at
  entry → clean at `64a5dbc`.
- Verification baseline (Mode C): admin suite 93 files / 858 tests passed; admin `tsc` exit 0;
  eslint on the controller, provider and tests 0 errors.
- Searched: the included files in full, the controller tests, the harness adapter tests.
- Not searched: server save handlers, child save hook internals, other admin features.

## Reconstructed state machine

### Save Cycle controller

```mermaid
stateDiagram-v2
    [*] --> Seeded
    Seeded --> ChildDetour: save [detourOpen and base.version >= 1] / await detour
    Seeded --> Refused: save [detourOpen and base.version < 1] / base-version-missing
    Seeded --> ChildRestriction: save [no detourOpen and restrictionDirty]
    Seeded --> DirectionHalf: save [no child dirty and draftDirty]
    Seeded --> MetadataHalf: save [no child dirty and draft clean]
    ChildDetour --> Superseded: result [ownership lost]
    ChildDetour --> Conflict: failed [conflictVersion and base] / base.version = conflictVersion
    ChildDetour --> Refused: failed / child-save-failed
    ChildDetour --> ChildRestriction: ok [owned] / version threaded, warnings added
    ChildDetour --> DirectionHalf: ok and draftDirty
    ChildDetour --> MetadataHalf: ok and draft clean
    ChildRestriction --> Superseded: result [ownership lost]
    ChildRestriction --> Conflict: failed [conflictVersion and base] / base.version = conflictVersion
    ChildRestriction --> Refused: failed / child-save-failed
    ChildRestriction --> DirectionHalf: ok [owned] / warnings cleared
    ChildRestriction --> MetadataHalf: ok and draft clean
    DirectionHalf --> Superseded: snap/conflict ownership lost / retry exhausted
    DirectionHalf --> Refused: validation refusal or non-conflict error
    DirectionHalf --> Adopted: create draft with active base direction / controller adopts base
    DirectionHalf --> Conflict: VERSION_CONFLICT blocked or merge-opened / direction conflict
    DirectionHalf --> Deleted: NOT_FOUND owned
    DirectionHalf --> Saved: direction ok owned / controller updates base, warnings replaced
    DirectionHalf --> Saved: direction ok ownership lost / applied.direction carried
    Saved --> MetadataHalf: direction ok owned and metadata dirty
    MetadataHalf --> Saved: metadata written, adopted, or clean
    MetadataHalf --> Superseded: metadata conflict ownership lost / applied.direction carried
    MetadataHalf --> Conflict: metadata conflict owned / applied.direction carried
    MetadataHalf --> Refused: metadata other error / applied.direction carried, save-failed
    Refused --> [*]
    Conflict --> [*]
    Superseded --> [*]
    Deleted --> [*]
    Adopted --> [*]
    Saved --> [*]
```

| #   | State                             | Event                             | Guard                                | Action / side effects                                         | Next state (or rejection)                       | Evidence                                | Certainty |
| --- | --------------------------------- | --------------------------------- | ------------------------------------ | ------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------- | --------- |
| 1   | Seeded                            | save                              | detourOpen, base.version < 1         | none                                                          | Refused (base-version-missing)                  | `saveCycle/cycle.ts:141-143`            | confirmed |
| 2   | Seeded                            | save                              | detourOpen, base.version ≥ 1         | await detour(baseVersion)                                     | ChildDetour                                     | `saveCycle/cycle.ts:144`                | confirmed |
| 3   | ChildDetour                       | detour result                     | ownership lost                       | none                                                          | Superseded                                      | `saveCycle/cycle.ts:145`                | confirmed |
| 4   | ChildDetour                       | detour result                     | failed + conflictVersion             | controller base.version = conflictVersion                     | Conflict (child-conflict, detour)               | `saveCycle/cycle.ts:146-163`            | confirmed |
| 5   | ChildDetour                       | detour result                     | ok + owned                           | thread version; base.version; warnings added                  | ChildRestriction / DirectionHalf / MetadataHalf | `saveCycle/cycle.ts:164-180`            | confirmed |
| 6   | ChildRestriction                  | restriction result                | ownership lost / conflict / failure  | same as detour rows                                           | Superseded / Conflict / Refused                 | `saveCycle/cycle.ts:182-214`            | confirmed |
| 7   | ChildRestriction                  | restriction result                | ok + owned                           | warnings cleared; base.version                                | DirectionHalf / MetadataHalf                    | `saveCycle/cycle.ts:215-224`            | confirmed |
| 8   | DirectionHalf                     | entry                             | token captured, snap resolved, owned | none                                                          | continue                                        | `saveCycle/cycle.ts:356-368`            | confirmed |
| 9   | DirectionHalf                     | snap resolved                     | ownership lost                       | none                                                          | Superseded                                      | `saveCycle/cycle.ts:367`                | confirmed |
| 10  | DirectionHalf                     | draft validated                   | create, query pending/error          | none                                                          | Refused (route-not-loaded)                      | `saveCycle/cycle.ts:380-382`            | confirmed |
| 11  | DirectionHalf                     | draft validated                   | create, base inactive                | none                                                          | Refused (base-direction-inactive)               | `saveCycle/cycle.ts:388-390`            | confirmed |
| 12  | DirectionHalf                     | draft validated                   | create, base active                  | controller adopts base/meta/version/seed key                  | Adopted (applied.adoptedDirectionId)            | `saveCycle/cycle.ts:391-406`            | confirmed |
| 13  | DirectionHalf                     | draft validated                   | validation fails                     | none                                                          | Refused (validation code)                       | `saveCycle/cycle.ts:410-416`            | confirmed |
| 14  | DirectionHalf                     | draft validated                   | current direction missing            | none                                                          | Refused (direction-missing)                     | `saveCycle/cycle.ts:425-429`            | confirmed |
| 15  | DirectionHalf                     | draft validated                   | baseVersion < 1                      | none                                                          | Refused (base-version-missing)                  | `saveCycle/cycle.ts:430-432`            | confirmed |
| 16  | DirectionHalf                     | persist resolved                  | ownership lost                       | applied.direction carried, directionOwnershipLost             | Saved (ownership lost)                          | `saveCycle/cycle.ts:455-466`            | confirmed |
| 17  | DirectionHalf                     | persist resolved                  | owned                                | warnings replaced; controller base and seed key updated       | Saved (owned)                                   | `saveCycle/cycle.ts:467-486`            | confirmed |
| 18  | DirectionHalf                     | persist rejected VERSION_CONFLICT | ownership lost / stale               | none                                                          | Superseded                                      | `saveCycle/cycle.ts:489-500`            | confirmed |
| 19  | DirectionHalf                     | persist rejected VERSION_CONFLICT | owned, retry, first time             | re-enter with controller's (re-based) base                    | DirectionHalf (retry once)                      | `saveCycle/cycle.ts:491-493`            | confirmed |
| 20  | DirectionHalf                     | persist rejected VERSION_CONFLICT | owned, blocked/resolved              | none                                                          | Conflict (blocked / merge-opened)               | `saveCycle/cycle.ts:494-495`            | confirmed |
| 21  | DirectionHalf                     | persist rejected NOT_FOUND        | owned                                | deleted {routeExists, routeName}                              | Deleted                                         | `saveCycle/cycle.ts:497-503`            | confirmed |
| 22  | DirectionHalf                     | persist rejected DIRECTION_EXISTS | any                                  | message                                                       | Refused (direction-exists)                      | `saveCycle/cycle.ts:507-512`            | confirmed |
| 23  | DirectionHalf                     | persist rejected CONFLICT         | owned                                | none                                                          | Conflict (direction-conflict)                   | `saveCycle/cycle.ts:513-516`            | confirmed |
| 24  | DirectionHalf                     | persist rejected other            | any                                  | message                                                       | Refused (save-failed)                           | `saveCycle/cycle.ts:517-519`            | confirmed |
| 25  | MetadataHalf                      | start                             | not owned                            | none                                                          | Saved (no metadata)                             | `saveCycle/cycle.ts:246-248`, `337-339` | confirmed |
| 26  | MetadataHalf                      | metadata dirty, patch non-empty   | owned                                | await persistMetadata                                         | pending                                         | `saveCycle/cycle.ts:250-264`            | confirmed |
| 27  | MetadataHalf                      | metadata resolved                 | any                                  | controller baseMeta/baseMetaVersion updated; metaVersion null | Saved (metadata written)                        | `saveCycle/cycle.ts:265-276`            | confirmed |
| 28  | MetadataHalf                      | metadata rejected conflict        | ownership lost                       | applied.direction carried                                     | Superseded                                      | `saveCycle/cycle.ts:288-291`            | confirmed |
| 29  | MetadataHalf                      | metadata rejected conflict        | owned                                | controller metaVersion = currentVersion                       | Conflict (metadata-conflict)                    | `saveCycle/cycle.ts:292-307`            | confirmed |
| 30  | MetadataHalf                      | metadata rejected other           | any                                  | applied.direction carried                                     | Refused (save-failed)                           | `saveCycle/cycle.ts:308-319`            | confirmed |
| 31  | MetadataHalf                      | metadata dirty, patch empty       | owned                                | adopt current row into controller baseMeta/baseMetaVersion    | Saved (metadata adopted)                        | `saveCycle/cycle.ts:321-334`            | confirmed |
| 32  | Adopted                           | adapter apply                     | none                                 | setDirectionId, clearDraft, toast, invalidate detail          | terminal                                        | `RouteWorkspaceProvider.tsx:1294-1307`  | confirmed |
| 33  | Saved/Conflict/Refused/Superseded | adapter apply                     | applied.direction                    | `applySavedDirection` once under `owned`                      | terminal                                        | `RouteWorkspaceProvider.tsx:1260-1292`  | confirmed |

## Layer verdicts

| Layer             | Verdict | Basis                                                                             |
| ----------------- | ------- | --------------------------------------------------------------------------------- |
| Structural        | PASS    | Only low finding: redundant `SaveCycleStoreState` re-export (`cycle.ts:510-511`). |
| Semantic / safety | FAIL    | `semantic-adopted-visit-change-applied` (medium).                                 |
| Verification      | PASS    | Only low finding `verification-adopted-ownership-untested`; 858 tests green.      |

## Findings

### Structural findings

#### structural-controller-store-state-reexport-dead: redundant store-state type re-export

- Severity: low
- Confidence: confirmed
- Evidence: `apps/admin/src/features/routes/workspace/saveCycle/cycle.ts:510-511` re-exports
  `SaveCycleStoreState` that is already exported by `index.ts`; the comment calls it a type guard
  kept for tests, but no test imports it from `cycle.ts`.
- Affected: module surface (not a transition).
- Impact: duplicate export path with no consumer; mild surface noise.
- Recommendation: delete the re-export and the now-unused import.

### Semantic / safety findings

#### semantic-adopted-visit-change-applied: adopted outcome is applied without an ownership re-check

- Severity: medium
- Confidence: confirmed
- Evidence: the controller returns `adopted` only after its own ownership check
  (`saveCycle/cycle.ts:367`, then `:405`), but the provider's adapter computes `owned`
  (`RouteWorkspaceProvider.tsx:1266-1267`) and never asks it in the `adopted` branch
  (`RouteWorkspaceProvider.tsx:1294-1307`): it sets the Direction id, clears the create draft,
  toasts and invalidates the detail. A Route visit change between the await that resumed the
  controller and the adapter's synchronous apply (`RouteWorkspaceProvider.tsx` `saveAll`
  awaiting `cycle.save()`) therefore writes the departed Route's Direction onto the newly open
  visit. The pre-redesign adapter guarded deferred effects with the start ownership token
  (`c9bcd46` `applySaveOutcome` `isOwned()` gate).
- Affected: transition rows 12, 32; `Adopted` → adapter apply.
- Impact: a visit switch in a narrow window can set a Direction id on the wrong Route visit,
  clear the wrong draft slot and show a false "draft attached" notice; recoverable by reload.
- Recommendation: return early from the `adopted` branch when `!owned`, or clear only the
  departed draft slot (matching the direction ownership-lost handling).

### Verification findings

#### verification-adopted-ownership-untested: no test pins adoption under a visit change

- Severity: low
- Confidence: confirmed
- Evidence: `apps/admin/src/tests/save-cycle.test.ts` covers adoption (`"adopts the existing base
direction on a create draft"`) but no test exercises a Route visit change between the snap
  await and adoption; the harness tests do not cover that window either.
- Affected: transition rows 12, 32.
- Impact: the missing guard above passed the suite unnoticed.
- Recommendation: add the guard (finding above) and cover the adapter branch if the harness can
  reproduce the window; otherwise defer.

#### verification-save-cycle-transition-observability-missing: transitions are not logged

- Severity: low
- Confidence: confirmed
- Evidence: `saveCycle/cycle.ts` still has no logging/tracing; observable output remains toasts
  (`RouteWorkspaceProvider.tsx:1260-1355`).
- Affected: all transitions.
- Impact: post-hoc reconstruction relies on toasts and store state only.
- Recommendation: defer — pre-existing client property, not introduced by the redesign.

## Cross-machine interactions

- Child save hooks, `beginResolution` / `applyMerged` and draft storage are unchanged; the
  controller calls `resolveConflict()` and the adapter's `applyMerged` updates the controller via
  `cycleRef.current?.update`, so the retry reads the re-based base from the controller (test
  "retries once at most after a clean-merge resolution"). No defect found.
- `cycleRef.current?.update(...)` seeding sites (draft subscription, detail seed, `applyDraft`,
  `applyMerged`, `loadLatest`, route-switch `reset()`) replace the former refs; all 858 admin
  tests pass, including the 14 workspace harness files. No defect found.

## Fix loop and re-audit (Mode C only)

### Cycle log

| Cycle | Findings addressed                                                                         | Files changed                                                                                                                        | Verification (exact command → result)                                                                                                                                                                                                                         | Delta re-audit result                                                                                                                     | Commit                                                                                                                                                                                                                            |
| ----- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `semantic-adopted-visit-change-applied`, `structural-controller-store-state-reexport-dead` | `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx`, `apps/admin/src/features/routes/workspace/saveCycle/cycle.ts` | `corepack pnpm --filter admin exec tsc --noEmit` → exit 0; `corepack pnpm --filter admin test` → 93 files / 858 tests passed (baseline 858); `corepack pnpm exec eslint <changed files>` → 0 errors, 1 pre-existing `react-refresh` warning; prettier applied | Delta re-audit: adopted branch now gated by `owned` (clears only the departed create slot); redundant re-export removed; no new findings. | Not committed yet at verification — see closing commit below. Prescribed single cycle commit: the audit document plus the two changed files. Subject: `fix(admin): gate Save Cycle adoption on ownership and drop dead re-export` |

### Final re-audit

- Loop exit: SOUND reached after full re-audit.
- Final rollup: **SOUND within audited scope and evidence** — 0 critical, 0 high, 0 medium
  open; 2 low residuals deferred (`verification-adopted-ownership-untested`,
  `verification-save-cycle-transition-observability-missing`).
- Resolved: `semantic-adopted-visit-change-applied`,
  `structural-controller-store-state-reexport-dead` (Cycle 1).
- Residual findings deferred: `verification-adopted-ownership-untested` (low — the window is a
  microtask gap not reproducible in the current harness; the guard is now visible in the adapter);
  `verification-save-cycle-transition-observability-missing` (low — pre-existing client property,
  not introduced by the redesign).
- Final-state reconstruction (regenerated, final — the as-found reconstruction above is preserved
  verbatim): states and transitions are unchanged; the `Adopted` adapter row now carries an
  ownership guard, and the redundant store-state re-export is gone.

```mermaid
stateDiagram-v2
    [*] --> Seeded
    Seeded --> ChildDetour: save [detourOpen and base.version >= 1] / await detour
    Seeded --> Refused: save [detourOpen and base.version < 1] / base-version-missing
    Seeded --> ChildRestriction: save [restrictionDirty]
    Seeded --> DirectionHalf: save [draftDirty]
    Seeded --> MetadataHalf: save [clean draft]
    ChildDetour --> Superseded: result [ownership lost]
    ChildDetour --> Conflict: failed [conflictVersion and base] / base.version re-based
    ChildDetour --> Refused: failed / child-save-failed
    ChildDetour --> ChildRestriction: ok [owned] / version threaded, warnings added
    ChildDetour --> DirectionHalf: ok and draftDirty
    ChildDetour --> MetadataHalf: ok and draft clean
    ChildRestriction --> Superseded: result [ownership lost]
    ChildRestriction --> Conflict: failed [conflictVersion and base] / base.version re-based
    ChildRestriction --> Refused: failed / child-save-failed
    ChildRestriction --> DirectionHalf: ok [owned] / warnings cleared
    ChildRestriction --> MetadataHalf: ok and draft clean
    DirectionHalf --> Superseded: snap/conflict ownership lost / retry exhausted
    DirectionHalf --> Refused: validation refusal or non-conflict error
    DirectionHalf --> Adopted: create draft with active base direction / controller adopts base
    DirectionHalf --> Conflict: VERSION_CONFLICT blocked or merge-opened / direction conflict
    DirectionHalf --> Deleted: NOT_FOUND owned
    DirectionHalf --> Saved: direction ok owned / controller updates base, warnings replaced
    DirectionHalf --> Saved: direction ok ownership lost / applied.direction carried
    Saved --> MetadataHalf: direction ok owned and metadata dirty
    MetadataHalf --> Saved: metadata written, adopted, or clean
    MetadataHalf --> Superseded: metadata conflict ownership lost / applied.direction carried
    MetadataHalf --> Conflict: metadata conflict owned / applied.direction carried
    MetadataHalf --> Refused: metadata other error / applied.direction carried, save-failed
    Adopted --> [*]: adapter apply [owned] / setDirectionId, clearDraft, toast, invalidate
    Adopted --> [*]: adapter apply [not owned] / clear departed create draft only
    Refused --> [*]
    Conflict --> [*]
    Superseded --> [*]
    Deleted --> [*]
    Saved --> [*]
```

| #   | State                                             | Event                  | Guard / action                                                                                          | Next state                                      | Evidence                               |
| --- | ------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------- |
| 1   | Seeded                                            | save                   | detourOpen, version < 1 → base-version-missing                                                          | Refused                                         | `saveCycle/cycle.ts:140-142`           |
| 2   | Seeded                                            | save                   | detourOpen, version ≥ 1 → await detour                                                                  | ChildDetour                                     | `saveCycle/cycle.ts:143`               |
| 3   | ChildDetour                                       | result                 | ownership lost → Superseded; conflict/failure as-found rows 3-5                                         | Superseded / Conflict / Refused                 | `saveCycle/cycle.ts:144-179`           |
| 4   | ChildDetour                                       | result                 | ok + owned → version threaded, warnings added                                                           | ChildRestriction / DirectionHalf / MetadataHalf | `saveCycle/cycle.ts:164-179`           |
| 5   | ChildRestriction                                  | result                 | ownership lost / conflict / failure / ok as-found rows 6-7                                              | Superseded / Conflict / Refused / next          | `saveCycle/cycle.ts:181-223`           |
| 6   | DirectionHalf                                     | entry                  | token captured before snap await; ownership re-checked                                                  | continue / Superseded                           | `saveCycle/cycle.ts:355-367`           |
| 7   | DirectionHalf                                     | validation             | refusal codes, adoption, direction-missing, base-version-missing                                        | Refused / Adopted                               | `saveCycle/cycle.ts:379-432`           |
| 8   | DirectionHalf                                     | persist resolved       | ownership lost → applied.direction + directionOwnershipLost; owned → warnings replaced, base updated    | Saved                                           | `saveCycle/cycle.ts:454-486`           |
| 9   | DirectionHalf                                     | persist rejected       | VERSION_CONFLICT retry/blocked/resolved/stale; NOT_FOUND; DIRECTION_EXISTS; CONFLICT; other             | Superseded / Conflict / Deleted / Refused       | `saveCycle/cycle.ts:488-519`           |
| 10  | MetadataHalf                                      | start / dirty / update | not owned → Saved; dirty → persist; success updates controller meta base                                | Saved / Conflict / Refused / Superseded         | `saveCycle/cycle.ts:246-339`           |
| 11  | Adopted                                           | adapter apply          | **owned** → setDirectionId, clearDraft, toast, invalidate; not owned → clear departed create draft only | terminal                                        | `RouteWorkspaceProvider.tsx:1294-1315` |
| 12  | Saved / Conflict / Refused / Superseded / Deleted | adapter apply          | `applied.direction` applied once under ownership; then status UI                                        | terminal                                        | `RouteWorkspaceProvider.tsx:1260-1395` |

## Coverage and limitations

- Not verifiable: none blocking. The narrow visit-change window is reasoned from the code
  (microtask gap between `cycle.save()` resolving and the adapter running).
- Inferred intent: none — findings rest on the prior audited behaviour (`c9bcd46`) and the
  redesign plan's Objective.
- Commands not run: root `corepack pnpm typecheck` (blocked by the pnpm version guard); admin
  `tsc --noEmit` ran instead.
- Audit date: 2027-01-01
