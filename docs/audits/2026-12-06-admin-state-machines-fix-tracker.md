#

M-14 and T26 are deliberately open: the fare-edit precondition needs a `fare_configs.version` column and a server-side check, so it is scheduled with the schema work rather than the SPA pass.
Admin state-machine fix tracker

**Created:** 2026-12-06
**Baseline:** `fix/admin-state-machine` at `35f00a7` (`fix(admin): clear a late detour save's own draft`)
**Source audit:** the read-only state-machine audit delivered in chat on 2026-12-06, reconciled against
`docs/audits/2026-12-05-admin-state-machines-reaudit-2.md` and
`docs/audits/2026-12-06-admin-state-machines-fix-verification.md`.
**Verified baseline:** `corepack pnpm --filter admin test` → 76 files / 713 tests, exit 0.
**Current state:** tracker only. No source, test or configuration file has been changed.

This document is the working record for the fix pass. The earlier documents stay authoritative for
what was already fixed and why; this one tracks what is still open, including the test-integrity gaps
that the green suite hides.

---

## 0. How to use this doc

### Status legend

| Mark | Meaning                                        |
| ---- | ---------------------------------------------- |
| ☐    | Open — not started                             |
| ◐    | In progress or partially fixed                 |
| ☑    | Fixed and verified                             |
| ⊘    | Dropped — with a reason recorded below         |
| ⏸    | Deferred — decision recorded, not in this pass |

### Definition of done (per finding)

A finding is `☑` only when all of these hold:

1. The behaviour is fixed at the source of the state machine, not at a caller that happens to avoid it.
2. Its test (column **Test**) exists, fails before the fix and passes after. If a test is genuinely
   infeasible, the reason is written in **Notes** and a manual reproduction is recorded instead.
3. The admin gates are green: `test`, `typecheck`, root `lint`, `format:check`.
4. Any touched server or shared package passes its own gates (server integration needs the local stack).
5. This document is updated in the same commit as the fix.
6. No unrelated behaviour changes ride along. If a fix necessarily changes a contract, the contract
   document (`docs/ADMIN.md`, an ADR, or the roadmap) is updated in the same commit.

### Gate commands

```powershell
corepack pnpm --filter admin test
corepack pnpm --filter admin typecheck
corepack pnpm lint
corepack pnpm format:check
```

Add `corepack pnpm --filter server test`, `corepack pnpm --filter @komyuter/shared test`, or
`node --test deploy/pre-deploy.test.mjs` only when the change reaches those packages. pnpm runs through
`corepack` so the pinned version is honoured.

### Severity definitions used here

- **High** — silent data loss or corruption, a write against the wrong entity, or a state the operator
  cannot leave without reloading.
- **Medium** — wrong state or lost work with a plausible trigger, a write based on stale data, or a
  contract the UI advertises but does not keep.
- **Low** — cosmetic, very narrow, defence-in-depth, or a future hazard.

Severity is the audit's calibrated severity; do not re-litigate it while fixing. If a fix reveals a
larger problem, add a new row rather than silently widening the scope.

---

## 1. Board

| Bucket | Count | Open |
| ------ | ----: | ---: |
| High   |     2 |    0 |
| Medium |    16 |    1 |
| Low    |    26 |    0 |
| Test   |    22 |    1 |

Test count = 6 inherited gaps (T3, T4, T6, T7, T9, T10) + 16 new requirements (T11–T26).

---

## 2. High

### H-A · A metadata conflict is “resolved” by re-sending the whole stale row

- **Severity:** High (silent overwrite of a colleague's field)
- **Evidence:** `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx:1474-1491`
  (PUT of all five metadata fields with `base_version`), `1534-1555` (409 catch records
  `metaVersionRef.current = error.currentVersion` and refetches), `isRouteMetaDirty(meta, current)`
  compared against the refetched row. `docs/adr/0020-concurrent-plotting-safety.md:47` requires
  field-by-field metadata resolution; the direction half does it at `Provider:638-641`.
- **Trigger:** two admins edit disjoint metadata fields (one `name`, the other `color`). The second
  gets `409 VERSION_CONFLICT`, follows the notice's “adjust and save again”, and saves.
- **Consequence:** the retry PUTs the full stale row at the winner's version. The colleague's `color`
  differs from this admin's stale copy, so it is included and overwritten. No second conflict is
  possible because the version now matches. The conflict copy advertises the destructive path.
- **Fix direction:** send only fields changed relative to the base snapshot (preferred if the server
  schema accepts a partial metadata patch), or refetch and re-apply the local diff before re-sending,
  or resolve metadata field by field like directions. Decide against the actual PUT schema before
  coding; record the choice in **Notes**.
- **Test:** T11 — two versions with disjoint field changes; assert the second PUT neither contains nor
  overwrites the colleague's field, and that the local field lands.
- **Status:** ☑ · **Commit:** `fix(admin): re-base only the metadata fields this save changed` · **Notes:** the
  server's partial Route update accepts a diff, so a metadata save now sends only the fields that differ from
  its base; a re-base at the winner's version therefore leaves the colleague's fields alone. The T11 test also
  exposed a deep-link seeding bug this fix depended on: the Route open cleared `baseMetaRef` after the seeding
  effect had run, so the base stayed null and the local edit was adopted away. The effect now waits until the
  store has opened the Route and re-runs on that open.

### H-B · A late “Search this area” answer resurrects a dead session as a stuck plate

- **Severity:** High (unexitable UI state; availability, not data loss)
- **Evidence:** `apps/admin/src/features/routes/PoiSearchBar.tsx:157-167` (early return before the
  sequence bump at `170`), `261-300` (`runAreaSearch` commits on seq, controller never aborted),
  `303-309` / `317-322` (exit/clear do not bump the seq). `SearchResultsPanel.tsx:115-128` writes the
  snapshot during render; `182-184` applies `pointer-events-none` / `aria-hidden`; the `[searchActive]`
  closing timer never re-runs because `searchActive` stayed `false`.
- **Trigger:** start an area search → press Esc or clear before the response → response arrives.
- **Consequence:** `setPoiSearch` and `setPoiCandidates` run with no session. The panel re-renders as a
  ghost results plate over the properties column, ignores Esc and row clicks, and cannot be dismissed
  except by starting a new ≥3-character search or reloading. Pins are also added for a dead search.
- **Fix direction:** a session epoch bumped by every session end (exit, clear, new query, new area
  search) and checked before committing; abort the controller on exit/unmount; derive the plate from
  `searchActive` rather than row count alone.
- **Test:** T12 — deferred area-search promise, exit, resolve; assert no search state/candidates and
  no panel.
- **Status:** ☑ · **Commit:** `fix(admin): end a search session with its answers` · **Notes:** every
  session end (exit, clear, sub-3-character query, searchActive false) bumps the epoch and aborts the
  area controller; both query paths require a live session at commit. T12 covers the late area answer
  and the ghost plate; both tests were red on the parent and are green now.

---

## 3. Medium

| ID   | Finding                                                                                       | Evidence                                                                                         | Fix direction                                                                                        | Test | Status |
| ---- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ---- | ------ |
| M-1  | Detour save failure writes to whichever editor is open                                        | `useDetourSave.ts:178-195, 221-231`; `RouteHeader.tsx:290-347, 349-355`                          | Gate `setDeleted` / `setLastError` on a `sameSession` captured before the request                    | T13  | ☑      |
| M-2  | Edit save clears the per-detour draft even when a newer session reopened the same detour      | `useDetourSave.ts:65-76`                                                                         | Gate the per-detour clear on `sameSession` (or key drafts by session)                                | T14  | ☑      |
| M-3  | Failed sign-in clears another tab's fresh token                                               | `features/auth/auth.tsx:227, 236`                                                                | Clear only when the stored token equals the token the attempt started with                           | T15  | ☑      |
| M-4  | Login transport failure enters `unreachable` with no session to resume                        | `auth.tsx:231-235`; `features/auth/api.ts:61-70`; `BackendUnreachable.tsx:31-34`                 | Enter `unreachable` only when a token exists; otherwise stay unauthenticated and show the form error | T16  | ☑      |
| M-5  | Leaving mid-save makes Save silently inert                                                    | `plottingStore.ts:884-930`; `Provider:229, 1363, 1564-1567`                                      | Keep an externally visible in-flight flag or refuse the leave; scope the `finally` to its batch      | T19  | ☑      |
| M-6  | Restriction draft persists only on unmount/direction change, so refresh loses the typed range | `pages/RouteWorkspace.tsx:125-142` (only writer); contrast `DetourGroup.tsx:150-165`             | Mirror on every change (debounced), like the detour draft writer                                     | T17  | ☑      |
| M-7  | Same-route restore ignores dirty; the offer list is a stale snapshot                          | `Provider:390-414, 518-523, 550-572`; `StatusBar.tsx:170-175`                                    | Filter the live own offer on dirty; refuse a same-route restore over dirty with a toast              | T18  | ☑      |
| M-8  | A clean detail-seeded draft is never refreshed                                                | `RouteList.tsx:143-169`                                                                          | Re-seed when clean and the server ids/version differ; keep local edits when dirty                    | T23  | ☑      |
| M-9  | Snap commit marks a net-zero draft dirty                                                      | `plottingStore.ts:638-641`                                                                       | `draftDirty: !draftMatchesBaseline(...)`                                                             | T20  | ☑      |
| M-10 | `setStops` / `loadLatest` do not invalidate the pending snap                                  | `plottingStore.ts:1332-1346`; `Provider:1107-1175`                                               | `cancelPendingSnap()` and bump `snapGeneration` in both                                              | T20  | ☑      |
| M-11 | Restore adoption has no route-visit or dirty guard; a cancelled confirm can fire much later   | `Provider:536-548, 561-569, 575-583`; contrast `applyMerged` at `623-635`                        | Capture the restore epoch at request, require the intended route and a clean live draft on apply     | T18  | ☑      |
| M-12 | History is unbounded and localStorage writes are unguarded                                    | `plottingHistory.ts:44-46, 119-124`; `Provider:473-484`; `draft.ts:210-217`                      | Cap history, try/catch `setItem`, delete expired slots                                               | T21  | ☑      |
| M-13 | “Clean” ignores the connection chain, so a rewire can be stranded                             | `plottingStore.ts:187-223, 992`; `Provider:1177-1180`                                            | Include `pathStopIds`/connections in the clean test                                                  | T22  | ☑      |
| M-14 | Fare edits have no read precondition (M27 is only the diff payload)                           | `FareConfigForm.tsx:233-262`; `apps/server/src/api/fare-configs.ts:162-225`; `schema.ts:111-157` | Version column + expected-version predicate; client sends it                                         | T26  | ☐ ⏸    |
| M-15 | Account status writes against the row captured when the dialog opened                         | `AccountTable.tsx:187`; `AccountStatusDialog.tsx:36-46`                                          | Re-derive at confirm or send the expected current state and refuse on mismatch                       | T24  | ☑      |
| M-16 | A successful password change can be reported as a failure; a superseded result is swallowed   | `features/auth/api.ts` (`changePassword`); `auth.tsx:271-286`; `ChangePassword.tsx:53-61`        | Adopt the rotated token before `/me`, distinguish changed-but-`/me`-failed from superseded           | T25  | ☑      |

M-14 is marked `⏸` because it needs a schema migration and a server change; keep it in this tracker but
do not smuggle it into the SPA batch.

---

## 4. Low

| ID   | Area               | Finding                                                                                                   | Evidence                                                                    | Test candidate                             | Status |
| ---- | ------------------ | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------ | ------ |
| L-1  | Camera queue       | Lower-priority queued move is dropped; callers clear pending before scheduling                            | `cameraQueue.ts:25-48, 43`; `RouteFitter.tsx:38/52`; `PoiFocuser.tsx:53/55` | `cameraQueue.test.ts`                      | ☑      |
| L-2  | Overview fade      | `fadeTimelineRunning` is module-global; fast remount skips the new fade; `teardownFadeCancelRef` is dead  | `OverviewFade helpers.ts:66-79`; `RouteOverviewLayer.tsx:433`               | `overviewFade.test.ts`                     | ☑      |
| L-3  | Accounts           | Role select shows the old value while pending then jumps; pending state tracks only the newest variables  | `AccountTable.tsx:141-149`; `queries.ts:62-64`                              | `account-roles.test.ts`                    | ☑      |
| L-4  | Search             | Snapshot ref written during render can replay an intermediate skeleton                                    | `SearchResultsPanel.tsx:115`                                                | `searchPanelState.test.ts`                 | ☑      |
| L-5  | Route delete       | `AlertDialogAction` closes before the pending delete resolves, unlike the guarded fare/account dialogs    | `RouteList.tsx:862-867`                                                     | `navigationGuards.test.tsx` or new         | ☑      |
| L-6  | POI add            | Only `ROUTES_EDIT` gate for adding a POI as a stop is in the popup; the store checks only `saving`        | `PoiPopup.tsx:38, 94-98`; `plottingStore.ts:825-827`                        | `capabilities.test.ts`                     | ☑      |
| L-7  | Auth               | Token-swap handler leaves the old `status`/`user` visible until restore lands                             | `auth.tsx:192-208`                                                          | `auth-transport.test.ts`                   | ☑      |
| L-8  | Auth               | `restoreSession` catch-all maps unknown errors to unauthenticated while keeping the token                 | `auth.tsx` restore catch                                                    | `auth-hardening.test.tsx`                  | ☑      |
| L-9  | Auth               | `lastExpiredToken` residue after a failed sign-in                                                         | `lib/api.ts:162`; `auth.tsx` sign-in path                                   | `auth-transport.test.ts`                   | ☑      |
| L-10 | Auth               | `refreshUser` has no in-flight guard, so N bare-403 listeners cause N `/me` calls                         | `auth.tsx` refresh path                                                     | `auth-hardening.test.tsx`                  | ☑      |
| L-11 | Auth               | `endReason` is sticky across later non-authenticated restores                                             | `auth.tsx:135-138`                                                          | `require-auth.test.ts`                     | ☑      |
| L-12 | Sections           | SectionGuard is default-allow for unmapped paths; all current routes are registered                       | `SectionGuard.tsx:24-28`; `app/router.tsx:28-35`                            | `sections.test.ts`                         | ☑      |
| L-13 | Restriction drafts | Restore does not validate that the restored `selectedId`/`detourId` still exists                          | `lib/draft.ts` restriction path                                             | `draft.test.ts`                            | ☑      |
| L-14 | Detour drafts      | Restore skips re-projection/`reentryMode` and validates against the draft's stale `basePolyline`          | detour restore path                                                         | `detour-store.test.ts`                     | ☑      |
| L-15 | Restriction store  | `enter` force-clears `saving`, bypassing the request gates during restore/direction change                | `restrictionStore.ts:81-82`                                                 | `restriction-store.test.ts`                | ☑      |
| L-16 | Detour/restriction | `saving` is derived from observers keyed by the live direction, so a switch re-enables editors mid-write  | `useDetourSave.ts:44-47`; `useRestrictionSave.ts:34-36`                     | save ownership suites                      | ☑      |
| L-17 | Workspace          | Shortcut handlers ignore `anyDialogOpen` for conflict/deleted dialogs                                     | `RouteWorkspace.tsx:209-241`                                                | `navigationGuards.test.tsx`                | ☑      |
| L-18 | Workspace          | `routeEpochRef` bumps in an effect, not in `openRoute`, so at most a same-tick A→B→A escapes `stillOwned` | `Provider` epoch effect                                                     | `workspaceHarness.test.tsx`                | ☑      |
| L-19 | Workspace          | `NavConfirmDialog` Esc does not clear `pendingNavRef`                                                     | leave dialog                                                                | `leaveNav.test.tsx`                        | ☑      |
| L-20 | Workspace          | `applyMerged` does not patch `routeKeys.detail`, causing a redundant metadata PUT next save               | `Provider:623-641`                                                          | `merge.test.ts` / `saveOwnership.test.tsx` | ⊘      |
| L-21 | Drafts             | A cache-seeded draft can carry `version:0`; the refusal has no Load Latest affordance                     | `lib/draft.ts`; save refusal                                                | `draft.test.ts`                            | ☑      |
| L-22 | New route          | Dialog keeps the abandoned name/short name; `submit` has no `isPending` early return                      | `NewRouteDialog.tsx:43-51, 78-85, 103-108`                                  | new `newRouteDialog.test.tsx`              | ☑      |
| L-23 | Fares              | Fare create does not enforce a default; only reachable with zero existing configs                         | `fare-configs.ts:148`; `FareConfigForm.tsx:206-214`                         | `fare-validation.test.ts`                  | ☑      |
| L-24 | Queries            | Hook success toasts can fire after the store refuses the result; a late create can leave an orphan row    | `useRouteQueries.ts:262, 278, 331, 349`                                     | `queryError.test.tsx`                      | ☑      |
| L-25 | Detours            | `setTargetStops` only fills an empty list, so a restored target keeps a stale stop list                   | `detourStore.ts:827-831`                                                    | `detour-store.test.ts`                     | ☑      |
| L-26 | Detours            | Preview is route-bound, not direction-bound; the CTA can no-op after hiding the popup                     | `detourPreviewStore.ts:21-28`                                               | `detour-store.test.ts`                     | ☑      |

---

## 5. Test-integrity gaps

The suite is green, but these transitions are not actually asserted. Inherited IDs T3/T4/T6/T7/T9/T10
keep their meaning from `reaudit-2`; T11+ are the new requirements from this audit.

| ID  | Coverage                                                                                                  | Proposed location                                           | Findings  | Status |
| --- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------- | ------ |
| T3  | Identity change actually clears client state (caches, status, user, latches), not just `data-user`        | `auth-hardening.test.tsx`                                   | — (debt)  | ☑      |
| T4  | Real `changePassword`/`isCurrent` path (no module mock): rotation, supersede, `/me` throwing              | `forced-password-change.test.ts`, `auth-hardening.test.tsx` | M-16      | ☑      |
| T6  | Real `FareConfigForm` in the gated picker; load failure and disabled picker                               | `farePickerStates.test.tsx`, `farePickerGate.test.tsx`      | — (debt)  | ☑      |
| T7  | Direction cache patching, stops and `return_direction`                                                    | `directionCache.test.tsx`                                   | — (debt)  | ☑      |
| T9  | Provider-level `restoreDraft`, `discardDraft`, `deletedSession`, `applyMerged`                            | `workspaceHandlers.test.tsx`                                | M-7, M-11 | ☑      |
| T10 | `popstate` and `beforeunload` with a dirty draft                                                          | `unloadAndBack.test.tsx`                                    | — (debt)  | ☑      |
| T11 | Metadata 409 re-base with disjoint fields: colleague's field survives, local field lands                  | new `metadataConflictMerge.test.tsx`                        | H-A       | ☑      |
| T12 | Late area-search answer after exit: no state, no candidates, no ghost panel                               | `searchSession.test.tsx`                                    | H-B       | ☑      |
| T13 | Detour failure after a branch switch: the error lands on the editor it belongs to, or nowhere             | new `detourSaveOwnership.test.tsx`                          | M-1       | ☑      |
| T14 | Detour edit save resolving after a newer session reopened the same detour does not clear the new draft    | new `detourDraftClear.test.tsx`                             | M-2       | ☑      |
| T15 | Failed sign-in with a foreign token stored: the foreign token survives                                    | `auth-hardening.test.tsx`                                   | M-3       | ☑      |
| T16 | Login POST transport failure with no token: status is unauthenticated, not unreachable                    | `auth-hardening.test.tsx`                                   | M-4       | ☑      |
| T17 | Restriction range is persisted on change and survives a remount/reload                                    | `restrictionDraftPersistence.test.tsx`                      | M-6       | ☑      |
| T18 | Same-route restore over dirty is refused; a cancelled/invalidated pending restore never fires later       | `restoreOwnership.test.tsx`                                 | M-7, M-11 | ☑      |
| T19 | Save during an abandoned batch: Save is visibly unavailable or the leave is refused, never a silent no-op | `saveLifecycle.test.tsx` / `saveOwnership.test.tsx`         | M-5       | ☑      |
| T20 | Net-zero snap stays clean; Load Latest inside the debounce cannot accept the old snap                     | `plotting-store.test.ts`                                    | M-9, M-10 | ☑      |
| T21 | History cap; quota failure does not throw out of the edit action; expired slots are deleted               | `plottingHistory.test.ts`, `draft.test.ts`                  | M-12      | ☑      |
| T22 | Rewire then undo: Save remains available and the chain is not reported clean                              | `plotting-store.test.ts`                                    | M-13      | ☑      |
| T23 | Clean detail draft follows a newer server version; dirty draft does not                                   | `routeDetailSeed.test.tsx`                                  | M-8       | ☑      |
| T24 | Status confirm against a row changed elsewhere is refused or re-derived                                   | `account-status.test.ts`, `account-dialogs.test.tsx`        | M-15      | ☑      |
| T25 | Password change succeeds but `/me` fails; superseded change does not claim success in this tab            | `auth-hardening.test.tsx`, `forced-password-change.test.ts` | M-16      | ☑      |
| T26 | Fare update with a stale expected version is refused (server integration)                                 | `apps/server` integration suite                             | M-14      | ☐      |

T26 is deferred with M-14; it cannot be closed from the SPA alone.

---

## 6. Reclassified and dropped (do not re-open without new evidence)

| Item                                                                | Verdict                | Reason                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace F3 — “save-as-new dead end after deleting all directions” | ⊘ Not reachable today  | `assertCreateAllowed` (`apps/server/src/api/directions.ts:232-246`) permits creation when no direction is active; route delete is a hard cascade (`routes.ts:396+`); no admin caller deactivates a single direction. Latent note for a future withdraw-and-replot UI. |
| Auth — “capability closed set is incomplete”                        | ⊘ Not a defect today   | `lib/capabilities.ts` covers exactly the five Permissions in `packages/shared/src/authorization.ts:11-19`. Revisit when a sixth Permission is added.                                                                                                                  |
| UI — “search results stay interactive after the session ends”       | ⊘ Corrected            | The plate is `pointer-events-none`; the real defect is that it is unexitable (H-B).                                                                                                                                                                                   |
| SectionGuard default-allow                                          | ⊘ Not a current escape | Every route nested under the guard is registered in `app/router.tsx:28-35`; the catch-all is outside it. Tracked as L-12 future hazard.                                                                                                                               |
| L-20 — `applyMerged` leaves `routeKeys.detail` stale                | ⊘ Already handled      | ⊘                                                                                                                                                                                                                                                                     |

---

## 7. Decisions to make before the affected batch

1. **H-A metadata merge.** Choose between a partial metadata PUT (diff from base), a refetch-and-reapply
   merge, or a per-field API. Check the actual PUT schema and zod contract first; the choice must be
   consistent with ADR-0020 line 47. Do not start H-A until this is written in **Notes**.
2. **M-14 fare version.** Is the schema + API + migration in scope for this pass, or deferred to the
   roadmap? It is a real concurrency gap but not a regression from M27.
3. **M-16 password handover.** Decide the copy and the state when the password changed but `/me` did not
   answer: adopt the rotated token and re-read `/me`, or tell the operator to reload, or both.
4. **L-11 `endReason`.** Decide whether a plain sign-out clears the revoked/expired latch, or whether the
   login screen should derive its copy from the latest event instead of the sticky field.
5. **Lows.** Decide whether the whole Low table is in this pass or only the ones that touch a Medium's
   file (cheaper to fix together).

---

## 8. Suggested batches

1. **Small and isolated:** H-B, M-1, M-2, M-3, M-4. One file each (or two), tests T12–T16.
2. **Integrity:** H-A, then M-5, M-7, M-11. Tests T11, T19, T18.
3. **Persistence:** M-6, M-8. Tests T17, T23.
4. **Plotting:** M-9, M-10, M-12, M-13. Tests T20, T21, T22.
5. **CRUD/auth:** M-15, M-16. Tests T24, T25.
6. **Deferred design:** M-14 + T26 (schema/API), after decision 2.
7. **Test debt:** close T3, T4, T6, T7, T9, T10 alongside or immediately after the batches above.
8. **Lows:** grouped by file, after the Mediums in that file, so each file is opened once.

Tests land with their fix, not in a final test-only commit, except the inherited debt (T3/T4/T6/T7/T9/T10),
which may need its own commit if a fix does not naturally touch that suite.

---

## 9. Progress log

| Date       | Item                              | Commit                                                                 | Verification                                                                                                                     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | --------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-06 | —                                 | —                                                                      | —                                                                                                                                | Tracker created; implementation not started.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 2026-12-06 | H-B                               | `fix(admin): end a search session with its answers`                    | 76 files / 715 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | T12 added (2 tests), both red on the parent commit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 2026-12-06 | M-1 + M-2                         | `fix(admin): scope a detour save to its editor`                        | 78 files / 720 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | T13/T14 added (5 tests); 3 failed on the parent (the two failure-ownership cases and the late-draft case). All failure writes and the draft clear are gated on the editor session captured before the request.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-12-06 | M-3 + M-4                         | `fix(admin): scope a failed sign-in to its own session`                | 78 files / 722 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | T15/T16 added (2 tests), both red on the parent. A failed sign-in clears only the token it started with; `unreachable` is entered only when a token exists to recover.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-12-06 | H-A                               | `fix(admin): re-base only the metadata fields this save changed`       | 79 files / 723 tests green; admin `tsc --noEmit` clean; eslint clean on changed files (one pre-existing warning); Prettier clean | T11 added (1 test), red on the parent. Metadata saves now send only the fields that differ from the base; the test also exposed the deep-link base-seeding bug, fixed by waiting for the store's `routeId`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2026-12-06 | M-5                               | `fix(admin): keep an abandoned save visible on the next route`         | 79 files / 724 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | T19 added (1 test), red on the parent. `openRoute` preserves an in-flight `saving` flag so the next Route stays locked until the abandoned batch settles; `reset` still clears it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 2026-12-06 | M-7 + M-11                        | `fix(admin): keep draft restore on the route it was requested for`     | 80 files / 727 tests green; admin `tsc --noEmit` clean; eslint clean on changed files (one pre-existing warning); Prettier clean | T18 added (3 tests), 3/3 red on the parent. The live offer is withdrawn on the first dirty tick; a same-route restore over dirty is refused with a toast; a pending adoption needs the epoch requested by the open, the intended route, and a clean live draft.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 2026-12-06 | M-6                               | `fix(admin): persist a restriction range as it is edited`              | 80 files / 729 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | T17 added (continuous write + remount, red before the subscription). The page effect moved into `useRestrictionDraftPersistence` with a live store subscription and a cleanup flush.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-06 | M-8                               | `fix(admin): refresh a clean draft when the server moves`              | 81 files / 731 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | T23 added (2 tests), the clean-version test red on the old code. The seed effect moved into `useRouteDetailSeed` so it is testable without the page, and a clean draft now follows a newer Direction version while a dirty draft is untouched.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-12-06 | M-9 + M-10                        | fix(admin): keep the snap commit honest                                | 81 files / 733 tests green; admin tsc clean; eslint clean on changed files; Prettier clean                                       | T20 added (2 tests), red on the parent. The snap commit derives dirty from draftMatchesBaseline; setStops (which Load Latest calls) cancels the pending snap and bumps the generation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-12-06 | M-12                              | `fix(admin): keep draft history within its means`                      | 81 files / 740 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | T21 added (7 tests), 7/7 red on the parent. History is capped at 50 entries at the append, the restore and the stored stack; a quota-refused slot write is dropped without throwing and leaves the index alone; expired slots are deleted on read and reclaimed before a save.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-12-06 | M-13                              | `fix(admin): keep a rewired chain from reading clean`                  | 81 files / 741 tests green; admin tsc clean; eslint clean on changed files; Prettier clean                                       | T22 added (1 test), red on the parent. savedBaseline now carries the path's stop association and the clean predicate compares it: a rewire nulls the live association while the old road path stays, so an edit plus undo can no longer read clean and hide Save.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 2026-12-06 | M-15                              | fix(admin): refuse a status change against a stale row                 | 81 files / 747 tests green; admin tsc clean; eslint clean on changed files; Prettier clean                                       | T24 added (6 tests), red on the parent. The confirm re-derives the action from the live row and refuses with a toast plus a close when it no longer matches, so a row flipped elsewhere cannot be written blind.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2026-12-06 | M-16                              | `fix(admin): report a password change by what actually happened`       | 81 files / 753 tests green; admin `tsc --noEmit` clean; eslint clean on changed files (2 pre-existing warnings); Prettier clean  | T25 added (6 tests), all 6 red on the parent. `changePassword` now answers a three-way outcome: a superseded result never stores its rotated token nor claims success; a changed password whose `/me` read failed keeps the rotated token and tells the operator to reload rather than re-entering a password that no longer exists.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-06 | T3 + T4                           | `test(admin): cover the identity swap and the password handover`       | 81 files / 754 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | T3 asserts the token swap drops the warm React Query cache, the plotted draft and its route, and clears the ending latches, not just the rendered user id. T4 is covered by the real `changePassword` adapter tests (rotation, supersede, `/me` throwing) with no module mock.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-12-06 | T6                                | `test(admin): cover the fare picker states and its real form`          | 82 files / 758 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | The picker is now exercised with the real `FareConfigForm` (which needs `reset` on both mutations), its disabled trigger, and a failed config list that reports inside the popup and retries from there without offering a create entry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2026-12-06 | T7                                | `test(admin): cover the direction cache patches a save makes`          | 82 files / 761 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | The save hook is now checked for what it writes, not only for the list it invalidates: the cached detail receives both the base and the derived return with their stops, the overview entry gets the two polylines plus lean stops and only that route is touched, and an uncached detail is left absent rather than invented.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-12-06 | T9                                | `test(admin): cover the workspace handlers the provider owns`          | 83 files / 766 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | T9 added (5 tests) in `workspaceHandlers.test.tsx`: a stored draft replaces the open route and is cleared once restored; a restore whose storage has gone leaves the live draft alone; a discard touches storage and not the open route; a NOT_FOUND save opens the deletion dialog with the draft intact; a conflict-free merge applies the colleague change, keeps the draft unsaved, and retries.                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-06 | T10                               | `test(admin): cover the unload and Back guards`                        | 84 files / 769 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | T10 added (3 tests) in `unloadAndBack.test.tsx`: a dirty draft sets `beforeunload` as prevented, a clean workspace leaves it alone, and a Back reaches the leave confirmation, leaves only after it is accepted, and keeps the draft in storage.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2026-12-06 | L-7..L-11                         | fix(admin): hold the session to what a restore actually said           | 85 files / 774 tests green; admin tsc clean; eslint clean on changed files; Prettier clean                                       | L-7 clears the identity when the stored token changes hands; L-8 reports an unexplained restore failure as unreachable instead of signed-out-with-a-token; L-9 forgets the expiry residue when a new attempt starts; L-10 shares one /me per epoch across the 403 listeners; L-11 lets a restore answer supersede the latch unless it is unreachable.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-12-06 | L-17 + L-18 + L-19 (L-20 dropped) | `fix(admin): give the keyboard and the route visit to the right owner` | 86 files / 781 tests green; admin `tsc --noEmit` clean; eslint clean on changed files; Prettier clean                            | L-17: `lib/keyboardGate.ts` answers "is a dialog open" for both the provider dialogs and any dialog/menu in the document, and the undo/redo shortcuts consult it. L-18: the Route visit counter is `plottingStore.routeVisit`, advanced inside `openRoute`/`reset`, so a same-tick A to B to A is a new visit; `routeEpochRef` is gone. L-19: dismissing the leave plate is Stay and cancels the pending navigation instead of leaving it armed. Tests: `keyboardGate.test.ts` (5), the leaveNav dismissal test, and a `routeVisit` contract test. No red run: two are new module/field additions and the dismissal is a guard (the armed ref is not observable from outside). L-20 dropped: the conflict path already writes the fresh Route into `routeKeys.detail` through `fetchQuery`. |
| 2026-12-06 | L-25 + L-26                       | fix(admin): keep a detour's stops and preview current                  | 87 files / 785 tests green; admin tsc clean; eslint clean on changed files; Prettier clean                                       | L-25 red on the parent (`expected … to have a length of 1 but got 3`): `setTargetStops` now replaces the list a restored target arrived with, and skips an identical one so the effect cannot churn. L-26 moved the ownership rule into `previewOwnedBy`, so a preview opened on another Direction is withdrawn instead of leaving a CTA that rebuilds the wrong target. Tests: `detourPreview.test.ts` (3) + 1 new `detour-store` case.                                                                                                                                                                                                                                                                                                                                                    |
| 2026-12-06 | L-21                              | `fix(admin): let an unknown base version reach the server state`       | 89 files / 795 tests green; admin tsc clean; eslint clean on changed files; Prettier clean                                       | The refusal for a save whose base version was never read now offers Load latest (the same affordance the conflict resolver uses). A cache-seeded draft edited before its detail landed adopts the Version when its frozen ancestor is exactly the server content, so it can be saved instead of only reloaded. New `lib/baselineContent.ts` + store `adoptBaselineVersion`; 10 tests added (5 pure, 2 seed, 2 store, 1 provider), 2 red on the parent.                                                                                                                                                                                                                                                                                                                                      |
| 2026-12-06 | L-13 + L-14                       | `fix(admin): restore only a draft that still fits the route`           | 89 files / 799 tests green; admin tsc clean; eslint clean on changed files; Prettier clean                                       | A restriction draft is discarded when the row it edits is gone, and keeps its range while dropping a detour the cached list no longer has; an unknown cache validates nothing so a cold start never discards work. A detour draft re-projects its split and merge onto the path the editor is now open on, drops a node that path no longer reaches (returning to its phase and clearing the loop), and re-follows the loop when both survive. 4 tests added, 4 red on the parent.                                                                                                                                                                                                                                                                                                          |
| 2026-12-06 | L-3, L-4, L-6, L-12               | `fix(admin): keep the picker, the plate and the gate honest`           | 89 files / 809 tests green; admin tsc clean; eslint clean on changed files; Prettier clean                                       | The Role picker reads the Role it is moving to while that write is pending and tracks one entry per Account, so a second change cannot borrow the first one s answer. The results plate takes its closing snapshot after the commit instead of during render, so an interrupted render cannot replay a skeleton. The plotting store refuses a POI-to-stop add for a read-only Account, fed by the map s capability answer. The section guard refuses an address the registry does not describe. 10 tests added; L-6 and L-12 red on the parent, L-3 and L-4 are new helpers with no parent to fail.                                                                                                                                                                                         |
| 2026-12-06 | L-1 + L-2                         | `fix(admin): give the camera one answer per commit`                    | 89 files / 815 tests green; admin tsc clean; eslint clean on changed files; Prettier clean                                       | A camera move a higher priority outranks is deferred to the next commit instead of dropped, and `scheduleCameraMove` now reports which request owned the commit. The overview fade is tracked per map and cancellable, so a fast remount still fades and the previously dead teardown cancel now stops the outgoing timeline. 6 tests added, all red on the parent.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 2026-12-06 | L-5, L-15, L-16                   | `fix(admin): keep a pending write in charge of its editors`            | 90 files / 820 tests green; admin tsc clean; eslint clean on changed files; Prettier clean                                       | The delete plate owns its own pending state and closes only when the server confirms, so a refusal now has somewhere to be read (the old action closed before the request resolved). Entering or leaving the restriction editor carries `saving` instead of clearing it, and both save hooks hold the gate from the write they own rather than from mutation observers keyed by the live Direction, so a switch cannot re-enable the editors mid-write. 5 tests added; L-15 and L-16 are red on the parent, L-5 is new extracted code with no parent to fail.                                                                                                                                                                                                                               |
| 2026-12-06 | L-22, L-23, L-24                  | `fix(admin): let a create say only what it did`                        | 92 files / 829 tests green; admin tsc clean; eslint clean on changed files; Prettier clean                                       | The New route plate starts empty again on every open and refuses a second submit while the create is in flight. The create half of FR-005 is now enforced: the first fare configuration must be the default. The four detour/restriction hooks no longer announce a success the workspace has not accepted; the owned-save toast and the RouteHeader toggle speak for themselves. 9 tests added, all 9 red on the parent.                                                                                                                                                                                                                                                                                                                                                                   |

---

## 10. Per-commit checklist

- [ ] The finding is addressed at the state-machine source (store/provider/hook), not only at the call site.
- [ ] The test fails on the parent commit and passes on this one.
- [ ] `corepack pnpm --filter admin test`
- [ ] `corepack pnpm exec tsc --noEmit -p apps/admin/tsconfig.json`
- [ ] `corepack pnpm lint` (or eslint on the changed files while the ignored `.security-audit/` artifact is present)
- [ ] `corepack pnpm format:check`
- [ ] Server/shared gates if touched.
- [ ] Tracker row updated (status, commit, notes).
- [ ] No drive-by refactor, no second finding smuggled into the same commit.
