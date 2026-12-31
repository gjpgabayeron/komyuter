# Route plotting/editing workspace — state machine audit

**Scope:** the admin route plotting/editing workspace only — the plotting store, the workspace
provider's save/draft/conflict/navigation machines, the stop-list editing surface, the detour editor
and the restriction editor as they interact with the workspace. Report-only: no code was changed.

**Base commit:** `4ae956e` (the fix-verification HEAD of the previous cycle —
`docs/audits/2026-12-06-admin-state-machines-fix-verification.md`).

**Audited HEAD:** `4ae956eeb2230ba7afa7eadaa778d54adc0f980c` ("M2d: harden the admin state machines,
fix the seed drift, and bound the audit loop (#99)"). Working tree clean at read time.

**Date:** 2026-12-08.

## Rubric

Quoted verbatim from `.opencode/skills/audit/SKILL.md`:

```text
High   wrong data, wrong authorization, wrong money formula, or data loss or
       corruption reachable by a normal workflow.
Medium a workflow that gets stuck, silently no-ops, or reports success for
       something that did not happen; recoverable by reloading.
Low    a reasoning defect with a narrow trigger, cosmetic, or a latent hazard.
Test   the suite is green but a real transition is unasserted.
```

`Critical` is retired. No stop-ship flag was raised: nothing found here corrupts committed data or
identity state from a routine workflow.

## Budget and timebox

One pass, at most 15 findings, early stop once the last five findings in a row are `Low`/`Test`.
Actual: **six findings and three test gaps**, in one reading pass. The early-stop rule fired at
`PW-06` (`PW-02`–`PW-06` are all `Low`). Timebox: a single read-only pass; no browser-driven
reproduction, no test run, no fixes.

## Coverage

Read end to end (or in the sections named):

- `apps/admin/src/lib/plottingStore.ts` (1,716 lines) — machine states, every editing action, the snap
  pipeline, history, baseline.
- `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx` (1,838 lines) — save, draft
  writer, conflict resolution, load-latest, load-latest/adoption, navigation guards.
- `apps/admin/src/pages/RouteWorkspace.tsx` (420 lines), `features/routes/RouteList.tsx`,
  `PlotActionBar.tsx`, `StatusBar.tsx`, `properties/RouteGroup.tsx`, `RouteMap.tsx` (relevant gates),
  `useRouteQueries.ts` (cache policy), `useRouteDetailSeed.ts`.
- `apps/admin/src/features/detours/` — `detourStore.ts` (1,084 lines), `useDetourSave.ts`,
  `DetourGroup.tsx`, `target.ts` (target construction).
- `apps/admin/src/features/restrictions/` — `restrictionStore.ts`, `useRestrictionSave.ts`,
  `restrictionDraft.ts`, `useRestrictionDraftPersistence.ts`, `RestrictionPanel.tsx`,
  `RestrictionList.tsx`.
- `apps/admin/src/lib/draft.ts` (slot lifetime, debounce, index).
- Server contract touching these findings: `apps/server/src/api/detours.ts` (the `assertPointOnLine`
  calls), `apps/server/src/domain/validation.ts` (loop/on-line validation).

Reasoned from types and existing tests (not re-executed): `apps/admin/src/tests/plotting-store.test.ts`
(reorder at 684 and 1112, `setStopLinks`/undo at 1240–1527 and 1681–1790), `detour-store.test.ts`,
`saveLifecycle`, `saveOwnership`, `versioning`, `restoreOwnership`, `draftAdoption`,
`restrictionDraftPersistence`, `restrictionSaveIdentity`, `metadataConflictMerge`, `navigationGuards`,
`resolutionGuards`, `workspaceHandlers`. The suite is green at this HEAD (76 files / 713 tests) per
`AGENTS.md`; it was **not** re-run for this pass.

Skipped: accounts/auth/fares features, export, the mobile app, styling and layout, the server
integration suite, and any browser or Playwright reproduction.

Path aliases are the ones the previous audits use: `Provider` =
`apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx`; `plottingStore` =
`apps/admin/src/lib/plottingStore.ts`; `detourStore` = `apps/admin/src/features/detours/detourStore.ts`;
`restrictionStore` = `apps/admin/src/features/restrictions/restrictionStore.ts`.

---

## Findings

| ID    | Bucket | Area                 | Finding                                                                                                                                                                                                                                                                              | Evidence (file:line)                                                                                                                                                                                                                                                                                                         | Reproduction                                                                                                                                                                                                                                                                                                                                             | Expected vs actual                                                                                                                                                                                                                                                                                                                                              | Class                                                                                                                                                         | Disposition |
| ----- | ------ | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| PW-01 | Medium | Stop list reorder    | Reordering the stop list rebuilds the connection chain from placement order, records **no** history entry, and autosaves the destroyed chain into the draft. A custom `from`/`to` connection set in the stop editor is lost and Undo cannot restore it.                              | `plottingStore.ts:1379-1393`; call sites `RouteList.tsx:525`, `:536-547`, `:642`; the existing test blesses the loss: `plotting-store.test.ts:1112`                                                                                                                                                                          | 1. Open a route in edit mode. 2. Select a stop, set a custom connection in the stop editor (`setStopLinks`, `StopEditor.tsx:136/143`). 3. Drag that stop to another row, or press ArrowDown on it. 4. The map falls back to placement order. 5. Press Undo (or Ctrl+Z).                                                                                  | Expected: either the custom chain survives a compatible reorder, or the reorder is a history entry so Undo restores it (and the autosaved draft with it). Actual: `connections` is rebuilt from `nextStops`, `lastEditEntry = null`, no entry is pushed, and Ctrl+Z does nothing.                                                                               | New class — convenience action re-derives structure and opts out of history. Sibling of ledger row 6 (cancel + generation) rather than a duplicate of it.     | open        |
| PW-02 | Low    | Draft/base version   | A **clean** remote re-seed updates the stops, the polyline and `savedBaseline.version`, but the provider's frozen `baseRef` keeps the version the workspace opened at, so the next save sends a stale `base_version` and bounces through the conflict resolver.                      | `useRouteDetailSeed.ts:39-45`; `Provider:517` (freeze keyed on `routeId/directionId` only); `useRouteQueries.ts:115-120` (`staleTime: 30_000`, focus refetch)                                                                                                                                                                | 1. Admin A opens route R. 2. Admin B saves a change to R's direction. 3. A returns to the window after the 30 s stale time; the detail query refetches and the seed reseeds content + baseline version. 4. A edits a stop and presses Ctrl+S. 5. `savePlot` sends the old `base_version` → `VERSION_CONFLICT` → `beginResolution()`.                     | Expected: a save after a reseed uses the seeded baseline version. Actual: an extra fetch/merge/retry round trip, a rebuilt draft with `history: []` (undo wiped) and, for a non-mergeable change, a conflict dialog for a conflict that did not exist at edit time.                                                                                             | New class — baseline version refreshed without the writer's base. Related to ledger rows 5 and 10 but not the same check.                                     | open        |
| PW-03 | Low    | Route metadata       | Metadata typed before the first detail seed is silently replaced by the loaded row. The seed treats `baseMetaRef === null` as "no local edits".                                                                                                                                      | `Provider:482-501`; `RouteGroup.tsx:30-39` (inputs bind `routeMeta?.x ?? ""` while the seed is null); `RouteList.tsx:402` (active toggle also reaches `setRouteMeta` early)                                                                                                                                                  | 1. Open a route on a cold cache. 2. Before the detail query resolves, type a new name in Properties (or toggle Active from the list). 3. The detail lands: `hasLocalEdits` is false because `baseMetaRef` is null, so `setRouteMeta(loaded)` replaces the typed value.                                                                                   | Expected: the typed value is kept (and the row shows as dirty so Save is offered), or the fields are disabled until the seed lands. Actual: values snap back with no draft and no notice.                                                                                                                                                                       | New class — "unseeded" state read as "unmodified". Family of ledger row 5 (clean/dirty from a subset) but a distinct check.                                   | open        |
| PW-04 | Low    | Load latest / detour | "Load latest" rewrites the plotting store but never touches the detour store. An open detour editor keeps the previous base polyline as its target, so a detour placed after the reload is validated locally against the old line and refused by the server against the current one. | `Provider:1216-1284` (no detour-store call); `DetourGroup.tsx:95-105` (only stops are pushed); `detourStore.ts:827-848` (`setTargetStops` leaves `basePolyline` alone); `apps/server/src/api/detours.ts:207`, `:312`; `domain/validation.ts` (assertPointOnLine)                                                             | 1. Open a detour editor and leave it untouched. 2. Press Save; the plotting half hits a version conflict → conflict plate. 3. Click "Load latest" (only rendered in the conflict plate, `StatusBar.tsx:108-132`). 4. Place entry/exit or a waypoint on the reloaded map. 5. Save — the server refuses the point as off the current line.                 | Expected: Load latest re-bases the detour target (or closes the editor with its draft kept). Actual: the editor survives with a stale target; the only recovery is Esc, reopen, and accept the restore offer (which reprojects onto the live target). Reachability is narrow: the plate can only appear while the detour half no-ops, i.e. an untouched editor. | New class — external refresh replaces the geometry beneath a dependent editor. Cousin of ledger row 3 (adoption for the wrong route) applied to a sub-editor. | open        |
| PW-05 | Low    | Detour save session  | Closing the detour editor with Esc during an in-flight detour save resets `draftSessionId`/`saving`, so `closeAfterSave` no longer owns the editor: it skips clearing the persisted detour draft, and the next open offers a draft for a detour that was already saved.              | `RouteWorkspace.tsx:244-251` (Esc closes with no `saving` gate); `detourStore.ts:321` (`IDLE_STATE` resets `saving:false`, `draftSessionId:0`); `:533` (`close`); `useDetourSave.ts:85-96` (`closeAfterSave` only clears when `ownsEditor`); persist effect `DetourGroup.tsx:150-165`                                        | 1. Compose a valid detour. 2. Press Save and press Esc immediately (the request is in flight). 3. The save succeeds server-side. 4. Reopen "Add detour" for the direction: the restore banner is offered. 5. Restore → the label duplicates the row just created → `validateSave` refuses.                                                               | Expected: a save that succeeded leaves no draft offer for itself. Actual: the stored draft survives and restore is offered for saved content; the operator must rename the label or discard. This is the same family as ledger row 2 (session identity), but here the _lifecycle_ resets the identity rather than the request racing.                           | New class — lifecycle transition resets the identity a pending write compares against.                                                                        | open        |
| PW-06 | Low    | Restriction draft    | A restriction range started while `directionId` is still null (overview-seeded cold open) is discarded by the persistence effect's `exit()` when the detail lands — with no discard prompt — even though Save was enabled and would have refused.                                    | `useRestrictionDraftPersistence.ts:23-61` (cleanup `:60-61`; restore-or-exit `:42-49`); `PlotActionBar.tsx:370-397` (restrictions mode is not gated on `directionId`); `restrictionStore.startNew`; `useRestrictionSave.ts:51-52` (refuses with no direction); `Provider:1286-1289` (`showSave` includes `restrictionDirty`) | 1. Navigate from the overview to a route with a slow detail request (the overview cache seeds stops + polyline, `directionId` stays null). 2. Enter Restrictions mode, pick two vertices. 3. The detail resolves → `directionId` goes null → id → the effect's cleanup runs without a direction, so nothing is persisted, then `exit()` wipes the range. | Expected: either the range is persisted and restored, or the exit asks the discard question the store already implements. Actual: silent loss; before the detail lands, Save is enabled but always refuses with "Open a direction before saving restrictions."                                                                                                  | **The existing check is too narrow** (ledger row 12): `restrictionDraftPersistence` proves the direction-bound case only.                                     | open        |

### Test gaps

| ID    | Bucket | Area              | Gap                                                                                                                                                                               | Evidence                                                       | Disposition |
| ----- | ------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----------- |
| PW-T1 | Test   | Reorder           | The suite asserts that reorder records no history (so it pins the behaviour) but never asserts what happens to an existing custom chain.                                          | `plotting-store.test.ts:1112`, custom-chain tests `:1681-1790` | open        |
| PW-T2 | Test   | Load latest       | `workspaceHandlers`/`saveLifecycle` cover load-latest against the plotting store only; no test opens a detour editor across it.                                                   | `workspaceHandlers.test.tsx`, `saveLifecycle.test.tsx`         | open        |
| PW-T3 | Test   | Clean remote seed | No test drives `useRouteDetailSeed`'s `cleanDetailSeed` path far enough to assert the version the next save sends; the versioning tests start from a conflict, not from a reseed. | `versioning.test.ts`, `saveLifecycle.test.tsx`                 | open        |

---

## What was checked and rejected

These were live candidates rejected on evidence, recorded so the next pass does not re-derive them:

- **Drag-reorder off-by-one.** The drop line is drawn as a top border (insert-before), so
  `reorderStop(from, index)` matches the signalled intent; the keyboard path documents its `+2`
  compensation for the same semantics (`RouteList.tsx:525`, `:536-547`, `:642`). Correct as written.
- **Duplicate restriction create by editing fields during the save.** The whole editable region is a
  `fieldset disabled={!canEdit || saving}` (`RestrictionPanel.tsx:120-123`), and `useRestrictionSave`
  compares all eight draft fields before `markSaved`. The list's row actions are not gated on `saving`,
  but they route through `requestSelect`/`requestStartNew`, which refuse while saving.
- **A second `saveAll` while one is in flight.** `saveInFlightRef` and `setSaving` cover the toolbar,
  the hotkey and the map; `openRoute` deliberately carries `saving` so the guard survives navigation.
- **Restriction create-mode deadlock in `saveAll`.** The restriction half runs before the plotting
  half and refuses without a direction, but a restriction draft cannot exist without a direction
  _except_ in the PW-06 window, which is why PW-06 is filed against the persistence effect rather than
  against `saveAll`.
- **Missing detour save guard on `saving`.** `saveAll` is the only caller and it is single-flight; the
  editor's controls are inside a disabled fieldset.
- **Loop-close heuristic** (`plottingStore.ts:631-643`, `:1157`) and the snap debounce surviving a
  wholesale `setStops` (`cancelPendingSnap` + `snapGeneration++`) — both behave as designed and are
  already covered by tests.

## Disposition

All six findings are `open`. No code was changed in this pass and no entry was added to
`docs/audits/accepted-risk.md` — only the user accepts risk. Two of the six (`PW-02`, `PW-03`) are
timing-dependent and were derived from code, not reproduced in a browser; their trigger sequences are
exact enough to script as regression tests, which is the recommended first step for `PW-01` and
`PW-06` because both are currently _pinned_ by green tests that assert the lossy behaviour.
