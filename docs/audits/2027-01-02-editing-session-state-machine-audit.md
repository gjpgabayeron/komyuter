---
status: completed
date: 2027-01-02
---

# Editing session state machine audit

> **Overall result: UNSOUND**
> Findings: 0 critical · 3 high · 4 medium · 3 low · 0 info

## Audit scope and method

- Machine(s) audited: **Editing session** — the implicit state machine around the direction
  document, undo history, open transaction, draft preview, save outcome and draft
  persistence/restore on branch `feat/editing-session-controller` (ADR-0039). Forms:
  persisted lifecycle (`SerializedSession` + draft slots), enum/outcome-driven save
  (`SaveCycle`), flag-cluster transaction/preview (`SessionState`).
- Audit unit: the editing session aggregate — `session/reduce.ts`, `session/types.ts`,
  `session/effects.ts`, `session/sessionStore.ts`, the session draft helpers, the save hooks
  (`useDetourSave`, `useRestrictionSave`), `saveCycle/cycle.ts`, and the provider glue that
  dispatches session intents and persists drafts. Treated as one aggregate because the
  reducer state, its serialized payload and the save outcome are one lifecycle.
- Boundary — included: `apps/admin/src/features/routes/workspace/editing/**`,
  `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx` (draft persistence,
  restore and save glue), `apps/admin/src/features/routes/workspace/plotting/store.ts`
  (`restoreDraft`), `detourDraft.ts`, `restrictionDraft.ts`, `lib/draft.ts`.
- Boundary — excluded: server handlers, map rendering (`scene/**`), React Query cache
  invalidation, route/list presentation components, legacy pre-session stores (deleted).
- External dependencies: `directionDocuments` persistence (local draft storage), server
  direction/detour/restriction save endpoints, session epoch, route visit identity.
- Source-of-truth hierarchy used: ADR-0039 and `docs/plans/editing-session-controller.md` >
  tests (`editing-session.test.ts`, `detour-store.test.ts`, `restriction-store.test.ts`,
  `workspaceHarness.test.tsx`, `versioning.test.ts`, `save-cycle.test.ts`) > code patterns.
- Mode: C — Audit + Document + Fix.
- Evidence commands run: `corepack pnpm --filter admin exec tsc --noEmit` → exit 0;
  `corepack pnpm --filter admin test` → 109 files / 1009 tests passed (before this audit's
  fixes); `git status --short` at entry → clean (branch
  `feat/editing-session-controller`, HEAD `5f12800`).
- Searched: the included files in full; existing editing-session tests for expected
  behaviour; the previous 2027-01-01 editing-session audit (superseded by T117/T119/T121).
- Not searched: server integration code, other admin features, mobile app.

## Reconstructed state machine

### Session document, transaction and preview

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: OpenDocument / history=[working], transaction=null, preview=empty, epoch++
    Open --> Open: ApplyStops/ApplyPolyline/ApplyDetour/... / pushChange, preview=empty
    Open --> Editing: BeginDetourEdit/BeginRestrictionEdit/StartNewRestriction / transaction={startIndex,startPreview}
    Editing --> Editing: UpdateDetourDraft/UpdateRestrictionDraft/... / working updated, preview replaced
    Editing --> Open: Commit* / pushChange, transaction=null, preview=empty
    Editing --> Open: CancelTransaction / working=startEntry.document, preview=startPreview, transaction=null
    Editing --> Open: MarkDetourSaved/MarkRestrictionSaved / base=working, transaction=null, preview=empty
    Open --> Open: Undo/Redo / historyIndex, preview=empty
    Open --> Open: SnapResult/SnapFailed / polyline replaced, history trimmed
    Open --> Open: CaptureBaseline / base={document:working, version}
    Open --> Open: AdoptServerDocument / base=working=document, history=[entry]
    Open --> Open: ClearHistory / history=[entry], transaction=null (preview untouched)
    Open --> Closed: CloseSession
```

Transition table (explicit rows, including observed rejections):

| From         | Event                                  | Guard                                      | Effect                                                                        | To      | Evidence                         |
| ------------ | -------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------- | ------- | -------------------------------- |
| Closed       | any intent except OpenDocument/Close   | —                                          | unchanged                                                                     | Closed  | `reduce.ts` default early return |
| Open/Editing | ApplyStops etc.                        | —                                          | `pushChange`, preview reset                                                   | Open    | `reduce.ts` `pushChange`         |
| Open/Editing | Begin*                                 | not already editing or replaces            | transaction snapshot of history index                                         | Editing | `reduce.ts` transaction intents  |
| Editing      | Commit*                                | dirty check                                | push change, close transaction                                                | Open    | `reduce.ts`                      |
| Editing      | CancelTransaction                      | —                                          | rollback working to `startEntry`, restore `startPreview`                      | Open    | `reduce.ts`                      |
| Open/Editing | MarkDetourSaved / MarkRestrictionSaved | detour/restriction matches                 | base = working, preview cleared, transaction null; **base.version unchanged** | Open    | `reduce.ts:677-709, 1663-1709`   |
| Open/Editing | ClearHistory                           | —                                          | history collapsed, **transaction null, preview/focus untouched**              | Open    | `reduce.ts:1765-1774`            |
| Open         | SnapResult                             | epoch matches                              | polyline replaced, history trimmed, **savedIndex untouched**                  | Open    | `reduce.ts` snapResult           |
| Open/Editing | RestoreLegacyDraft                     | —                                          | base/working rebuilt from legacy payload                                      | Open    | `reduce.ts`                      |
| Open/Editing | RestoreSessionDraft                    | working fingerprint differs from base      | working replaced, preview reset                                               | Open    | `reduce.ts:1906-1921`            |
| Open/Editing | RestoreSessionDraft                    | working fingerprint equals payload working | **unchanged even if preview/selection differ**                                | Open    | `reduce.ts:1916-1921`            |
| Editing      | RestoreDetourDraft                     | ready/error loop                           | loop accepted without anchor key check                                        | Editing | `reduce.ts:1723-1735`            |

### Save and draft persistence lifecycle

```mermaid
stateDiagram-v2
    [*] --> Clean
    Clean --> Dirty: edit in session
    Dirty --> DraftSaved: debounce persist (draft payload incl. SerializedSession)
    DraftSaved --> Restoring: reopen route
    Restoring --> Restored: applyDraft -> restoreDraft -> restoreSessionDraft
    Restoring --> Clean: baseFingerprint mismatch drops session half
    Dirty --> Saving: SaveCycle.save
    Saving --> ChildHalf: detourOpen or plan.hasDetourChanges
    ChildHalf --> Refused: child hook no-op (no open dirty editor)
    Saving --> DirectionHalf: direction changes
    DirectionHalf --> Saved: saveDirection ok
    Saved --> Clean: applySavedDirection / clearHistory
    Saved --> Dirty: edits kept above saved baseline
```

Findings on reachability: the reducer's own `SaveState` (`idle/saving/failed/conflict`),
`SaveRequested`/`SaveResult` intents, `Escape` intent, `persistDraft`/`clearDraft`/`save`
effects and `confirmDiscardTransaction`/`escapeUnhandled` effects are unreachable in
production — the live path is `SaveCycle` plus provider persistence and `plotting/routing.ts`
escape handling.

## Layer verdicts

- Structural: **FAIL** — two child-save paths no-op while the plan reports changes; draft
  restore cannot reach the session half; dead save/draft transitions in the reducer.
- Semantic/safety: **FAIL** — stale base version after child saves; restriction save
  ownership can write into a different direction's session; orphan transaction/preview after
  history clear; loop/anchor mismatch on restored detour draft; preview-only draft restore
  dropped.
- Verification: **FAIL** — no test covers restoring the serialized session half through
  `applyDraft`, child save without an open editor, restriction ownership across a route
  switch, or base-version sync after a detour/restriction-only save.

## Findings

### Structural

#### `structural-save-cycle-child-halves-noop-without-open-editor` — High

- Evidence: `saveCycle/cycle.ts:147,189` runs child halves when
  `plan.hasDetourChanges` / `plan.hasRestrictionChanges`; `useDetourSave.ts:162-165` returns
  `ok` without saving when `detourEditor()` view is absent or not dirty;
  `useRestrictionSave.ts:44-47` returns `ok` without saving when the editor is not active or
  not dirty. A committed detour/restriction edit that is no longer the open dirty editor
  (committed then editor closed, or restored document change) is reported as saved while
  `diffDocuments(base, working)` still reports it changed.
- Impact: the direction is marked clean and the draft cleared while the server never
  received the detour/restriction change — silent data loss on reload.
- Recommendation: after a child `ok`, re-check `diffDocuments(base, working)` for that
  entity class; refuse with `child-save-failed` if the change is still pending.

#### `structural-session-reducer-save-and-draft-effects-unreachable` — Low

- Evidence: `session/effects.ts` declares `save`, `persistDraft`, `clearDraft` effects, but
  no runner registers them in production; `session/reduce.ts` `SaveRequested`/`SaveResult`
  transitions and `SaveState` are therefore unreachable; `Escape` intent and
  `confirmDiscardTransaction`/`escapeUnhandled` effects are likewise unhandled while
  `plotting/routing.ts` owns escape.
- Impact: duplicate state machine in the reducer that tests exercise directly, obscuring
  which machine is authoritative; no current incorrect user-visible behaviour.
- Recommendation: defer to a follow-up cleanup (remove or wire); not fixed in this loop.

#### `structural-history-trim-ignores-saved-index` — Low

- Evidence: `reduce.ts` `pushChange` trims history without adjusting `saving.savedIndex`
  (dead while `SaveState` is unreachable); `snapResult` adjusts the transaction but not
  `savedIndex`.
- Impact: latent if the reducer save machine is ever wired.
- Recommendation: defer; fix alongside the dead-state cleanup.

#### `structural-detour-keep-as-new-cancel-rolls-back-deleted-detour` — Low

- Evidence: `detourKeepAsNew` closes the edit and clears the preview without committing the
  document; a later `CancelTransaction` restores `startEntry.document`, which still contains
  the detour that was deleted when the edit began.
- Impact: cancel after keep-as-new resurrects a detour absent from the base.
- Recommendation: defer (interaction requires keep-as-new inside the same transaction).

### Semantic / safety

#### `semantic-session-draft-restore-fingerprint-mismatch` — High

- Evidence: `RouteWorkspaceProvider.tsx:557-579` calls `usePlottingStore.restoreDraft(draft)`
  then `restoreSessionDraft(draft.session)`; `plotting/store.ts:870-951` rebuilds the base
  with `RestoreLegacyDraft` using an empty label and lossy stop/flag/detour/restriction
  data, so the live base fingerprint no longer equals
  `draft.session.baseFingerprint`; `reduce.ts:1906-1914` refuses the session half on
  mismatch. Session draft restoration therefore never lands its base/preview/history.
- Impact: reopening a route with a persisted session draft restores only the legacy shape,
  losing base identity (label, stop flags, detours/restrictions metadata) and the saved
  baseline.
- Recommendation: let the legacy restore preserve the existing live base when the draft's
  session base fingerprint matches it; only rebuild base when no matching session is open.

#### `semantic-restriction-save-ownership-ignores-session-identity` — High

- Evidence: `useRestrictionSave.ts:69-98` `stillSameDraft` compares only
  `selectedId/fromIndex/toIndex/kind/detourId/note/isActive`; unlike `useDetourSave` it
  captures neither `documentId` nor session epoch. `reduce.ts:677-709` `MarkRestrictionSaved`
  then writes `base = working` for whichever session is current.
- Impact: a late restriction save response after a route switch or reopen can mark the new
  direction's working document as its base, corrupting the baseline and dropping its dirty
  state.
- Recommendation: capture document identity and session epoch at save start and require
  both (plus the draft shape) in `stillSameDraft`.

#### `semantic-child-save-marks-leave-base-version-stale` — Medium

- Evidence: `reduce.ts:677-709, 1663-1709` `MarkDetourSaved`/`MarkRestrictionSaved` update
  the base document but not `base.version`; the hooks call them without the server's
  `direction_version` (`useDetourSave.ts`, `useRestrictionSave.ts`).
  `RouteWorkspaceProvider.tsx:456-477` unconditionally resets the save cycle's base version
  from `state.savedBaseline.version` on every store change.
- Impact: after a detour/restriction-only save the cycle learns the new version, but the
  next store change resets it to the stale session version; the following direction save
  sends a stale `base_version` and hits a false `VERSION_CONFLICT`.
- Recommendation: pass the saved `direction_version` through the mark intents into the base
  document version (and working where applicable) so both machines agree.

#### `semantic-clear-history-orphans-transaction-preview` — Medium

- Evidence: `reduce.ts:1765-1774` `ClearHistory` sets `transaction = null` but leaves
  `preview` and `focused` intact; `RouteWorkspaceProvider.tsx:1275-1284`
  `applySavedDirection` dispatches it after a direction save.
- Impact: a clean open restriction editor (e.g. new restriction with no range) keeps a
  phantom preview while its transaction is gone; `pickRestrictionVertex` requires a
  transaction, so the editor is frozen until exited and re-entered.
- Recommendation: `ClearHistory` clears preview, focus and armed tool together with the
  transaction.

#### `semantic-session-draft-restore-preview-ignored` — Medium

- Evidence: `reduce.ts:1916-1921` returns the state unchanged when the live working
  fingerprint already equals the payload working fingerprint, ignoring `payload.preview`
  and `payload.selection`.
- Impact: a draft whose only difference is an uncommitted detour/restriction preview (or
  selection) is not restored.
- Recommendation: adopt preview, selection, focus, transaction and path ids from the payload
  even when the working document already matches.

#### `semantic-detour-loop-restore-ignores-anchor-keys` — Medium

- Evidence: `detourDraft.ts:117-125,155-157` reprojects anchors onto the current polyline but
  passes the saved `loopState` (ready/error loop with its original keys) through;
  `reduce.ts:1723-1735` `RestoreDetourDraft` accepts ready/error loops without checking that
  the loop's anchor keys match the current anchors/stops.
- Impact: after the base polyline or stops changed, the restored loop references stale
  anchors; loop geometry and detour anchor identity disagree until edited.
- Recommendation: when anchor/stop keys differ from the stored loop's keys, re-derive the
  loop (or reset to idle) instead of accepting the stale loop.

## Cross-machine interactions

- `SaveCycle` (direction version) ↔ session base version: Finding
  `semantic-child-save-marks-leave-base-version-stale`.
- Draft persistence (provider/`lib/draft.ts`) ↔ session restore (`OpenDocument` /
  `RestoreLegacyDraft` / `RestoreSessionDraft`): Findings
  `semantic-session-draft-restore-fingerprint-mismatch` and
  `semantic-session-draft-restore-preview-ignored`.
- Restriction editor UI store ↔ session reducer: Finding
  `semantic-clear-history-orphans-transaction-preview`.

## Coverage and limitations

- Existing tests cover reducer intents, detour/restriction editors, save cycle and draft
  persistence individually; none covers the restore-through-provider path end to end or
  child saves without an open dirty editor. Those gaps were added in the fix cycles below.
- Server handlers and network timing are out of boundary; ownership bugs are reasoned from
  the client state machine and reproduced in hermetic tests.

## Mode C fix loop

### Cycle 1 — 2027-01-02

**Final result after cycle 1: SOUND** (no critical/high/medium confirmed findings remain; the
three low findings are deferred with reasons below).

Fixes:

- `structural-save-cycle-child-halves-noop-without-open-editor` — `SaveCycle.save` now
  re-diffs the session document pair after a child `ok` (`pendingChanges("detour")` /
  `pendingChanges("restriction")` in `saveCycle/cycle.ts`) and refuses with
  `child-save-failed` if that entity class is still pending. Pinned by
  `apps/admin/src/tests/save-cycle.test.ts` ("refuses when a child half reports ok without
  clearing its diff").
- `semantic-session-draft-restore-fingerprint-mismatch` — `RestoreLegacyDraft` gained an
  optional `preserveBase` flag; `plotting/store.ts` accepts it from the provider, and
  `RouteWorkspaceProvider.applyDraft` sets it when the draft's session base fingerprint
  matches the live session base, so `RestoreSessionDraft` lands on the matching ancestor.
  Pinned by `apps/admin/src/tests/editing-session-draft.test.ts` ("preserves the live base
  when a legacy draft restores under a matching session half").
- `semantic-restriction-save-ownership-ignores-session-identity` — `useRestrictionSave`
  captures the session document id and epoch before the request and requires both (plus the
  live editor shape) in `stillSameDraft`; a late response after a reopen no longer marks the
  new session saved. Pinned by `apps/admin/src/tests/restrictionSaveIdentity.test.tsx`
  ("does not apply a late create onto a reopened session (epoch ownership)").
- `semantic-child-save-marks-leave-base-version-stale` — `MarkDetourSaved` and
  `MarkRestrictionSaved` accept the saved `direction_version` and write it into the base and
  working documents; `useDetourSave` and `useRestrictionSave` pass the server version.
  Pinned by `apps/admin/src/tests/detour-session.test.ts` and
  `apps/admin/src/tests/restriction-editor.test.ts` ("adopts the saved direction version").
- `semantic-clear-history-orphans-transaction-preview` — `ClearHistory` now clears the
  preview, focus and armed tool together with the transaction (and clears them even when
  history has a single entry). Pinned by `apps/admin/src/tests/restriction-editor.test.ts`
  ("clears the open transaction preview and focus when history collapses").
- `semantic-session-draft-restore-preview-ignored` — `RestoreSessionDraft` adopts preview,
  selection and path association when the working copy already matches (and stays a no-op
  when all of them match). Pinned by `apps/admin/src/tests/editing-session-draft.test.ts`
  ("restores a preview-only draft when the working copy already matches").
- `semantic-detour-loop-restore-ignores-anchor-keys` — `restoreDetourDraft` accepts a stored
  ready/error loop only when its entry/exit/stops keys match the restored draft's anchors
  and stops; otherwise it re-enters `building` and the loop runner rebuilds it. Pinned by
  `apps/admin/src/tests/detour-session.test.ts` ("rebuilds a stored loop whose keys no longer
  match the anchors").

Deferred (low):

- `structural-session-reducer-save-and-draft-effects-unreachable` — cleanup of the unused
  reducer save/draft effect machine, deferred to a follow-up refactor (no user-visible
  behaviour today; tests exercise the reducer directly).
- `structural-history-trim-ignores-saved-index` — latent while the reducer save machine is
  unreachable; fix with that cleanup.
- `structural-detour-keep-as-new-cancel-rolls-back-deleted-detour` — narrow keep-as-new +
  cancel sequence; deferred.

Verification after cycle 1: `corepack pnpm --filter admin exec tsc --noEmit` exit 0;
`corepack pnpm --filter admin test` 109 files / 1017 tests passed; eslint on the changed
files 0 errors (1 pre-existing react-refresh warning in the provider);
`corepack pnpm format:check` clean.
