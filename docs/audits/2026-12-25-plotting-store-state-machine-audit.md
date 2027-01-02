---
status: completed
date: 2026-12-25
---

# Plotting store editing/history state machine audit

> **Superseded (2027-01-02, ADR-0039, plan `editing-session-controller` T119):** the audited
> `apps/admin/src/lib/plottingStore.ts` is deleted; plotting now runs on the editing session
> (`features/routes/workspace/editing/`) through the `workspace/plotting` facade, and the history,
> dirty baseline and snap transitions are pinned by `editing-session-core.test.ts`,
> `editing-plotting-session.test.ts`, `plotting-store.test.ts` and `saveLifecycle.test.tsx`.

> **Overall result: CONDITIONAL**
> Findings: 0 critical · 0 high · 3 medium · 5 low · 1 info

## Audit scope and method

- Machine(s) audited: the plotting draft editing/history machine in
  `apps/admin/src/lib/plottingStore.ts` (zustand store, flag-cluster form: no
  state enum — lifecycle phases are encoded by `routeId`, `seedSource`,
  `savedBaseline`, `draftDirty`, `pathStopIds`, `saving`, `editAllowed`, and
  the `history.past/future` stacks) together with its pure history core in
  `apps/admin/src/lib/plottingHistory.ts` and the chain primitives in
  `apps/admin/src/lib/connections.ts` insofar as store actions drive them.
- Audit unit: the plotting store editing/history machine named by the user.
  The RouteWorkspaceProvider save cycle, the detour/restriction stores, and
  the server are neighbouring machines, excluded except as cross-machine
  writers/readers noted below.
- Boundary — included: every store action that mutates `stops`, `connections`,
  `polyline`, `pathStopIds`, `history`, `savedBaseline`, `draftDirty`
  (`addStop`, `insertStopBetween`, `removeStop`, `updateStop`/`moveStop`,
  `reorderStop`, `setStopLinks`, `addPoiAsStop`, `setStops`, `setPolyline`,
  `undo`, `redo`, `clearHistory`, `captureSavedBaseline`,
  `adoptBaselineVersion`, `seedFromOverview`, `restoreDraft`, `openRoute`,
  `reset`, `requestSnapPreview`/`resolvePendingSnap` and the snap auto-commit
  in `runSnapRequest`); the pure transitions `undoChanges`/`redoChanges`/
  `pushHistory`/`coalesce*Entry` in `plottingHistory.ts`; persistence surface
  `restoreDraft` (history rehydration/capping).
- Boundary — excluded: RouteWorkspaceProvider (seed effects, save batch,
  autosave writer, save guard), `draft.ts` persistence mechanics beyond the
  `restoreDraft` seam, detour/restriction stores, server routes/types,
  map/stop-list components except as named event sources.
- External dependencies: the bound snap fetcher (`bindSnapFetcher`,
  Mapbox-backed) and its debounce timer; `crypto.randomUUID`; localStorage
  drafts re-entering via `restoreDraft`; UI event sources (map clicks/drags,
  RouteList drag-and-drop and ↑↓ buttons, stop property dropdowns).
- Source-of-truth hierarchy used: (1) project docs — `CONTEXT.md` glossary
  (Draft, Save Cycle, Draft Ownership), `AGENTS.md` conventions, ADR-0020
  amendment notes in code; (2) tests — `plotting-store.test.ts`,
  `plottingHistory.test.ts`, `read-only-workspace.test.ts` asserted intent;
  (3) code — comments, naming, and cross-action patterns. Test-vs-code
  agreement is weak intent evidence; where a test pins behaviour that a
  same-file comment contradicts, the conflict is reported. Prior report
  `docs/audits/2026-12-08-plotting-workspace.md` (PW-01…PW-06) is treated as
  rung-2 evidence, not duplicated: PW-01 is re-examined here in machine
  terms; PW-02…PW-06 concern excluded neighbours (Provider/detour/
  restriction stores) and are not re-audited in this run.
- Mode: C — Audit + Document + Fix (user-selected in the mandatory start
  prompt). The local `.opencode/skills/audit/` procedure is report-only and
  would extend the PW report; the user's explicit Mode C selection takes
  precedence for this run, per the project's authority ladder (ADR wins,
  then AGENTS.md, then code/tests). This document is therefore a separate
  dated run record scoped to the single machine, cross-referencing PW-01.
- Evidence commands run: writer/test inventories via `Select-String` over
  `apps/admin/src` (exact results cited per finding); baseline targeted
  suite before any fix — `corepack pnpm exec vitest run
src/tests/plotting-store.test.ts src/tests/plottingHistory.test.ts
src/tests/read-only-workspace.test.ts` (from `apps/admin`) → 3 files,
  120 tests passed (89 + 19 + 12).
- Verification baseline (Mode C): same command as above → 120 passed,
  0 failed, at HEAD `4ae956e` on `feat/plot-workspace-improvement`;
  working tree clean except the pre-existing untracked
  `docs/audits/2026-12-08-plotting-workspace.md` (preserved, never staged).
- Searched: `plottingStore.ts` (1716 lines, read in full),
  `plottingHistory.ts` (351 lines, read in full), `connections.ts` chain
  primitives (lines 125–254), both plotting test files by inventory plus
  the reorder/undo test bodies, `editAllowed`/`setStops`/`reorderStop`/
  `setRouteMeta` caller inventories across `apps/admin/src`, FR-013/undo
  mentions across `docs/` and `specs/`.
- Not searched: RouteWorkspaceProvider internals (save guard, seed effects —
  cross-machine surface only), `draft.ts` serialization details,
  `RouteList.tsx`/`RouteMap.tsx` bodies beyond caller lines, server.

## Reconstructed state machine

State names below are descriptive labels over the flag cluster (no enum
exists in code); "clean" means `draftMatchesBaseline(...)` true for the
`(stops, polyline, pathStopIds)` tuple against `savedBaseline`
(`plottingStore.ts:197-240`) — that predicate is the evidence for the
label, so the naming is inferred while the predicate is confirmed.

### Plotting draft editing/history

```mermaid
stateDiagram-v2
    [*] --> NoRoute
    NoRoute --> EmptyDraft: openRoute(routeId) / clear draft+history+baseline, routeVisit++
    EmptyDraft --> SeededClean: seedFromOverview / captureSavedBaseline
    EmptyDraft --> Dirty: restoreDraft (baseline null)
    SeededClean --> Dirty: addStop/insertStopBetween/removeStop/updateStop/setStopLinks/reorderStop (push history, except reorder as-found)
    Dirty --> Dirty: further edits / undo / redo (recompute clean predicate)
    Dirty --> SeededClean: undo-to-baseline or redo-to-baseline / draftMatchesBaseline true
    Dirty --> SeededClean: captureSavedBaseline (Provider, after load/save) / clearHistory
    SeededClean --> SeededClean: captureSavedBaseline / adoptBaselineVersion
    Dirty --> EmptyDraft: openRoute / reset
    SeededClean --> EmptyDraft: openRoute / reset
    Dirty --> [*]: reset (no-route closed phase)
```

Labels marked (inferred) have no direct code/spec evidence as state names —
see table Certainty column; the underlying fields/predicate are confirmed.

| #   | State                 | Event                                                         | Guard                                                      | Action / side effects                                                                                                                                                                         | Next state (or rejection)                                                       | Evidence                                                                                                                                           | Certainty                       |
| --- | --------------------- | ------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| 1   | NoRoute               | `openRoute(routeId)`                                          | none (works while `saving`; keeps `saving` true)           | cancel snap, `snapGeneration++`, `lastEditEntry=null`, clear stops/polyline/connections/history/baseline, `routeVisit++`, `requestFit`                                                        | EmptyDraft                                                                      | `plottingStore.ts:941-992`                                                                                                                         | confirmed (state name inferred) |
| 2   | EmptyDraft            | `seedFromOverview(payload)`                                   | `routeId !== null && stops.length === 0` else silent no-op | `seedSource="cache"`, `setStops`, `captureSavedBaseline`, `requestFit`                                                                                                                        | SeededClean                                                                     | `plottingStore.ts:1600-1610`                                                                                                                       | confirmed                       |
| 3   | any (Provider-driven) | `setStops(stops, polyline?)`                                  | none in store (no `saving`/`editAllowed` check)            | cancel pending snap, `snapGeneration++`, rebuild consecutive chain, set `pathStopIds` when polyline given; history/`draftDirty` untouched                                                     | stops replaced; clean/dirty as caller leaves it                                 | `plottingStore.ts:1394-1413`                                                                                                                       | confirmed                       |
| 4   | EmptyDraft            | `restoreDraft(payload)`                                       | none in store                                              | cancel snap, restore stops/connections/history (capped), `savedBaseline=null`, association trusted only if it matches restored chain else `null` + re-snap                                    | Dirty                                                                           | `plottingStore.ts:1612-1666`                                                                                                                       | confirmed                       |
| 5   | SeededClean/Dirty     | `addStop` / `insertStopBetween` / `removeStop`                | `!saving` else silent no-op; anchor/existence checks vary  | push `stop_placed`/`stop_deleted` (add/remove capture `connectionsBefore/After`; insert as-found does not), `draftDirty=true`, own next snap (`lastEditEntry`), debounce snap                 | Dirty                                                                           | `plottingStore.ts:1078-1125, 1129-1247, 1248-1321`                                                                                                 | confirmed                       |
| 6   | SeededClean/Dirty     | `updateStop`/`moveStop` (props and/or location)               | `!saving`; as-found: no existence check                    | coalesce props/drag entries, `draftDirty=true`, snap only when `patch.location` present                                                                                                       | Dirty                                                                           | `plottingStore.ts:1322-1377`                                                                                                                       | confirmed                       |
| 7   | SeededClean/Dirty     | `setStopLinks(stopId, patch)`                                 | `!saving`; as-found: no existence check                    | rewire via `setStopLink`, null `pathStopIds`, push `stop_props_changed` with full chain before/after + previous path/association, `draftDirty=true`, re-snap                                  | Dirty                                                                           | `plottingStore.ts:997-1073`; `connections.ts:176-233`                                                                                              | confirmed                       |
| 8   | SeededClean/Dirty     | `reorderStop(from, to)`                                       | `!saving`, `from !== to`; as-found: no bounds check        | rebuild consecutive chain from new placement order, `draftDirty=true`, `lastEditEntry=null`, re-snap; **no history entry (deliberate, row 17 note)**                                          | Dirty                                                                           | `plottingStore.ts:1379-1393`                                                                                                                       | confirmed                       |
| 9   | Dirty                 | `undo`                                                        | `!saving`, past non-empty else silent no-op                | apply `undoChanges`, cancel snap + `snapGeneration++`, restore path association per entry, recompute dirty vs baseline, move entry to future                                                  | Dirty, or SeededClean when predicate true                                       | `plottingStore.ts:1458-1520`; `plottingHistory.ts:181-237`                                                                                         | confirmed                       |
| 10  | Dirty                 | `redo`                                                        | `!saving`, future non-empty else silent no-op              | mirror of undo via `redoChanges`                                                                                                                                                              | Dirty, or SeededClean when predicate true                                       | `plottingStore.ts:1521-1567`; `plottingHistory.ts:242-285`                                                                                         | confirmed                       |
| 11  | Dirty                 | snap response lands (async, generation-guarded)               | generation current; `result.snapped && result.polyline`    | auto-commit path + `pathStopIds`; merge into `lastEditEntry` when it is still the top entry (kinds placed/deleted/dragged/props), else push `snap_applied`; recompute dirty                   | Dirty, or SeededClean when predicate true; straight-line fallback never commits | `plottingStore.ts:647-743`                                                                                                                         | confirmed                       |
| 12  | Dirty/SeededClean     | `captureSavedBaseline(version?)` (Provider after load/save)   | none in store                                              | snapshot tuple (deep-copied stops/coords), `draftDirty=false`                                                                                                                                 | SeededClean                                                                     | `plottingStore.ts:1570-1592`                                                                                                                       | confirmed                       |
| 13  | SeededClean           | `adoptBaselineVersion(v)`                                     | baseline exists and `version < 1` else no-op               | set baseline version only; dirty flag untouched                                                                                                                                               | SeededClean (version adopted)                                                   | `plottingStore.ts:1594-1598`                                                                                                                       | confirmed                       |
| 14  | any-with-route        | `saving=true` (Provider) then any mutator/undo/redo/`setTool` | —                                                          | mutators return silently; state unchanged (hard freeze)                                                                                                                                       | unchanged (rejection)                                                           | guards at `plottingStore.ts:817, 882, 998, 1084, 1130, 1249, 1323, 1380, 1459, 1522`                                                               | confirmed                       |
| 15  | any-with-route        | `editAllowed=false` (read-only Account) then edit events      | as-found: only `addPoiAsStop` checks                       | `addPoiAsStop` refused; the six stop mutators accepted and mark dirty                                                                                                                         | as-found: Dirty (SM-004)                                                        | `plottingStore.ts:415-420, 882` vs guards in row 5–8                                                                                               | confirmed                       |
| 16  | Dirty                 | `clearHistory` (Provider after successful save)               | none in store                                              | both stacks emptied; `lastEditEntry` not cleared (identity check at row 11 makes this safe)                                                                                                   | stacks empty; dirty per caller                                                  | `plottingStore.ts:1568`                                                                                                                            | confirmed                       |
| 17  | SeededClean/Dirty     | `reorderStop` on a custom (non-consecutive) chain             | —                                                          | chain rebuilt consecutive: custom `setStopLinks` edges destroyed, no history entry to restore them; order itself deliberately outside the history model                                       | Dirty, chain lost (SM-002)                                                      | `plottingStore.ts:1386`; `connections.ts:131-153`; deliberate order exclusion: `plottingHistory.ts:23-25`, test `plotting-store.test.ts:1107-1116` | confirmed                       |
| 18  | SeededClean/Dirty     | `insertStopBetween` on a custom chain                         | anchor exists                                              | chain rebuilt consecutive (`connectionsFromStops`); pushed `stop_placed` lacks `connectionsBefore/After`, so undo/redo relink consecutive (`relink`) — custom chain not restored even by undo | Dirty, chain lost (SM-003)                                                      | `plottingStore.ts:1105, 1115-1119`; `plottingHistory.ts:170-176, 191, 252`                                                                         | confirmed                       |

Writer reconciliation: every `HistoryStack` writer maps to rows above
(`pushHistory` cuts the future branch — `plottingHistory.ts:142-147`;
coalescing replaces the top entry and clears future — `:295-351`).
`setRouteMeta` is a dual-purpose writer (Provider seeding and user edit,
`plottingStore.ts:930-935`, callers in RouteWorkspaceProvider) outside the
stop-editing sub-machine; its interaction with PW-03 is a Provider concern,
noted in cross-machine interactions. No state exists only in readers.

Verified deliberate, not a finding: stop **order** changes from
`reorderStop` are intentionally outside the history model (test at
`plotting-store.test.ts:1107` pins "stays dirty even after undo-all";
`plottingHistory.ts:23-25` states the four-kind model). SM-002 is scoped to
the chain destruction, which that deliberateness does not cover — every
other mutator was specifically hardened to preserve custom chains
(`plotting-store.test.ts:1755` describe block "custom chain durability (no
silent consecutive rebuild)").

## Layer verdicts

| Layer             | Verdict                       | Basis                                                                                |
| ----------------- | ----------------------------- | ------------------------------------------------------------------------------------ |
| Structural        | PASS                          | SM-001 (info) only; graph reachability/completeness otherwise evidenced in the table |
| Semantic / safety | FAIL — SM-002, SM-003, SM-004 | three medium confirmed findings                                                      |
| Verification      | FAIL — SM-008                 | one medium (material transitions unproven); SM-009/SM-010 low                        |

## Findings

### Structural findings

#### SM-001: Lifecycle phases are a flag cluster with no explicit state

- Severity: info
- Confidence: confirmed
- Evidence: `plottingStore.ts:345-461` (route/seed/baseline/dirty/association/
  saving/editAllowed fields), `:71-76` (`deriveUiState` is the only explicit
  state derivation, over route/focus only)
- Affected: whole machine; table states are labels inferred over flags
- Impact: illegal combinations (e.g. dirty with null baseline, association
  mismatch) are representable and must be defended per-writer, which is how
  SM-005/SM-006 arose; no correctness defect beyond those findings.
- Recommendation: none in this run (explicit-state redesign is out of Mode C
  scope); recorded so the flag-cluster seams stay on the audit map.

### Semantic / safety findings

#### SM-002: `reorderStop` silently destroys a custom chain with no recovery path

- Severity: medium
- Confidence: confirmed
- Evidence: `plottingStore.ts:1383-1388` rebuilds
  `connectionsFromStops(nextStops, polyline)` unconditionally;
  `connections.ts:131-153` consecutive-pair construction; no history entry
  (`plottingStore.ts:1389-1391`). Intent for preservation: custom-chain
  durability tests `plotting-store.test.ts:1755-1791` and the add/remove
  comments at `plottingStore.ts:1191-1195, 1254-1258`. Prior report PW-01
  (`docs/audits/2026-12-08-plotting-workspace.md`, Medium).
- Affected: Dirty/SeededClean × `reorderStop` on non-consecutive chains;
  table row 17
- Impact: a plotter who rewired connected-from/to via the dropdowns, then
  drags a stop row, loses the custom chain instantly; the autosaved draft
  persists the destroyed chain and Undo cannot restore it (no entry).
  Recoverable only by manually rebuilding every link.
- Recommendation: cheapest sufficient fix preserving the deliberate
  order-outside-history design — rebuild the consecutive chain only when the
  current chain _is_ the consecutive chain of the old order; otherwise leave
  connections untouched. Plus a same-order no-op guard and index bounds
  guard (SM-007) in the same action.

#### SM-003: `insertStopBetween` destroys a custom chain and its undo cannot restore it

- Severity: medium
- Confidence: confirmed
- Evidence: `plottingStore.ts:1105` rebuilds consecutive pairs;
  `:1115-1119` pushes `stop_placed` without `connectionsBefore/After`,
  unlike `addStop` (`:1237-1238`) and `removeStop` (`:1298-1299`);
  `plottingHistory.ts:191, 252` fall back to `relink` (consecutive) when the
  capture is absent.
- Affected: SeededClean/Dirty × `insertStopBetween` on custom chains;
  table row 18
- Impact: inserting a stop after a selected stop (including via
  `addPoiAsStop`'s anchored path, `:893-899`) rewrites the whole chain to
  consecutive pairs; Undo removes the stop but relinks consecutive, so the
  custom chain is permanently lost — the exact defect class the
  "no silent consecutive rebuild" hardening fixed for add/remove.
- Recommendation: capture `connectionsBefore`/`connectionsAfter` in the
  `stop_placed` entry, mirroring `addStop` exactly.

#### SM-004: Read-only refusal is implemented for one of six stop mutators

- Severity: medium
- Confidence: confirmed
- Evidence: contract comment `plottingStore.ts:415-419` ("the store refuses
  the actions that would otherwise create work a read-only Account cannot
  save"); the only check is `addPoiAsStop` at `:882`. The other mutators
  check only `saving`: `setStopLinks:998`, `insertStopBetween:1084`,
  `addStop:1130`, `removeStop:1249`, `updateStop:1323`, `reorderStop:1380`.
  `editAllowed` is written by RouteMap from the capability answer
  (`RouteMap.tsx:107-113`). L-6 test covers only the POI path
  (`plotting-store.test.ts:2059-2091`).
- Affected: all editing states with `editAllowed=false` × the six mutators;
  table row 15
- Impact: the store-level L-6 guard the comment promises does not exist for
  direct map drags, list deletion/reorder, property/link edits, or POI
  insertion via map click. The server still refuses the save, so the impact
  is phantom unsavable draft work (autosaved, offered back later) rather
  than corrupt server data — a recoverable guard flaw, hence medium.
- Recommendation: add `|| !get().editAllowed` beside each `saving` guard in
  the six mutators (mirroring `:882`); `moveStop` inherits it via
  `updateStop`. Do not guard `setRouteMeta` (dual-purpose seed/edit writer)
  or the loading actions (`setStops`, `restoreDraft`, seeds).

#### SM-005: Unknown-stop edit events are silently accepted and corrupt dirty/history state

- Severity: low
- Confidence: confirmed
- Evidence: `updateStop` (`plottingStore.ts:1322-1377`) never checks that
  `previous` exists — on a stale id it pushes a props entry whose `before`
  values are `undefined` (`:1329-1331`) and sets `draftDirty=true` (`:1363`);
  `removeStop` (`:1248-1321`) sets dirty unconditionally and cancels/resets
  the snap machinery even when nothing was removed (`:1305-1320`);
  `setStopLinks` (`:997-1073`) never checks the stop exists, and
  `setStopLink` can append an edge to a nonexistent stop
  (`connections.ts:227-232`).
- Affected: any editing state × `updateStop`/`removeStop`/`setStopLinks`
  with a stale/unknown `stopId`
- Impact: phantom dirty flags and history entries, a killed pending snap
  merge target, and potentially a dangling chain edge from corrupt drafts.
  Narrow trigger (callers pass live selections today), hence low.
- Recommendation: early return when the target stop does not exist, in all
  three actions, before any dirty/history/snap effect.

#### SM-006: No-op `updateStop` self-transitions fire dirty + snap side effects

- Severity: low
- Confidence: confirmed
- Evidence: `plottingStore.ts:1339-1376` — with no prop keys and an unchanged
  (or absent) location, `hasProps`/`dragged` are both false, yet the action
  still sets `draftDirty=true` (`:1363`) and re-requests the snap whenever
  `patch.location` is merely present (`:1374-1376`), bumping the snap
  generation and invalidating any in-flight merge.
- Affected: Dirty/SeededClean × `updateStop` with empty patch or
  same-coordinates location
- Impact: a no-change event flips a clean draft dirty (Save appears with
  nothing to save) and can orphan a pending snap merge; self-loop side
  effects with no state change.
- Recommendation: return early when `!hasProps && !dragged` (after SM-005's
  existence check), before the `set`.

#### SM-007: `reorderStop` indices are unvalidated; out-of-range input can insert `undefined` stops

- Severity: low
- Confidence: confirmed
- Evidence: pure `reorderStops` (`plottingStore.ts:169-179`) splices without
  bounds checks — `splice(from,1)` with `from >= length` yields `undefined`
  as the moved element; the action (`:1379-1393`) validates only
  `from === to`. Legitimate callers stay in range (RouteList drag/buttons,
  including `toIndex === stops.length` at `RouteList.tsx:642`).
- Affected: `reorderStop` with `from ∉ [0, len)` or `to ∉ [0, len]`
- Impact: store corruption (`undefined` stop) reachable only by a future or
  rogue caller; current UI cannot produce it, hence low.
- Recommendation: validate integer bounds in the action (same edit as
  SM-002): `0 <= from < len`, `0 <= to <= len`, else return.

### Verification findings

#### SM-008: Custom-chain durability is untested for the insert and reorder transitions

- Severity: medium
- Confidence: confirmed
- Evidence: coverage inventory — the durability describe block
  (`plotting-store.test.ts:1755`) covers only `addStop` append + `removeStop`
  - undo (test name at `:1762`); `insertStopBetween` has only order/type
    coverage (`:362`); the reorder test (`:684-715`) asserts snap waypoints on
    a consecutive chain only; test `:1107-1116` pins order-stays-dirty but
    asserts nothing about connections. SM-002/SM-003 lived exactly in this
    unasserted space.
- Affected: table rows 17–18 transitions
- Impact: a material user-work-destroying transition class had no failing
  test available; the suite stayed green through both defects.
- Recommendation: add the SM-002/SM-003 regression tests (custom chain →
  reorder preserved; custom chain → insert → undo restores chain) named for
  the durability class.

#### SM-009: Store-level read-only refusal untested beyond the POI path

- Severity: low
- Confidence: confirmed
- Evidence: `plotting-store.test.ts:2059-2091` asserts refusal only for
  `addPoiAsStop`; `read-only-workspace.test.ts` (12 tests, all passing at
  baseline) covers UI/capability hiding, not the store mutators in SM-004.
- Affected: table row 15 transitions
- Impact: the L-6 store contract can regress silently per-mutator.
- Recommendation: one parametrized refusal test over the six mutators in
  `plotting-store.test.ts` beside the L-6 block.

#### SM-010: Store transitions emit no record; production behaviour cannot be reconstructed

- Severity: low
- Confidence: confirmed
- Evidence: `plottingStore.ts:1-38` imports no logger/telemetry; accepted
  and rejected edit events (rows 5–11, 14–15) leave no trace anywhere.
- Affected: whole machine (Layer 3 observability check)
- Impact: a plotter's "my chain changed" report cannot be reconstructed
  after the fact from any artefact; client-local draft, no critical/high
  path is blocked, hence low.
- Recommendation: defer — adding logging is new surface beyond minimal
  fixes; revisit if draft-corruption reports recur.

## Cross-machine interactions

- **RouteWorkspaceProvider → store (writers):** detail/cache seeding calls
  `setStops` + `captureSavedBaseline`/`adoptBaselineVersion` (rows 2–3, 12–13);
  the save batch sets `saving` (row 14), then `captureSavedBaseline` +
  `clearHistory` on success (rows 12, 16). PW-02 (clean re-seed pairs new
  content with a stale frozen base version in the Provider) lives at this
  seam and remains open in the PW report; this run's row 13 guard
  (`version < 1` only) is the store half and verified consistent with
  versions starting at 1 (tests `:1885-1913`).
- **Provider seed vs `saving`:** `setStops` has no `saving` guard (row 3).
  A detail seed landing during an in-flight save could replace stops under
  the captured save payload. Whether the Provider's seed effects are
  already inert while saving was not verified in this boundary —
  recorded as NOT-VERIFIABLE here, cheapest next action is one Provider-side
  test (deferred to the PW-02 seam work, not fixed in this run).
- **Autosave persistence:** the draft writer serializes
  stops/connections/polyline/history from this store (CONTEXT.md "Draft");
  SM-002's destroyed chain is therefore persisted, not just displayed —
  which is why chain preservation (not just undo) is the required fix.
- **Server save guard (reader):** save requires `pathStopIds` to match the
  current stops (comment `plottingStore.ts:449-453`); rows 7/9/11 maintain
  that association truthfully. No finding.

## Fix loop and re-audit (Mode C only)

### Cycle log

| Cycle | Findings addressed                                                               | Files changed                                                                                   | Verification (exact command → result)                                                                                                                                                                                                                                                             | Delta re-audit result                                                                                                                        | Commit                                |
| ----- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| —     | Document created before any fix; baseline recorded (120 tests passed, see scope) | `docs/audits/2026-12-25-plotting-store-state-machine-audit.md` (this file)                      | baseline targeted suite → 120 passed                                                                                                                                                                                                                                                              | initial audit: CONDITIONAL (SM-002…SM-004 medium)                                                                                            | included in cycle 1 commit            |
| 1     | SM-002, SM-003, SM-004, SM-005, SM-006, SM-007 (fixes); SM-008, SM-009 (tests)   | `apps/admin/src/lib/plottingStore.ts`, `apps/admin/src/tests/plotting-store.test.ts`, this file | targeted 3-file suite → 126 passed (baseline 120, +6 new red-first tests, 0 regressions); full admin suite → 92 files / 835 tests passed; `tsc --noEmit` (apps/admin) → exit 0; eslint on changed files → exit 0; prettier `--write` applied to changed files, targeted suite re-run → 126 passed | delta re-audit: each finding re-checked against current code — clean; no new in-boundary findings; `git diff` hunks map 1:1 to SM-002…SM-007 | f3da9d0                               |
| 2     | none (closing SOUND gate)                                                        | this file                                                                                       | full fresh re-audit (Workflows A-C) over regenerated reconstruction; no code change                                                                                                                                                                                                               | SOUND gate passed: no critical/high/medium confirmed findings remain; SM-001 (info) and SM-010 (low) deferred                                | this commit (docs-only closing cycle) |

### Final re-audit

- Loop exit: SOUND reached after the full re-audit gate (cycle 2, no code change).
- Final rollup: SOUND within audited scope and evidence. Regenerated layer verdicts: Structural PASS (SM-001 info only), Semantic PASS (SM-002-SM-007 resolved), Verification PASS (SM-008/SM-009 resolved; SM-010 low deferred). Bounded claim: the Provider seed-during-`saving` question in Cross-machine interactions remains NOT-VERIFIABLE at the excluded boundary.
- Resolved: SM-002, SM-003, SM-004, SM-005, SM-006, SM-007 (cycle 1 fixes, commit f3da9d0); SM-008, SM-009 (cycle 1 tests).
- Residual findings deferred: SM-001 (info - flag-cluster representation; an explicit-state redesign is out of Mode C scope), SM-010 (low - no store transition logging; new surface, revisit if draft-corruption reports recur).
- Final-state reconstruction: regenerated from current code. The diagram is unchanged (same five states, no new states or transitions). Table deltas against the as-found reconstruction: rows 5-8 guards are now `!saving && editAllowed`, with existence (rows 5-7), no-op (row 6), bounds and same-order (row 8) rejections added, so row 15's event is now uniformly rejected; row 17 `reorderStop` preserves a non-consecutive chain and rebuilds only a consecutive one; row 18 `insertStopBetween` captures `connectionsBefore/After` so undo/redo restore the exact chain. All other rows are identical. Evidence: commit f3da9d0 diff hunks; new tests in `plotting-store.test.ts` (custom-chain durability, L-6 mutator refusal, stale/no-op events).

## Coverage and limitations

- Not verifiable: Provider-side inertness of seed effects during `saving`
  (cross-machine note above); RouteList/RouteMap event-source internals
  beyond caller lines; `draft.ts` serialization beyond the `restoreDraft`
  seam.
- Inferred intent: state names in the reconstruction (labelled); the
  clean/dirty predicate itself is confirmed code (`draftMatchesBaseline`).
  SM-002's preservation remedy assumes a custom chain should survive a
  placement reorder — basis: the add/remove durability comments and tests
  (rungs 2–3) treat silent consecutive rebuilds as defects; the deliberate
  order-outside-history design (rung 2–3) is preserved, not overridden.
- Commands not run: full admin suite and typecheck/lint gates (run at the
  fix-verification gate and recorded in the cycle log); no browser/manual
  exercise of drag-and-drop.
- Audit date: 2026-12-25
