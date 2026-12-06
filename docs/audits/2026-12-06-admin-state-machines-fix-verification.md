# Admin state machines — fix verification re-audit

**Date:** 2026-12-06
**Branch:** `fix/admin-state-machine`
**Verified HEAD:** `4ab6bfe` (`docs: record admin state-machine fix pass`)
**Scope:** verify the fixes committed in `77d9d33`, `2762a3f`, `bc2ae71`, `17ae7e6` and `4ab6bfe`
**Status:** verification record; four follow-ups found, all fixed on top of `9a96070`

This pass checks the shipped code, not the tracker's claims. The authoritative tracker remains
`docs/audits/2026-12-05-admin-state-machines-reaudit-2.md` (H1–H9, M1–M31, L1–L6, T1–T10). Where
this document says a fix is confirmed, the code path is present at `4ab6bfe`; test coverage is stated
separately.

## 1. Method

- Read the changed code at `4ab6bfe`; no working-tree edits.
- Re-ran the hermetic suites:
  - `corepack pnpm --filter admin test` — **75 files / 711 tests passed**.
  - `corepack pnpm --filter @komyuter/shared test` — **2 files / 22 tests passed**.
- Re-ran no server integration suite (needs the local Supabase stack).
- No browser-driven manual reproduction; findings that depend on a render/effect order say so.

## 2. Verdict

The High findings are present and broadly correct. Two follow-up defects remain:

| ID  | Severity   | State | Summary                                                                                                                                               |
| --- | ---------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | **High**   | Fixed | The M6 filter in `refreshDrafts` suppressed the Draft for the Route/Direction that was open; it now suppresses it only while the live draft is dirty. |
| R2  | **Medium** | Fixed | The restriction-draft effect read `directionId` only at the `routeId` change; it now depends on `[routeId, directionId]`.                             |
| R3  | **Low**    | Fixed | `lastExpiredToken` is cleared on token store and sign-out.                                                                                            |
| R4  | **Low**    | Fixed | `draftSessionId` distinguishes two new detours on one Direction; `closeAfterSave` compares it.                                                        |

## 3. High findings

| ID  | State            | Evidence                                                                                                                                                                                                                                                |
| --- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | Confirmed        | `confirmLeaveNav` now calls `navigate(pending.url, { replace, state })`, marks `urlChangeRef`, and clears the edit first. `leaveNav.test.tsx` links to `/accounts` and asserts the destination.                                                         |
| H2  | Confirmed        | Metadata conflicts record `error.currentVersion` regardless of `directionSaved`; retries send `metaVersionRef` and clear the plate. `saveLifecycle.test.tsx` covers the metadata-only retry.                                                            |
| H3  | Confirmed (code) | Route-switch effect clears `conflictSession`, `deletedSession`, `saveHalf`, warnings, `conflictPreview`, base and meta refs. `applyMerged` refuses a session whose `route_id`/`direction_id` no longer match. No dedicated apply-after-navigation test. |
| H4  | Confirmed (code) | The metadata effect syncs `routeMeta` only while it equals `baseMetaRef`; local edits keep the old base version, so a refetch cannot silently overwrite remote metadata. No dedicated render test.                                                      |
| H5  | Confirmed (code) | `applyRestore` clears `endReasonRef`/`endReason` on an authenticated restore, so a later 401 is no longer swallowed by the `revoked` latch. Existing auth test does not exercise revocation → restore → expiry.                                         |
| H6  | Confirmed        | `DetourDraftSnapshot.editBaseline` is serialized and restored; a restored edit takes the update branch. `detour-store.test.ts` has the new restore-of-edit case.                                                                                        |
| H7  | Confirmed        | Server PUT refuses `is_active:false` when an active Route references the config; admin edit sends only changed fields. Integration tests were added but not run here.                                                                                   |
| H8  | Confirmed (code) | `AccountsSurface` owns `resetAccount` and renders `ResetPasswordDialog` outside the query branches; an Accounts error no longer unmounts the issued password. No dedicated test.                                                                        |
| H9  | Confirmed        | Adoption uses `directions[0]` (base), refuses an inactive base, and sets `baseRef`/`baseMetaRef` before `setDirectionId`. `draftAdoption.test.tsx` covers inactive base + active return.                                                                |

## 4. Regressions and partials

### R1 — the open Route's own draft is never offered

**Severity:** High
**File:** `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx:390-407`,
`apps/admin/src/features/routes/RouteList.tsx:143-187`,
`apps/admin/src/pages/RouteWorkspace.tsx:420`

`refreshDrafts` filters out every summary whose `routeId` and `directionId` equal the live store:

```ts
listDrafts(userId).filter(
  (draft) =>
    !(draft.routeId === live.routeId && draft.directionId === live.directionId),
);
```

The only restore path is the banner (`DraftRestoreBanner` → `restoreDraft`); `RouteList` seeds from
the server detail, not from `loadDraft`. On reload at `/routes/A`, the provider opens Route A, the
detail effect calls `refreshDrafts`, and A's slot is filtered out. The banner never offers it; the
work survives in localStorage only until the 24 h TTL. The same applies to the create slot
(`directionId: null`) for a Route with no Direction.

This is a regression from the M6 fix. The filter needs to distinguish “the live draft already holds
this work” from “a fresh visit is looking at an empty draft”. A workable rule is to exclude the live
slot only while `draftDirty` is true (or metadata differs from `baseMetaRef`), not merely because the
Route is open.

**Tests:** none. `draft.test.ts` covers `saveDraft`; no provider test asserts that a reload offers
the current Route's draft.

### R2 — the restriction-draft restore reads `directionId` too early

**Severity:** Medium
**File:** `apps/admin/src/pages/RouteWorkspace.tsx:136-197`

The effect reads `usePlottingStore.getState().directionId` once and depends on `[routeId]`. On a
route open, `directionId` is `null` (the provider clears it), so the restore branch is skipped. The
detail load sets `directionId` later, but the effect does not re-run because `directionId` is not a
dependency. The saved JSON remains in sessionStorage and is never applied.

Add `directionId` to the dependency list (or run the restore from an effect that reacts to
`directionId`), while keeping the cleanup keyed to the same route/direction.

**Tests:** none; no `popstate`/unmount restriction-draft test.

### R3 — a stale expiry token can still report revocation after sign-out

**Severity:** Low
**File:** `apps/admin/src/lib/api.ts:75-79`, `136-146`

`lastExpiredToken` is set on a 401 but never cleared on successful sign-in. If a late 403
`ACCOUNT_DEACTIVATED` for that old token arrives after the operator has signed out (`getStoredToken()
=== null`), `sameJustExpired` is true and the provider reports “access revoked” for a session that
already ended normally. Clear the marker on `setStoredToken`/successful login and on sign-out.

### R4 — two new detours on one Direction share a close identity

**Severity:** Low
**File:** `apps/admin/src/features/detours/useDetourSave.ts:52-75`, `150`, `182`

`closeAfterSave` skips closing when `live.target.directionId` or `live.editDetourId` differs. For two
**new** detours on the same Direction, both have `editDetourId === null`; a late save of the first can
close the second editor. A draft id or open timestamp is needed to distinguish them.

## 5. Medium/Low fixes checked and confirmed

- M1/M2/M9: `metaVersionRef` resets; `stillOwned` rechecks after the detour/restriction halves and
  uses `routeEpochRef` for A→B→A.
- M3/M4/M5: empty Drafts delete their slot/index; metadata-only Drafts persist; adoption sets the
  base before `setDirectionId`.
- M7: detour/restriction VERSION_CONFLICT returns `conflictVersion`, updates `baseRef`, and asks for
  a reviewed retry.
- M8: hard-deleted Route opens `deletedSession`; M10: unchanged inactive fare config no longer blocks
  metadata saves.
- M11/M12: restriction create carries `is_active`; identity includes `isActive`; M13: text history
  resets at session/undo boundaries.
- M14: zero-hit search is `no_results` → empty plate; M15: endpoint drag stays in `picking`; M17:
  drags enforce order/separation and reversed arcs have a positive span.
- M16/M21: detour warnings publish before later halves; restriction warnings clear by saved id.
- M18: close-after-save checks the target direction/id; M19: restriction picks prefer the live loop;
  M20: drifted detours reopen in entry/exit mode.
- M22/M23/M24/M26: identity-change clearing, sign-in epoch, password-change epoch, and the
  unreachable post-login path are present. L5's token restore is present.
- M27/M28/M29/M30/M31: fare diff payload, account error invalidation, pending-dialog guards, Role
  Retry banner, and refusal-stays-open are present.
- L1–L3/L6: detour visibility, store resets, guarded Header title, and copied-reset are present.

## 6. Test-integrity gaps

T1, T2, T5 and T8 received the coverage described in the fix pass. **T3, T4, T6, T7, T9 and T10
remain open**: identity-change cache clearing, the real `changePassword`/`isCurrent` path, the real
fare form, the detail cache patch, provider `restoreDraft`/`discardDraft`, and `popstate` are still
not exercised by the suite. The green run does not close them.

## 7. Closure

R1–R4 are fixed in the working tree on top of `9a96070`; `draftOfferOwnRoute.test.tsx` covers R1 and
`detour-store.test.ts` covers the R4 session identity. R2's round-trip and R4's late-close behaviour
still lack a dedicated render/hook test. T3, T4, T6, T7, T9 and T10 remain open test-integrity gaps.

## 8. Second follow-up (R5/R6)

A verification at `43c4e5a` confirmed R1–R4 and found two residual issues:

- **R5 (Medium):** the saved restriction draft omitted `selectedId`; restoring a re-range created a
  duplicate instead of updating the existing restriction. The draft record now carries it, and the
  restore/persist helpers were extracted to `features/restrictions/restrictionDraft.ts` for a direct
  round-trip test (`restrictionDraftPersistence.test.tsx`).
- **R6 (Low):** a late detour save returned before clearing its draft when the editor had moved on.
  Per-detour keys are now cleared regardless of session; the shared direction-scoped new-detour key
  and the editor close still require the full session identity.

Current verification: **76 files / 713 tests passed**, shared 22 tests, admin/server `tsc`, format
green.
