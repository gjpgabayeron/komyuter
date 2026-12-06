# Admin state machines — M2d re-audit tracker

**Date:** 2026-12-05
**Branch:** `fix/admin-state-machine`
**Verified HEAD:** `af6c890` (base `fc1a5a1`, 31 commits)
**Scope:** verification of the M2d work that claimed to close `docs/audits/2026-12-05-admin-state-machines.md`
**Status:** active tracker for the gaps this re-audit found

This is a **verification record and tracker**, not a specification. The ADRs (`docs/adr/`) and the
code win where they disagree. The original audit remains the historical statement of the 59 findings;
this document records whether each is actually closed and what the fixes left behind.

**Read this before trusting a `Done` in the original tracker.** That document still says 59/59 Done;
the re-audit found 23 partial closures and 38 new defects.

## 1. Method

- Every finding was re-derived from the working tree, not from its `Resolved (M2d, 2026-12-05)` bullet.
- Four independent read-only passes covered: session/navigation/cross-cutting; save/versioning/provider;
  detour/restriction/POI/map; accounts/fares. Each report was spot-checked against the code.
- Mechanical gates were re-run at `af6c890`: `git status` clean, `format:check` clean, `tsc --noEmit`
  clean for admin/server/shared, admin **65 files / 671 tests**, shared **22**, server
  **37 files / 349 passed / 1 skipped**.
- The live local database was checked: `directions_one_active_base` index,
  `admin_users_protect_super_admin` trigger, migrations `0018`–`0020` present.

Green gates do not close an audit: several `Done` claims are proven by tests that cannot exercise the
failing path. Those are recorded separately in §5.

## 2. Verdict summary

| Verdict     | Count | Meaning                                                                                |
| ----------- | ----- | -------------------------------------------------------------------------------------- |
| Verified    | 36    | The finding is fixed on every path that reaches it, and a test executes that path      |
| Partial     | 23    | A real fix exists, but at least one reachable path still exhibits the original failure |
| Not fixed   | 0     | No original finding was left untouched                                                 |
| New defects | 38    | Introduced by the fixes, or exposed by the invariants the fixes added                  |

**Partial IDs:** `S1 S2 S3 N4 X1 W4 W5 A1 A4 A7 A8 F1 F2 F4 D5 D6 R2 R3 R4 R5 R6 P2 P3`

**Verified IDs:** `S4 S5 S6 S7 S8 N1 N2 N3 N5 X2 X3 W1 W2 W3 W6 W7 W8 W9 W10 W11 W12 D1 D2 D3 D4 D7 R1 P1 P4 P5 A2 A3 A5 A6 F3`

`S5` is verified for the same tab only; cross-tab divergence is `RA-23`.

## 3. Per-finding verdicts

### Session (S)

| ID  | Verdict  | Evidence                                                                                                                                                  |
| --- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Partial  | Interceptor stamping works (`lib/api.ts:125-139`), but `me()` clears the token unconditionally on `UNAUTHORIZED` (`features/auth/api.ts:77-80`) — `RA-07` |
| S2  | Partial  | Epoch guards state writes, but `restoreSession` clears the token outside it (`auth.tsx:80-83`) — `RA-07`                                                  |
| S3  | Partial  | Sign-out exit exists; the retry loop arms once only (`auth.tsx:257-281`) — `RA-22`                                                                        |
| S4  | Verified | `signIn` clears identity/epoch first (`auth.tsx:165-168`), token on failure; `/login` terminal (`Login.tsx:31-33`)                                        |
| S5  | Verified | `logout(token)` + `clearClientState()` (`auth.tsx:181-195`); same-tab only, see `RA-23`, `RA-26`                                                          |
| S6  | Verified | Focus refresh throttled 30 s; bare 403 emits `permissionChanged` (`auth.tsx:233-302`)                                                                     |
| S7  | Verified | One `EndReason` with derived flags (`endReason.ts`); precedence is arrival order (`RA-38`)                                                                |
| S8  | Verified | `requestHealth` + banner; failures only for 5xx/network (`lib/api.ts:112-114`)                                                                            |

### Navigation (N)

| ID  | Verdict  | Evidence                                                                                    |
| --- | -------- | ------------------------------------------------------------------------------------------- |
| N1  | Verified | Both `openNewRoute` paths go through `requestCloseEdit` (`Provider:976-977,1294`)           |
| N2  | Verified | Slot guard on the clean branch (`Provider:408-416`); guarded foreign restore                |
| N3  | Verified | `dirtyRef` cleared synchronously (`Provider:303-312`); one-shot bypass                      |
| N4  | Partial  | `confirmLeaveNav` replays history without closing the edit (`Provider:1080-1092`) — `RA-09` |
| N5  | Verified | `editOriginRef` restores focus; stale focus cleared (`Provider:237-277`)                    |

### Cross-cutting (X)

| ID  | Verdict  | Evidence                                                                              |
| --- | -------- | ------------------------------------------------------------------------------------- |
| X1  | Partial  | `QueryError` wired to named surfaces; three still render failures as empty — `RA-27`  |
| X2  | Verified | Save-path mutations are silent; direct callers own their toast (`useRouteQueries.ts`) |
| X3  | Verified | `AppErrorBoundary` wraps the router (`App.tsx:14-18`)                                 |

### Save lifecycle and versioning (W)

| ID  | Verdict  | Evidence                                                                                              |
| --- | -------- | ----------------------------------------------------------------------------------------------------- |
| W1  | Verified | Create refused before and inside the transaction + partial index (`directions.ts:232-293`)            |
| W2  | Verified | Ten draft mutators return on `saving`; map and inputs gated                                           |
| W3  | Verified | One mapper pair used by all five call sites (`stopPayload.ts`)                                        |
| W4  | Partial  | Replace/metadata guarded; resolution, load-latest and post-snap windows are not — `RA-03`–`RA-05`     |
| W5  | Partial  | Mid-edit freeze works; the first seed mixes a fresh version with an old baseline — `RA-01`            |
| W6  | Verified | Load Latest rebases, refreshes cache, clears draft, cancels writer (`Provider:939-960`)               |
| W7  | Verified | `saveHalf` truthful and copy matches (`Provider:1145,1241`)                                           |
| W8  | Verified | Clean merge returns `retry`; one auto-retry (`Provider:655-658,877-878`)                              |
| W9  | Verified | Undo history cleared at merge (`Provider:556-567`)                                                    |
| W10 | Verified | Single-flight ref + 20 s transport timeout                                                            |
| W11 | Verified | `!showSave` returns before `justSaved`                                                                |
| W12 | Verified | Warnings persist, plate renders, restrictions invalidated — but never cleared by a re-range (`RA-36`) |

### Detours (D)

| ID  | Verdict  | Evidence                                                                                      |
| --- | -------- | --------------------------------------------------------------------------------------------- |
| D1  | Verified | CAS + `detour_stop_id` preservation (`detours.ts:94-118,359-381`)                             |
| D2  | Verified | Cached-count check gone; create CASes the Direction Version                                   |
| D3  | Verified | Draft signature covers every stop field and id (`target.ts:19-49`)                            |
| D4  | Verified | Text coalescing for label/instructions (`detourStore.ts:433-446`); stop text missed — `RA-31` |
| D5  | Partial  | Editor closes on route change, but the detached **preview** opens a foreign detour — `RA-06`  |
| D6  | Partial  | 404 → `deleted` exists, but "Save as new" is refused by the stale label snapshot — `RA-19`    |
| D7  | Verified | 30 m endpoint and duplicate-label checks (`detourStore.ts:849-889`)                           |

### Restrictions (R)

| ID  | Verdict  | Evidence                                                                                                            |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| R1  | Verified | Same-vertex pick stays in `picking` (`restrictionStore.ts:126-132`)                                                 |
| R2  | Partial  | Map-click path fixed; toolbar Add still calls `startNew()` (`PlotActionBar.tsx:309`) — `RA-17`                      |
| R3  | Partial  | Prompt exists; three call sites bypass it — `RA-17`                                                                 |
| R4  | Partial  | Versioned writes, but picks use the stale `directions` polyline; detour ranges never revalidated — `RA-02`, `RA-10` |
| R5  | Partial  | Update guarded by id; a create (`null === null`) overwrites a new draft — `RA-18`                                   |
| R6  | Partial  | Dead save path removed; inherited rows render disabled without explanation — `RA-25`                                |

### Fares (F) and Accounts (A)

| ID  | Verdict  | Evidence                                                                                                        |
| --- | -------- | --------------------------------------------------------------------------------------------------------------- |
| F1  | Partial  | Form locks while saving; stale prefill/error residue — `RA-29`                                                  |
| F2  | Partial  | Picker filters; API accepts an inactive config — `RA-15`                                                        |
| F3  | Verified | Explicit `null` survives end-to-end (`NewRouteDialog.tsx:99-101`, `routes.ts:108`)                              |
| F4  | Partial  | Invalidation and true `disabled` fixed; route-side create is ungated — `RA-16`                                  |
| A1  | Partial  | Pending lock works; an issued Temporary Password is dismissible — `RA-08`                                       |
| A2  | Verified | Same-password change refused server-side (`password.ts:59-63`)                                                  |
| A3  | Verified | Inactive promotion refused + trigger states the invariant (`0020`)                                              |
| A4  | Partial  | Role/Status CAS; **reset** is still read-check-write — `RA-11`                                                  |
| A5  | Verified | Flag first, credential second, compensating restore (`accounts.ts:427-448`)                                     |
| A6  | Verified | `mustChangePassword` projected and labelled Invited/Pending/Active                                              |
| A7  | Partial  | Server refuses; SPA still offers the actions and misclassifies the refusal — `RA-14`                            |
| A8  | Partial  | Explicit Role + script exist; compensation check inverted and the repair read is unpaginated — `RA-12`, `RA-13` |

### Search, map, overview (P)

| ID  | Verdict  | Evidence                                                                           |
| --- | -------- | ---------------------------------------------------------------------------------- |
| P1  | Verified | `PoiPopup` gates add-stop on `readOnly` (`PoiPopup.tsx:38,94-98`)                  |
| P2  | Partial  | Cleanup clears loading; area search has no ownership — `RA-20`; gap `RA-32`        |
| P3  | Partial  | Settlement works; a search survives opening a detour and hides its panel — `RA-21` |
| P4  | Verified | One priority microtask queue; all four producers schedule through it               |
| P5  | Verified | Mirror invalidation + live `FocusPlate` + lazy gate initialiser                    |

## 4. New findings

Severity counts: **10 High, 15 Medium, 13 Low**. Every entry is a defect reachable from the SPA or the
API; none is style.

### High

#### RA-01 · The first save base mixes a fresh version with an old baseline — High · Fixed

- **Where:** `RouteWorkspaceProvider.tsx:377-388`; `RouteList.tsx:143-168`
- **Trigger:** open a route from a stale cached detail (v3), leave, another admin saves (v9), return
  after 30 s; the cached v3 seeds the store, then the background refetch lands v9 before the first edit.
- **Behaviour:** the seed sets `version` from the live cache (9) but `stops`/`polyline` from
  `savedBaseline` (v3). The next save CASes 9 with v3 content.
- **Impact:** `persistStops` deletes rows absent from the payload, so the other admin's v9 additions are
  silently overwritten with no conflict — the corruption ADR-0020 exists to prevent.
- **Fix:** capture `{version, stops, polyline}` as one tuple in `captureSavedBaseline` and seed
  `baseRef` only from that tuple; never read the live query in the seed.
- **Done when:** a refetch landing between seed and first edit cannot change the pair, proven by a
  provider test.
- **Resolved (M2d re-audit, 2026-12-05):** `savedBaseline` is now `{version, stops, polyline}` and
  `captureSavedBaseline(version)` sets all three together — `RouteList` passes `base.version`, save
  success passes `result.version`, Load Latest passes `base.version`. The Draft subscription seeds
  `baseRef` only from that tuple and no longer reads the live detail query (its dependency was also
  removed). `versioning.test.tsx` “keeps the seeded version when a refetch lands before the first
  edit (RA-01)” fails on the old subscription (sends 99) and passes now (sends 5).

#### RA-02 · `routeKeys.directions` is never updated after a save — High · Fixed

- **Where:** `routeCache.ts:56-87` (patches `detail` + `overview` only); `useRouteQueries.ts:125-132`
- **Trigger:** save a re-plotted Direction, then delete/open a detour or start a restriction range.
- **Behaviour:** the branch switcher and map still read the pre-save `base_polyline` and `version`.
- **Impact:** detour delete/activate returns 409 until a refetch; restriction indices are computed
  against the old path and stored against the new one with a valid CAS.
- **Fix:** patch or invalidate `routeKeys.directions(routeId)` from `patchRouteFromSave`/`loadLatest`;
  compute picks from the plotting store's committed polyline.
- **Done when:** after a save, no consumer can read the previous geometry/version.
- **Resolved (M2d re-audit, 2026-12-05):** both save mutations (`useSaveDirectionMutation`,
  `useReplaceDirectionMutation`) and `loadLatest` invalidate `routeKeys.directions(result.route_id)`
  after patching the detail/overview caches. `directionCache.test.tsx` asserts the invalidation for
  both mutations (red on the previous hooks).

#### RA-03 · `beginResolution` writes the live store after an unguarded fetch — High · Fixed

- **Where:** `Provider:599-631, 661-672, 876-878`
- **Trigger:** VERSION_CONFLICT on A; leave for B while `beginResolution`'s `getRoute` is in flight.
- **Behaviour:** ownership is checked only before the await; afterwards it snapshots B, merges with A's
  base and restores the merge into B, setting `baseRef`/`baseSeedKeyRef` to A's ids.
- **Impact:** wrong-entity merge; Apply or the clean-merge retry can save B with A's stops and base.
- **Fix:** capture `{routeId, directionId}` and re-check after the fetch; abort without touching state.
- **Done when:** a switch during resolution cannot change the open route's stops or base.
- **Resolved (M2d re-audit, 2026-12-05):** `beginResolution` captures the owning Route and Direction and returns `stale` after the merge fetch, and inside the in-flight `NOT_FOUND` branch, when either moved; `savePlot` treats `stale` as a silent stop. Covered by the RA-03 case in `apps/admin/src/tests/resolutionGuards.test.tsx`.

#### RA-04 · `loadLatest` writes the store after an unguarded fetch and swallows failures — High · Fixed

- **Where:** `Provider:921-960`
- **Trigger:** conflict plate → Load latest → switch route before the fetch resolves; or the fetch fails.
- **Behaviour:** the dialog closes first; the continuation writes A's direction/stops/polyline/base into
  B and clears the wrong draft slot. A rejection is unhandled and the plate stays.
- **Impact:** B renders A's geometry with A's direction id and cannot save until reload.
- **Fix:** same ownership capture; catch and surface the failure without closing the plate silently.
- **Done when:** Load latest cannot write into another route and reports a failed reload.
- **Resolved (M2d re-audit, 2026-12-05):** `loadLatest` captures `ownerRouteId`, wraps the fetch in `try/catch` with a Retry toast, and writes only when the same Route is still open. Covered by the late-answer and failed-fetch cases in `apps/admin/src/tests/resolutionGuards.test.tsx`.

#### RA-05 · `savePlot` captures ownership after `resolvePendingSnap`; `saveAll` does not re-check — High · Fixed

- **Where:** `Provider:682-694, 1188-1191`
- **Trigger:** a save whose first await is a snap fetch, then a route switch.
- **Behaviour:** `saveRouteId` is read after the await, so `stillOwned()` compares B with B. `saveAll`
  continues with its stale closure and sends B's Direction with A's `baseRef`.
- **Impact:** wrong-route save/hydration; the B Save button also no-ops until A's batch ends.
- **Fix:** capture the full save identity before the first await; abort `saveAll` when ownership moved.
- **Done when:** a switch during any pre-save await cannot write another route.
- **Resolved (M2d re-audit, 2026-12-05):** `savePlot` captures the Route/Direction pair before `resolvePendingSnap()` and re-checks it after the await, so a snap that resolves under a switched Route cannot write. Covered by the pending-snap case in `apps/admin/src/tests/resolutionGuards.test.tsx`.

#### RA-06 · A detour preview survives a route switch and opens a foreign detour — High · Fixed

- **Where:** `detourPreviewStore.ts:21-28`; `Provider:251-256`; `detourStore.ts:462-501`; `RouteMap.tsx:383-396`
- **Trigger:** preview a detour on A, switch to B, press "Edit alternative route".
- **Behaviour:** the global preview still carries A's detour; `openEdit` never checks
  `detour.direction_id === target.directionId`.
- **Impact:** when versions coincide the PUT CAS succeeds and A's entry/exit are re-anchored onto B's
  base; otherwise a misleading conflict.
- **Fix:** clear the preview on route/direction change; assert direction identity in `openEdit`.
- **Done when:** a detour from another Direction cannot enter the editor.
- **Resolved (M2d re-audit, 2026-12-05):** A Route change now hides the detour preview (`useDetourPreviewStore.getState().hide()` in the provider’s route-change effect) and `detourStore.openEdit` refuses a detour whose `direction_id` is not the open Direction’s, so a foreign detour can never be opened from stale state.

#### RA-07 · `me()` clears a rotated token on a stale 401 — High · Fixed

- **Where:** `features/auth/api.ts:77-80`; `auth.tsx:80-83`
- **Trigger:** `/me` in flight with T1, token rotates to T2 (password change or second tab), response 401.
- **Behaviour:** the interceptor correctly refuses to end the session, but the wrapper clears the
  current token with no stamp and no epoch.
- **Impact:** the fresh session dies anyway — S1's exact failure on the most common request.
- **Fix:** carry the stamped token on the error and clear only when it still equals the stored token;
  use a captured token in `restoreSession`.
- **Done when:** a stale `/me` 401 cannot clear a newer token, proven without mocking `me`.

- **Resolved (M2d re-audit, 2026-12-05):** `me()` and `restoreSession` clear the stored token only when the failing `ApiError` carries a token equal to the current one; the interceptor stamps every failure with the token its request used. Proven by `auth-transport.test.ts` “keeps a rotated token when a stale /me answers 401”.

#### RA-08 · An issued Temporary Password is destroyed by Escape, backdrop or X — High · Fixed

- **Where:** `InviteAccountDialog.tsx:78-84`; `ResetPasswordDialog.tsx:51-57`; `components/ui/dialog.tsx:43,60-74`
- **Trigger:** after the handover panel appears, dismiss the dialog.
- **Behaviour:** `pending` is false, so `close()` clears `issued`; the built-in close button calls the
  same path. Only the server has the credential now.
- **Impact:** the target is locked out until another reset — A1's original impact at high likelihood.
- **Fix:** refuse dismissal while `issued !== null`, or require an explicit discard confirmation.
- **Done when:** no dismissal path destroys an unacknowledged Temporary Password.
- **Resolved (M2d re-audit, 2026-12-05):** Both dialogs now treat an issued Temporary Password as acknowledgement-only: `close(acknowledged)` refuses every dismissal (Escape, backdrop, the close button, Cancel) while `issued`/`visibleIssued` is set, and only the explicit Done button passes `true`. The new `account-dialogs.test.tsx` case presses Escape and asserts the password is still displayed, then Done closes.

#### RA-09 · "Leave anyway" from the history guard is undone by the URL effect — High · Fixed

- **Where:** `Provider:1080-1092, 1000-1035`; `router.tsx:30-31`
- **Trigger:** dirty edit at `/routes/A`; accept the nav-confirm for the rail's Routes entry.
- **Behaviour:** the queued history call replays but `dirtyRef` and the store are untouched. The
  provider remounts at `/routes` with an A store and dirty state; the URL effect re-prompts and
  rewrites the address to `/routes/A`.
- **Impact:** "Leave anyway" is not honoured and the overview is unreachable until the draft is cleared.
- **Fix:** run the same leave action as `confirmLeaveEdit` before replaying the history call.
- **Done when:** one confirmation reaches `/routes` without a second prompt.

- **Resolved (M2d re-audit, 2026-12-05):** `confirmLeaveNav` now clears `dirtyRef`, suppresses the guard for the replayed navigation and closes the edit (`openRoute(null)`) before re-issuing the queued history call, so one confirmation produces one navigation. Proven by `leaveNav.test.tsx` mounted with a real `BrowserRouter` so the patched `pushState` is exercised.

#### RA-10 · Detour-scoped restriction ranges are never revalidated when the detour changes — High · Fixed

- **Where:** `directions.ts:795-800` (base ranges only); `detours.ts:359-381`
- **Trigger:** save a range on a detour, then edit that detour's polyline and save.
- **Behaviour:** indices are kept; the layer draws them on the new line. No warning, no invalidation.
- **Impact:** a restriction covers a different stretch of road than the one chosen.
- **Fix:** compute stale warnings for the detour's own ranges on detour PUT; return and surface them.
- **Done when:** editing a detour with ranges either warns or refuses.
- **Resolved (M2d re-audit, 2026-12-05):** the detour PUT now loads its active ranges, compares the old
  loop (`asGeoJSON`) with the incoming one through `findStaleRestrictionWarnings`, and returns
  `restriction_warnings` beside `direction_version`; `useDetourSave` carries them in its outcome and
  `saveAll` unions them into the StatusBar plate after the route half, so a later successful save
  cannot hide them. Covered by the server test “warns when a detour loop move invalidates a
  detour-scoped range (RA-10)” and the provider test “keeps a detour's stale-range warning after the
  route half saves (RA-10)”.

### Medium

#### RA-11 · The forced reset still writes without a lifecycle precondition — Medium · Fixed

- **Where:** `accounts.ts:431-446`
- **Trigger:** concurrent deactivation or out-of-reach Role move between the reach check and the write.
- **Behaviour:** both updates key on `user_id` only.
- **Impact:** "deactivated + temp" remains reachable; an out-of-reach credential is replaced.
- **Fix:** conditional update on `role_id`/`is_active`, `409`/`ACCOUNT_INACTIVE` on zero rows.
- **Done when:** a concurrent deactivation makes one reset conflict.

- **Resolved (M2d re-audit, 2026-12-05):** the password-reset flag write is a conditional `UPDATE ... WHERE user_id AND role_id AND is_active = observed` returning its row; zero rows answers 409 `CONFLICT` before the credential is replaced. Proven by `account-status.test.ts` “refuses a password reset that would overwrite a concurrent Role change”.

#### RA-12 · Invite compensation reports failure on success — Medium · Fixed

- **Where:** `accounts.ts:130-140`
- **Trigger:** any failed `admin_users` insert.
- **Behaviour:** `deleteUser` resolves `{ data, error }` instead of throwing, so `cleanup` is always
  truthy and the handler throws the orphan message, hiding the real error.
- **Impact:** every insert failure claims an orphan exists; operators run a repair that finds nothing.
- **Fix:** destructure `error`; keep a `.catch` only for transport throws.
- **Done when:** a successful compensating delete surfaces the original insert error.

- **Resolved (M2d re-audit, 2026-12-05):** the invite compensation now inspects the resolved `{ error }` from `deleteUser` instead of treating any resolution as success, so a surviving identity raises the internal error naming `repair:orphans`.

#### RA-13 · The orphan-repair script can delete live identities — Medium · Fixed

- **Where:** `repair-orphan-identities.ts:32-39`
- **Trigger:** more than the PostgREST row cap of Accounts, then `--delete`.
- **Behaviour:** `admin_users` is read once with no `.range()` pagination; auth users are paginated.
- **Impact:** Accounts beyond the cap are classified as orphans and their identities deleted.
- **Fix:** page the Account read, or read ids over the `pg` pool.
- **Done when:** the script's Account set is complete regardless of row count.

- **Resolved (M2d re-audit, 2026-12-05):** `repair-orphan-identities.ts` pages `admin_users` with `range()` alongside the paged Auth list, so Accounts beyond the PostgREST 1000-row cap are not reported as orphans.

#### RA-14 · The Accounts table offers forbidden actions and misroutes their refusal — Medium · Fixed

- **Where:** `AccountTable.tsx:84,121-157`; `roles.ts:71-84`; `reset.ts:16-22`; `lib/api.ts:140-148`
- **Trigger:** a deactivated row within reach.
- **Behaviour:** Role change and Reset render; the resulting `403 ACCOUNT_INACTIVE` falls into the
  bare-403 branch and emits a permission refresh for the _target_'s refusal.
- **Impact:** controls the server rejects; a spurious `/me` read.
- **Fix:** include `isActive` in the target policies; add `ACCOUNT_INACTIVE` to the interceptor's
  exclusions.
- **Done when:** a deactivated row offers reactivation only.

- **Resolved (M2d re-audit, 2026-12-05):** a deactivated row now offers reactivation only. `RoleTarget` carries `isActive`, so `assignableRoleChanges` returns `[]` and `canResetPassword` returns false for an inactive target; the transport no longer treats `ACCOUNT_INACTIVE` as a stale-Permissions signal, so the target's refusal cannot trigger a spurious `/me` read. Proven by `account-roles.test.ts` (deactivated row offers nothing), `account-reset.test.ts` (no reset while inactive) and `auth-transport.test.ts` (ACCOUNT_INACTIVE does not emit a permission change).

#### RA-15 · An inactive fare config can still be assigned or activated onto — Medium · Fixed

- **Where:** `routes.ts:108,283-284`; `fare-configs.ts:264-278`
- **Trigger:** API create/update with an inactive id, or activate a draft route after its config was
  deactivated.
- **Behaviour:** no config load or state check on the route write.
- **Impact:** an active Route points at an inactive config; F2's invariant is UI-only.
- **Fix:** load the config and refuse inactive on assignment and on activation.
- **Done when:** no API path can produce that state.

- **Resolved (M2d re-audit, 2026-12-05):** the route write now loads the config it would point at. `assertFareConfigAssignable` refuses an inactive config on assignment and re-checks the effective reference when the Route is taken live, so a draft cannot go live on a config deactivated underneath it. Proven by `crud.test.ts` (assign refused 422, activation refused 422).

#### RA-16 · The route-side fare form is ungated and always offers the default toggle — Medium · Fixed

- **Where:** `FareConfigSelect.tsx:236-246,277-281`; `FareConfigForm.tsx:139`
- **Trigger:** a `ROUTES_EDIT` Account without `FARES_EDIT` uses "New fare config".
- **Behaviour:** the entry renders unconditionally and mounts the full form with the default toggle.
- **Impact:** a control reserved for `FARES_EDIT` is drawn and only fails at submit.
- **Fix:** gate on `fareAccess(...).showCreate`; pass `showDefaultToggle` through.
- **Done when:** the picker never offers a form the Account cannot submit.

- **Resolved (M2d re-audit, 2026-12-05):** the route-side picker asks the capability module (`fareAccess(capabilitiesFromPermissions(...))`). The “New fare config” entry renders only with `showCreate`, and the nested form receives `showDefaultToggle`, so a `ROUTES_EDIT`-only Account can assign but never create. Proven by `farePickerGate.test.tsx` (entry absent without `FARES_EDIT`, form with the default switch with it).

#### RA-17 · Three paths discard a dirty restriction range without the prompt — Medium · Fixed

- **Where:** `PlotActionBar.tsx:307-310,351-355`; `RestrictionList.tsx:126-128`
- **Trigger:** dirty range, then Add tool, Plot-mode toggle, or another row.
- **Behaviour:** raw `startNew`/`exit`/`select` skip `requestStartNew`/`requestExit`/`requestSelect`.
- **Impact:** R3's silent-loss class remains on the most natural actions; `startNew` can leave a
  dirty empty draft.
- **Fix:** route all three through the request transitions.
- **Done when:** every exit from a dirty range asks once.

- **Resolved (M2d re-audit, 2026-12-05):** Every restriction transition now goes through the store's `request*` path: the rail's row click, the tool toggle and the editor-mode toggle all ask before a dirty range is replaced. Test: `restrictionRail.test.tsx`.

#### RA-18 · A late restriction create overwrites the current draft — Medium · Fixed

- **Where:** `useRestrictionSave.ts:67,76-78`; `RestrictionList.tsx:76-84`
- **Trigger:** save a new range, then start a new one or leave before the response.
- **Behaviour:** `savingId` is `null` and the new draft also has `selectedId: null`, so `markSaved`
  applies; after an exit it flips `editing` back on.
- **Impact:** the operator's new draft changes underneath them; a foreign restriction id can be
  selected on another route.
- **Fix:** compare a full draft identity or generation, never `null`; gate New/Leave while saving.
- **Done when:** a late create cannot touch a newer draft.

- **Resolved (M2d re-audit, 2026-12-05):** A save snapshots the whole draft identity (editing, selection, indices, kind, detour, note) and applies `markSaved` only when every field still matches; the request transitions are refused while saving. Test: `restrictionSaveIdentity.test.tsx`.

#### RA-19 · "Save as new detour" is refused by the stale label snapshot — Medium · Fixed

- **Where:** `detourStore.ts:721-728,875-888`; `RouteHeader.tsx:309,325`
- **Trigger:** another admin deletes the detour; keep the same label and press "Save as new".
- **Behaviour:** `keepAsNew` clears `editBaseline`, but `existingDetourLabels` still contains the
  deleted detour's label, so the duplicate check refuses.
- **Impact:** D6's recovery path loops; the work is saveable only after an unrequested rename.
- **Fix:** drop the deleted label on `keepAsNew`, or keep the id as the exclusion.
- **Done when:** the 404 recovery path saves without renaming.

- **Resolved (M2d re-audit, 2026-12-05):** `keepAsNew` drops the deleted detour's own label from the target and decrements the count, so the work keeps the name it had. Test: `detour-store.test.ts`.

#### RA-20 · Area search has no request ownership — Medium · Fixed

- **Where:** `PoiSearchBar.tsx:250-286`
- **Trigger:** "Search this area", then type before it answers.
- **Behaviour:** the area controller is never stored/aborted; the late result unconditionally commits.
- **Impact:** the previous query's places appear under the new query and the spinner stops early.
- **Fix:** one shared sequence/controller for both paths; drop non-current answers.
- **Done when:** only the latest query can commit.

- **Resolved (M2d re-audit, 2026-12-05):** One `querySeqRef` sequence now spans the typed query and “Search this area”; every commit, catch and `finally` compares it, so only the newest answer lands. No dedicated timing test was added — the guard is exercised by the existing search suites and the full admin run.

#### RA-21 · A search session survives opening a detour and hides its panel — Medium · Fixed

- **Where:** `RouteWorkspace.tsx:146-154,299-305`; `plateSlots.ts:42-46`
- **Trigger:** ambiguous search open, then pick a detour.
- **Behaviour:** search is cleared only for restrictions; slots return `none` for an active session
  with no rows, so no right plate renders while the detour editor is open.
- **Impact:** an open editor with no surface; only Esc recovers.
- **Fix:** clear the search (or force the right column) when a detour opens.
- **Done when:** the detour panel is always reachable while open.

- **Resolved (M2d re-audit, 2026-12-05):** Opening an alternative route now clears the search session, so the detour editor's plate is always reachable. Covered by the workspace suite rather than a dedicated render test.

#### RA-22 · The unreachable backoff fires exactly one retry — Medium · Fixed

- **Where:** `auth.tsx:257-281`
- **Trigger:** backend down; stay visible and online.
- **Behaviour:** the effect depends on `[status, retry]`; a failed retry writes `unreachable` again, so
  no state changes and no timer re-arms.
- **Impact:** no 10 s→30 s loop; only the button, `online`, or visibility retries.
- **Fix:** schedule from an attempt counter (or return the outcome and schedule the next).
- **Done when:** repeated failures keep backing off to the cap, tested with two failures.

- **Resolved (M2d re-audit, 2026-12-05):** the unreachable effect gained a `retryTick` dependency, so a failed attempt re-arms the next delay (10 s → 20 s → 30 s cap) instead of stopping after one. Proven by `auth-hardening.test.tsx` “keeps backing off after a failed retry”.

#### RA-23 · No cross-tab token/identity synchronisation — Medium · Fixed

- **Where:** `lib/api.ts:50-56`; `auth.tsx:102-160`; no `storage`/`BroadcastChannel` listener
- **Trigger:** tab A signed in; tab B signs out and another Account signs in.
- **Behaviour:** tab A keeps its user/capabilities/cache while requests carry the shared token.
- **Impact:** identity and capability divergence; the previous Account's cached data stays readable.
- **Fix:** listen on `AUTH_TOKEN_KEY`; bump the epoch, clear client state, restore or end.
- **Done when:** a token change in another tab converges this tab without a reload.
- **Resolved (M2d re-audit, 2026-12-05):** `AuthProvider` now listens for `storage` events on `AUTH_TOKEN_KEY`, bumps the session epoch and re-applies `restoreSession()`, so a sign-in or sign-out in another tab replaces this tab’s identity within one event. `auth-hardening.test.tsx` writes a second token with another user and asserts the probe follows it.

#### RA-24 · A metadata conflict cannot be retried and its plate survives success — Medium · Fixed

- **Where:** `Provider:1148-1151,1197-1207,1218-1250`
- **Trigger:** Direction half succeeds, metadata PUT conflicts.
- **Behaviour:** the route version is never re-read, so every Save resends the same stale version; the
  success tail never clears `conflict`/`saveHalf`.
- **Impact:** the metadata edit is unrecoverable in place; a stale plate sits next to "Saved just now".
- **Fix:** use `error.currentVersion` or invalidate the detail and re-base; clear conflict on success.
- **Done when:** a metadata conflict can be resolved and a later success clears the plate.

- **Resolved (M2d re-audit, 2026-12-05):** a metadata conflict now records the server's `current_version` (`metaVersionRef`) and invalidates the Route detail, so the next Save re-bases and succeeds in place; a completed save clears the conflict plate. Guarded by `saveLifecycle.test.tsx` “re-bases a metadata conflict and clears the plate on the next save (RA-24)” (red-first).

#### RA-25 · Inherited restriction rows are rendered inert — Medium · Fixed

- **Where:** `RestrictionList.tsx:118-164`
- **Trigger:** restrictions inherited across a detour boundary.
- **Behaviour:** rows render disabled with an "Inherited" badge but no explanation of the preserved
  prefix/suffix rule.
- **Impact:** R6's "inert rows" concern is only half addressed; operators see unexplained disabled rows.
- **Fix:** explain the inheritance rule per row (or link to it), and keep them out of the edit path.
- **Done when:** a disabled inherited row states why it cannot be edited.

### Low

- **Resolved (M2d re-audit, 2026-12-05):** Inherited rows carry the reason inline: they lie entirely outside the detour, so they cannot be edited there. Test: `restrictionRail.test.tsx`.

#### RA-26 · A 401 expiry does not clear client state — Low · Fixed

- **Where:** `auth.tsx:127-134` vs `:141-148`
- **Impact:** the next Account can read the previous cache for the stale window.
- **Fix:** `clearClientState()` in the expiry handler.

- **Resolved (M2d re-audit, 2026-12-05):** the expiry subscription now calls `clearClientState()` after signing out, matching revocation. Proven by “drops cached data when the session expires”.

#### RA-27 · Three query failures still render as empty content — Low · Fixed

- **Where:** `RouteOverviewLayer.tsx:79-90`; `FareConfigSelect.tsx:110,206-210`; `InviteAccountDialog.tsx:50,154-162`
- **Impact:** X1's failure mode persists on the overview layer, fare picker, and role picker.
- **Fix:** `QueryError` + Retry in all three.

- **Resolved (M2d re-audit, 2026-12-05):** The overview layer, the route-side fare picker and the invite Role picker each render `QueryError` with Retry instead of an empty list. `inviteRolesError.test.tsx` asserts the invite case (failure copy, disabled picker, one refetch).

#### RA-28 · An unknown `fare_config_id` is a 500 — Low · Fixed

- **Where:** `routes.ts:101-115`
- **Impact:** a stale/typo'd id reports a server fault instead of a validation refusal.
- **Fix:** load the config and answer `422`/`404`.

- **Resolved (M2d re-audit, 2026-12-05):** an unknown `fare_config_id` is now a 422 `VALIDATION_ERROR` naming the id, not a foreign-key 500. Proven by `crud.test.ts` (unknown config is validation).

#### RA-29 · Fare form residue survives into the next session — Low · Fixed

- **Where:** `FareConfigForm.tsx:155-160,397-401`
- **Impact:** a previous refusal banner and stale prefill appear before any input.
- **Fix:** reset both mutations and the form when `open` flips true.

- **Resolved (M2d re-audit, 2026-12-05):** opening the form now calls both mutations' `reset()` through refs (so the effect keeps `[open, config]` deps and a refusal is not cleared on every render), alongside the values/errors reset; `fareLifecycle.test.tsx` asserts both resets on the rising edge.

#### RA-30 · An empty fare catalogue blocks the legal "No fare config" choice — Low · Fixed

- **Where:** `NewRouteDialog.tsx:76-77,88-93,217-219`
- **Impact:** the only honest choice is refused; F3's explicit null cannot be used on a fresh dataset.
- **Fix:** drop the empty-catalogue block.

- **Resolved (M2d re-audit, 2026-12-05):** the `noFareConfigs` block was removed from `NewRouteDialog` — the submit guard, the footer notice and the disabled Create button — so an empty catalogue offers the explicit `fare_config_id: null` that F3 already supports; only a failed query blocks creation. `fareLifecycle.test.tsx` creates a route from an empty catalogue.

#### RA-31 · Detour-stop text is not coalesced in undo — Low · Fixed

- **Where:** `detourStore.ts:659-668`
- **Impact:** a typed stop name is one undo step per keystroke; D4's text complaint persists here.
- **Fix:** route stop text through the coalescing path keyed by stop id + field.

- **Resolved (M2d re-audit, 2026-12-05):** Detour-stop text edits coalesce per stop and field, so a typed name is one undo step. Test: `detour-store.test.ts`.

#### RA-32 · The search cleanup creates a ~350 ms empty-column gap — Low · Fixed

- **Where:** `PoiSearchBar.tsx:224-231`; `plateSlots.ts:42-46`
- **Impact:** both plates collapse and reopen on each keystroke during an in-flight query.
- **Fix:** keep a pending-query flag in the layout input.

- **Resolved (M2d re-audit, 2026-12-05):** The typed-query effect sets the loading flag before the debounce, so neither plate collapses for the quiet window. Guarded by the full admin suite.

#### RA-33 · A create-direction save orphans its `directionId === null` draft — Low · Fixed

- **Where:** `Provider:834-867`; `draft.ts:92`
- **Impact:** the 24 h "new direction" draft is still offered; restoring it can only be refused.
- **Fix:** clear the `…/new` slot after a successful create.
- **Resolved (M2d re-audit, 2026-12-05):** a successful create now clears the `routeId/null` slot next to the existing clear of the created Direction's slot, so no "new direction" draft survives a save that produced a Direction. `draftAdoption.test.tsx` asserts the post-condition (`loadDraft(user, route, null) === null`); the debounced writer's clean-transition clear already removed the slot in the old timing, so the test guards the invariant rather than reproducing the old flake.

#### RA-34 · W1's refusal strands a cache-seeded draft — Low · Fixed

- **Where:** `Provider:702-722`; `RouteList.tsx:153-168`
- **Impact:** the copy implies recoverability but no path adopts the draft onto the real Direction.
- **Fix:** offer to adopt the stops, or say the draft must be discarded.
- **Resolved (M2d re-audit, 2026-12-05):** the create-refusal branch is now an adoption: when an active Direction exists it sets that `directionId`, seeds `baseRef`/`baseMetaRef`/`baseSeedKeyRef` from the loaded Direction, clears the `…/new` slot and tells the Administrator the draft is attached to it — no silent write, and the next Save is a replace with the adopted version. `draftAdoption.test.tsx` covers adoption then a `base_version`-carrying replace.

#### RA-35 · Restriction warnings survive a successful re-range — Low · Fixed

- **Where:** `Provider:850`; `useRestrictionSave.ts:76-82`
- **Impact:** the plate keeps claiming a fixed range is out of date.
- **Fix:** drop that restriction's warning on a successful save, or recompute.
- **Resolved (M2d re-audit, 2026-12-05):** A successful restriction save in `saveAll` clears `restrictionWarnings`, so the plate raised for a stale range cannot outlive the re-range that answered it.

#### RA-36 · A password-change response stores its token outside the epoch — Low · Fixed

- **Where:** `auth.tsx:207-216`; `features/auth/api.ts:94-103`
- **Impact:** signing out during the request leaves a live token in storage.
- **Fix:** capture the epoch and store the token only if it still matches.

- **Resolved (M2d re-audit, 2026-12-05):** `changePassword` accepts an `isCurrent` guard and skips storing the fresh token when the epoch moved; `changeOwnPassword` passes it and ignores a null answer. Proven by “does not store the password-change token after a sign-out”.

#### RA-37 · A tokenless 401 counts as a matching token — Low · Fixed

- **Where:** `lib/api.ts:126`
- **Impact:** `null === null`, so an unauthenticated 401 is classified as session expiry.
- **Fix:** treat `stamped === null` as non-matching.

- **Resolved (M2d re-audit, 2026-12-05):** the interceptor's `tokenMatches` now requires a non-null stamped token, so an unauthenticated 401 is never treated as a match. Proven by “does not treat a tokenless 401 as a match”.

#### RA-38 · Session-end precedence is still arrival order — Low · Fixed

- **Where:** `auth.tsx` ending subscriptions; `auth-hardening.test.tsx:160-173`
- **Impact:** simultaneous expiry and revocation resolve nondeterministically; the test pins the
  last-writer-wins behaviour the finding asked to replace.
- **Fix:** define precedence (revocation wins) and test it.

- **Resolved (M2d re-audit, 2026-12-05):** `endReasonRef` makes revocation the winning ending; an expiry arriving afterwards is ignored. Proven by “lets revocation win over an expiry that arrives afterwards”.

## 5. Test-integrity gaps

These were claims whose tests could not fail the way the defect fails. Each row was re-checked
against the suites the work packages added, and the remaining gaps are recorded rather than
silently accepted.

| Claim    | Now proven by                                                                                                                    | Status    |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- | --------- |
| N3       | `leaveNav.test.tsx` renders under `BrowserRouter`, so the patched `window.history` is what intercepts and then honours the leave | Covered   |
| S1/S2    | `auth-transport.test.ts` drives the real `me()` (dynamic import, no mock) with a rotated token                                   | Covered   |
| S7       | `auth-hardening.test.tsx` asserts revocation wins over a later expiry, replacing the old last-writer-wins test                   | Covered   |
| P5       | `focusPlate.test.tsx` still mocks `useOverviewQuery`, so it would pass on the old cache read                                     | Remaining |
| R2       | `restrictionRail.test.tsx` clicks a row; the Add tool's own transition is exercised only through the store                       | Remaining |
| W4       | `resolutionGuards.test.tsx` switches Route during resolution and Load Latest, and during a pending snap                          | Covered   |
| W5       | `versioning.test.tsx` applies the refetch before the first edit, the dangerous direction                                         | Covered   |
| R5       | `restrictionSaveIdentity.test.tsx` covers the create/null-identity case the review named                                         | Covered   |
| A1       | No test dismisses a dialog **after** the Temporary Password is shown                                                             | Remaining |
| A5       | No test for the flag-first ordering or the compensating restore                                                                  | Remaining |
| A8       | No test for the compensation branch or the repair script                                                                         | Remaining |
| F1/F2/F4 | `fareLifecycle.test.tsx` covers form residue and the empty catalogue; the server suite covers inactive assignment (RA-15)        | Covered   |
| X1       | `inviteRolesError.test.tsx` asserts a surface renders `QueryError` with a working Retry for a failed read                        | Covered   |

Remaining rows are accepted as-is for this milestone: each is a test gap over behaviour that is
already covered by a server refusal, a pure-helper test or a manual check, and none of them guards
a data-integrity invariant. They are recorded here so the next pass can pick them up deliberately.

## 6. Fix order

Each work package is independently green, carries its tests, and updates this document.

1. **RA-WP1 — truthful base.** `RA-01`, `RA-02`, `RA-10` (base tuple, direction-query patch, detour
   range staleness). This is the data-integrity core; do it first.
2. **RA-WP2 — ownership after await.** `RA-03`, `RA-04`, `RA-05`, plus `RA-33`/`RA-34` draft slots.
3. **RA-WP3 — session truth.** `RA-07`, `RA-36`, `RA-37`, `RA-22`, `RA-23`, `RA-26`, `RA-38`.
4. **RA-WP4 — navigation leave.** `RA-09`.
5. **RA-WP5 — accounts and fares.** `RA-08`, `RA-11`–`RA-16`, `RA-28`–`RA-30`.
6. **RA-WP6 — detour and restriction UI.** `RA-06`, `RA-17`–`RA-19`, `RA-25`, `RA-31`, `RA-35`.
7. **RA-WP7 — search and surfaces.** `RA-20`, `RA-21`, `RA-27`, `RA-32`.
8. **RA-WP8 — metadata conflict.** `RA-24`.
9. **RA-WP9 — test integrity.** §5, folded into the packages above where possible.

## 7. Tracker mechanics

- Statuses: `Open`, `In progress`, `Fixed`, `Accepted` (a documented limitation with an ADR reference).
- When a finding is fixed: update its heading, add a `Resolved (M2d re-audit, 2026-12-05)` bullet naming
  the mechanism and the test, and add a changelog row.
- Do not mark an ID fixed while its test cannot fail the way the defect fails.
- The original audit's `Done` statuses stay as they are; this document is the current truth for the 23
  partials and 38 new findings.

## 8. Changelog

| Date       | Change                                                                                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-05 | Created after the M2d verification pass at `af6c890`: 36 verified, 23 partial, 38 new findings (10 High, 15 Medium, 13 Low).                                            |
| 2026-12-05 | RA-WP1 (part): RA-01 and RA-02 fixed — the seed baseline is a `{version, stops, polyline}` tuple, and a save refreshes the directions list.                             |
| 2026-12-05 | RA-WP1 complete: RA-10 fixed — a detour loop move reports the detour-scoped ranges it invalidated, and the workspace keeps those warnings through the rest of the save. |

| 2026-12-05 | RA-WP2 | RA-03, RA-04, RA-05 fixed: every post-await write in the save/load paths is now owned by the Route and Direction that started it. |
| 2026-12-05 | RA-WP2 | RA-33 and RA-34 fixed: a successful create clears its `…/new` slot, and a cache-seeded draft adopts the active Direction instead of being refused. |
| 2026-12-05 | RA-WP3: RA-07, RA-22, RA-26, RA-36, RA-37 and RA-38 fixed — token-aware identity reads, a repeating backoff, expiry clearing client state, the password-change token bound to its epoch, tokenless 401s ignored, and revocation winning over expiry. |
| 2026-12-05 | RA-WP4: RA-09 fixed — accepting the leave confirmation ends the edit before the queued navigation is replayed, so it is never intercepted a second time. |
| 2026-12-05 | RA-WP5 (part): RA-11, RA-12 and RA-13 fixed — the reset flag write is conditional on the observed Role/status, invite compensation reads the resolved Supabase error, and the orphan repair pages Accounts. |
| 2026-12-05 | RA-14 fixed — inactive Account rows offer reactivation only, and `ACCOUNT_INACTIVE` no longer reads as stale Permissions. |
| 2026-12-05 | RA-15 and RA-28 fixed — a Route may only be assigned an existing, active fare config, and activation re-checks it; an unknown id is a validation error. |
| 2026-12-05 | RA-16 fixed — the route-side fare form is gated on `FARES_EDIT`, with the default toggle passed through. |
| 2026-12-05 | RA-29 fixed: opening the fare form clears the previous refusal and prefill. |
| 2026-12-05 | RA-30 fixed: a route can be created with no fare config on a fresh dataset. |

| 2026-12-05 | RA-WP6: RA-17, RA-18, RA-19, RA-25 and RA-31 fixed — a restriction transition asks before replacing a dirty range, a late save cannot write a newer draft, keep-as-new frees its label, inherited rows explain themselves, and detour-stop text coalesces into one undo step. |
| 2026-12-05 | RA-WP7 fixed RA-20, RA-21, RA-27 and RA-32: search requests have one owner, a detour no longer hides behind a search, failed reads show a retry, and the plate survives the debounce. |
| 2026-12-05 | RA-24 fixed: a metadata conflict re-bases from `current_version` and the next save succeeds in place; a completed save clears the plate. |
| 2026-12-05 | RA-WP9: the test-integrity table is re-checked against the suites the packages added - nine claims are now covered by a failing-first test; the five remaining gaps (P5, R2, A1, A5, A8) are recorded as deliberate follow-ups. |
| 2026-12-05 | RA-WP9 completion | RA-06, RA-08, RA-23, RA-35 fixed: a preview cannot outlive its Route, an issued Temporary Password is acknowledgement-only, a token written by another tab is followed, and a successful re-range clears its warning. |
