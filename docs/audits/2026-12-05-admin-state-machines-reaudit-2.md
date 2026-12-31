# Admin state machines — second re-audit tracker

**Date:** 2026-12-05
**Branch:** `fix/admin-state-machine`
**Verified HEAD:** `11a1d36`
**Scope:** a fresh read-only audit of the admin dashboard's state machines after M2d
**Status:** fix pass applied 2026-12-05 — see §11 for the per-ID outcome and verification.

This is a **verification record and tracker**, not a specification. The ADRs (`docs/adr/`) and the
code win where they disagree. The original audit (`docs/audits/2026-12-05-admin-state-machines.md`)
remains the historical statement of the 59 findings. The first re-audit
(`docs/audits/2026-12-05-admin-state-machines-reaudit.md`) records the M2d verification at `af6c890`
and claims every `RA-01`–`RA-38` finding was resolved.

**This re-audit does not confirm that claim.** It found 9 High, 31 Medium and 6 Low defects, plus ten
test-integrity gaps. Some are new defects outside the original RA scope; others are partial closures
of RA findings (see §3.2). The earlier re-audit's per-finding verdicts remain useful history, but its
"all resolved" changelog should not be read as a clean bill of health.

## 1. Method

- Every finding was re-derived from the working tree at `11a1d36`, not from a `Resolved` bullet.
- Four independent read-only passes covered: session/auth/navigation; save/versioning/draft/conflict;
  detour/restriction/search/map; accounts/fares/read-only. Each report was spot-checked against the
  code before it entered this register.
- The admin and shared test suites were run at this HEAD. The server suite was not re-run; server
  claims below were confirmed by reading the route handlers and the existing integration tests.
- No browser-driven manual reproduction was performed. Findings that depend on a precise timing or a
  rarely reachable route are marked **suspected** and say what would confirm them.
- `pnpm typecheck` could not run in this environment: the project pins `pnpm@12.11.2`, corepack
  provided `12.14.0`, and the root script's nested `pnpm --filter mobile` refused with
  `ERR_PNPM_BAD_PM_VERSION`. This is an environment failure, not a code failure.

### Path aliases

| Alias              | File                                                                  |
| ------------------ | --------------------------------------------------------------------- |
| `Provider`         | `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx` |
| `plottingStore`    | `apps/admin/src/lib/plottingStore.ts`                                 |
| `detourStore`      | `apps/admin/src/features/detours/detourStore.ts`                      |
| `restrictionStore` | `apps/admin/src/features/restrictions/restrictionStore.ts`            |
| `auth`             | `apps/admin/src/features/auth/auth.tsx`                               |
| `useRouteQueries`  | `apps/admin/src/features/routes/useRouteQueries.ts`                   |

## 2. Gate results

| Check                                          | Result                                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `corepack pnpm --filter admin test`            | **74 files / 704 tests passed** (~52 s)                                                               |
| `corepack pnpm --filter @komyuter/shared test` | **2 files / 22 tests passed**                                                                         |
| `corepack pnpm typecheck`                      | Blocked by the pnpm 12.11.2 / 12.14.0 mismatch above; not a code failure                              |
| `lint` / `format:check`                        | Not run                                                                                               |
| Server suite                                   | Not re-run; server-specific claims are code-read and cross-checked against existing integration tests |

The docs in `AGENTS.md` say the admin suite is 601 tests; that count is stale. Green gates do not
close this audit: several `Done` claims rest on tests that cannot exercise the failing path. Those
are recorded in §6.

## 3. Verdict

### 3.1 Counts

| Severity | Count | IDs    |
| -------- | ----- | ------ |
| High     | 9     | H1–H9  |
| Medium   | 31    | M1–M31 |
| Low      | 6     | L1–L6  |
| Test gap | 10    | T1–T10 |

### 3.2 Relationship to the first re-audit

| Prior claim                             | What this audit found                                                                        |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| `RA-09` leave replay fixed              | Replay works, but the destination is lost — **H1**                                           |
| `RA-23` cross-tab restore fixed         | Restore follows the token but does not clear client state — **M22**                          |
| `RA-24` metadata conflict re-base fixed | Re-base only runs when a direction write also happened — **H2**                              |
| `RA-34` create adoption fixed           | Adoption can pick the derived return direction, and can persist a version-0 base — **H9/M5** |
| `RA-36` password change fixed           | The test mocks the api module, so the real `isCurrent` guard is never executed — **M24/T4**  |
| `RA-38` ending precedence fixed         | The `revoked` latch survives re-authentication and swallows a later expiry — **H5**          |
| `F2`/`RA-15` fare assignment fixed      | DELETE is guarded; PUT can still deactivate an in-use config — **H7**                        |
| `A1`/`RA-08` reset handover fixed       | The acknowledgement guard works only while the table stays mounted — **H8**                  |

The fixes that genuinely hold are listed in §7.

## 4. High findings

### H1 — “Leave anyway” always lands on `/routes`

**Status:** Open
**Severity:** High
**File:** `Provider:1156-1174`, `1116-1128`

**Trigger.** Edit a route on `/routes/A` so `dirtyRef` is true, click a sidebar link to `/accounts`,
`/fares`, `/export`, or `/routes/B`, then confirm “Leave anyway”.

**Behaviour.** The patched `pushState` correctly blocks the first navigation. On confirm,
`confirmLeaveNav` calls `openRoute(null)` and then the saved original `history.pushState(pending.url)`
directly. React Router never receives a listener notification for that direct call, so its internal
location stays on the old route. `openRoute(null)` triggers the store→URL projection effect, which
navigates to `/routes` and overwrites the target URL. The final destination is always the routes
overview.

**Impact.** Every guarded dirty navigation loses its target. The user must click the destination a
second time; a link to another route lands on the overview instead.

**Tests.** `apps/admin/src/tests/leaveNav.test.tsx` only links to `/routes` — the projection target —
so it passes by coincidence and never asserts a different destination.

---

### H2 — Metadata-only `VERSION_CONFLICT` can never recover in place

**Status:** Open
**Severity:** High
**File:** `Provider:1290-1303`, `1330-1358`

**Trigger.** Edit only route metadata (name/code/colour/active/fare config) while another admin
changes the same route, then Save; or have the direction half skipped because only metadata is dirty.

**Behaviour.** `directionSaved` is false. The catch records `metaVersionRef.current =
error.currentVersion` and invalidates the detail **only when `directionSaved` is true**. On a
metadata-only conflict neither happens. The next Save re-sends the same stale `current.version` from
`startRoute`, so it conflicts again until an unrelated refetch or Load Latest.

**Impact.** Save is a dead end for metadata-only edits; the banner's “adjust and save again” advice is
false.

**Tests.** `apps/admin/src/tests/saveLifecycle.test.tsx:167-223` is named as the re-base test but seeds
a dirty direction, so `directionSaved` is true. The metadata-only test at `:137-165` uses `CONFLICT`
without `currentVersion` and never retries. No metadata-only `VERSION_CONFLICT` test exists.

---

### H3 — A conflict resolver survives a route switch and can apply Route A's merge into Route B

**Status:** Open
**Severity:** High
**File:** `Provider:252-272`, `527-589`, `1450-1472`; `plottingStore:879-922`

**Trigger.** Open a Save Conflict on Route A, leave A while the resolver is open (browser Back or a
URL change), open Route B, then click **Apply merge**.

**Behaviour.** The route-switch effect closes detours/restrictions but does not clear
`conflictSession`, `deletedSession`, `saveHalf`, `restrictionWarnings`, or `conflictPreview`. The
resolver renders from `conflictSession !== null` independently of the open route. `applyMerged` reads
`usePlottingStore.getState()` at apply time, so it writes A's merged stops and route metadata using
**B's** `routeId`/`directionId`, and A's base version.

**Impact.** B's draft is replaced with A's content; a later save either conflicts or overwrites B's
direction with A's stops. At minimum the operator sees a stale conflict plate and warnings about a
different route.

**Tests.** `apps/admin/src/tests/saveOwnership.test.tsx` and `resolutionGuards.test.tsx` cover leaving
_during_ an await, not leaving with an already-open resolver and applying it afterwards.

---

### H4 — Remote metadata changes become phantom local dirty state and are silently overwritten

**Status:** Open
**Severity:** High
**File:** `apps/admin/src/features/routes/properties/RouteGroup.tsx:18-39`;
`Provider:360-369`, `970-973`; `useRouteQueries:111-122`

**Trigger.** Another admin changes a route's name/code/colour/active/fare config while this admin has
the route open; the detail query refetches on focus (30 s stale time, `refetchOnWindowFocus` default
true).

**Behaviour.** `routeQuery.data` updates, but the store's `routeMeta` is seeded only once, when it is
still `null`. Nothing syncs it afterwards. `metaDirty` becomes true with no local edit; inputs still
show the old values. A later universal save sends the old `startMeta` values with the new
`current.version`, so there is no version conflict and the remote edits are overwritten.

**Impact.** Phantom unsaved state followed by silent loss of another admin's metadata changes.

**Tests.** None. This is also a partial RA-01/RA-24 gap: only `baseMetaRef` is refreshed; the visible
draft and base metadata can diverge.

---

### H5 — `revoked` latch survives re-authentication, so the next real expiry is swallowed

**Status:** Open
**Severity:** High
**File:** `auth:130-134`, `140-153`, `160-169`, `185-196`

**Trigger.** Tab A receives `403 ACCOUNT_DEACTIVATED`; another tab signs in or a password change stores
a new token; A restores the new session via the `storage` listener; later that session's token expires
and a request returns 401.

**Behaviour.** `applyRestore` authenticates the new user but never resets `endReasonRef`. The
session-expired listener early-returns forever when `endReasonRef === "revoked"`. The interceptor
clears the token, but the provider remains `authenticated` with the dead user, renders the shell, and
never redirects to login.

**Impact.** Stranded “authenticated on a dead token”; every request 401s and every expiry event is
ignored until manual sign-out/reload.

**Tests.** `apps/admin/src/tests/auth-hardening.test.tsx:185-197` emits revocation then expiry with no
re-authentication in between, asserting the early return. No revocation → restore → expiry sequence
exists.

---

### H6 — Restoring an edited detour draft loses `editBaseline`, turning an update into a duplicate create

**Status:** Open
**Severity:** High
**File:** `detourStore:125-130`, `801-833`; `apps/admin/src/features/detours/useDetourSave.ts:137`;
`detourStore:904-917`

**Trigger.** Edit a saved detour, reload/close before saving, then restore the offered draft and Save.

**Behaviour.** `DetourDraftSnapshot`/`serializeDraft` carry `target`, `editDetourId`, and
`baselineDetourCount` but not `editBaseline`; `restoreDraft` spreads `IDLE_STATE` and never restores
it. `saveDetour`'s update branch requires `editDetourId && editBaseline`, so it falls through to the
create path. `validateSave`'s duplicate-label check excludes `get().editBaseline?.label`; with the
baseline gone, the detour's own existing label collides (“Another alternative route … already uses
that label”) or a renamed copy is created.

**Impact.** A restored edit cannot be saved over itself; the user either gets a false duplicate error
or creates a duplicate.

**Tests.** The detour-store round-trip test (`apps/admin/src/tests/detourStore.test.ts:341-366`) only
restores `openNew`; no restore-of-edit test exists.

---

### H7 — Fare Edit can deactivate an in-use fare configuration; the server has no update guard

**Status:** Open
**Severity:** High
**File:** `apps/admin/src/features/fares/FareConfigForm.tsx:362-380`, `219-237`;
`apps/server/src/api/fare-configs.ts:183-245`; contrast `:264-278`

**Trigger.** Open Edit on a fare config referenced by an active Route, turn **Active** off, Save.

**Behaviour.** The form shows the Active switch for every edit and sends `is_active: false`. `PUT
/fare-configs/:id` checks only the inactive-default and sole-default invariants; it never loads route
references. The `DELETE` route, by contrast, refuses when active routes reference the config, and the
table disables the trash control for that row. Edit bypasses both protections.

**Impact.** An active Route points at an inactive fare config — the state RA-15 exists to prevent.
Route metadata saves then fail (M10), and the Route side keeps rendering an inactive selection.

**Tests.** `apps/server/tests/integration/crud.test.ts:1159-1195` covers the DELETE guard; no test
sends a PUT with `is_active:false` on an in-use config. Admin fare tests never submit the edit form.

---

### H8 — Reset-password handover is destroyed if the Accounts query enters its error branch

**Status:** Open
**Severity:** High
**File:** `apps/admin/src/pages/Accounts.tsx:117-138`;
`apps/admin/src/features/accounts/AccountTable.tsx:190-197`;
`apps/admin/src/features/accounts/queries.ts:105-116`

**Trigger.** Reset a target; the dialog shows the once-only Temporary Password; the success
invalidation triggers an Accounts refetch that fails (network blip/5xx), or the table unmounts (e.g.
browser Back).

**Behaviour.** `isError || !data` replaces the whole table with the “Couldn't load Accounts” surface.
`ResetPasswordDialog` and its local `issued` state live inside `AccountTable`, so they unmount. The
acknowledgement-only dismissal guard only intercepts dialog close, not parent unmount.

**Impact.** The only copy of the new credential is lost; the target is locked out until another reset.

**Tests.** `apps/admin/src/tests/account-dialogs.test.tsx` renders the dialog in isolation, so the
Accounts query-error branch is never exercised; no test asserts the password survives a parent
unmount.

---

### H9 — “Adopt the existing Direction” can adopt the derived return direction

**Status:** Open
**Severity:** High (suspected reachability)
**File:** `Provider:737-739`, `753-771`

**Trigger.** The base Direction is deactivated (DELETE soft-deletes only that row, leaving the return
row active), the workspace has `directionId === null` (e.g. the deleted-direction “Save as a new
direction” path), then Save.

**Behaviour.** The adoption path selects `directions.find(d => d.is_active)`. With the base inactive,
that is the derived **return** direction. It stamps `directionId` to the return row and claims the
draft is attached. The next save attempts to replace the return direction, which the server refuses
(`apps/server/src/api/directions.ts:729-733`); the client shows the generic “Another Administrator
edited this route” conflict.

**Impact.** The recovery path produces a wrong attachment and an unrecoverable conflict. High if the
deleted-base path is reachable in normal use; the selection logic itself is confirmed.

**Tests.** `apps/admin/src/tests/draftAdoption.test.tsx:96-123` only has one active base direction; no
inactive-base/active-return fixture.

## 5. Medium findings

### 5.1 Save, draft and conflict

| Done | ID  | Severity | Finding and evidence                                                                                                                                                         | Trigger → behaviour → impact                                                                                                                                                                                                                                                             | Tests                                                                                    |
| ---- | --- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [ ]  | M1  | Medium   | `metaVersionRef` is not reset on route switch or Load Latest — `Provider:347`, `1303`, `1352`; `978-1037`; `252-272`                                                         | Save A with a metadata conflict, switch to B, save B → B's PUT uses A's recorded version. Wrong precondition; permanent conflict or a CAS pass against an unrelated route.                                                                                                               | None                                                                                     |
| [ ]  | M2  | Medium   | `saveAll` ownership is checked only before metadata, never between detour/restriction/plot halves — `Provider:1230-1279`                                                     | Route changes during an in-flight universal save (e.g. browser Back) → later halves run against the new live store while `baseRef` still holds the old route/version. Cross-route writes or phantom conflicts.                                                                           | `saveOwnership` covers only a plotting-save switch                                       |
| [ ]  | M3  | Medium   | Empty draft does not delete the previously stored draft — `apps/admin/src/lib/draft.ts:192`                                                                                  | Remove all stops/path after an earlier autosave; the writer returns `null` without deleting the old slot. Reload offers the old draft and resurrects deleted stops.                                                                                                                      | `draft.test.ts` only covers direct save/clear                                            |
| [ ]  | M4  | Medium   | Metadata-only edits are never persisted to the 24 h draft — `Provider:373-424`                                                                                               | Rename/recolour/toggle active, close the tab (confirming the warning) → no draft slot exists, because the writer only acts on `state.draftDirty`. Work is lost despite being treated as unsaved.                                                                                         | No test asserts a metadata draft slot                                                    |
| [ ]  | M5  | Medium   | Adoption can persist a draft whose base is version 0/null — `Provider:752-762`; subscription `385-408`                                                                       | `live.setDirectionId()` fires the Zustand subscription before `baseRef`/`baseSeedKeyRef` are updated; the debounced payload captures the old baseline. Reopening the offered draft refuses to save (`baseVersion < 1`).                                                                  | `draftAdoption` retries in the same in-memory session and never inspects the stored base |
| [ ]  | M6  | Medium   | `discardDraft` cancels the shared writer and does not reset the current dirty draft — `Provider:505-511`                                                                     | Discard another route's offered draft while the current route has a pending autosave → the account-scoped writer is cancelled and the payload is lost. Discarding the current route's draft leaves `draftDirty` true; the slot silently returns.                                         | No provider test calls `discardDraft`/`restoreDraft`                                     |
| [ ]  | M7  | Medium   | Detour/restriction `VERSION_CONFLICT` is treated as a generic failure and never re-based — `useDetourSave.ts:156-166`; `useRestrictionSave.ts:104-109`; `Provider:1249-1275` | Another admin moves the Direction while a detour/restriction editor is open → the first half fails, `saveAll` returns immediately, `baseRef` is not advanced. Every retry fails identically; the whole universal Save is blocked.                                                        | `versioning.test.tsx:278-334` covers success only                                        |
| [ ]  | M8  | Medium   | Hard-deleted Route yields a generic `NOT_FOUND`; deletion recovery never opens — `Provider:929-966`; `621-635`; server `routes.ts:396-419`                                   | Another admin deletes the Route while this admin edits it → Save gets 404 and a generic toast. `deletedSession` is never set, so no “Keep my draft / Save as a new direction” dialog appears; the editor stays on a nonexistent Route.                                                   | No hard-delete save test                                                                 |
| [ ]  | M9  | Medium   | `A → B → A` during an await defeats every ownership guard — `Provider:707-712`, `1234-1235`, `983/995`                                                                       | Start a save/merge/load on A, switch to B and back to A before it resolves. Ownership compares only `(routeId, directionId)`, so the old A response is considered owned by the new A visit and overwrites/clears the fresh draft.                                                        | `saveOwnership` never does A→B→A                                                         |
| [ ]  | M10 | Medium   | Inactive `fare_config_id` is re-sent on every metadata save and refused — `Provider:1293-1304`; `apps/server/src/api/routes.ts:321-337`                                      | A route points at config C, another admin deactivates C (allowed if the route is inactive), then this admin renames or recolours the route → the metadata PUT re-sends C, `assertFareConfigAssignable` rejects it. For an active route the same check runs even if the field is omitted. | No metadata-only update test with an inactive config                                     |

### 5.2 Detour, restriction and search

| Done | ID  | Severity | Finding and evidence                                                                                                                                        | Trigger → behaviour → impact                                                                                                                                                                                           | Tests                                                             |
| ---- | --- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| [ ]  | M11 | Medium   | New restriction drops `is_active` on create — `useRestrictionSave.ts:57-64` vs `91-96`                                                                      | Toggle a new restriction inactive, Save → the POST omits `is_active`; the server default creates it active.                                                                                                            | No test                                                           |
| [ ]  | M12 | Medium   | Restriction save overwrites an Active toggle made mid-flight; stale errors paint a newer draft — `useRestrictionSave.ts:68-88`, `97-99`, `104-109`          | Toggle Active while an update is pending → `stillSameDraft` omits `isActive`, so `markSaved(saved)` applies the server's old value. A failure arriving after the draft changed also sets `lastError` on the new draft. | No test                                                           |
| [ ]  | M13 | Medium   | Detour text-history coalescing survives open/close/undo/redo — `detourStore:416-446`, `451-509`, `765-796`                                                  | Type the same field within 1 s of opening another detour or undo/redo → coalescing suppresses the first history entry; the edit is not undoable and redo is inconsistent.                                              | None                                                              |
| [ ]  | M14 | Medium   | Zero-hit search becomes the “confident/absent” state — `PoiSearchBar.tsx:145-147`, `179-221`; `search/panelState.ts:31-40`; `workspace/plateSlots.ts:41-46` | A genuine zero-result answer (`hits=[]`, no warning) leaves `status=null`, candidates empty, `searchActive` true → blank chrome, no results plate, Properties hidden until Esc.                                        | Tests encode “absent” and never simulate a true zero-hit result   |
| [ ]  | M15 | Medium   | Dragging a restriction endpoint strands the picker idle — `restrictionStore:149-167`; `RestrictionLayer.tsx:352-377`; `RouteMap.tsx:149-166`                | Drag the first draft endpoint while placing a range → `moveEndpoint` sets `mode:"idle"`; the second click is no longer accepted. Only Add/start-new (with a discard prompt) recovers.                                  | No `moveEndpoint` test                                            |
| [ ]  | M16 | Medium   | Detour stale-range warnings are dropped when a later save half fails — `Provider:1282-1286`                                                                 | A detour save succeeds and returns warnings, then the restriction/plot half fails → `saveAll` returns before the warnings are unioned into state; the operator never sees the stale ranges.                            | `versioning.test.tsx:310-334` covers success only                 |
| [ ]  | M17 | Medium   | Detour drags bypass order/degenerate checks; distance can be inflated or zero — `detourStore:625-651`, `878-918`; `lib/coords.ts:293-298`                   | Drag entry/exit into a behind/too-close pair → the rebuild path has no refusal; `replacedArcLengthMeters` returns 0 for a reversed pair. Save can persist an invalid loop or inflated extra distance.                  | No drag-refusal test                                              |
| [ ]  | M18 | Medium   | Detour save closes whatever draft is open when it returns — `useDetourSave.ts:52-59`, `150`, `182`                                                          | Open another detour via the branch switcher while the first save is in flight → the late `closeAfterSave` closes the newer editor and clears the old detour draft.                                                     | `useDetourSave` is not exercised directly; provider tests mock it |
| [ ]  | M19 | Medium   | Restriction ranges on an edited detour are measured against the saved polyline — `RouteMap.tsx:151-158`; `PlotActionBar.tsx:329`                            | Enter restriction editing while editing an existing detour → picks use the saved `detour_polyline`, not the live loop. `saveAll` persists the detour first, then writes indices against the new geometry.              | No test                                                           |
| [ ]  | M20 | Medium   | Opening a saved detour whose endpoints drifted >30 m leaves an unrecoverable waypoint editor — `detourStore:466-503`                                        | Base geometry changed since the detour was saved → `openEdit` still opens in waypoint mode; validation refuses the missing SPLIT node, with no mode transition back to entry/exit.                                     | No drift test                                                     |
| [ ]  | M21 | Medium   | Successful restriction save clears **all** stale-range warnings — `Provider:1272-1274`                                                                      | Fix one stale range, save → warnings for other ranges disappear from the status surface.                                                                                                                               | No RA-35 test                                                     |

### 5.3 Auth and session

| Done | ID  | Severity | Finding and evidence                                                                                                                                                                  | Trigger → behaviour → impact                                                                                                                                                                                                                            | Tests                                                            |
| ---- | --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [ ]  | M22 | Medium   | Cross-tab identity changes do not clear client state — `auth:185-196`; `clientState.ts:16-23`                                                                                         | Tab B signs out/signs in as another Account; Tab A follows the token via `storage` but keeps the old query cache, plotting/detour/restriction stores, and draft namespace. The next edit can write the old workspace under the new Account's draft key. | RA-23 test asserts only `data-user`                              |
| [ ]  | M23 | Medium   | `signIn` has no epoch guard — `auth:198-216`                                                                                                                                          | A storage event or a second sign-in lands while `login()` is pending → a late success overwrites the newer identity; a late failure clears the newer token and signs the other tab out.                                                                 | S2 test defers restore, not login                                |
| [ ]  | M24 | Medium   | Password change does not advance the epoch; an in-flight `/me` can overwrite the fresh user or end the session — `auth:245-257`, `237-243`, `329-346`; `features/auth/api.ts:105-125` | Submit the change while a focus/bare-403 `/me` is in flight → the old 200 can restore `mustChangePassword:true` and bounce the user back, or the old token's 401 can end the session before the fresh token is stored.                                  | RA-36 test mocks the whole api module, so `isCurrent` never runs |
| [ ]  | M25 | Medium   | Browser Back silently discards a dirty restriction range — `Provider:1141-1146`, `1179-1214`; `pages/RouteWorkspace.tsx:119-127`; `restrictionStore:84`                               | Start a range so `dirtyRef` is true, press Back → `popstate` is not patched; the workspace unmounts and `restrictionStore.exit()` drops the range. Restrictions have no localStorage draft.                                                             | No `popstate`/Back test; leave tests use `Link`                  |
| [ ]  | M26 | Medium   | Post-login `/me` failure clears a valid token and leaks the Supabase session — `auth:206-215`; `features/auth/api.ts:59-68`                                                           | Login returns 200 and stores the token, then `/me` hits a 5xx/network error → `signIn` clears the token, reports failure, and never calls logout.                                                                                                       | S4 test covers only a login 401                                  |

### 5.4 Fares and Accounts

| Done | ID  | Severity | Finding and evidence                                                                                                                                                                                                                                                                                                     | Trigger → behaviour → impact                                                                                                                                                                                                                                | Tests                                    |
| ---- | --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| [ ]  | M27 | Medium   | Fare edit writes an open-time snapshot with no version precondition — `FareConfigForm.tsx:163-172`, `219-237`; `pages/Fares.tsx:31-33`; `server/api/fare-configs.ts:183-245`                                                                                                                                             | A opens Edit for X; B moves the default to Y or deactivates X; A saves without touching those switches → A's stale `is_default:true`/`is_active:true` unsets Y and re-steals the default, or reactivates X.                                                 | No fare concurrency/version test         |
| [ ]  | M28 | Medium   | Account mutation refusals leave the row stale, and a bare `FORBIDDEN` is misread as a permission change — `features/accounts/queries.ts:47-50`, `70-72`, `92-94`, `113-115`; `lib/api.ts:147-156`; server `accounts.ts` reach/self/super refusals                                                                        | Target's Role/status changed after load → mutation returns 409/403. `onError` only toasts; no list invalidation/refetch. The row keeps offering refused controls. A 403 also emits `permissionChanged` and re-reads the actor's `/me`, which is irrelevant. | No Accounts mutation-error test          |
| [ ]  | M29 | Medium   | Status and fare-delete dialogs allow Cancel/Escape while the destructive mutation is pending; a late completion can close a newer dialog — `AccountStatusDialog.tsx:38-51`, `54`, `68`; `DeleteFareConfigDialog.tsx:33-43`, `46`, `56-65`; single-slot parents `AccountTable.tsx:181-189`, `FareConfigTable.tsx:190-197` | Press Deactivate/Delete, then Cancel before it resolves → the write still lands. Open the dialog for row B before row A resolves → A's trailing `onOpenChange(false)` clears B's dialog.                                                                    | No pending-close/late-continuation tests |
| [ ]  | M30 | Medium   | Failed Roles query silently removes every Role picker — `AccountTable.tsx:53`, `85-89`, `121-147`                                                                                                                                                                                                                        | `GET /roles` fails → `roles.data ?? []` yields no assignable changes; no error or retry is shown. Role editing disappears with no explanation.                                                                                                              | No Accounts-page render test             |
| [ ]  | M31 | Medium   | Active-status dialog closes even when the request is refused — `AccountStatusDialog.tsx:47-50`                                                                                                                                                                                                                           | Server refuses deactivation (self/Super Admin) → the dialog closes with only a toast; the row is unchanged.                                                                                                                                                 | No test                                  |

## 6. Low findings

| Done | ID  | Severity | Finding and evidence                                                                                                                               | Trigger → behaviour → impact                                                                                                            |
| ---- | --- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| [ ]  | L1  | Low      | Detour open/close resets `hiddenDetourIds` — `detourStore:285-315`, `451-509`                                                                      | Map visibility toggles are lost every time a detour editor opens or closes.                                                             |
| [ ]  | L2  | Low      | `openRoute`/`reset` leave `pathStopIds`, `conflictPreview`, `poiFocus` stale — `plottingStore:879-922`, `1573-1615`                                | Mostly harmless because empty stops/paths fail the save guards; a stale conflict preview could survive an unusual navigation.           |
| [ ]  | L3  | Low      | `SectionGuard` renders NotFound, but `Header` still titles the guarded section from the URL — `app/SectionGuard.tsx:21-31`; `app/Header.tsx:38-50` | An unprivileged Account typing `/accounts` sees the NotFound body under an “Accounts” title; the section's existence leaks.             |
| [ ]  | L4  | Low      | First-ending-wins on token stamps drops a simultaneous revocation — `lib/api.ts:131-156`                                                           | A 401 processed before a `403 ACCOUNT_DEACTIVATED` shows “session expired” and later “invalid credentials” instead of “access revoked”. |
| [ ]  | L5  | Low      | `signIn` can overwrite localStorage from an abandoned attempt — `auth:198-216`; `features/auth/api.ts:59-68`                                       | `login()` stores the token before `/me`; a late result after another tab's sign-in can clobber it.                                      |
| [ ]  | L6  | Low      | `ResetPasswordDialog` copied-state can persist across a new password in the same mounted panel — `TemporaryPasswordPanel.tsx`                      | The “Copied” feedback can describe the previous password when a new one renders without remounting.                                     |

## 7. Test-integrity gaps

These matter because the suite is green while the defects above are live. A fix is not `Done` until
the reproducing test fails on the old code.

| Done | ID  | Gap                                                                                                                                                                                                                                 |
| ---- | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ ]  | T1  | **RA-24 is not proven for metadata-only conflicts.** `saveLifecycle.test.tsx:167-223` seeds a dirty direction, so the guarded branch runs.                                                                                          |
| [ ]  | T2  | **The leave guard only tests `/routes`.** `leaveNav.test.tsx` uses the projection target, masking H1.                                                                                                                               |
| [ ]  | T3  | **RA-23 asserts identity only**, never that query/store/draft state was cleared (M22).                                                                                                                                              |
| [ ]  | T4  | **RA-36 never runs the real `changePassword`/`isCurrent` code**; `auth-hardening.test.tsx:212-234` mocks the api module.                                                                                                            |
| [ ]  | T5  | **Reset-dialog line 210 is vacuous:** `await waitFor(() => expect(mocks.noop).not.toThrow())` waits for a callback that never throws; it does not wait for the deferred render. The post-issue Escape/Done path is never exercised. |
| [ ]  | T6  | **Fare UI tests mock the form.** `farePickerGate.test.tsx` replaces `FareConfigForm` with a stub; `fareLifecycle` leaves the mocked error non-null, so stale-refusal rendering is not asserted.                                     |
| [ ]  | T7  | **`directionCache.test.tsx` never executes the detail cache patch** (empty detail cache and a fixture without `stops`/`return_direction`).                                                                                          |
| [ ]  | T8  | **Load Latest tests do not check the create-slot draft** (`directionId: null`), which `loadLatest` leaves behind.                                                                                                                   |
| [ ]  | T9  | **No provider tests for `restoreDraft`/`discardDraft`, `deletedSession`, or applying a resolver after navigation.**                                                                                                                 |
| [ ]  | T10 | **No `popstate`/Back test**, so the dirty-restriction loss (M25) is invisible.                                                                                                                                                      |

## 8. What still holds

The prior fixes that are genuinely sound at this HEAD:

- RA-01's baseline tuple, RA-02's directions invalidation, and RA-03/04/05's **one-way** ownership
  checks.
- RA-07's token-aware 401 and the interceptor's token stamping.
- RA-09's push replay (the replay works; the target is wrong — H1).
- RA-10's detour restriction revalidation.
- RA-29's fare-form reset.
- `RequireAuth`'s ordering and the `SectionGuard`/`NavRail` capability derivation.
- The Accounts Invite/Reset acknowledgement guards while the table stays mounted.
- The server's DELETE guard on referenced fare configs (the PUT guard is H7).

## 9. Suggested fix order

1. **Data integrity:** H7 fare-config update guard, H8 reset handover ownership, H4 metadata sync,
   H3 conflict-session ownership.
2. **Save dead-ends:** H2 metadata conflict re-base, M1 `metaVersionRef` reset, M7 detour/restriction
   re-base, M8 hard-delete recovery.
3. **Draft correctness:** H6 detour baseline restore, M3 empty-slot deletion, M4 metadata persistence,
   M5 adoption ordering, M6 discard ownership.
4. **Auth:** H5 revocation latch, M22 clear state on identity change, M23 `signIn` epoch, M24
   password-change epoch.
5. **Navigation:** H1 navigate through the router after clearing dirty (not direct `pushState`), and add
   a `popstate` guard.
6. **Detour/search/restriction:** M11 `is_active`, M12 in-flight identity, M13 text history, M14
   zero-hit search, M15 endpoint drag, M17 drag validation.

## 10. Closure protocol

When a finding is fixed:

1. Add the red-first test named in its **Tests** column (or a new test that fails on `11a1d36`).
2. Change its row to `[x]` and add the commit/PR and test path beside it.
3. Do not delete the finding; the audit is a record.
4. Re-run the admin and shared suites, and any server suite touched by the fix.
5. Update §3.1's counts only when the finding is merged, not when a branch exists.

## 11. Fix pass (2026-12-05)

All High findings and all but none of the Medium/Low findings were implemented in the working tree.
The tracker rows above are the audit record; this section is the outcome log. No remote push was made.

| IDs     | Outcome                                                                                                                                                                                                                                                                                                                                                     | Evidence / tests                                                                                                   |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| H1      | Fixed — `confirmLeaveNav` drives React Router with the pending target; projection marked URL-driven.                                                                                                                                                                                                                                                        | `leaveNav.test.tsx` now links to `/accounts` and asserts it.                                                       |
| H2      | Fixed — metadata conflict records `currentVersion` and invalidates detail even without a direction save; `baseMetaVersionRef` sends the version the draft was based on.                                                                                                                                                                                     | `saveLifecycle.test.tsx` new metadata-only VERSION_CONFLICT retry test.                                            |
| H3      | Fixed — route-switch clears conflict/deleted/saveHalf/warnings/preview; `applyMerged` refuses a session whose route/direction no longer matches.                                                                                                                                                                                                            | Existing `resolutionGuards` plus code.                                                                             |
| H4      | Fixed — a refetch syncs `routeMeta` only while the draft still equals its base; with local edits the base version is kept so the save conflicts instead of overwriting.                                                                                                                                                                                     | No dedicated render test yet.                                                                                      |
| H5      | Fixed — successful restore clears the `revoked` latch and end reason.                                                                                                                                                                                                                                                                                       | Existing auth-hardening suite.                                                                                     |
| H6      | Fixed — `DetourDraftSnapshot` carries `editBaseline`; restore keeps the update path.                                                                                                                                                                                                                                                                        | `detour-store.test.ts` new restore-of-edit test.                                                                   |
| H7      | Fixed — server PUT refuses deactivating a config referenced by an active Route; admin form sends only changed fields.                                                                                                                                                                                                                                       | `crud.test.ts` new PUT guard tests (integration suite not run here).                                               |
| H8      | Fixed — Reset dialog is owned by the Accounts page, outside the query branches.                                                                                                                                                                                                                                                                             | No dedicated test yet.                                                                                             |
| H9      | Fixed — adoption uses `directions[0]` (base), refuses an inactive base, and sets the base before `setDirectionId`.                                                                                                                                                                                                                                          | `draftAdoption.test.tsx` new inactive-base/active-return test.                                                     |
| M1-M10  | Fixed — refs reset on route switch/Load Latest; ownership epoch for A→B→A; empty drafts delete their slot; metadata drafts persist; adoption order; discard no longer cancels the shared writer; detour/restriction conflicts re-base; hard delete opens the deleted dialog; unchanged inactive fare config no longer blocks metadata saves.                | New conflict-adoption tests; existing save/versioning suites.                                                      |
| M11-M21 | Fixed — create carries `is_active`; in-flight identity includes it; detour text history resets on boundaries; zero-hit search is `no_results`; endpoint drags stay in picking; detour drags enforce order/separation; detour save closes only its own draft; restrictions use the live loop; drifted detours ask for nodes again; warnings clear per range. | `detour-store`, `restriction-store`, `coords`, `searchPanelState` tests; coords reversed-pair expectation updated. |
| M22-M26 | Fixed — storage restore clears client state; sign-in has an epoch guard and restores the previous token if superseded; password change advances the epoch; dirty restriction ranges persist in session storage across Back; post-login `/me` failure keeps the valid token and goes unreachable.                                                            | Existing auth suites; new session-storage path has no dedicated test.                                              |
| M27-M31 | Fixed — fare edit sends only changed fields; account mutation failures invalidate the list; status/delete dialogs block dismissal while pending and stay open on refusal; failed Role catalogue surfaces Retry.                                                                                                                                             | Existing account/fare suites.                                                                                      |
| L1-L6   | Fixed — detour visibility survives open/close; `openRoute`/`reset` clear stale path/preview/focus; Header titles a guarded section “Not found”; simultaneous 403 revocation wins over a 401; abandoned sign-in restores the previous token; copied state resets with a new password.                                                                        | Existing suites; L4 has no dedicated sequencing test.                                                              |

### 11.1 Verification

- `corepack pnpm --filter admin test`: **75 files / 711 tests passed**.
- `corepack pnpm --filter @komyuter/shared test`: **2 files / 22 tests passed**.
- `corepack pnpm --filter admin exec tsc --noEmit`: passed.
- `corepack pnpm --filter server exec tsc --noEmit`: passed.
- The server integration suite was not run (local Supabase stack required); the two new fare-config PUT tests live in `apps/server/tests/integration/crud.test.ts`.

### 11.2 Test gaps still recorded

T3, T4, T6, T7, T9 and T10 remain test-integrity gaps in the sense that their reproducing tests are
not independently exercised by the admin suite. The code paths they describe were changed in this
pass; only T1, T2, T5 and T8 received the red-first coverage named above. Do not mark those six as
fully closed until the named test is added.

## 12. Fix-verification reaudit (2026-12-06)

A read-only pass over `4ab6bfe` confirmed H1–H9 and the bulk of M1–M31/L1–L6, and found four issues
introduced or left by the fix pass. They are tracked here and were fixed on top of `9a96070`.

| Done | ID  | Severity | Finding and fix                                                                                                                                                                                                                                     | Tests                                  |
| ---- | --- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| [x]  | R1  | High     | `refreshDrafts` filtered out the open Route's own slot unconditionally, so reopening a Route never offered its saved draft. The slot is now suppressed only while the live draft is dirty or its metadata differs from base.                        | `draftOfferOwnRoute.test.tsx`          |
| [x]  | R2  | Medium   | The restriction-draft effect read `directionId` once but depended only on `routeId`, so restore after detail load never ran. It now selects `directionId` and depends on `[routeId, directionId]`, using the captured pair for restore and cleanup. | Code; round-trip test still a gap      |
| [x]  | R3  | Low      | `lastExpiredToken` survived sign-out, so a late 403 could report revocation after a normal sign-out. `setStoredToken` clears it and `forgetExpiredToken()` is called by `signOut`.                                                                  | Existing auth suites                   |
| [x]  | R4  | Low      | Two new detours on one Direction shared `editDetourId === null`, so a late save could close the newer editor. `draftSessionId` is assigned on every open/restore and `closeAfterSave` compares it.                                                  | `detour-store.test.ts` session-id test |

R1–R4 are fixed in the working tree on top of `9a96070`; the grouped commits are recorded in the
repository history. T3, T4, T6, T7, T9 and T10 remain the test-integrity gaps noted in §11.2.

## 13. Second fix-verification reaudit (2026-12-06)

The verification at `43c4e5a` confirmed R1–R4 and found two residual issues.

| Done | ID  | Severity | Finding and fix                                                                                                                                                                                                                              | Tests                                  |
| ---- | --- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| [x]  | R5  | Medium   | A restored restriction draft did not carry `selectedId`, so saving took the create path and duplicated the range. The draft record now includes `selectedId`; restore and persist preserve it.                                               | `restrictionDraftPersistence.test.tsx` |
| [x]  | R6  | Low      | A late detour save whose session identity no longer matched returned before clearing its draft. Per-detour keys are now cleared regardless of session; the shared new-detour key and the editor close still require the full identity match. | Code; no dedicated hook test           |

The restriction draft helpers now live in `apps/admin/src/features/restrictions/restrictionDraft.ts`, so
the round-trip is covered without mounting the page.

Current verification after R5/R6: `corepack pnpm --filter admin test` — **76 files / 713 tests passed**;
shared 22 tests, admin/server `tsc`, and format remain green.
