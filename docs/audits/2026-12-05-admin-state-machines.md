# Admin dashboard — state-machine audit findings

| Field      | Value                                                                                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Audit date | 2026-12-05                                                                                                                                                         |
| Baseline   | `fc1a5a1` (`fix/admin-state-machine`)                                                                                                                              |
| Scope      | `apps/admin` and the server routes it drives (`apps/server/src/api`)                                                                                               |
| Status     | Open — tracker                                                                                                                                                     |
| Method     | Static read of every feature module; four parallel read-throughs of server transitions; first-hand verification of every High finding; no runtime, no code changes |
| Author     | Agent audit (OpenCode)                                                                                                                                             |

> **Provenance.** This is a dated audit record and work tracker, not a design document. It describes what the code did at the baseline above and what should change. Where it disagrees with the code, the code wins; where it disagrees with an ADR, the ADR wins. It must not grow into a second specification — findings close, the document shrinks.

> **Execution plan.** Work packages, order, migrations and tests live in
> `docs/audits/2026-12-05-admin-state-machines-plan.md` under milestone **M2d**. This file owns what
> is wrong and each finding's acceptance criterion; that file owns how it is fixed.

> **Re-audit (2026-12-05).** The M2d closures were re-derived from the code at `af6c890`. **36 are
> verified, 23 are partial, and 38 new defects were recorded** in
> `docs/audits/2026-12-05-admin-state-machines-reaudit.md`. That document is the current status for
> those IDs; the `Done` markers below record what M2d attempted, not proof that the failure is gone.

---

## 1. How to use this tracker

- **IDs are stable.** `S` session, `N` navigation/workspace view, `W` save/conflict, `D` detour, `R` restriction, `F` fares, `A` accounts, `P` place search/map, `X` cross-cutting. Do not renumber; close with a status instead.
- **Status values:** `Open`, `In progress`, `Blocked`, `Done`, `Won't fix`. Add the issue/PR link and owner in the finding header.
- **Severity** is impact if the state is reached × likelihood in normal multi-admin use. It is not a code-quality score.
  - `Critical` — silent, unrecoverable corruption of the seed dataset or identity state.
  - `High` — work loss, wrong-entity write, session/credential invariant broken.
  - `Medium` — stranded UI state, stale data, a guard that exists on one path but not another.
  - `Low` — misleading copy, dead state, polish with no write consequence.
- **"Done when"** is the acceptance criterion. Prefer a failing test first; several findings are only reproducible with fake timers or a concurrent request.
- Every finding is a **state-transition defect**: either a transition is missing, a guard is attached to a call site rather than the transition, or an asynchronous completion writes into state that has moved on.

### Reading the workspace machine

The audit uses these terms throughout:

| Term                  | Meaning                                                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Machine**           | A named set of states, events, guards, and side effects owned by one module                                                                                        |
| **Dirty source**      | One of `draftDirty` (plotting), `metaDirty` (route details), `detour.open && touched`, `restriction.editing && dirty`                                              |
| **`showSave`**        | The union of the four dirty sources; drives the Save button, the navigation guard, and the unload prompt                                                           |
| **Draft**             | Per-Account, per-route/direction localStorage payload with a 24 h TTL and schema v2 (`lib/draft.ts`)                                                               |
| **Direction Version** | Integer column on `directions`; base, detour and restriction writes carry `base_version` and are compare-and-swapped server-side                                   |
| **Capability**        | One of five permissions projected for the SPA (`lib/capabilities.ts`)                                                                                              |
| **Refusal contract**  | `401` ends the session; `403 ACCOUNT_DEACTIVATED` ends it with a distinct message; `403 PASSWORD_CHANGE_REQUIRED` keeps it; a bare `403 FORBIDDEN` is a toast only |

**Path aliases**

| Alias           | Path                                                                  |
| --------------- | --------------------------------------------------------------------- |
| `Provider`      | `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx` |
| `plotting`      | `apps/admin/src/lib/plottingStore.ts`                                 |
| `detourStore`   | `apps/admin/src/features/detours/detourStore.ts`                      |
| `auth`          | `apps/admin/src/features/auth/auth.tsx`                               |
| `api`           | `apps/admin/src/lib/api.ts`                                           |
| `accounts.ts`   | `apps/server/src/api/accounts.ts`                                     |
| `directions.ts` | `apps/server/src/api/directions.ts`                                   |

Domain vocabulary (Route, Direction, Draft, Alternative Route, Restriction, Account) is defined in `CONTEXT.md`; this document does not redefine it.

---

## 2. Summary

**59 findings:** 1 Critical, 21 High, 25 Medium, 12 Low.

The dashboard is eight overlapping machines sharing five mutable stores and a query cache. Three systemic properties explain most findings:

1. **"Dirty" is computed, not owned.** Four sources are unioned into `showSave` (`Provider:821-824`); no machine can consume another's state safely and none resets atomically.
2. **The version protocol is half-enforced.** Directions and routes use compare-and-swap; direction creation, detours, and restrictions do not. The UI claims a guarantee the server does not provide on those paths.
3. **Guards live at call sites, not transitions.** Route switching and Back are guarded; New Route, foreign-draft restore, browser Back/Forward, and mid-save navigation are not.

### Top risks (triage order)

| Rank | ID  | Finding                                                                                                | Severity |
| ---- | --- | ------------------------------------------------------------------------------------------------------ | -------- |
| 1    | W1  | A save with `directionId === null` converts an existing active Direction into the derived return       | Critical |
| 2    | W3  | A successful save strips stop metadata; the next save flips guaranteed-service to true and nulls hints | High     |
| 3    | W2  | The map stays interactive during a save; in-flight edits are overwritten and the draft is cleared      | High     |
| 4    | W4  | Leaving mid-save lets the continuation write the old Route's state into the new one                    | High     |
| 5    | S1  | A stale `401` clears a freshly issued token                                                            | High     |
| 6    | A2  | Forced password change accepts the current password as the new one                                     | High     |
| 7    | A1  | The only copy of a temporary password can be discarded mid-mutation                                    | High     |
| 8    | A3  | An inactive Account can become the permanent owner                                                     | High     |
| 9    | D1  | Detour edit is unconditional last-write-wins                                                           | High     |
| 10   | N3  | Confirming leave fires the patched history and asks a second time                                      | High     |
| 11   | N1  | New Route bypasses the leave guard                                                                     | High     |
| 12   | P1  | A read-only Account can add a phantom stop                                                             | High     |

### Register

| ID  | Sev      | Status | Finding                                                       | Machine       |
| --- | -------- | ------ | ------------------------------------------------------------- | ------------- |
| S1  | High     | Done   | Stale `401` clears a fresh token                              | Session       |
| S2  | High     | Done   | Restore has no epoch; late response overwrites sign-in        | Session       |
| S3  | High     | Done   | `unreachable` is a terminal trap                              | Session       |
| S4  | Medium   | Done   | Failed sign-in leaves the previous user and token             | Session       |
| S5  | Medium   | Done   | Sign-out is local; caches and stores survive                  | Session       |
| S6  | Medium   | Done   | Capabilities freeze until reload                              | Session       |
| S7  | Medium   | Done   | Session flags overwrite each other                            | Session       |
| S8  | Low      | Done   | Mid-session backend failure is invisible                      | Session       |
| N1  | High     | Done   | New Route bypasses the leave guard                            | Navigation    |
| N2  | High     | Done   | Foreign-draft restore bypasses the guard                      | Navigation    |
| N3  | High     | Done   | Leave confirm double-fires on navigation                      | Navigation    |
| N4  | Medium   | Done   | URL and store diverge by design                               | Navigation    |
| N5  | Low      | Done   | Focus is not addressable; Back skips it                       | Navigation    |
| W1  | Critical | Done   | Direction create silently re-kinds an existing Direction      | Save          |
| W2  | High     | Done   | Save is not a freeze; the map stays live                      | Save          |
| W3  | High     | Done   | Post-save stop hydration is lossy                             | Save          |
| W4  | High     | Done   | Async continuation writes across a Route switch               | Save          |
| W5  | High     | Done   | Base version is re-derived from the cache                     | Save          |
| W6  | High     | Done   | Load Latest leaves the base stale                             | Save          |
| W7  | Medium   | Done   | Failure attribution always says "direction"                   | Save          |
| W8  | Medium   | Done   | Clean auto-merge aborts the batch                             | Save          |
| W9  | Medium   | Done   | Undo after merge can overwrite the other side                 | Save          |
| W10 | Medium   | Done   | No re-entrancy guard or transport timeout                     | Save          |
| W11 | Low      | Done   | Clean Ctrl+S reports "Saved just now"                         | Save          |
| W12 | Low      | Done   | Restriction warnings are toast-only; no invalidation          | Save          |
| D1  | High     | Done   | Detour edit is unconditional last-write-wins                  | Detour        |
| D2  | Medium   | Done   | Create conflict check is a cached count                       | Detour        |
| D3  | High     | Done   | Detour draft omits its stops                                  | Detour        |
| D4  | Medium   | Done   | `touched` survives undo; text history is per keystroke        | Detour        |
| D5  | High     | Done   | Detour survives a Route switch                                | Detour        |
| D6  | Medium   | Done   | A deleted detour strands the editor                           | Detour        |
| D7  | Low      | Done   | Client validation trusts the server for placement and labels  | Detour        |
| R1  | High     | Done   | Same-vertex double pick strands the editor                    | Restriction   |
| R2  | High     | Done   | The next Add click wipes a completed range                    | Restriction   |
| R3  | Medium   | Done   | Dirty ranges are dropped without confirmation                 | Restriction   |
| R4  | Medium   | Done   | Index ranges can be saved against a changed path              | Restriction   |
| R5  | Medium   | Done   | `markSaved` can overwrite a newer draft                       | Restriction   |
| R6  | Low      | Done   | Inherited rows are inert; dead save path exists               | Restriction   |
| F1  | Medium   | Done   | Fare dialog lifecycle gaps                                    | Fares         |
| F2  | Medium   | Done   | Inactive fare configs are offered                             | Fares         |
| F3  | Medium   | Done   | "No fare config" becomes the server default                   | Fares         |
| F4  | Low      | Done   | Stale `active_route_count`; ungated create; aria-only disable | Fares         |
| A1  | High     | Done   | Temporary password can be discarded mid-mutation              | Accounts      |
| A2  | High     | Done   | Same-password change is accepted server-side                  | Accounts      |
| A3  | High     | Done   | Inactive Account can be promoted to owner                     | Accounts      |
| A4  | High     | Done   | Status/Role/Reset are read-check-write                        | Accounts      |
| A5  | Medium   | Done   | Reset writes the credential before the flag                   | Accounts      |
| A6  | Medium   | Done   | Invited/pending states are not represented                    | Accounts      |
| A7  | Medium   | Done   | Deactivated Accounts remain mutable                           | Accounts      |
| A8  | Medium   | Done   | Orphan identity; least-privilege invite default               | Accounts      |
| P1  | High     | Done   | Read-only Account can create a phantom stop                   | Search/map    |
| P2  | Medium   | Done   | Search loading can stick; area search has no ownership        | Search/map    |
| P3  | Medium   | Done   | Search/selection/session coupling                             | Search/map    |
| P4  | Low      | Done   | Camera producers are unarbitrated                             | Search/map    |
| P5  | Low      | Done   | Overview cache and gate edge cases                            | Search/map    |
| X1  | Medium   | Done   | Query failures have no surface                                | Cross-cutting |
| X2  | Low      | Done   | Duplicate error toasts                                        | Cross-cutting |
| X3  | Low      | Done   | No error boundary                                             | Cross-cutting |
| X4  | Low      | Done   | `ADMIN.md` §11 item 10 contradicts the code                   | Documentation |

---

## 3. Machine reference (context for the findings)

### M1 — Session, auth, guard

```
loading ──me ok──────────────► authenticated ──401──────────────► unauthenticated(sessionExpired)
   │                                │  └────ACCOUNT_DEACTIVATED──► unauthenticated(accessRevoked)
   │  └──5xx / network──► unreachable│
   │        └──retry────► loading    └──PASSWORD_CHANGE_REQUIRED──► authenticated; flag drives /change-password
   └──no token / bad token──► unauthenticated

unauthenticated ──signIn──► authenticating ──ok──► authenticated
                                       └──fail──► unauthenticated   (old user + token retained)
```

Files: `features/auth/*`, `lib/api.ts`, `lib/capabilities.ts`, `lib/sections.ts`, `RequireAuth`, `SectionGuard`, `router.tsx`.
Server contract: `apps/server/src/api/auth.ts` guard order is `401` → non-admin `403` → deactivated `403` → password-flag `403` → permission `403`; only `/api/admin/me` and `POST /api/auth/password` are admitted while the flag is set.

### M2 — Workspace view

| State      | Entered when             | Main exits                                |
| ---------- | ------------------------ | ----------------------------------------- |
| `empty`    | loaded, zero routes      | route created                             |
| `overview` | no open route, no focus  | row click → edit; line click → focus      |
| `focus`    | `focusedRouteId != null` | Edit → edit; X / empty map → overview     |
| `edit`     | `routeId != null`        | Back/Esc → overview; switch → edit(other) |

Read-only is a parallel variant: `workspaceAccess` removes mutating affordances but does not change the graph. `empty` never flashes before load (`deriveUiState`).

### M3 — Save / conflict

```
clean ──edit──► dirty ──Save──► saving ──ok──► clean (baseline replaced, history cleared)
                                   │
                                   ├─409 VERSION_CONFLICT──► beginResolution()
                                   │        ├─ no conflicts ──► applyMerged()  (returns false)
                                   │        └─ conflicts ─────► resolver ──Apply──► dirty
                                   │
                                   ├─409 CONFLICT ───────────► conflict banner
                                   └─404 Direction ──────────► deleted-direction dialog
```

`saveAll` is a batch: detour → restriction → plot → metadata, aborting on the first failure. `saving` is one global flag; the four dirty sources remain independent.

### M4 — Detour composition

`openNew` / `openEdit` → `entry` (click projected onto the base) → `exit` (order and 30 m guards) → `waypoint` (append stops) → `saving` → `closed`.
Refusals: `order` (with swap) and `degenerate`. Loop rebuild is latest-wins by sequence; failure falls back to a straight line plus a warning.

### M5 — Restriction range

`detached → editing(idle) → picking(from) → picking(to) → complete(idle)`; plus `select`, `re-range`, `moveEndpoint`, `inherited`.
Inheritance keeps only ranges wholly inside the preserved prefix (`to <= entry`) or suffix (`from >= exit`).

### M6 — Fare configurations

List: `loading / error / empty / table`. Dialog is modelled by two booleans (`createOpen`, `editingConfig`) rather than one mode enum. Server guards: one default, in-use guard, validation via shared zod.

### M7 — Account lifecycle

```
invite ──► invited (active + must_change_password, never signed in)
               │ first sign-in with temp
               ▼
            pending (active + flag) ──own change──► active
active ──deactivate──► deactivated ──reset──► deactivated + temp (still mutable)
active ──promoteOwner──► super admin (single, permanent)
identity deleted ──► orphan Account row
```

No lifecycle enum, no timestamps, no audit trail. State is derived from `is_active` × `must_change_password` × `is_super_admin` × `role_id`.

### M8 — Place search

`idle → loading → results | empty | unavailable | absent`, then `preview → committed`, with a session that can be cleared or dismissed. `searchActive` is an overlay on the workspace, not a fifth view state.

---

## 4. Findings

Each finding lists status, evidence, trigger, behaviour, impact, a fix sketch, and a completion test. Findings are grouped by machine; cross-machine defects are in §5.

### 4.1 Session (S)

#### S1 — A stale `401` clears a fresh token · High · Done

- **Where:** `api:100-106`; `features/auth/api.ts:79-95`.
- **Trigger:** a request is issued with token T1; the password is changed (token T2 issued); the T1 request resolves `401`.
- **Behaviour:** the interceptor clears whatever token is current and emits `sessionExpired`.
- **Impact:** the user is signed out immediately after a successful password change or a concurrent tab's refresh; the fresh session is destroyed by a superseded request.
- **Fix sketch:** stamp each request with the token it used; clear only when the failing token equals the current token; ignore `401` from superseded tokens.
- **Done when:** a test rotates the token while a request is in flight, resolves that request `401`, and asserts the new session and token survive.
- **Resolved (M2d, 2026-12-05):** every request records the token it was sent with (`authToken` on the axios config) and the interceptor ends a session only when that token is still the stored one. A superseded `401` or `ACCOUNT_DEACTIVATED` response now rejects as an ordinary `ApiError` without clearing the fresh token; an explicit `Authorization` header also survives the interceptor so sign-out can end the session it is discarding. `auth-transport.test.ts` covers the stale and current-token paths.

#### S2 — Restore has no epoch · High · Done

- **Where:** `auth.tsx:118-131`; `restoreSession` at `:58-84`.
- **Trigger:** mount restore is slow; the user signs in, changes a password, or a session event lands before the restore resolves.
- **Behaviour:** the cancelled flag only guards unmount; a late restore result still writes `status`.
- **Impact:** a successful sign-in can be overwritten by a stale `unauthenticated` or `authenticated` result; StrictMode doubles the race.
- **Fix sketch:** an incrementing epoch captured at call time and checked before every write.
- **Done when:** a deferred restore resolving after sign-in cannot change the state.
- **Resolved (M2d, 2026-12-05):** `AuthProvider` keeps an epoch ref; every restore, identity refresh and password-change read captures it and applies its result only if the epoch is unchanged. Signing in, signing out and both session endings bump it. `auth-hardening.test.tsx` holds a restore open across a successful sign-in and asserts the late result is ignored.

#### S3 — `unreachable` is a terminal trap · High · Done

- **Where:** `auth.tsx:58-84`; `BackendUnreachable.tsx`.
- **Trigger:** cold load while the backend is down, or a 5xx on `/me`.
- **Behaviour:** the plate offers Retry only; no sign-out, no account switch, no online listener, no timer.
- **Impact:** a user whose backend is briefly down is stranded with no way to reach the login form or another account; the token is retained but unusable.
- **Fix sketch:** add a "Sign out" exit and an online/visibility retry; keep Retry.
- **Done when:** `unreachable` can reach `unauthenticated` without a reload.
- **Resolved (M2d, 2026-12-05):** the plate gained a Sign out button, and the provider retries on its own: bounded backoff from `retryDelayMs` (10 s doubling to a 30 s cap), immediate retry on `online` and on the tab becoming visible. `auth-hardening.test.tsx` drives a failed restore through the timer to a resumed session.

#### S4 — Failed sign-in leaves the previous user and token · Medium · Done

- **Where:** `auth.tsx:141-144`; `/login` is outside `RequireAuth` (`router.tsx`).
- **Trigger:** a signed-in user opens `/login`; a sign-in attempt fails.
- **Behaviour:** status becomes `unauthenticated` but `user` and the stored token are untouched; `/login` also renders for an authenticated user.
- **Impact:** an inconsistent session state (unauthenticated with identity); a route guard may still see a stale user on the next render.
- **Fix sketch:** clear the previous identity on any sign-in attempt; make `/login` terminal for authenticated users.
- **Done when:** signing in from an existing session cannot leave a partial identity.
- **Resolved (M2d, 2026-12-05):** a sign-in attempt clears the cached identity before it starts and clears the stored token when it fails, and `Login` now redirects an authenticated Account to its return path instead of rendering a second identity over the first. `auth-hardening.test.tsx` asserts the failed attempt leaves no user.

#### S5 — Sign-out is local only · Medium · Done

- **Where:** `auth.tsx` sign-out; `auth-login.ts:148-165` implements logout but the SPA never calls it; no `queryClient.clear()` anywhere.
- **Trigger:** sign out, then sign in as another Account.
- **Behaviour:** token is cleared; React Query cache, `overviewCache`, and zustand stores survive.
- **Impact:** cross-account data bleed for 30 s–5 min; a deactivated Account's cached data remains visible; the server session stays alive.
- **Fix sketch:** call `POST /api/auth/logout`, cancel in-flight queries, clear the query client and all stores on sign-out and on `ACCOUNT_DEACTIVATED`.
- **Done when:** after sign-out, no prior Account's data can be read from a store or the cache.
- **Resolved (M2d, 2026-12-05):** `signOut` calls `POST /api/auth/logout` with the token being discarded, then `clearClientState()` cancels and clears the Query client, clears the overview cache and resets the plotting, detour and restriction stores. The `ACCOUNT_DEACTIVATED` ending clears the same state. `auth-hardening.test.tsx` seeds a query and the plotting store, signs out, and asserts both are gone.

#### S6 — Capabilities freeze until reload · Medium · Done

- **Where:** `lib/capabilities.ts`; `useCapabilities` over the cached `user`; global `refetchOnWindowFocus: false` (`lib/queryClient.ts:3-11`).
- **Trigger:** a Role or Permission change made by another admin while the SPA is open.
- **Behaviour:** the SPA keeps rendering the old affordances; the server refuses writes with a bare `403`; the Accounts page's error branch treats it as a connection failure.
- **Impact:** confusing refusal loop with a futile Retry; a demoted admin can still open Accounts.
- **Fix sketch:** refetch `/me` on focus and on a bare `403`; classify `403` separately from connectivity.
- **Done when:** a permission change is reflected within one focus cycle, and `403` is not shown as "backend unreachable".
- **Resolved (M2d, 2026-12-05):** the provider re-reads `/me` on window focus or tab visibility (throttled to once per 30 s), and a bare `403 FORBIDDEN` emits a permission-change event that triggers the same refresh instead of a connectivity classification. `auth-transport.test.ts` asserts the event and token survival; `auth-hardening.test.tsx` asserts the focus refresh replaces the identity.

#### S7 — Session flags overwrite each other · Medium · Done

- **Where:** `auth.tsx:96-131`.
- **Trigger:** a `401` and `ACCOUNT_DEACTIVATED` arrive close together.
- **Behaviour:** `sessionExpired` and `accessRevoked` are separate booleans written by competing effects; the last event wins.
- **Impact:** the login plate can give the wrong explanation (expired instead of revoked).
- **Fix sketch:** model the cause as one enum (`none | expired | revoked`).
- **Done when:** a simultaneous expiry and revocation has a deterministic, tested precedence.
- **Resolved (M2d, 2026-12-05):** one `EndReason` value (`none | expired | revoked`) is the state of record; `sessionExpired` and `accessRevoked` are derived from it for existing consumers, so they cannot disagree. `auth-hardening.test.tsx` emits both endings in sequence and asserts the enum and both projections.

#### S8 — Mid-session backend failure is invisible · Low · Done

- **Where:** `useOnline.ts`, `ConnectionBanner.tsx`; `/me` refresh failures are swallowed.
- **Trigger:** backend 5xx while online.
- **Behaviour:** no banner, because the banner listens to `navigator.onLine`.
- **Impact:** actions fail with individual toasts; the user cannot tell the system is degraded.
- **Fix sketch:** derive a degraded state from recent request failures, not just the browser flag.
- **Done when:** a 5xx burst surfaces a persistent, dismissible notice.
- **Resolved (M2d, 2026-12-05):** the API interceptors report transport failures and successes into `lib/requestHealth.ts`; `RequestFailureBanner` is mounted at the app root and shows a dismissible degraded notice until the next successful response. `auth-transport.test.ts` raises it on a 5xx, clears it on success, and proves a `401` does not raise it.

### 4.2 Navigation and workspace view (N)

#### N1 — New Route bypasses the leave guard · High · Done

- **Where:** `Provider:834` (`openNewRoute`), `:1026`; `NewRouteDialog.tsx:97-106`.
- **Trigger:** a dirty edit → RouteSwitcher → New Route → create.
- **Behaviour:** the dialog opens without `requestCloseEdit`; on success `openRoute(newId)` replaces the editing surface.
- **Impact:** the current unsaved work is removed from the screen without confirmation; it survives only as a stored Draft, which the user may not know about.
- **Fix sketch:** route `openNewRoute` through the same leave decision; open the dialog only after the user confirms.
- **Done when:** New Route from a dirty edit produces the same confirmation as a route switch.
- **Resolved (M2d, 2026-12-05):** both `openNewRoute` entry points (the workspace bridge and the context value) now run through `requestCloseEdit`, so the dialog opens only after the leave decision. `navigationGuards.test.tsx` (N1) covers it.

#### N2 — Foreign-draft restore bypasses the guard · High · Done

- **Where:** `Provider:387-412`; the draft subscription's clean branch at `:339-343`.
- **Trigger:** editing Route A (dirty) while a Draft for Route B is offered; click restore.
- **Behaviour:** `loadDraft` loads B into memory, then `openRoute(B)` resets the plotting store while A is dirty. The subscription sees `prevState.draftDirty` and calls `clearDraft(userId, B, null)`, and `writer.cancel()` drops A's last pending write.
- **Impact:** A's most recent edits (up to the 500 ms debounce) are lost; B's "new direction" Draft slot is deleted before the restore effect applies it, so a failed apply is unrecoverable.
- **Fix sketch:** make the writer own its slot (capture route/direction at write time and never clear a slot it did not write); guard the restore like any other leave.
- **Done when:** restoring another route's Draft cannot clear that Draft or cancel the current route's pending write.
- **Resolved (M2d, 2026-12-05):** the draft subscription now clears only the slot it wrote (`prevState.routeId`/`directionId` must still match), and a foreign-draft restore goes through `requestCloseEdit` before `openRoute`. `navigationGuards.test.tsx` (N2) keeps the pending A draft.

#### N3 — Leave confirm double-fires on navigation · High · Done

- **Where:** `Provider:234-252` (`confirmLeaveEdit`), `:835` (`goOverview`), `:842-843` (`dirtyRef`), `:894-927` (patched history).
- **Trigger:** dirty edit → Routes breadcrumb/goOverview → confirm leave.
- **Behaviour:** confirm closes the store and runs `after()`; `navigate` hits the patched `pushState` before a render updates `dirtyRef`, so the guard intercepts its own navigation and opens `NavConfirmDialog` again.
- **Impact:** double prompt; cancelling the second leaves the URL at `/routes/:id` while the store is closed. The user can end up on the overview surface at a route URL, or fail to navigate at all.
- **Fix sketch:** update `dirtyRef` synchronously when the store closes, or defer `after()` to after the state has committed; suppress re-entry for a navigation already confirmed.
- **Done when:** one confirm produces exactly one navigation and no second dialog.
- **Resolved (M2d, 2026-12-05):** `confirmLeaveEdit` clears `dirtyRef.current` synchronously before `after()` navigates, and the patched history honours a one-shot `bypassGuardRef`. `navigationGuards.test.tsx` (N3) confirms one `/routes` navigation with neither dialog left open.

#### N4 — URL and store diverge by design · Medium · Done

- **Where:** `Provider:226-228` (URL→store only); no `navigate` to `/routes/:id` anywhere; Back/Forward comment at `:862-867`.
- **Trigger:** row click, header switch, FocusPlate edit, New Route.
- **Behaviour:** the store changes; the URL does not. Browser Back/Forward is the only writer of `routeParam`, and its effect calls `openRoute` without the guard.
- **Impact:** refresh loses the open route; Back silently closes a dirty edit (Draft remains); a copied URL does not identify the editing screen.
- **Fix sketch:** decide the contract — either URL-owned routing with guarded transitions, or an explicit "store-owned, URL advisory" note and removal of the deep-link route.
- **Done when:** Back/refresh and the address bar have one documented, tested behaviour.
- **Resolved (M2d, 2026-12-05):** the store stays authoritative and the URL mirrors it with `replace`; a deep link seeds the store; a URL change while dirty raises the same leave confirmation; `urlChangeRef`/`bypassGuardRef` stop the two effects oscillating. `navigationGuards.test.tsx` (N4) covers deep link, open and close.

#### N5 — Focus is not addressable; Back skips it · Low · Done

- **Where:** `plotting:848-891` (openRoute clears focus); `FocusPlate.tsx`; `Header.tsx:42-43`.
- **Trigger:** overview → focus a route → Edit → Back.
- **Behaviour:** Back always returns to overview, not focus; a focused route deleted elsewhere leaves "…" in the plate; the focus state is not in the URL.
- **Impact:** loss of context; a stale plate after a delete.
- **Fix sketch:** make Back return to the previous view state, or drop the claim that edit → focus is reversible; clear focus on delete.
- **Done when:** the Back target is explicit and a deleted focus target cannot render.
- **Resolved (M2d, 2026-12-05):** `editOriginRef` records whether the edit started from focus, closing the Route returns to that focus, and a focused Route missing from the list clears the focus. `navigationGuards.test.tsx` (N5) covers both.

### 4.3 Save and conflict (W)

#### W1 — Direction create silently re-kinds an existing Direction · Critical · Done

- **Where:** `directions.ts:251-266` (create guard is only `active.length >= 2`), `:292-305` (sibling lookup), `:427-476` (derived return rewrite); `RouteList.tsx:142-198` (detail seed refused once dirty); `plotting:1467-1477` (`seedFromOverview` never sets `directionId`).
- **Trigger:** open a route seeded from the overview cache; edit before the detail query lands (or while it errors); Save. `directionId` is still `null`.
- **Behaviour:** the client POSTs a create. The server sees one active Direction, treats it as the sibling, rewrites it as `return` with a derived label/polyline and replaced stops, and inserts the new base.
- **Impact:** **silent corruption of the seed dataset.** The existing Direction is reversed and retyped; its stop list is replaced; both Directions now describe a different route than the operator intended. No conflict, no warning.
- **Fix sketch:** derive create mode from a server-known count, not a nullable local id. Send the count/version the client believes; refuse create when any active Direction exists unless the request is explicitly "add return". Disable Save until the detail seed resolves.
- **Done when:** a save with no loaded Direction on a route that already has one is refused with a specific error, and a test reproduces the cache-seed-then-edit sequence.
- **Resolved (M2d, 2026-12-05):** creating is not a save. `POST /routes/:id/directions` refuses with `409 DIRECTION_EXISTS` when any active Direction exists (both the plotted and legacy paths, plus a check inside the transaction); `0019_direction_one_active_base.sql` adds the partial unique index that decides the two-concurrent-create race, and `0018_direction_base_preflight.sql` names duplicate Routes before the index is built (`deploy/repair-duplicate-active-bases.sql` repairs them). The derived-return rewrite now only runs in replace mode. The SPA refuses a null-`directionId` save while the detail query is pending or reports an active Direction, and a server refusal re-fetches the detail. `plotting-save.test.ts` reproduces the exact sequence: one legacy Direction, then a plotted create — 409, and the existing row keeps its label, kind and stop list.

#### W2 — Save is not a freeze; the map stays live · High · Done

- **Where:** `RouteMap.tsx:129-194` (map click), `:207-212` (`canDrag`); `Provider:703-748`.
- **Trigger:** press Save; while the request is pending, click Add, drag a stop, place a detour point, or pick a restriction vertex.
- **Behaviour:** none of those handlers consult `saving`. The response then calls `setStops(...)` and `captureSavedBaseline()`, replacing the store with the saved payload and marking the draft clean.
- **Impact:** the in-flight edit vanishes and is not in the Draft; the user believes it was saved.
- **Fix sketch:** derive an `interactionLocked` state from `saving` and gate map/tool/drag handlers; or diff and re-apply post-save edits.
- **Done when:** an edit attempted during a save is either rejected visibly or preserved after the response.
- **Resolved (M2d, 2026-12-05):** `saving` is a hard freeze. Every plotting-store mutator that shapes the draft (`setTool`, placement/insertion/removal/property/reorder/link edits, POI placement, undo/redo) returns while `saving`; `RouteMap` ignores map clicks and withdraws dragging. A mid-save edit cannot be overwritten by the response or silently cleared from the Draft. `saveLifecycle.test.tsx` reproduces it with a deferred save.

#### W3 — Post-save stop hydration is lossy · High · Done

- **Where:** `Provider:708-718`; server defaults at `directions.ts:166` and `:186`.
- **Trigger:** save once, then edit and save again.
- **Behaviour:** the successful response remaps each stop to `id/name/type/location/created_by/updated_by`, dropping `is_guaranteed_service`, `landmark_hint`, and `notes`. The next payload sends those as `undefined`; the server writes `is_guaranteed_service ?? true` and `landmark_hint ?? null`.
- **Impact:** stops that were not guaranteed become guaranteed, and landmark hints/notes are erased, on the second save of a session. Silent data loss in the seed dataset.
- **Fix sketch:** keep the full stop shape when calling `setStops`, or re-seed from the detail query after save.
- **Done when:** save → edit → save preserves all stop fields byte-for-byte (a round-trip test).
- **Resolved (M2d, 2026-12-05):** one mapper pair in `apps/admin/src/features/routes/stopPayload.ts` now owns both directions of the conversion. `toDraftStop`/`toDraftStops` hydrate from `StopEntity` with the guarantee flag, landmark hint, notes and attribution; `toStopInput` builds the save payload from a draft stop. The save-response hydration, the saved baseline, the detail seed, Load Latest and the cached overview seed all use the mapper, so the second save sends back exactly what the first persisted. `stopPayload.test.ts` round-trips a fully populated stop, including null hints and notes, and fails before the mapper existed.

#### W4 — Async continuation writes across a Route switch · High · Done

- **Where:** `Provider:703-748` (plot), `:943-952` (metadata), `:930-988`.
- **Trigger:** start a save; before it resolves, confirm leaving and switch to Route B.
- **Behaviour:** after the `await`, the continuation writes `setDirectionId`, `setStops`, `captureSavedBaseline`, `clearHistory`, `clearDraft`, and possibly metadata using the _current_ store, which now holds Route B.
- **Impact:** B displays A's stops and points at A's Direction; a subsequent save can write B's metadata with A's Direction base. Wrong-entity write.
- **Fix sketch:** capture a session/route token at save start; after every await, abort if the open route/direction changed. Never write to the global store from a stale continuation.
- **Done when:** switching routes mid-save leaves Route B's store and server state untouched.
- **Resolved (M2d, 2026-12-05):** `savePlot` captures `routeId` + `directionId` at entry (`saveRouteId`, `stillOwned()`); after the request resolves, a stale continuation only clears the departed Route's own Draft and returns, and every conflict branch (VERSION_CONFLICT, CONFLICT) is skipped so the resolver and banner cannot appear over B. `saveAll` captures `routeId`, `routeMeta` and the detail record at entry, and both the metadata write and the success tail (`setDraftDirty(false)`, `requestFit`, `justSaved`) run only while that Route is still open. `saveOwnership.test.tsx` (jsdom, deferred write) reproduces both holes: before the guard, B's `directionId` became A's and A's "no base to merge" notice appeared on B; after it, B keeps its stops, polyline, metadata and draft state, and `updateRoute` is never called.

#### W5 — Base version is re-derived from the cache · High · Done

- **Where:** `Provider:307-334` (subscription), `:688` (`base_version`), `:943-951` (metadata).
- **Trigger:** the detail query refreshes (conflict resolution, Load Latest, refetch) between draft load and save.
- **Behaviour:** `baseRef` is reassigned from `savedBaseline` + the _live_ cached `version`, with `?? 0`; the replace falls back to `currentDirection.version` when no base exists.
- **Impact:** the save can send a version the draft was not based on, silently overwriting unseen work, or send `0` and receive a 422 instead of a mergeable conflict. The parsed `currentVersion` is never used.
- **Fix sketch:** set `baseRef` once at seed/restore; never update it from the cache; treat missing/0 as "no base" and block the write with an explicit message.
- **Done when:** a refetch mid-edit cannot change the version the next save sends.
- **Resolved (M2d, 2026-12-05):** `baseRef` is frozen on the first seed of a Route/Direction (`baseSeedKeyRef`) and is never re-derived from the query cache; the replace sends that version, and a missing/0 base blocks the save with "Reload the route before saving." `versioning.test.tsx` refreshes the cached detail mid-edit and asserts the save still sends the seeded version.

#### W6 — Load Latest leaves the base stale · High · Done

- **Where:** `Provider:784-819`; `clearDraft` is not called there.
- **Trigger:** conflict banner → Load latest.
- **Behaviour:** stops, polyline, baseline, history, and metadata are replaced, but `baseRef` and the detail query are not updated. The editor stays clean, so the debounced writer's clean branch may not fire.
- **Impact:** the next save sends the old base and re-conflicts, or (if the query did refresh) overwrites work the user never saw. The draft the dialog promised to discard can be recreated by the pending writer.
- **Fix sketch:** set `baseRef` to the loaded Direction, update the cached detail, clear the Draft, and cancel the writer.
- **Done when:** Load Latest → edit → save completes once with no second conflict and no resurrected draft.
- **Resolved (M2d, 2026-12-05):** Load Latest now sets `baseRef`/`baseMetaRef` to the loaded Direction, writes the fetched detail into the route cache, clears the stored Draft, cancels the debounced writer, and clears the conflict preview and warnings. `versioning.test.tsx` loads a v5 detail, asserts the Draft is gone, and a later edit saves `base_version: 5`.

#### W7 — Failure attribution always says "direction" · Medium · Done

- **Where:** `Provider:939-941, 967-981`; `StatusBar.tsx:97-147`; the type allows `"metadata"` but it is never set.
- **Trigger:** detour or restriction validation fails inside `saveAll`, or the metadata PUT conflicts.
- **Behaviour:** any `CONFLICT`/`VERSION_CONFLICT` sets `saveHalf="direction"`.
- **Impact:** the banner says "Your direction was saved" when nothing was saved, or when only metadata failed.
- **Fix sketch:** track the half that actually failed; make the copy a function of that.
- **Done when:** each failing half produces its own accurate message.
- **Resolved (M2d, 2026-12-05):** `saveHalf` is now `"metadata" | null` and names the half that actually failed. A metadata conflict after a completed Direction save says "Your direction was saved…"; every other conflict shows the generic "Another Administrator edited this route…" copy. Both branches are covered by `saveLifecycle.test.tsx`.

#### W8 — Clean auto-merge aborts the batch · Medium · Done

- **Where:** `Provider:565-568` (`applyMerged`, returns `true`), `:502-584` (`beginResolution` returns `false` after applying), `:941`.
- **Trigger:** a save conflicts, the server has no overlapping field changes, and the merge is clean.
- **Behaviour:** the merge is applied to the draft, but `savePlot` returns `false`, so `saveAll` stops.
- **Impact:** the user must press Save a second time; if they navigate away, the merged state looks unsaved.
- **Fix sketch:** distinguish "resolved and ready to retry" from "resolved but needs confirmation"; continue the batch on a clean merge.
- **Done when:** a clean merge results in exactly one write.
- **Resolved (M2d, 2026-12-05):** `beginResolution` answers `retry`/`resolved`/`blocked`; a conflict-free merge is applied and `savePlot` retries once with the merged base, so one Save produces one accepted write. Covered in `versioning.test.tsx` (two replace calls, the second with the fresh version).

#### W9 — Undo after merge can overwrite the other side · Medium · Done

- **Where:** `Provider:476` (history kept on merge).
- **Trigger:** resolve a conflict, then undo.
- **Behaviour:** undo restores the pre-merge stop list; the other side's accepted content is no longer in the draft.
- **Impact:** a save after undo silently reverts a colleague's accepted change.
- **Fix sketch:** clear or rebase the undo stack at the merge boundary; at minimum mark the merge as a non-undoable event.
- **Done when:** undo cannot cross a merge without an explicit warning and a fresh base.
- **Resolved (M2d, 2026-12-05):** `applyMerged` restores the draft with an empty history stack, so undo cannot walk back across a merge boundary. Asserted alongside the clean-merge test.

#### W10 — No re-entrancy guard or transport timeout · Medium · Done

- **Where:** `Provider:930-988`; the shared axios client has no timeout.
- **Trigger:** double Ctrl+S, double-click Save, or a hung request.
- **Behaviour:** `saveAll` does not test `saving`; the button/mode locks only reflect the last render. A hung request leaves `saving` true forever.
- **Impact:** duplicate writes or a permanently locked workspace; no recovery but reload.
- **Fix sketch:** an in-flight promise guard + abort timeout + a visible "still saving / cancel" state.
- **Done when:** a second Save during a pending save is a no-op, and a hung request releases the lock.
- **Resolved (M2d, 2026-12-05):** `saveAll` holds a `saveInFlightRef` for its whole batch, so a second Save (button or Ctrl+S) is a no-op, and the shared axios client times out at 20 s; the `finally` clears both the ref and `saving`, so a hung request releases the workspace. `saveLifecycle.test.tsx` asserts one write for two presses.

#### W11 — Clean Ctrl+S reports "Saved just now" · Low · Done

- **Where:** `Provider:963-966`.
- **Trigger:** Ctrl+S with nothing dirty.
- **Behaviour:** the save path still sets `justSaved`.
- **Impact:** misleading confirmation.
- **Fix sketch:** short-circuit when no dirty source is set.
- **Done when:** a clean save shows no confirmation.
- **Resolved (M2d, 2026-12-05):** `saveAll` returns before setting `justSaved` when `showSave` is false, so Ctrl+S on a clean workspace shows nothing. Covered by `saveLifecycle.test.tsx`.

#### W12 — Restriction warnings are toast-only; no invalidation · Low · Done

- **Where:** `Provider:692-700`; `useRouteQueries.ts` (direction save patches the route cache only).
- **Trigger:** save a direction whose polyline moved under active restriction ranges.
- **Behaviour:** a 12 s warning toast; the restriction query is not invalidated, so the stale band remains rendered.
- **Impact:** the operator can miss the warning and keep an invalid range.
- **Fix sketch:** persist a warning state on the workspace and invalidate restrictions after a direction save.
- **Done when:** stale ranges are visibly marked until re-ranged.
- **Resolved (M2d, 2026-12-05):** the save response's `restriction_warnings` are persisted in workspace state and rendered as a StatusBar plate until dismissed, and a successful direction save invalidates `routeKeys.restrictions(directionId)` so stale ranges reload. `versioning.test.tsx` covers the warning count and the invalidation.

### 4.4 Detour (D)

#### D1 — Detour edit is unconditional last-write-wins · High · Done

- **Where:** `useDetourSave.ts:113-156`; `detours.ts:279-294`.
- **Trigger:** two admins edit the same alternative route.
- **Behaviour:** PUT re-reads and validates only its own loop/entry/exit, then updates by id with no precondition; `detour_stops` is deleted and re-inserted, re-stamping `created_by` on every stop.
- **Impact:** the later save silently discards the earlier one; attribution history is rewritten.
- **Fix sketch:** add a version column and a `base_version` precondition; replace stops by id, preserving attribution.
- **Done when:** a stale detour save is refused with a conflict the UI can merge or report.
- **Resolved (M2d, 2026-12-05):** the aggregate Direction Version replaces a per-row column. Detour create/update/delete require `base_version`, CAS `directions.version` in the same transaction and return `direction_version`; a stale write is 409 VERSION_CONFLICT. `detour_stops` replacement preserves rows by `detour_stop_id` (id and `created_by`), with new stops inserted fresh. `versions.test.ts` covers the bump, the refusal and attribution preservation.

#### D2 — Create conflict check is a cached count · Medium · Done

- **Where:** `useDetourSave.ts:134-139`.
- **Trigger:** another admin adds/removes a detour while this editor is open, or the list query is stale.
- **Behaviour:** compares `detoursQuery.data.length` to `baselineDetourCount`; edits to existing detours are invisible; the list may be stale.
- **Impact:** false negatives (silent overwrite of ordering assumptions) and false positives (blocked save with a generic message).
- **Fix sketch:** a server-side version/generation for the direction's detour set.
- **Done when:** concurrent create/edit is detected regardless of cache freshness.
- **Resolved (M2d, 2026-12-05):** the cached-count check is gone; creating a detour compare-and-swaps the Direction Version the editor loaded, so a concurrent create or edit is refused by the server regardless of query freshness.

#### D3 — Detour draft omits its stops · High · Done

- **Where:** `DetourGroup.tsx:134-161` (signature and deps).
- **Trigger:** rename or annotate a detour stop, then switch detours or close the tab.
- **Behaviour:** the autosave signature covers loop, entry/exit, label, instructions, active, distance — not `detourStops`; there is no unmount flush.
- **Impact:** the edit is never written to the detour Draft; switching loses it silently.
- **Fix sketch:** include stops in the signature and payload; flush on unmount/switch.
- **Done when:** a stop rename survives a detour switch and a reload.

- **Resolved (M2d, 2026-12-05):** the autosave signature is now `detourDraftSignature(...)`, which includes every stop's id, name, location, type, guarantee flag, hint and notes; `DetourGroup` rebuilds it from the live stops, so a stop edit dirties the draft and is written before a switch. `detour-store.test.ts` proves a rename or note change moves the signature.

#### D4 — `touched` survives undo; text history is per keystroke · Medium · Done

- **Where:** `detourStore.ts:314-322`, `:603-627`.
- **Trigger:** undo back to the saved composition; or type a label.
- **Behaviour:** snapshots do not carry `touched`, and undo/redo never clear it; each keystroke calls `recordHistory`, so undo steps are characters.
- **Impact:** the workspace claims unsaved work when the composition is pristine; undo is unusable for text.
- **Fix sketch:** derive `touched` by comparing to a baseline; coalesce text history.
- **Done when:** undoing to the saved composition clears Save, and one undo removes a whole label edit.

- **Resolved (M2d, 2026-12-05):** `undo`/`redo` derive `touched` from the composition against `editBaseline` (or the opened new-detour state) instead of carrying a stale flag, so undoing back to the pristine state clears Save. Label, commuter and driver edits coalesce within a one-second window: a typed label is one undo step. `detour-store.test.ts` covers both.

#### D5 — Detour survives a Route switch · High · Done

- **Where:** `plotting:848-891` resets only the plotting store; the detour store has no route coupling.
- **Trigger:** open a detour on Route A; switch to Route B via the header; continue editing; Save.
- **Behaviour:** the detour editor (and its `target.directionId`) remains from A. The universal Save persists it against A while the workspace shows B.
- **Impact:** a detour is written to the wrong Route/Direction from the operator's point of view — a wrong-entity write.
- **Fix sketch:** close the detour (with the existing confirm) on any route change; make the save target a snapshot validated against the open direction.
- **Done when:** a route switch cannot leave a detour editor targeting the previous Direction.
- **Resolved (M2d, 2026-12-05):** the Route-change effect closes the detour and exits the restriction editor; `useDetourSave` additionally refuses when `target.directionId` no longer matches the open direction. `navigationGuards.test.tsx` (D5) covers the switch.

#### D6 — A deleted detour strands the editor · Medium · Done

- **Where:** `useDetourSave.ts:116-120` (edit path returns before the count check); `detours.ts:304-331` (hard delete).
- **Trigger:** another admin deletes the detour while it is being edited.
- **Behaviour:** every save 404s; the count check never runs on the edit path; there is no "it was deleted" state.
- **Impact:** the editor is stuck; the only exit that discards work is the generic close.
- **Fix sketch:** surface 404 as a deleted-entity state with "keep as new" / "discard".
- **Done when:** a deleted detour produces an actionable state, not a repeated error.

- **Resolved (M2d, 2026-12-05):** a `404` from the detour update sets `deleted` on the store instead of repeating the error; the editor renders "Another Administrator deleted this detour" with Save as new detour (`keepAsNew` clears `editDetourId`/`editBaseline`) and Discard. `detour-store.test.ts` covers the transition.

#### D7 — Client validation trusts the server for placement and labels · Low · Done

- **Where:** `detourStore.ts:669-741`.
- **Behaviour:** the client checks presence, loop length, and non-empty text, but not that entry/exit are still on the base or that the label is unique; it relies on server refusal.
- **Impact:** late, generic errors after a full composition.
- **Fix sketch:** mirror the server checks client-side.
- **Done when:** both sides reject the same invalid composition before submit.

### 4.5 Restriction (R)

- **Resolved (M2d, 2026-12-05):** `validateSave` now refuses a split or merge point more than 30 m off the base polyline and a label another detour on the same Direction already uses, mirroring the server's checks; `buildDetourTarget` carries the Direction's existing labels. `detour-store.test.ts` covers both refusals.

#### R1 — Same-vertex double pick strands the editor · High · Done

- **Where:** the pick transition in `restrictionStore.ts`; `RouteMap.tsx:141-157`.
- **Trigger:** pick the same vertex twice (easy with nearest-vertex snapping).
- **Behaviour:** `from === to` completes picking and returns mode to `idle`; the panel asks for a different point, but further clicks are ignored; a new range has no Re-range.
- **Impact:** the operator cannot finish or repair the range without leaving the editor; the dirty flag is set.
- **Fix sketch:** reject the second pick when it equals the first and stay in `picking(to)`; always Offer Re-range.
- **Done when:** a same-vertex pick leaves the machine in a state where the next click is accepted.

- **Resolved (M2d, 2026-12-05):** `pick` refuses a second vertex equal to the first, keeps `mode: "picking"` and sets "Pick a second, different point.", so the next click completes the range instead of stranding the editor. `restriction-store.test.ts` proves the third click lands.

#### R2 — The next Add click wipes a completed range · High · Done

- **Where:** `RouteMap.tsx:141-157`.
- **Trigger:** complete a range, then click the map again with Add active.
- **Behaviour:** mode is `idle`, so the handler calls `startNew()` and then `pick()`, starting a fresh range from that click.
- **Impact:** the completed range is silently discarded; no confirmation, dirty remains true.
- **Fix sketch:** model `both-picked` as a distinct state so an Add click is an explicit "start another range" decision.
- **Done when:** a click after completion either extends nothing or asks before resetting.

- **Resolved (M2d, 2026-12-05):** map clicks now only pick while the store is in `picking`; `RouteMap` no longer calls `startNew()` on an idle editor. A completed range is replaced only by the explicit New range / Re-range action. `restriction-store.test.ts` proves an extra pick changes nothing.

#### R3 — Dirty ranges are dropped without confirmation · Medium · Done

- **Where:** `restrictionStore.ts` (`startNew`, `select`, `exit`, `enter`); `RouteWorkspace.tsx:127-139` (detour re-scope).
- **Trigger:** select another row, leave restriction mode, open/close a detour, or switch routes.
- **Behaviour:** the draft resets; no confirm.
- **Impact:** a picked range is lost silently.
- **Fix sketch:** a shared leave/discard confirmation for the restriction machine.
- **Done when:** any transition out of a dirty range asks once.

- **Resolved (M2d, 2026-12-05):** `requestExit`, `requestEnter`, `requestStartNew` and `requestSelect` set `discardPrompt` when the range is dirty; `RestrictionPanel` renders a Discard this range? dialog with Keep editing / Discard, and only `confirmDiscard` runs the stored transition. Clean transitions never prompt. The route-level teardown keeps using `exit()` because the workspace leave guard already owns Route changes.

#### R4 — Index ranges can be saved against a changed path · Medium · Done

- **Where:** `useRestrictionSave.ts:52-66`; `restrictions.ts:146-163`; direction save does not invalidate restrictions.
- **Trigger:** re-plot a Direction while ranges exist, or save a range picked before a path change.
- **Behaviour:** the server stores raw vertex indices with no validation against the current polyline; the client's only guard is `draftDirty`.
- **Impact:** a range can refer to a different piece of road than the one drawn.
- **Fix sketch:** validate indices server-side; invalidate restrictions after a direction save and mark stale rows.
- **Done when:** a moved polyline yields either a refused range or a visible stale marker.
- **Resolved (M2d, 2026-12-05):** every restriction write carries and bumps the Direction Version, so a range picked before a re-plot is refused with VERSION_CONFLICT instead of being stored against the new path; a successful direction save also invalidates the restriction list and surfaces the stale-range plate (W12).

#### R5 — `markSaved` can overwrite a newer draft · Medium · Done

- **Where:** `useRestrictionSave.ts:60-68`; saving disables mode buttons with no timeout.
- **Trigger:** click another restriction while a save is in flight.
- **Behaviour:** the late `markSaved(saved)` writes over the newly selected draft.
- **Impact:** the wrong row appears saved; the new draft's values change under the operator.
- **Fix sketch:** apply the save result only if the selection still matches the saved id.
- **Done when:** a save resolving after a selection change does not touch the new draft.
- **Resolved (M2d, 2026-12-05):** the save captures the restriction id it is persisting and applies `markSaved` only while that id is still selected, so a late response cannot overwrite a newly selected draft. `restriction-save-selection.test.tsx` reproduces the late landing.

#### R6 — Inherited rows are inert; dead save path · Low · Done

- **Where:** `RestrictionsGroup.tsx:81-103` (unmounted); inheritance computation.
- **Behaviour:** inherited ranges render but cannot be edited; degenerate/reversed ranges inherit nothing; `RestrictionsGroup` has a second save path that omits `detour_id`.
- **Impact:** confusing read-only rows; dead code that can drift.
- **Fix sketch:** label inherited rows as such with the reason; delete the dead path.
- **Done when:** inherited rows explain themselves and only one save path remains.

### 4.6 Fares (F)

- **Resolved (M2d, 2026-12-05):** the unmounted `RestrictionsGroup` second save path (which omitted `detour_id`) is deleted, so there is one save path through the workspace toolbar; inherited ranges are not rendered by the editor at all, which removes the inert rows rather than implying they are editable.

#### F1 — Fare dialog lifecycle gaps · Medium · Done

- **Where:** `Fares.tsx:30-34,118-128`; `FareConfigForm.tsx`.
- **Trigger:** save and cancel/escape; refetch while editing; server refusal.
- **Behaviour:** two booleans allow both dialogs open; Cancel/Escape are enabled while saving; stale prefill can survive a refetch; server errors appear only as toasts.
- **Impact:** a half-closed dialog, lost input, or an error with no inline explanation.
- **Fix sketch:** one dialog mode enum; disable dismissal while pending; key the form to the config id/version; inline error.
- **Done when:** the dialog cannot be open in an invalid combination, and a refusal is visible in the form.

- **Resolved (M2d, 2026-12-05):** the fare form refuses to close while a save is pending (Escape and overlay route through `handleOpenChange`, which returns early), Cancel is disabled, and the mutation error now renders inline (`create.error ?? update.error`) as well as in the toast, so a refusal is visible in the form. The page already drives one form from `createOpen || editingConfig`, so the invalid two-dialog combination cannot occur.

#### F2 — Inactive fare configs are offered · Medium · Done

- **Where:** `FareConfigSelect.tsx`; form hint at `FareConfigForm.tsx:351-356`.
- **Trigger:** choose a fare config for a route while an inactive config exists.
- **Behaviour:** `is_active` is ignored; a config missing from a stale list leaves a phantom selected value.
- **Impact:** a route points at a fare the operator cannot see; the hint contradicts the picker.
- **Fix sketch:** filter inactive configs (or mark them), and reconcile the selected value against the list.
- **Done when:** the picker and the form agree on which configs are selectable.

- **Resolved (M2d, 2026-12-05):** `FareConfigSelect` offers only `is_active` configs, except the one the Route already points at, which stays visible so an existing assignment never becomes a phantom; choosing another value replaces it.

#### F3 — "No fare config" becomes the server default · Medium · Done

- **Where:** `NewRouteDialog.tsx:86-93`.
- **Trigger:** create a route with "No fare config" selected.
- **Behaviour:** the prefill distinguishes `null`, but the payload converts `fare_config_id ?? undefined`, which the server treats as "not supplied" and resolves its own default.
- **Impact:** the route silently receives a fare the operator did not choose.
- **Fix sketch:** send an explicit null or a sentinel, and make the server distinguish "none" from "unspecified".
- **Done when:** "No fare config" creates a route with no fare config, and the result is asserted.

- **Resolved (M2d, 2026-12-05):** `NewRouteDialog` sends `fare_config_id: fareConfigId`; `null` is now an explicit "no fare config" and the server's `?? null` insert keeps it null instead of resolving a default.

#### F4 — Stale count, ungated create, aria-only disable · Low · Done

- **Where:** fares feature; `active_route_count`; `Fares.tsx` create action.
- **Trigger:** route changes after the fare list loaded; a user without `FARES_EDIT` opens the create action.
- **Behaviour:** the deactivation guard uses a count that route mutations never invalidate; `openCreate` is not gated; the disabled control is `aria-disabled` only.
- **Impact:** stale refusal or an action that fails late; accessibility ambiguity.
- **Fix sketch:** invalidate fare configs on route mutations; gate create by capability; use a real disabled control.
- **Done when:** the guard reflects current route usage and the control is genuinely disabled.

### 4.7 Accounts (A)

- **Resolved (M2d, 2026-12-05):** route create, update and delete invalidate `fareConfigKeys.all`, so `active_route_count` reflects current usage; the deactivate control is a genuinely `disabled` button (the tooltip sits on its span wrapper) rather than `aria-disabled` with pointer-events suppressed.

#### A1 — Temporary password can be discarded mid-mutation · High · Done

- **Where:** `InviteAccountDialog.tsx:54-89`; `ResetPasswordDialog.tsx:42-74`.
- **Trigger:** press Invite/Reset, then Escape or overlay-click before the response.
- **Behaviour:** both dialogs close and clear `issued`; the response then sets `issued` on a closed dialog. Reopening can show the previous account's password until the reset effect runs, or after it if the promise resolves later.
- **Impact:** the only copy of the temporary password is lost; the target is locked out until another reset. A password can be shown for the wrong account.
- **Fix sketch:** block dismissal while pending; keep the temp visible until an explicit "I have saved it" acknowledgement; tag the response with the account id and discard late responses for a different account.
- **Done when:** no dismissal path can destroy an unacknowledged temp, and a late response cannot render for another target.

- **Resolved (M2d, 2026-12-05):** both dialogs refuse dismissal while the mutation is pending (`close()` returns early, Cancel is disabled, and the Dialog's `onOpenChange` routes through `close()`), so the Temporary Password stays until the explicit Done. `ResetPasswordDialog` tracks the Account it reset and only accepts/renders a response whose `account.userId` still matches, so a late response cannot paint another Account's password. `account-dialogs.test.tsx` proves the pending lock and the late-response guard.

#### A2 — Same-password change is accepted server-side · High · Done

- **Where:** `password.ts:47-68`; the equality check exists only in `forcedPasswordChange.ts:63-68`.
- **Trigger:** call `POST /api/auth/password` directly (or via any future client) with `newPassword === currentPassword`.
- **Behaviour:** re-auth succeeds, the credential is "replaced" with itself, the flag is cleared, a new session is issued.
- **Impact:** the forced-change invariant is discharged without replacing the known temporary password; the account remains on a credential another person issued and knows.
- **Fix sketch:** reject equality server-side; optionally reject the current password's reuse in the provider.
- **Done when:** the server refuses an unchanged password with a validation error and the flag stays set.
- **Resolved (M2d, 2026-12-05):** `POST /api/auth/password` re-authenticates, then refuses `newPassword === currentPassword` with `422 VALIDATION_ERROR` before touching Supabase or the flag. The SPA's check is now a courtesy, not the invariant. `password-gate.test.ts` proves the flag, the gate and the credential all stay as they were.

#### A3 — Inactive Account can be promoted to owner · High · Done

- **Where:** `owner-promotion.ts:31-46`; the protection trigger checks only the old owner.
- **Trigger:** run the promotion script for an inactive Account.
- **Behaviour:** the update sets `is_super_admin` without checking `is_active`.
- **Impact:** the single, permanent owner is an account that cannot sign in. It cannot self-reactivate, no other admin can manage it (owner is protected), and it cannot be deleted — an unrecoverable state.
- **Fix sketch:** refuse promotion when `is_active` is false (and, ideally, require a successful sign-in first).
- **Done when:** the promotion of an inactive account fails with a clear message, and a test covers it.
- **Resolved (M2d, 2026-12-05):** `promoteOwner` reads `is_active` and returns `"inactive-account"` before writing; `promote-owner.ts` turns that into "Reactivate the Account before promoting it to Super Admin." `0020_super_admin_must_be_active.sql` states the invariant on `NEW` and fires the trigger on `INSERT` too, so a direct SQL path cannot create an inactive owner either. `account-status.test.ts` deactivates an Account, proves the helper refuses it without setting the flag, and proves the trigger rejects an inserted inactive owner row.

#### A4 — Status/Role/Reset are read-check-write · High ·· Done

- **Where:** `accounts.ts:171-203` (role), `:264-286` (status), `:344-385` (reset).
- **Trigger:** two admins act on the same Account concurrently, or the target's Role changes between the reach check and the write.
- **Behaviour:** a select establishes the target's position/permissions, then an unconditional update by `user_id`.
- **Impact:** a stale reach check can permit a change the actor should no longer make (privilege escalation in a race), or a lost update.
- **Fix sketch:** add a row version/`updated_at` precondition to the update and re-evaluate reach inside the same statement/transaction.
- **Done when:** a concurrent role change causes one request to fail with a conflict, not an out-of-reach write.

- **Resolved (M2d, 2026-12-05):** the Role and Status writes are conditional on the values the reach check observed (`WHERE user_id AND role_id AND is_active ... RETURNING`), and zero rows is a `409 CONFLICT` ("This Account changed while you were editing it"). `account-status.test.ts` holds the row in a concurrent transaction, issues the Role change, and proves the request conflicts instead of writing.

#### A5 — Reset writes the credential before the flag · Medium ·· Done

- **Where:** `accounts.ts:370-385`.
- **Trigger:** the DB update fails after the identity password was replaced.
- **Behaviour:** Supabase password is changed first; `must_change_password` is written afterward.
- **Impact:** the target holds an unknown temp with no forced-change flag — locked out, and the handover was never shown to anyone.
- **Fix sketch:** write the flag first (or in a transaction with a compensating credential reset); surface a retry.
- **Done when:** a failed flag write leaves the old credential valid, or the temp is recoverable.

- **Resolved (M2d, 2026-12-05):** the reset now writes `must_change_password` first and replaces the identity credential second; if Supabase fails, the flag is restored to its observed value and the request answers 500. A failed flag write therefore never leaves an unknown credential in place, and a failed credential write leaves the Account on its old password.

#### A6 — Invited/pending states are not represented · Medium ·· Done

- **Where:** `shared/src/authorization.ts:203-213`; `AccountTable.tsx`; `features/accounts/status.ts:54-81`.
- **Trigger:** invite an account that has never signed in.
- **Behaviour:** the list DTO omits `mustChangePassword`; invited, pending, and active all render "Active".
- **Impact:** an operator cannot tell whether a handover is still outstanding; deactivation decisions are made blind.
- **Fix sketch:** expose the flag (and, if useful, last sign-in) and render three distinct labels.
- **Done when:** an invited account is visually distinguishable from an active one.

- **Resolved (M2d, 2026-12-05):** `AccountSummary` carries `mustChangePassword`, `accountSummaryOf` projects it, and `accountStateLabel` distinguishes Invited (flag, never signed in), Pending password (flag, signed in), Active and Deactivated; the table renders it. `account-status.test.ts` covers the labels and the server test proves the list projects the flag.

#### A7 — Deactivated Accounts remain mutable · Medium ·· Done

- **Where:** `accounts.ts` role/status/reset handlers.
- **Behaviour:** a deactivated account can still have its Role changed and its password reset.
- **Impact:** states combine into "deactivated + temp" that the UI cannot express; a reset on a deactivated account produces a handover nobody can use.
- **Fix sketch:** define which mutations are legal while inactive; refuse the rest with a specific code.
- **Done when:** the allowed mutation set for an inactive account is explicit and enforced.

- **Resolved (M2d, 2026-12-05):** while an Account is deactivated, Role change and password reset are refused with `403 ACCOUNT_INACTIVE`; reactivation remains the only legal mutation, and a repeat deactivation is refused the same way. `account-status.test.ts` proves both refusals and that reactivation still succeeds.

#### A8 — Orphan identity; least-privilege invite default · Medium ·· Done

- **Where:** `accounts.ts` invite compensation; `InviteAccountDialog.tsx:64-71`.
- **Trigger:** the account-row insert fails after the identity was created.
- **Behaviour:** a compensating delete is attempted; if it fails, the identity remains and blocks the email. The invite picker defaults to the first catalogued assignable Role rather than an explicit least-privilege choice.
- **Impact:** an email can never be invited again; new accounts can start with more access than intended.
- **Fix sketch:** make the compensation durable/retryable and expose a remediation command; default to the lowest assignable Role.
- **Done when:** a failed invite either leaves no identity or is repairable, and the default is least privilege.

### 4.8 Place search, map, overview (P)

- **Resolved (M2d, 2026-12-05):** the invite requires an explicit Role (no preselected option, a `Select a Role` placeholder, Invite disabled until chosen). When the compensating identity delete fails, the error names the new remediation command, and `src/scripts/repair-orphan-identities.ts` (`pnpm --filter server repair:orphans [--delete] [email]`) lists or removes auth identities that have no Account.

#### P1 — Read-only Account can create a phantom stop · High · Done

- **Where:** `capabilities.ts:142-151` (`showPlaceSearch` is `MAPBOX_GEOSERVICES` only); `PoiPopup.tsx:90-126`.
- **Trigger:** a read-only Account with place-search permission opens a POI result and presses Add.
- **Behaviour:** `addPoiAsStop` has no read-only branch; it mutates the plotting store.
- **Impact:** unsaveable local state and a violated read-only invariant; the stop disappears on reload.
- **Fix sketch:** gate the mutation on `editRoutes` as well as search; hide the Add control.
- **Done when:** no read-only capability combination can call a plotting mutator.

- **Resolved (M2d, 2026-12-05):** `PoiPopup` reads `useWorkspaceAccess().readOnly`; a read-only Account sees the place details and "Read-only access — adding stops needs route editing" instead of the Add split button, so no plotting mutator is reachable from place search.

#### P2 — Search loading can stick; no ownership · Medium · Done

- **Where:** `PoiSearchBar.tsx:214-222`.
- **Trigger:** unmount while a search is in flight; or type a new query while an area search is pending.
- **Behaviour:** abort skips `setPoiLoading(false)` in `finally`; the area search has no abort/sequence check.
- **Impact:** a remount shows a permanent spinner; a stale result can overwrite a newer query.
- **Fix sketch:** clear loading regardless of cancellation; tag requests with a query/sequence id.
- **Done when:** remounting after an aborted search is interactive, and only the latest query can commit.

- **Resolved (M2d, 2026-12-05):** the search effect's cleanup now clears the loading state along with aborting the request, so a superseded keystroke or an unmount cannot leave the plate spinning; the in-flight controller already aborts the older request before a newer answer is applied.

#### P3 - Search/selection/session coupling · Medium · Done

- **Where:** `plottingStore` POI actions; `RouteWorkspace.tsx:149-169`.
- **Trigger:** a confident hit; entering restriction mode; closing the search window.
- **Behaviour:** the session stays active but the properties column is hidden; the session survives restriction mode; rows remain clickable for 180 ms after close.
- **Impact:** inconsistent chrome and stale click targets.
- **Fix sketch:** make the session state own these transitions; close on mode change; disable rows immediately.
- **Done when:** search state and visible columns never disagree.
- **Resolved (M2d, 2026-12-05):** a confident hit now settles the session
  (`settleSearchOnPlace`) instead of leaving `searchActive` true with nothing to
  show, so the place, its marker and its popup survive while Properties returns;
  entering restriction mode abandons the session and the popup
  (`RouteWorkspace` effect); the closing plate is `pointer-events-none`,
  `aria-hidden` and its row handlers refuse input once the session ended; and an
  unknown empty-answer status renders a general line instead of an empty plate.
  Covered by `searchSession.test.tsx`.

#### P4 - Camera producers are unarbitrated · Low · Done

- **Where:** the map feature files (`RouteFitter`, `PoiFocuser`, `SelectionPanner`, `CameraPaddingController`, overview fit).
- **Behaviour:** several effects can fit the camera in one commit; a fit can consume its counter without points; the 3D style load has no retry.
- **Impact:** occasional wrong camera or a style that never finishes loading.
- **Fix sketch:** one camera controller with a priority queue; retry style load.
- **Done when:** one event produces one camera move.
- **Resolved (M2d, 2026-12-05):** `lib/cameraQueue.ts` coalesces a commit — one
  `apply` per microtask, priority selection > POI focus > route fit > padding —
  and the stop panner, search focuser, route fitter and padding controller all
  request through it. `RouteFitter` keeps a fit pending until stops exist
  instead of consuming the counter on an empty frame, and
  `PerspectiveController` waits for the next style/load event rather than
  returning once when the style is not ready. Covered by `cameraQueue.test.ts`.

#### P5 - Overview cache and gate edge cases · Low · Done

- **Where:** `overviewCache.ts`, `NarrowWindowGate.tsx`, `RouteOverviewLayer.tsx`.
- **Behaviour:** the cache is global, never cleared on delete/sign-out, and can be read once into the focus plate; the gate flashes on first paint and portalled dialogs stay interactive over it; a module-level fade flag survives HMR.
- **Impact:** stale overview data; a flash; a dialog over a blocked viewport.
- **Fix sketch:** clear the cache on dataset changes; derive gate state before paint; remove module-level mutable UI flags.
- **Done when:** deleting a route cannot leave it in the overview, and the gate has no first-paint flash.
- **Resolved (M2d, 2026-12-05):** every route write (create, metadata,
  direction save, delete) drops the localStorage overview mirror and invalidates
  the live overview query, so a deleted route cannot come back from the mirror;
  `FocusPlate` reads the live overview query instead of the cache once, so its
  stop count follows edits; sign-out already cleared the mirror through
  `clearClientState`; and `NarrowWindowGate` reads the 1024 px floor in its
  state initialiser rather than after paint. Covered by `focusPlate.test.tsx`.
  The portal-over-gate case is accepted: dialogs intentionally sit above the
  plate, and the covered chrome is inert.

### 4.9 Cross-cutting (X)

#### X1 — Query failures have no surface · Medium · Done

- **Where:** `useRouteQueries.ts`, `Overview.tsx`, `RouteWorkspace.tsx` query branches.
- **Trigger:** directions/detours/overview/fare-config query fails.
- **Behaviour:** no error UI; a failed fare list presents as an empty dataset; a failed detour list presents as "none".
- **Impact:** an operator edits against an empty world and assumes data loss.
- **Fix sketch:** one shared query-error surface with Retry; distinguish empty from failed.
- **Done when:** no query failure is rendered as an empty list.
- **Resolved (M2d, 2026-12-05):** new `components/shared/QueryError.tsx` (role=alert, optional description, Retry) is now the one failure surface. Wired into the Route switcher (a failed routes query no longer reads "No routes match"), the Branch switcher (failed directions and detours lists, with the empty copy reserved for a successful empty result), the Restrictions list (the old bare paragraph gained Retry), the New Route dialog (a failed fare-config query no longer claims "No fare config exists" and blocks Create until Retry), and the focus plate's stop count. `tests/queryError.test.tsx` covers the alert and Retry; the admin suite stays green (63 files / 667 tests).

#### X2 — Duplicate error toasts · Low · Done

- **Where:** mutation `onError` plus the save-catch toast; restriction inline error plus toast.
- **Trigger:** any refused save.
- **Behaviour:** the same failure is reported twice, often with different wording.
- **Impact:** noise; the more precise message can be the one that disappears first.
- **Fix sketch:** one owner per error surface.
- **Done when:** one failure yields one message.
- **Resolved (M2d, 2026-12-05):** one owner per surface. The route metadata, direction save/replace, detour create/update and restriction create/update mutations no longer toast on error — the workspace save (conflict plate or one toast), the detour editor (`lastError`) and the restriction editor (`lastError`) report instead. The direct detour activation toggle in the Route header now owns its message explicitly, because its mutation is quiet. Destructive and standalone mutations (create/delete route, delete detour, deactivate restriction, fares, accounts) keep their hook toast, since no editor is on screen. `tests/errorSurface.test.tsx` pins both halves: the save-owned mutation stays silent, the direct delete still toasts once.

#### X3 — No error boundary · Low · Done

- **Where:** `App.tsx`/`main.tsx`.
- **Trigger:** a render error in the workspace.
- **Behaviour:** the whole SPA unmounts.
- **Impact:** an unrecoverable blank screen with a live Draft in localStorage but no UI to restore it.
- **Fix sketch:** a route-level error boundary that offers reload and draft recovery.
- **Done when:** a thrown render error leaves the shell and a recovery path.
- **Resolved (M2d, 2026-12-05):** `app/AppErrorBoundary.tsx` wraps the router inside `App.tsx`. A thrown render error now leaves a shell that says the dashboard stopped rendering, states that unsaved work is still on the device, and offers Reload the dashboard and Back to routes — so the Draft restore path is reachable instead of a blank page. `tests/errorBoundary.test.tsx` covers the passthrough and the thrown case.

#### X4 — `ADMIN.md` §11 item 10 contradicts the code · Low · Done

- **Where:** `docs/ADMIN.md:319` says detours/restrictions have no UI, while §5.10 and the code implement them.
- **Impact:** a reader of the authority ladder gets a false limitation; a planned fix might be skipped as "not built".
- **Fix sketch:** correct the line in a separate docs change.
- **Done when:** §11 no longer contradicts §5.10.

---

## 5. Cross-machine interactions

| Event                          | Machines crossed               | What happens                                                                                                                        | Related    |
| ------------------------------ | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `401` mid-edit                 | Session → all                  | Token cleared, workspace unmounts, draft writer flushes and leaves a stored Draft; an in-flight save continues into unmounted state | S1, W4     |
| `ACCOUNT_DEACTIVATED` mid-edit | Session → all                  | Same, but no return path is saved; the work is orphaned by URL                                                                      | S5         |
| `PASSWORD_CHANGE_REQUIRED`     | Session → workspace            | Admin routes 403 except `/me` and password; the workspace unmounts mid-edit                                                         | S2         |
| Role change                    | Accounts → session/workspace   | Cached capabilities stay stale; controls remain; server refuses with bare 403                                                       | S6         |
| Route switch                   | View → save/detour/restriction | Plotting resets; detour does not; restriction re-scopes in a post-render effect; an in-flight save continues                        | D5, R3, W4 |
| New Route                      | View → save                    | Bypasses the leave guard; `openRoute(newId)` discards the surface                                                                   | N1         |
| Foreign-draft restore          | View → save                    | Bypasses the guard; clears the target slot; cancels the writer                                                                      | N2         |
| Detour open/close              | Detour → restriction           | Re-scopes the restriction editor; closing can exit a dirty restriction                                                              | R3         |
| `saveAll` batch                | Save/detour/restriction        | First failure aborts the rest; closing the detour re-scopes restrictions before the restriction step runs                           | W7, R3     |
| Save success                   | Save → view/detour/restriction | `setStops` rebuilds connections and resets snap; restrictions index the old polyline; stop metadata is stripped                     | W3, R4     |
| Browser Back/Forward           | View → all                     | Bypasses the guard by design; clears the open route but leaves the detour open                                                      | N4, D5     |
| Sign out                       | Session → all                  | Token cleared; caches and stores survive for the next account                                                                       | S5         |
| Backend 5xx/offline            | Session/save                   | No durable surface; save stays enabled; no timeout                                                                                  | S8, W10    |

- **Resolved (M2d, 2026-12-05):** `docs/ADMIN.md` §11 item 10 now describes the shipped detour and restriction editors and their aggregate Direction Version rather than claiming no UI exists. X1-X3 remain open.

### Systemic patterns

1. **Monotone dirty flags.** `detour.touched` and restriction `dirty` only ever go true; `draftDirty` is recomputed only in undo/redo and save. The UI claims unsaved work that is identical to the baseline.
2. **Async continuations do not re-check ownership.** Every `await` in `savePlot`, `saveAll`, `beginResolution`, and `loadLatest` is followed by an unconditional write to whatever store is current.
3. **Guards at call sites, not transitions.** `requestCloseEdit` is used by the header and Back, but not by New Route, foreign-draft restore, or browser navigation.
4. **The UI stays live during mutation.** Map clicks, drags, dialog dismissal, and route switches all remain enabled while a request is pending.
5. **Invalidation is per entity, not per consequence.** A direction save changes restriction validity, detour projections, and route metadata, but invalidates only route detail/list.
6. **Error surfaces are duplicated or absent.** Mutation `onError` plus save-catch toast (duplicate); overview/directions/detours failures (absent).

---

## 6. Invariants vs enforcement

| Invariant                                             | Stated where         | Enforced?                                                                                                             |
| ----------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Exactly one Super Admin, permanent                    | ADR-0019, DB trigger | Demotion and inactive promotion yes (A3); inserted rows covered by 0020                                               |
| A Temporary Password must be replaced on first change | ADR-0019 §4/§14      | Yes (A2 refuses the same password; A1 protects the handover)                                                          |
| Stale writes are refused, never last-write-wins       | ADR-0020             | Yes for route/direction, direction create and detour/restriction writes (W1, D1, R4); one aggregate Direction Version |
| The polyline is never merged                          | ADR-0020 §6          | Yes in the resolver; re-derived edits can still move it silently (W3)                                                 |
| Unsaved work is never lost on navigation              | `docs/ADMIN.md` §5.4 | **Yes** — guarded New Route, draft restore and leave navigation; the URL mirrors the open Route                       |
| Read-only Accounts cannot write                       | ADR-0019 M2b         | **No** — P1 phantom stop                                                                                              |
| A Direction save is atomic                            | `docs/ADMIN.md` §5.4 | Yes — the batch aborts or resolves, and a save in flight freezes the draft (W2, W8)                                   |
| URL reflects the open route                           | UI convention        | **No** — one-way sync only (N4)                                                                                       |
| `showSave` means there is something to save           | capability model     | **No** — monotone flags (D4, R3, W11)                                                                                 |

---

## 7. Test coverage

The 601 admin tests at audit time sat almost entirely at the pure-helper layer (geometry, merge math, capabilities, draft serialization, store reducers). The machines above are defined by orchestration, and that layer was untested. M2d added a jsdom provider harness (`apps/admin/src/tests/support/workspaceHarness.tsx`) and provider-level suites (`saveLifecycle`, `saveOwnership`, `versioning`, `workspaceHarness`), plus `restriction-save-selection` for the restriction hook.

| Gap                                                                                                                                                      | Finding    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Closed in M2d: the harness mounts `RouteWorkspaceProvider`; saveAll, `beginResolution`, `baseRef`, `VERSION_CONFLICT` and the draft writer are exercised | W1-W6      |
| Closed in M2d: `navigationGuards.test.tsx` covers route switch, New Route, leave confirmation, foreign draft and the double-pushState path               | N1-N3      |
| Closed in M2d for the cross-store re-scope (`navigationGuards`); restriction save ordering remains pure-helper                                           | D5, R3     |
| Closed in M2d: `account-dialogs`, `account-status` and the server suites cover dismissal, concurrent reach, inactive mutation and flag projection        | A1-A7      |
| Closed in M2d: `auth-transport` and `auth-hardening` cover the stale-401 race, unreachable exit and cross-account cache bleed                            | S1, S3, S5 |
| Closed in M2d for the save machine; the other machines remain pure-helper only                                                                           | All        |

A single provider-level harness with fake timers and a fake server would cover the four highest-severity findings (W1-W5) at a fraction of the effort of unit-testing each callback.

---

## 8. Suggested sequence

Ordered by damage prevented per unit of work, not by severity alone.

1. **Stop the corruption (W1, W3, W5).** Make create explicit; preserve stop fields; freeze the base. These are small, server-visible changes that protect the seed dataset.
2. **Freeze the save (W2, W4, W10).** One lock, one snapshot, one ownership check after every await.
3. **Guard the missing entry points (N1, N2, N3).** Route New Route and restore through the same leave decision; fix the history re-entry.
4. **Session integrity (S1, S2, S5).** Token snapshot, restore epoch, logout + cache clear.
5. **Account invariants (A1-A5).** Dismissal lock, equality check, active promotion, preconditioned writes, reset ordering.
6. **Detour consistency (D1, D3, D5).** Version, draft stops, route coupling.
7. **Restriction completion (R1-R4).** A real both-picked state, confirm discard, server-side index validation.
8. **Read-only and search (P1, P2).** Gate mutators by `editRoutes`; fix loading ownership.
9. **Observability and docs (X1-X4).** One error surface, no duplicate toasts, boundary, correct §11.
10. **Tests as each fix lands.** The provider harness first; every "Done when" above is a test.

---

## 9. Coverage and limits

- Files read in full or at the cited sections: all of `apps/admin/src/features/{auth,accounts,fares,restrictions,detours,routes}`, `apps/admin/src/lib/*`, `apps/admin/src/app/*`, the pages named in the findings, and the server modules cited.
- Not covered: the mobile app, deployment, dataset import/export internals, and RLS policies beyond the account transitions. No runtime profiling, no browser matrix, no accessibility audit.
- Findings are static-analysis results. Timing-dependent ones (S1, S2, N3, W2, W4, R5) state their precondition; they were reasoned from synchronous state writes and the React render boundary, not reproduced in a browser.
- Where a finding depends on a cached value, the cache configuration is cited; a change to `staleTime` or `refetchOnWindowFocus` can change likelihood without fixing the transition.
- This document records no decisions. Each fix above should land as an issue with the finding ID in the title, and the ADR that governs it cited in the body.

---

## 10. Changelog

| Date       | Change                                                                                                                                                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-05 | Initial audit at `fc1a5a1`; 59 findings recorded, all Open                                                                                                                                                             |
| 2026-12-05 | W1 Done: one active base Direction enforced by API, preflight and partial unique index                                                                                                                                 |
| 2026-12-05 | A2 Done: server refuses an unchanged password; the flag stays set                                                                                                                                                      |
| 2026-12-05 | A3 Done: inactive Accounts cannot be promoted; the trigger covers INSERT and UPDATE                                                                                                                                    |
| 2026-12-05 | A1, A4-A8 Done: temporary-password handover locked, conditional Account writes, flag-first reset, Invited/Pending labels, inactive Accounts frozen, explicit Role choice and an orphan repair script                   |
| 2026-12-05 | D3, D4, D6, D7 Done: detour draft signature includes stops; touched derives from the composition; text edits coalesce; a deleted detour offers save-as-new; placement and labels are checked client-side               |
| 2026-12-05 | R1, R2, R3, R6 Done: same-vertex picks stay in picking; map clicks never start a range; dirty ranges confirm before discard; the dead second save path is gone                                                         |
| 2026-12-05 | F1-F4 Done: fare dialog cannot dismiss mid-save and shows refusals inline; inactive configs hidden from the picker; null fare config explicit; fare counts invalidated and the deactivate control truly disabled       |
| 2026-12-05 | P1, P2 Done: read-only search cannot add a stop; an aborted or superseded search always ends its loading state                                                                                                         |
| 2026-12-05 | X4 Done: ADMIN.md §11 item 10 describes the shipped detour/restriction editors                                                                                                                                         |
| 2026-12-05 | W3 Done: one stop mapper carries every field through save and hydration                                                                                                                                                |
| 2026-12-05 | W2, W7, W10, W11 Done: save is a freeze, serialized and timed out; copy names the failed half; a clean save is silent                                                                                                  |
| 2026-12-05 | W4 Done: a save continuation is bound to the Route it started on; a switch leaves the new workspace intact                                                                                                             |
| 2026-12-05 | W5, W6, W8, W9, W12, D1, D2, R4, R5 Done: one Direction Version governs base, detours and restrictions; base frozen at seed/restore; clean merge continues; undo cannot cross it; stale ranges stay visible            |
| 2026-12-05 | N1, N2, N3, N4, N5, D5 Done: New Route and foreign-draft restore are guarded; one confirm navigates once; the URL mirrors the open Route with guarded Back; focus is restored; a Route switch closes the detour editor |
| 2026-12-05 | S1-S8 Done: token-stamped endings, session epoch, recoverable unreachable state, cleared identities, server logout with cache/store reset, focus and 403 identity refresh, one end reason, request-failure notice      |
| 2026-12-05 | P3 Done: a confident hit settles the session instead of leaving the chrome blank; restriction mode abandons the search; a closing plate refuses clicks                                                                 |
| 2026-12-05 | P4 Done: one camera queue per commit with an explicit priority; a fit waits for stops; the 3D tilt waits for the style to load                                                                                         |
| 2026-12-05 | P5 Done: route writes drop the overview mirror; FocusPlate follows the live query; the gate reads the width floor before first paint                                                                                   |
| 2026-12-05 | X1 Done: one QueryError surface with Retry; failed routes, directions, detours, restrictions and fare configs no longer render as empty lists                                                                          |
| 2026-12-05 | X2 Done: one owner per failure — the save path and editors report; save-path mutations stopped toasting over them                                                                                                      |
| 2026-12-05 | X3 Done: a render error leaves a shell with Reload and Back to routes; the Draft stays on the device                                                                                                                   |
