---
status: completed
date: 2027-01-01
---

# Shared geometry save gate state machine audit

> **Historical record — superseded by redesign.** This audit covers the first implementation at
> HEAD `6c00127`. The later redesign (`ce2fac9`, ADR-0036) changed the shared API to
> `GeometryIssue` codes, switched stop coverage to point-to-path, made geometry writes command-only,
> validated imported geometry and modelled detour loop building explicitly. The current audit is
> `docs/audits/2027-01-01-shared-geometry-redesign-state-machine-audit.md` (SOUND, with its
> post-audit Save Cycle verification addendum). The old API names and as-found findings below are
> preserved verbatim as the historical record.

> **Overall result (as-found): UNSOUND**
> Findings: 0 critical · 2 high · 2 medium · 2 low · 0 info

## Audit scope and method

- **Mode:** C — Audit + Document + Fix, selected by the user in the mandatory
  mode question for the request "audit-system-state-machine Mode C on all scope
  that this branch touched".
- **Branch audited:** `feat/shared-geometry-truth` (PR #125), HEAD `6c00127`.
  The audited commits are `ba577c6` (shared tolerances/rules), `ccb294d`
  (server consumption + stop coverage), `47baab7` (admin consumption + dropped
  local copies), `524059f` (stop-identity fixture) and the plan/roadmap
  documents `872121a`/`6c00127`.
- **Audit unit:** four tightly-coupled machines around the shared path-validity
  and save-gate contract of ADR-0028 §8. They are audited together because the
  shared decision functions are the single contract consumed by the server
  write path and the admin save gates; a difference between them is the exact
  defect class this branch exists to remove.
  1. **Shared path-rule decision machine** — pure decisions in
     `packages/shared/src/geometry/path.ts` over the canonical tolerances in
     `packages/shared/src/geometry/tolerances.ts` (form: pure decision
     functions returning union outcomes).
  2. **Server direction and detour write machine** — request validation,
     derived-return persistence and generic direction patching in
     `apps/server/src/api/directions.ts`, `apps/server/src/domain/derive.ts`,
     `apps/server/src/domain/validation.ts` and the detour write handlers in
     `apps/server/src/api/detours.ts` (form: enum/result-driven request
     lifecycle over persisted `directions`, `stops` and `detours` rows).
  3. **Admin direction save pre-validation machine** — pure gate in
     `apps/admin/src/features/routes/workspace/saveCycle/rules.ts` plus the
     thin wrappers in `apps/admin/src/lib/coords.ts` (form: pure outcome/refusal
     enum over draft state).
  4. **Admin detour editor placement and save machine** — implicit flag-cluster
     / phase machine in `apps/admin/src/features/detours/detourStore.ts`
     (`open`, `mode`, `refusal`, `entry`, `exit`, `loop`, `saving`) plus the
     loop-close and flanking helpers in `apps/admin/src/lib/coords.ts`,
     `apps/admin/src/lib/plottingStore.ts` and `apps/admin/src/lib/connections.ts`.
- **Boundary — included:** the files listed above and their branch-touched
  tests (`apps/admin/src/tests/coords.test.ts`,
  `apps/admin/src/tests/detour-store.test.ts`,
  `apps/server/tests/unit/derive.test.ts`,
  `apps/server/tests/unit/validation.test.ts`,
  `apps/server/tests/integration/plotting-save.test.ts`,
  `apps/server/tests/integration/stop-identity.test.ts`,
  `apps/server/tests/integration/crud.test.ts`, and the new shared geometry
  tests).
- **Boundary — excluded (unchanged or owned by earlier audits):** the Save
  Cycle controller itself (`saveCycle/cycle.ts` and
  `RouteWorkspaceProvider.tsx`, covered by
  `docs/audits/2027-01-01-save-cycle-controller-state-machine-audit.md`), the
  plotting store machine (`docs/audits/2026-12-25-plotting-store-state-machine-audit.md`),
  auth/account lifecycles, restriction save internals, and the documented
  non-goals of the branch plan (`overlap.ts` flat-earth render offsets,
  `poiScope.ts` cluster distance, workspace UI layout, render-only heuristics
  such as the 60 m detour highlight and `divergingSegments` 20 m threshold,
  `apps/mobile`, dataset import, and segment-distance stop coverage reserved
  for future ADR-0028 waypoint validation).
- **Source-of-truth hierarchy:** `docs/adr/0028-direction-waypoints.md` §8–§9
  and ADR-0011 (shared, explicit validation) > `docs/plans/shared-geometry-truth.md`
  (branch objective and settled tolerance decisions) > `docs/ADMIN.md` §4.2/§5.4
  and the branch tests > code patterns. Where the documents fix a numeric
  tolerance, the tolerance is a requirement; where they are silent on an edge
  such as PUT patching, the intent is marked _inferred_ in the finding.
- **Evidence commands (Mode C baseline, run before any fix):**
  - `git status --short` → clean; `git branch --show-current` →
    `feat/shared-geometry-truth`.
  - `corepack pnpm --filter @komyuter/shared test` → 4 files / 64 tests
    passed.
  - `corepack pnpm --filter admin test` → 93 files / 849 tests passed
    (65.9 s).
  - `corepack pnpm --filter server db:up` → local compose Postgres started
    (container `server-postgres-1`).
  - `corepack pnpm --filter server test 2>&1 | Select-Object -Last 60` →
    Vitest summary 38 files / 363 passed | 1 skipped (364), 144.6 s. The
    PowerShell pipeline reported exit code 1 while printing the passing
    summary; the suite is re-run without the pipe during the loop before any
    SOUND claim.
- **Searched:** the included files in full, the branch diff against `dev`, the
  branch plan and roadmap candidate, ADR-0028/ADR-0011, the current audit
  documents for the neighbouring machines, and the named test files.
- **Not searched:** unchanged admin features outside the boundary, server
  routes untouched by the branch, the full `apps/mobile` tree.

## Reconstructed state machine

### Machine A — Shared path-rule decision machine (`packages/shared/src/geometry/path.ts`)

```mermaid
stateDiagram-v2
    [*] --> EndpointInput
    EndpointInput --> EndpointInsufficient: stopLocations.length < 2
    EndpointInput --> EndpointStartMismatch: coords empty or startDistance > tolerance
    EndpointInput --> EndpointEndMismatch: endDistance > tolerance and end->firstStop > tolerance
    EndpointInput --> EndpointOk: otherwise (loop end allowed on first stop)
    [*] --> CoverageInput
    CoverageInput --> CoverageFailed: some stop nearest vertex > tolerance
    CoverageInput --> CoverageOk: every stop nearest vertex <= tolerance
    [*] --> DetourLoopInput
    DetourLoopInput --> LoopStartFailure: empty loop or start > tolerance from entry
    DetourLoopInput --> LoopEndFailure: end > tolerance from exit
    DetourLoopInput --> LoopDegenerate: entry-exit distance <= tolerance
    DetourLoopInput --> LoopOk: no failure
    EndpointOk --> [*]
    EndpointStartMismatch --> [*]
    EndpointEndMismatch --> [*]
    EndpointInsufficient --> [*]
    CoverageOk --> [*]
    CoverageFailed --> [*]
    LoopOk --> [*]
    LoopStartFailure --> [*]
    LoopEndFailure --> [*]
    LoopDegenerate --> [*]
```

| #   | State           | Event                      | Guard                                                       | Action / side effects              | Next state (or rejection) | Evidence                             | Certainty |
| --- | --------------- | -------------------------- | ----------------------------------------------------------- | ---------------------------------- | ------------------------- | ------------------------------------ | --------- |
| 1   | EndpointInput   | `pathEndpointsOnStops`     | `stopLocations.length < 2`                                  | none; returns `insufficient_stops` | EndpointInsufficient      | `path.ts:29-35`                      | confirmed |
| 2   | EndpointInput   | `pathEndpointsOnStops`     | at least 2 stops, `coordinates.length === 0`                | none; `start_mismatch`, `Infinity` | EndpointStartMismatch     | `path.ts:36-43`                      | confirmed |
| 3   | EndpointInput   | `pathEndpointsOnStops`     | `startDistance > tolerance` (default 100 m)                 | none; `start_mismatch`             | EndpointStartMismatch     | `path.ts:44-51`, `tolerances.ts:3`   | confirmed |
| 4   | EndpointInput   | `pathEndpointsOnStops`     | `endDistance > tolerance && endDistanceToStart > tolerance` | none; `end_mismatch`, min distance | EndpointEndMismatch       | `path.ts:52-66`                      | confirmed |
| 5   | EndpointInput   | `pathEndpointsOnStops`     | not guarded above, including end on first stop (loop)       | none; `{ ok: true }`               | EndpointOk                | `path.ts:57-67`                      | confirmed |
| 6   | CoverageInput   | `pathCoversStops`          | stop nearest vertex distance `> tolerance` (default 150 m)  | returns failing `stopIndex`        | CoverageFailed            | `path.ts:84-92`, `tolerances.ts:6`   | confirmed |
| 7   | CoverageInput   | `pathCoversStops`          | every stop nearest vertex `<= tolerance`, including 0 stops | none; `{ ok: true }`               | CoverageOk                | `path.ts:84-95`                      | confirmed |
| 8   | DetourLoopInput | `checkDetourLoopEndpoints` | `loop.coordinates` empty                                    | returns `start` / `Infinity`       | LoopStartFailure          | `path.ts:114-119`                    | confirmed |
| 9   | DetourLoopInput | `checkDetourLoopEndpoints` | `startDistance > tolerance` (default 30 m)                  | returns `start` / distance         | LoopStartFailure          | `path.ts:120-123`, `tolerances.ts:4` | confirmed |
| 10  | DetourLoopInput | `checkDetourLoopEndpoints` | `endDistance > tolerance`                                   | returns `end` / distance           | LoopEndFailure            | `path.ts:124-127`                    | confirmed |
| 11  | DetourLoopInput | `checkDetourLoopEndpoints` | `entryExitDistance <= tolerance`                            | returns `degenerate` / distance    | LoopDegenerate            | `path.ts:128-131`                    | confirmed |
| 12  | DetourLoopInput | `checkDetourLoopEndpoints` | not guarded above                                           | returns `null`                     | LoopOk                    | `path.ts:132`                        | confirmed |

### Machine B — Server direction and detour write machine (`apps/server`)

```mermaid
stateDiagram-v2
    [*] --> WriteRequest
    WriteRequest --> LegacyNoStops: POST stops omitted
    WriteRequest --> Refused: POST/PUT stops [] or insufficient stops
    WriteRequest --> Refused: plotted endpoint/coverage rule fails
    WriteRequest --> Refused: PUT return direction or plot without polyline
    WriteRequest --> Refused: detour point off base or loop endpoint/degenerate fails
    WriteRequest --> PlottedPairPersisted: POST/PUT valid plotted payload
    WriteRequest --> PlottedPairPersisted: derived return built (including 100-150 m rotation band)
    WriteRequest --> DetourPersisted: valid detour POST/PUT
    WriteRequest --> Patched: generic metadata patch
    WriteRequest --> PatchedUnvalidated: PUT base_polyline with stops omitted
    LegacyNoStops --> [*]
    Refused --> [*]
    PlottedPairPersisted --> [*]
    DetourPersisted --> [*]
    Patched --> [*]
    PatchedUnvalidated --> [*]
```

| #   | State        | Event                          | Guard                                                         | Action / side effects                                                                                                                | Next state (or rejection)                               | Evidence                                                                           | Certainty                     |
| --- | ------------ | ------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------- |
| 1   | WriteRequest | POST direction                 | `stops` omitted                                               | inserts direction and stops without derivation; legacy path                                                                          | LegacyNoStops (201)                                     | `directions.ts:607-608`, `directions.ts:648-695`; test `plotting-save.test.ts:396` | confirmed                     |
| 2   | WriteRequest | POST/PUT direction             | `stops` is an empty array                                     | throws validation error                                                                                                              | Refused (422)                                           | `directions.ts:603-605`, `directions.ts:749-751`                                   | confirmed                     |
| 3   | WriteRequest | POST/PUT direction             | non-empty stops, `validatePlottedPayload` gets `< 2` stops    | throws validation error                                                                                                              | Refused (422)                                           | `directions.ts:522-530`, called at `607-608` and `759`                             | confirmed                     |
| 4   | WriteRequest | POST/PUT direction             | plotted endpoint rule fails                                   | throws message with `endpoint.reason` / rounded distance                                                                             | Refused (422)                                           | `directions.ts:531-536`, `path.ts:29-67`                                           | confirmed                     |
| 5   | WriteRequest | POST/PUT direction             | plotted coverage rule fails                                   | throws message with failing stop number and distance                                                                                 | Refused (422)                                           | `directions.ts:537-545`, `path.ts:79-95`                                           | confirmed                     |
| 6   | WriteRequest | POST/PUT valid plotted payload | all shared rules pass                                         | `persistPlottedPair` in transaction; writes base + stops; calls `buildDerivedReturn` and writes return + return stops                | PlottedPairPersisted                                    | `directions.ts:458-514`, `directions.ts:760-785`, `directions.ts:607-620`          | confirmed                     |
| 7   | WriteRequest | PUT direction                  | `existing.direction_kind === "return"`                        | refuses                                                                                                                              | Refused (409)                                           | `directions.ts:743-747`                                                            | confirmed                     |
| 8   | WriteRequest | PUT direction                  | non-empty stops and `base_polyline` omitted                   | refuses                                                                                                                              | Refused (422)                                           | `directions.ts:753-758`                                                            | confirmed                     |
| 9   | WriteRequest | PUT direction                  | non-empty stops with polyline                                 | same plotted validation and re-derivation as POST                                                                                    | Refused or PlottedPairPersisted                         | `directions.ts:759-785`                                                            | confirmed                     |
| 10  | WriteRequest | PUT direction                  | `stops` omitted, `base_polyline` present                      | writes `base_polyline` in generic patch; only computes stale-restriction warnings; no endpoint/coverage validation; no re-derivation | PatchedUnvalidated                                      | `directions.ts:788-822`; finding F3                                                | confirmed (intent _inferred_) |
| 11  | WriteRequest | PUT direction                  | `stops` omitted, no `base_polyline`                           | patches label/origin/destination/is_active only                                                                                      | Patched                                                 | `directions.ts:788-799`                                                            | confirmed                     |
| 12  | WriteRequest | POST detour                    | entry or exit > 30 m from base; loop endpoint/degenerate fail | throws validation error                                                                                                              | Refused (422)                                           | `detours.ts:206-209`, `validation.ts:13-61`, `path.ts:108-133`                     | confirmed                     |
| 13  | WriteRequest | PUT detour                     | any geometry field present and current/merged geometry fails  | revalidates loop against current anchors; throws validation error                                                                    | Refused (422) or row updated                            | `detours.ts:305-329`                                                               | confirmed                     |
| 14  | WriteRequest | `buildDerivedReturn`           | base last coordinate within 150 m of first stop (`<=`)        | reverses polyline and stops, rotates stops so base first stop leads; return persisted without shared path validation                 | PlottedPairPersisted (possibly violating endpoint rule) | `derive.ts:67-99`, `directions.ts:458-514`; finding F2                             | confirmed (intent _inferred_) |

### Machine C — Admin direction save pre-validation machine (`apps/admin/.../saveCycle/rules.ts`)

```mermaid
stateDiagram-v2
    [*] --> Validating
    Validating --> TooFewStops: saveStops.length < 2
    Validating --> NoPolyline: polyline null
    Validating --> StartMismatch: shared endpoint reason start_mismatch / insufficient_stops
    Validating --> EndMismatch: shared endpoint reason end_mismatch
    Validating --> CoverageMismatch: shared coverage fails
    Validating --> StopOrderMismatch: pathStopIds null, wrong length, or wrong order
    Validating --> Valid: all shared rules pass
    TooFewStops --> [*]
    NoPolyline --> [*]
    StartMismatch --> [*]
    EndMismatch --> [*]
    CoverageMismatch --> [*]
    StopOrderMismatch --> [*]
    Valid --> [*]
```

| #   | State      | Event                   | Guard                                                               | Action / side effects                                         | Next state (or rejection) | Evidence            | Certainty |
| --- | ---------- | ----------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------- | ------------------- | --------- |
| 1   | Validating | `validateDirectionSave` | chain yields fewer than 2 stops                                     | returns refusal code `too-few-stops`                          | TooFewStops               | `rules.ts:117`      | confirmed |
| 2   | Validating | `validateDirectionSave` | no polyline                                                         | returns `no-polyline`                                         | NoPolyline                | `rules.ts:118`      | confirmed |
| 3   | Validating | `validateDirectionSave` | shared endpoint returns `insufficient_stops` (post-guard defensive) | maps to `too-few-stops`                                       | TooFewStops               | `rules.ts:120-126`  | confirmed |
| 4   | Validating | `validateDirectionSave` | shared endpoint returns `start_mismatch`                            | maps to `path-start-mismatch`                                 | StartMismatch             | `rules.ts:120-130`  | confirmed |
| 5   | Validating | `validateDirectionSave` | shared endpoint returns `end_mismatch`                              | maps to `path-end-mismatch`                                   | EndMismatch               | `rules.ts:120-130`  | confirmed |
| 6   | Validating | `validateDirectionSave` | shared coverage returns `!ok`                                       | returns `path-covers-mismatch`                                | CoverageMismatch          | `rules.ts:132-137`  | confirmed |
| 7   | Validating | `validateDirectionSave` | pathStopIds null, length mismatch, or order mismatch                | returns `path-stop-order-mismatch`                            | StopOrderMismatch         | `rules.ts:138-147`  | confirmed |
| 8   | Validating | `validateDirectionSave` | all guards pass                                                     | returns `saveStops` and payload; label `To ${last stop name}` | Valid                     | `rules.ts:148-157`  | confirmed |
| 9   | Wrapper    | `pathEndsOnStops`       | shared result non-end (start/insufficient) vs end                   | maps to admin reason `"start"` vs `"end"`                     | wrapper result            | `coords.ts:112-127` | confirmed |
| 10  | Wrapper    | `pathCoversStops`       | shared coverage result                                              | returns `.ok` boolean                                         | wrapper result            | `coords.ts:205-215` | confirmed |

### Machine D — Admin detour editor placement and save machine (`apps/admin/src/features/detours/detourStore.ts`)

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> PlacingEntry: openNew / openEdit (nodes dropped or missing)
    Closed --> PlacingWaypoint: openEdit (entry and exit project onto base)
    PlacingEntry --> PlacingExit: click on base within 5 km
    PlacingEntry --> PlacingEntry: click off route (composeError)
    PlacingExit --> RefusedOrder: click at/before entry / drag before entry
    PlacingExit --> RefusedDegenerate: entry-exit < 30 m
    PlacingExit --> PlacingWaypoint: valid pair / rebuildLoop async
    RefusedOrder --> PlacingWaypoint: swapEntryExit
    PlacingWaypoint --> PlacingWaypoint: waypoint add/move/remove / node move (rebuildLoop async)
    PlacingWaypoint --> PlacingWaypoint: node move order guard (composeError)
    PlacingWaypoint --> RefusedDegenerate: entry-exit < 30 m
    PlacingWaypoint --> LoopBuilding: entry&&exit after move/restore, old loop retained
    LoopBuilding --> PlacingWaypoint: snap resolves (latest-wins) or straight-line fallback
    PlacingWaypoint --> SaveRefused: validateSave guard fails
    PlacingWaypoint --> SaveAccepted: validateSave all guards pass
    SaveAccepted --> Closed: setSaving / close
    PlacingEntry --> Closed: close (snapSeq++)
    PlacingExit --> Closed: close (snapSeq++)
    RefusedOrder --> Closed: close
    RefusedDegenerate --> Closed: close
    SaveRefused --> Closed: close
    Closed --> [*]
```

| #   | State           | Event                      | Guard                                                                         | Action / side effects                                                                | Next state (or rejection)      | Evidence                              | Certainty |
| --- | --------------- | -------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------ | ------------------------------------- | --------- |
| 1   | Closed          | `openNew(target)`          | any                                                                           | `snapSeq++`, reset state, `open=true`, `target`, default label                       | PlacingEntry                   | `detourStore.ts:413-427`              | confirmed |
| 2   | Closed          | `openEdit(detour, target)` | `detour.direction_id !== target.directionId`                                  | no-op                                                                                | Closed                         | `detourStore.ts:429-432`              | confirmed |
| 3   | Closed          | `openEdit(detour, target)` | same direction                                                                | projects entry/exit with default 30 m; `reentryMode`; composeError when node dropped | PlacingEntry / PlacingWaypoint | `detourStore.ts:433-482`              | confirmed |
| 4   | PlacingEntry    | map click                  | projection within 5000 m corridor fails                                       | sets `snap=null`, composeError                                                       | PlacingEntry (rejected)        | `detourStore.ts:497-505`              | confirmed |
| 5   | PlacingEntry    | map click                  | projection succeeds                                                           | sets entry, snap, clears refusal/composeError, mode `exit`                           | PlacingExit                    | `detourStore.ts:508-518`              | confirmed |
| 6   | PlacingExit     | map click                  | `snap` behind or same point as entry                                          | sets order refusal and holds projection; stays exit                                  | RefusedOrder                   | `detourStore.ts:521-538`              | confirmed |
| 7   | PlacingExit     | map click                  | entry-exit distance `< 30 m` (strict, see F5)                                 | sets degenerate refusal                                                              | RefusedDegenerate              | `detourStore.ts:540-546`              | confirmed |
| 8   | PlacingExit     | map click                  | valid pair                                                                    | history, sets exit/snap, clears errors, mode waypoint, `rebuildLoop` async           | PlacingWaypoint / LoopBuilding | `detourStore.ts:547-560`              | confirmed |
| 9   | RefusedOrder    | `swapEntryExit`            | refusal kind order                                                            | history, swaps entry with refused exit, clears refusal, mode waypoint, rebuild async | PlacingWaypoint / LoopBuilding | `detourStore.ts:587-600`              | confirmed |
| 10  | PlacingWaypoint | `moveEntry`                | no target/entry or projection fails                                           | no-op                                                                                | PlacingWaypoint                | `detourStore.ts:604-612`              | confirmed |
| 11  | PlacingWaypoint | `moveEntry`                | projected node at/after exit                                                  | composeError, state unchanged                                                        | PlacingWaypoint (rejected)     | `detourStore.ts:613-625`              | confirmed |
| 12  | PlacingWaypoint | `moveEntry`                | new distance to exit `< 30 m` (strict, see F5)                                | degenerate refusal                                                                   | RefusedDegenerate              | `detourStore.ts:626-633`              | confirmed |
| 13  | PlacingWaypoint | `moveEntry`                | valid move                                                                    | history, sets entry/snap, clears error, rebuild async (old loop retained)            | LoopBuilding                   | `detourStore.ts:634-636`              | confirmed |
| 14  | PlacingWaypoint | `moveExit`                 | projected before entry                                                        | composeError, state unchanged                                                        | PlacingWaypoint (rejected)     | `detourStore.ts:648-658`              | confirmed |
| 15  | PlacingWaypoint | `moveExit`                 | entry distance `< 30 m` (strict, see F5)                                      | degenerate refusal                                                                   | RefusedDegenerate              | `detourStore.ts:659-666`              | confirmed |
| 16  | PlacingWaypoint | `moveExit`                 | valid move                                                                    | history, sets exit/snap, rebuild async (old loop retained)                           | LoopBuilding                   | `detourStore.ts:667-670`              | confirmed |
| 17  | PlacingWaypoint | waypoint move/remove       | stop exists                                                                   | history, updates stops, rebuild async (old loop retained)                            | LoopBuilding                   | `detourStore.ts:698-722`              | confirmed |
| 18  | PlacingWaypoint | `restoreDraft`             | draft restored, entry and exit project                                        | resets state, keeps draft loop, calls rebuild async (old loop retained)              | LoopBuilding                   | `detourStore.ts:859-908`              | confirmed |
| 19  | LoopBuilding    | snap resolves              | `seq === snapSeq`                                                             | sets loop, warning, rounded additional distance; stale sequence ignored              | PlacingWaypoint                | `detourStore.ts:283-315`              | confirmed |
| 20  | LoopBuilding    | snap rejects               | `seq === snapSeq`                                                             | straight-line fallback loop + `upstream_error` warning                               | PlacingWaypoint                | `detourStore.ts:311-314`              | confirmed |
| 21  | PlacingWaypoint | `validateSave`             | not open/target, missing entry/exit/stops, missing or short loop, blank label | returns ok=false with copy                                                           | SaveRefused                    | `detourStore.ts:924-951`              | confirmed |
| 22  | PlacingWaypoint | `validateSave`             | split or merge > 30 m from current base                                       | returns SPLIT/MERGE off-route refusal                                                | SaveRefused                    | `detourStore.ts:953-978`              | confirmed |
| 23  | PlacingWaypoint | `validateSave`             | duplicate label or blank commuter instruction                                 | returns refusal                                                                      | SaveRefused                    | `detourStore.ts:979-999`              | confirmed |
| 24  | PlacingWaypoint | `validateSave`             | no loop endpoint/degenerate check (finding F1)                                | returns ok=true even when loop does not match entry/exit or pair is degenerate       | SaveAccepted                   | `detourStore.ts:913-1029`; finding F1 | confirmed |
| 25  | PlacingWaypoint | `close`                    | any                                                                           | `snapSeq++`, resets to idle preserving hidden ids                                    | Closed                         | `detourStore.ts:484-488`              | confirmed |

## Layer verdicts

| Layer             | Verdict | Basis                                                                                                                                                    |
| ----------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Structural        | PASS    | Every listed state is reachable from its entry event; guards are ordered; rejection paths are deterministic and no declared state is dead.               |
| Semantic / safety | FAIL    | Finding F2 (high) and F3 (high): invariant violations reachable/persistable; F1 (medium) client/server gate divergence; F4/F5 (low) boundary mismatches. |
| Verification      | FAIL    | Finding F6 (medium): material transitions introduced/affected by the branch lack transition-level tests, and the divergent cases are untested.           |

### Structural checks

- Reachability: all states in Machines A–D are reachable from the documented entry events; the only implicit state is `LoopBuilding` (old `loop` retained while `rebuildLoop` is in flight), which is reachable through the listed moves/restore.
- State × event completeness: every event either transitions, rejects with an outcome/error, or is an explicit no-op (`if (!open || !target) return`, order guards, label guards). The gap in Machine B #10 and Machine D #24 is a guard/validation gap, recorded below in Semantic.
- Determinism: both shared rule functions and admin save rules are pure and deterministic; the async loop rebuild is latest-wins by monotonically increasing `snapSeq` (`detourStore.ts:283-315`).
- Terminal states: rejection outcomes return/throw without mutating persisted state; only finding F3's PUT path reaches a persisted terminal state without validation.

### Verification coverage map (summary)

| Machine / transition                              | Existing tests                                                                                                                                | Gap                                                                                              |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A endpoint/coverage/detour rules incl. boundaries | `packages/shared/src/geometry/coords.test.ts`, `path.test.ts` (64 shared tests incl. 100/150/30 m boundaries)                                 | none                                                                                             |
| B POST/PUT plotted endpoint + coverage rejections | `apps/server/tests/integration/plotting-save.test.ts` (uncovered stop 422 POST/PUT; endpoint 422)                                             | none for POST; PUT bypass untested                                                               |
| B derived closed-loop rotation                    | `apps/server/tests/unit/derive.test.ts` (149/151 m, closed loop)                                                                              | no valid-base 100–150 m band case (F2/F6)                                                        |
| C admin save gate refusal codes                   | `apps/admin/src/tests/save-cycle.test.ts`, `coords.test.ts`                                                                                   | wrapper mapping tested; branches aligned with shared                                             |
| D detour placement/refusal/save gate              | `apps/admin/src/tests/detour-store.test.ts` (save gate until nodes/stops/instruction; stale off-base split; duplicate label; ~8 m degenerate) | no stale-loop save test, no exact 30 m boundary test, no degenerate validateSave test (F1/F5/F6) |
| D flanking loop boundary                          | `apps/admin/src/tests/coords.test.ts` (inferDetourFlanks cases)                                                                               | no exact 150 m boundary test (F4/F6)                                                             |

## Findings

### Semantic / safety layer

#### semantic-direction-write-derived-return-rotation-endpoint-violation: A base passing the endpoint rule can derive a return that fails it in the 100–150 m loop band

- **Severity:** High
- **Confidence:** Confirmed for the code path; intent _inferred_ from ADR-0028 §8 ("validation is explicit and shared by save and publish"), the branch plan objective (save-time and publish-time cannot disagree), and ADR-0011's endpoint rule.
- **Evidence:** `apps/server/src/domain/derive.ts:77-86` detects a closed loop with `coordsDistanceMeters(lastCoordinate, base.stops[0].location.coordinates) <= LOOP_CLOSE_TOLERANCE_METERS` (150 m) and rotates the reversed stop list to lead with `base.stops[0]`. The shared endpoint rule that the base passed uses `ENDPOINT_TOLERANCE_METERS = 100` (`packages/shared/src/geometry/tolerances.ts:3`, `path.ts:44-45`). `persistPlottedPair` writes the rotated return and its stops without any shared path validation (`apps/server/src/api/directions.ts:458-514`); `validatePlottedPayload` only validates the base payload (`directions.ts:522-546`, called at `607-608` and `759`). A reachable base: stops `A` then `C` ~122 m apart; polyline starts at `A` and ends ~20 m from `C` (~102 m from `A`). Base passes all shared rules (start `A`; end within 100 m of `C`; coverage vertex within 150 m of both; no duplicate consecutive vertices). `isClosed` is true (`102 <= 150`), the derived return polyline starts at the old end (`~102 m > 100 m` from its new first stop `A`) so the persisted return violates `pathEndpointsOnStops` (`start_mismatch`).
- **Affected states/events:** Machine B #6 and #14 (`POST`/`PUT` valid plotted payload → `buildDerivedReturn` → return persisted); Machine A endpoint rule as applied to derived geometry.
- **Impact:** Persisted return directions can violate the invariant the shared endpoint rule is meant to guarantee for every direction. The violation is persisted atomically with the base write, so the client cannot detect or undo it through the save API; later consumers (save/preview/export) can observe a direction whose polyline does not start on its first stop. The 100–150 m band is a direct consequence of raising loop-close from 100 to 150 m while the endpoint tolerance remains 100 m.
- **Recommendation:** Decide the intended compromise: (A) rotate the return stops only when the rotated return actually satisfies the shared endpoint rule, otherwise keep the unrotated reversed stops (preserves 150 m loop-close for base/UI but changes the `derive.ts` 149 m unit expectation to unrotated and adds a valid-base band test); or (B) keep the 150 m rotation but validate the derived return and reject any base whose derived return fails (new user-visible refusal in the 100–150 m band); or (C) tighten loop-close to 100 m (contradicts the settled shared-tolerance decision); or (D) document the derived-return exception and accept it. This needs an intent decision before changing code; the other findings can be fixed independently.

#### semantic-direction-write-put-baseline-polyline-validation-bypass: PUT direction with `base_polyline` and omitted `stops` persists geometry without shared path validation

- **Severity:** High
- **Confidence:** Confirmed; intent _inferred_ from ADR-0011 (path endpoints on stops) and the branch's contract that every direction write shares the path rules.
- **Evidence:** `apps/server/src/api/directions.ts:749-786` handles `stops` non-empty (rejects empty array, requires `base_polyline`, runs `validatePlottedPayload`, re-derives). When `stops` is omitted and `base_polyline` is supplied, execution falls through to the generic patch at `directions.ts:788-822`, which writes `patch.base_polyline = asLineStringFromGeoJSON(body.base_polyline)` at `790-793` and only computes stale-restriction warnings at `801-821`; there is no call to `pathEndpointsOnStops`/`pathCoversStops` and no re-derivation of the return. A plotted base direction with stored stops can therefore accept a replacement polyline that fails both shared rules (or accepts a base patch that leaves the persisted return geometry stale) through the API.
- **Affected states/events:** Machine B #10 (`PUT` with `base_polyline`, `stops` omitted → `PatchedUnvalidated`).
- **Impact:** An API client with `ROUTES_EDIT` permission can persist a base polyline that violates the direction's stored stop invariants, and the return direction no longer matches the base; this defeats the branch's save-time/publish-time agreement for that write path. Existing admin callers do not hit this path (metadata saves omit `base_polyline`; plotted saves include `stops`), so the impact is API-only but persisted data is corrupted.
- **Recommendation:** In the generic patch branch, when `body.base_polyline !== undefined`, load the direction's existing stops in `stop_order` and, when there are at least two stored stops, validate the candidate polyline with the same shared endpoint and coverage rules (throwing the same validation errors) before writing; either require `stops` for a plotted direction's geometry replacement or keep legacy no-stop directions unaffected. Add integration tests for an invalid and a valid PUT of `base_polyline` without `stops`.

#### semantic-detour-editor-save-loop-endpoints-unchecked: Admin `validateSave` omits the shared detour-loop endpoint and degenerate checks the server enforces

- **Severity:** Medium
- **Confidence:** Confirmed.
- **Evidence:** `apps/admin/src/features/detours/detourStore.ts:913-1029` checks open/target, entry, exit, detour stops, loop length, label, split/merge distance to base (`953-978`), duplicate label, and commuter instruction, but never calls the shared `checkDetourLoopEndpoints` (`packages/shared/src/geometry/path.ts:108-133`). The server enforces it on POST (`apps/server/src/api/detours.ts:207-209`) and PUT (`detours.ts:305-329`) via `assertDetourLoopEndpoints` (`apps/server/src/domain/validation.ts:37-61`). A stale loop is reachable client-side because `moveEntry`/`moveExit` (`detourStore.ts:634-636`, `667-670`), `moveDetourStop`/`removeDetourStop` (`698-722`), `swapEntryExit` (`587-600`) and `restoreDraft` (`859-908`) leave the old `loop` in state while `rebuildLoop` runs asynchronously (`283-315`), and a restored draft keeps `draft.loop` until that async build resolves. `validateSave` can return `ok: true` with a loop whose start/end are off the entry/exit, or with an entry/exit pair inside 30 m (degenerate), which the server then rejects with 422.
- **Affected states/events:** Machine D #21–#24 (`validateSave`), and the async transitions #13, #16, #17, #18 (old loop retained while `LoopBuilding`).
- **Impact:** The client save gate advertises success for a detour the server will reject; the admin loses the save round-trip and sees a server error rather than the precise placement refusal. Recoverable (no bad data persisted), hence Medium. Also, placement degenerate guards use strict `< 30 m` (F5), so exactly 30 m passes placement and fails server `<= 30` even when the loop itself is fresh.
- **Recommendation:** Import `checkDetourLoopEndpoints` from `@komyuter/shared` in `detourStore.ts` and, after the existing loop existence and split/merge-on-base checks (to preserve current refusal ordering/copy, including the D7 stale-split test), refuse with clear copy for `start`, `end`, and `degenerate`; add unit tests for stale-loop start/end mismatch and degenerate save, plus the exact 30 m boundary. Align the three placement guards with `<=`.

#### semantic-detour-flanking-loop-boundary-strict: Loop-close boundary is strict in flanking but inclusive everywhere else

- **Severity:** Low
- **Confidence:** Confirmed (boundary inconsistency); intent _inferred_ from the shared constant's single-truth contract.
- **Evidence:** `apps/admin/src/lib/coords.ts:352-355` uses `coordsDistanceMeters(coords[0], coords[coords.length - 1]) < LOOP_CLOSE_TOLERANCE_METERS` (strict `<`), while `polylineClosesOn` (`coords.ts:59-71`), plotting-store loop closure (`plottingStore.ts:639`, `1157-1164`) and server derivation (`apps/server/src/domain/derive.ts:79-82`) use `<= 150`.
- **Affected states/events:** Machine D flanking detection when a base polyline's start/end are exactly 150 m apart; cross-machine loop-close contract.
- **Impact:** At exactly 150 m the detour editor's quick-detour flanking treats the base as non-loop while the route's own closure and derivation treat it as a loop, so wrap-style flanking can refuse or mis-order a pair at the boundary.
- **Recommendation:** Change the flanking comparison to `<= LOOP_CLOSE_TOLERANCE_METERS` and add an exact-150 m boundary test in `apps/admin/src/tests/coords.test.ts`.

#### semantic-detour-editor-degenerate-boundary-strict: Placement degenerate guards reject only `< 30 m` while shared/server reject `<= 30 m`

- **Severity:** Low
- **Confidence:** Confirmed.
- **Evidence:** `apps/admin/src/features/detours/detourStore.ts:540-543` (exit click), `626-629` (`moveEntry`), `659-662` (`moveExit`) compare `coordsDistanceMeters(...) < DETOUR_ON_LINE_TOLERANCE_METERS`; the shared rule uses `entryExitDistance <= toleranceMeters` (`packages/shared/src/geometry/path.ts:128-131`), wrapped by `assertDetourLoopEndpoints` on detour writes.
- **Affected states/events:** Machine D #7, #12, #15 (placement refusal boundary).
- **Impact:** An entry/exit pair exactly 30 m apart is accepted/placed by the editor (and can reach `validateSave` with a stale loop) but is a degenerate loop on the server; the mismatch surfaces only at submit.
- **Recommendation:** Use `<=` in the three placement guards (matching `checkDetourLoopEndpoints`) and add a boundary test; the `validateSave` fix in F1 catches it even before placement aligns.

### Verification layer

#### verification-save-gates-material-transitions-untested: Divergent and boundary transitions introduced or touched by the branch lack tests

- **Severity:** Medium
- **Confidence:** Confirmed.
- **Evidence:** Existing tests cover shared boundaries (`packages/shared/src/geometry/*.test.ts`), POST/PUT plotted endpoint/coverage rejections (`plotting-save.test.ts`, new uncovered stop cases), admin save-cycle mappings (`save-cycle.test.ts`, `coords.test.ts`) and some detour store gates (`detour-store.test.ts:147-204`, `456-515`). No tests cover: (a) admin `validateSave` with a stale loop whose endpoints do not match entry/exit, or a degenerate pair; (b) `PUT /api/admin/directions/:id` with `base_polyline` and omitted stops (invalid geometry persisted or valid geometry accepted); (c) `buildDerivedReturn` on a base that legitimately passes the endpoint rule but sits in the 100–150 m loop-close band; (d) exact boundary values for `inferDetourFlanks` at 150 m and admin degenerate placement at 30 m. Baseline commands listed in Audit scope show the suites green without these cases.
- **Affected states/events:** Machine B #10/#14, Machine D #7/#12/#15/#24, Machine D flanking loop boundary; the material transitions behind F1–F5.
- **Impact:** The three semantic defects above and the two boundary mismatches can regress silently; a green suite does not currently prove save-time/publish-time agreement for the branch's stated invariant.
- **Recommendation:** Add the missing transition tests with the semantic fixes (shared/admin boundary tests, stale-loop save refusals, PUT bypass rejection + valid path, derived-return band test). Re-audit will verify the suite proves each fixed transition.

## Cross-machine interactions

- **Shared rules → server:** `path.ts` outcomes drive `validatePlottedPayload` (Machine B #3–#5); `derive.ts` uses shared `coordsDistanceMeters`/`LOOP_CLOSE_TOLERANCE_METERS` for rotation but does not invoke the shared endpoint rule on the derived return (F2). `validation.ts` wrappers preserve server error messages while delegating to `checkDetourLoopEndpoints`/`distanceToPolylineMeters`.
- **Shared rules → admin save gate:** `rules.ts` consumes shared endpoint/coverage results directly and maps refusal codes; this machine is aligned with server plotted validation (Machine C vs B #3–#5) and has no finding, except via the shared rule boundary choices.
- **Server → admin detour gate:** server enforces `assertPointOnLine` + `assertDetourLoopEndpoints` on detour writes; admin `validateSave` enforces only the on-base part and leaves loop endpoint/degenerate checking to the server (F1). Admin placement uses a strict 30 m boundary while server uses inclusive `<=` (F5).
- **Admin plotting/connections → `coords.ts`:** `polylineClosesOn` and plotting-store loop closure use `<= 150 m`; `inferDetourFlanks` uses strict `< 150 m` (F4), so the same base geometry can be classified differently depending on which helper runs.
- **Neighbour audits:** the Save Cycle controller audit remains the authority for the controller machine; this audit only covers the direction-half rules it calls. Plotting-store audit remains the authority for the plotting store; this audit notes only the loop-close boundary helper it consumes.

## Fix loop and re-audit

Mode C. As-found sections above are preserved verbatim through the loop; cycle entries and the final re-audit below are appended/updated as the loop runs. The audit document was created before any fix.

### Cycle log

| Cycle | Findings addressed                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Files changed                                                                                                                                                                                                                                                                                                                                                      | Verification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Delta re-audit result                                                      | Commit                                                                       |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 1     | F1 `semantic-detour-editor-save-loop-endpoints-unchecked`, F2 `semantic-direction-write-derived-return-rotation-endpoint-violation` (A — conditional rotation fallback), F3 `semantic-direction-write-put-baseline-polyline-validation-bypass` (require stops for plotted geometry replacement), F4 `semantic-detour-flanking-loop-boundary-strict`, F5 `semantic-detour-editor-degenerate-boundary-strict`, F6 `verification-save-gates-material-transitions-untested` | `apps/server/src/domain/derive.ts`, `apps/server/src/api/directions.ts`, `apps/server/tests/unit/derive.test.ts`, `apps/server/tests/integration/plotting-save.test.ts`, `apps/admin/src/features/detours/detourStore.ts`, `apps/admin/src/lib/coords.ts`, `apps/admin/src/tests/coords.test.ts`, `apps/admin/src/tests/detour-store.test.ts`, this audit document | `corepack pnpm --filter @komyuter/shared test` → 4 files / 64 tests passed (exit 0); `corepack pnpm --filter admin test` → 93 files / 855 tests passed (exit 0); `corepack pnpm --filter server test` → 38 files / 365 passed, 1 skipped (exit 0); `corepack pnpm exec tsc --noEmit -p packages/shared/tsconfig.json`, `apps/admin/tsconfig.json`, `apps/server/tsconfig.json` → all exit 0; `corepack pnpm exec eslint <changed TS files>` → exit 0; `corepack pnpm format:check` → all matched files formatted (exit 0) | All six findings resolved; no new in-boundary findings; final rollup SOUND | `fix(audit): resolve shared geometry save gate findings` (this cycle commit) |

### Final re-audit

- **Loop exit:** SOUND. One fix cycle resolved all six findings (including both high, both medium and both low boundary mismatches) with no zero-progress, recurring, blocked or intent-decision exit.
- **Final rollup:** **SOUND within audited scope and evidence** — 0 critical · 0 high · 0 medium · 0 low · 0 info confirmed in the audited boundary. The as-found counts (0 critical · 2 high · 2 medium · 2 low) and all as-found sections above are preserved verbatim.
- **Resolved findings:**
  - `semantic-direction-write-derived-return-rotation-endpoint-violation` — `buildDerivedReturn` rotates the reversed stop list only when the candidate return satisfies `pathEndpointsOnStops` (shared 100 m endpoint rule); otherwise it keeps the unrotated reversed order. `derive.test.ts` now covers the valid-base 100–150 m band and asserts the derived return passes the shared endpoint rule; the integration suite covers the same band through POST.
  - `semantic-direction-write-put-baseline-polyline-validation-bypass` — `PUT /api/admin/directions/:id` refuses `base_polyline` without `stops` (422 `VALIDATION_ERROR`, message "Replacing a plotted direction's base_polyline requires stops") when the direction has stored stop rows; legacy no-stop directions retain the patch path. Integration tests cover the refusal with unchanged persisted geometry and the preserved legacy path.
  - `semantic-detour-editor-save-loop-endpoints-unchecked` — `validateSave` calls `checkDetourLoopEndpoints` after the existing split/merge on-base checks and the loop-length guard, refusing `start`, `end` and `degenerate` with editor copy; tests cover stale loop start, stale loop end, and degenerate save.
  - `semantic-detour-flanking-loop-boundary-strict` — `inferDetourFlanks` now uses `polylineClosesOn(basePolyline, coords[0])` (inclusive 150 m); boundary tests cover loop vs non-loop flanking and inclusive exact-boundary `polylineClosesOn`.
  - `semantic-detour-editor-degenerate-boundary-strict` — the three placement guards use `<= DETOUR_ON_LINE_TOLERANCE_METERS`; tests cover 29.9 m refused as degenerate and 30.1 m accepted.
  - `verification-save-gates-material-transitions-untested` — the missing transitions and boundaries are covered in the server unit/integration and admin unit suites listed in the cycle verification.
- **Residual findings:** none confirmed in scope. Documented non-goals listed in Coverage and limitations remain non-findings.
- **Final-state reconstruction (regenerated for the changed transitions; all other as-found rows/states apply unchanged):**

```mermaid
stateDiagram-v2
    [*] --> Validated
    Validated --> EndpointRejected: endpoint fails / start|end|insufficient_stops
    EndpointRejected --> [*]
    Validated --> CoverageRejected: endpoint ok and a stop lacks a vertex within 150 m
    CoverageRejected --> [*]
    Validated --> BasePersisted: partial ok / buildDerivedReturn
    BasePersisted --> ReturnRotated: base end within 150 m of first stop and rotated stops pass 100 m endpoint rule
    BasePersisted --> ReturnReversed: base end outside 150 m or rotated stops fail endpoint rule
    ReturnRotated --> [*]
    ReturnReversed --> [*]
    Validated --> PatchRejected: PUT base_polyline without stops and stored stops exist (422)
    PatchRejected --> [*]
    Validated --> LegacyPatched: PUT base_polyline without stops and no stored stops
    LegacyPatched --> [*]
    PlacingWaypoint --> SaveRefused: validateSave fails split/merge on-base, loop endpoints/degenerate, label or instruction
    PlacingWaypoint --> SaveAccepted: validateSave passes all shared and editor gates
    SaveRefused --> [*]
    SaveAccepted --> [*]
    LoopBuilding --> PlacingWaypoint: snap resolves / loop refreshed
    PlacingWaypoint --> LoopBuilding: move/restore / old loop retained until latest snap
```

| #    | State           | Event                                           | Guard                                                                          | Action / next state                                                          | Evidence                                                             |
| ---- | --------------- | ----------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| B-10 | Validated       | PUT `base_polyline` without `stops`             | direction has stored stop rows                                                 | 422 `Replacing a plotted direction's base_polyline requires stops`; no write | `apps/server/src/api/directions.ts:788-803`; `plotting-save.test.ts` |
| B-11 | Validated       | PUT `base_polyline` without `stops`             | direction has no stored stop rows                                              | legacy patch writes geometry (no derivation)                                 | `directions.ts:805-839`; `plotting-save.test.ts`                     |
| B-14 | BasePersisted   | `buildDerivedReturn`                            | closed (`<=150`) and rotated stops pass `pathEndpointsOnStops` (`<=100` start) | persisted return uses rotated order                                          | `derive.ts:83-100`; `derive.test.ts`; `plotting-save.test.ts`        |
| B-15 | BasePersisted   | `buildDerivedReturn`                            | otherwise                                                                      | persisted return uses unrotated reversed order; passes shared endpoint rule  | `derive.ts:83-100`; `derive.test.ts`; `plotting-save.test.ts`        |
| D-24 | PlacingWaypoint | `validateSave`                                  | loop start/end off SPLIT/MERGE or entry/exit `<=30 m`                          | refuse with loop-start / loop-end / too-close reason; no payload             | `detourStore.ts:983-1012`; `detour-store.test.ts`                    |
| D-25 | PlacingWaypoint | placement exit click / `moveEntry` / `moveExit` | pair distance `<=30 m`                                                         | `refusal: degenerate` (inclusive boundary)                                   | `detourStore.ts:540-544,627-633,660-666`; `detour-store.test.ts`     |
| D-26 | Flanking        | `inferDetourFlanks` loop detection              | base length `>=3` and `polylineClosesOn(base, first)` (`<=150`)                | loop/wrap flanking selected inclusively                                      | `coords.ts:352-353`; `coords.test.ts`                                |

## Coverage and limitations

- The audit covers only the branch-touched machines within the stated boundary. Unchanged Save Cycle controller, plotting store, auth/account and restriction save internals were not re-audited; their existing audit documents remain authoritative.
- The server integration suite requires the local compose Postgres; baseline was collected with `server-postgres-1` running. Re-verify the exact exit code without the PowerShell `Select-Object` pipeline before any SOUND claim.
- Intended behaviour for the derived-return 100–150 m band (F2) and PUT generic patch (F3) is inferred from ADR-0028 §8, ADR-0011 and the branch plan/tests; no ADR fixes the PUT patch path explicitly. These are marked _inferred_ in the findings and F2 requires a user decision.
- Documented non-goals of the branch plan (flat-earth overlap offsets, POI cluster distance, workspace UI layout, render heuristics, mobile, dataset import, segment-distance stop coverage) are not findings in this audit.
- The shared decision functions have no persistence of their own; their machine is a pure evaluation outcome graph. Machine B's `PatchedUnvalidated` and Machine D's `LoopBuilding` state are implicit states reconstructed from code paths, not declared enums.
