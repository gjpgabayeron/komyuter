---
status: completed
date: 2027-01-01
---

# Shared geometry redesign state machine audit

> **Overall result: CONDITIONAL**
> Findings: 0 critical · 0 high · 1 medium · 3 low · 0 info

## Audit scope and method

- **Machine(s) audited:** four tightly coupled machines introduced or reshaped by the shared-geometry redesign at `ce2fac9` (parent `fad4959`):
  1. **Shared geometry rule decision machine** — pure outcome graph in `packages/shared/src/geometry/path.ts`, issue vocabulary in `issues.ts`, tolerances in `tolerances.ts`, parity fixtures in `parity-fixtures.ts`.
  2. **Server geometry write / derive / import machine** — `apps/server/src/api/directions.ts` (`validatePlottedPayload`, `persistPlottedPair`, POST/PUT branches), `apps/server/src/domain/derive.ts` (`buildDerivedReturn`, `checkPlotPathEndpoints`), `apps/server/src/domain/validation.ts` (`assertDetourGeometry`), `apps/server/src/api/detours.ts` (POST/PUT geometry), and `apps/server/src/domain/dataset-import.ts` (`validateImportPayload` geometry gate).
  3. **Admin direction save preflight** — `apps/admin/src/features/routes/workspace/saveCycle/rules.ts` (`validateDirectionSave`) and its use of shared path rules.
  4. **Admin detour editor loop-state machine** — `apps/admin/src/features/detours/detourStore.ts` (`DetourLoopState`: `none | building | ready | error`, keyed by entry/exit/stops; `rebuildLoop`, placement, `openEdit`, `restoreDraft`, undo/redo, `validateSave`).
- **Audit unit:** the redesign scope above, audited as one coupled unit because all four layers exchange the same shared `GeometryIssue` contract and the admin save gate must agree with the server write gate (ADR-0028 §8, ADR-0036).
- **Boundary — included:** files listed above; shared geometry tests and parity fixtures; server unit/integration tests for plotting, derive, detours, import; admin `detour-store.test.ts`, `detourSaveOwnership.test.tsx`, `save-cycle.test.ts`, `coords.test.ts`, `geometry-parity.test.ts`.
- **Boundary — excluded:** untouched Save Cycle controller orchestration (existing 2027-01-01 controller audit remains authoritative), plotting store internals, auth/account machines, restriction CRUD, render heuristics (60 m highlight, 20 m overlap, POI cluster, flat-earth offsets, 0.005° drag snap — documented non-scope in ADR-0036), mobile app, DB constraints.
- **Source-of-truth hierarchy:** `docs/adr/0036-shared-geometry-rules.md` > `docs/ADMIN.md` > `docs/plans/shared-geometry-truth.md` (frozen completed record) > shared issue/rule code and tests > code patterns. Intent not fixed by these is labelled _inferred_.
- **Mode:** C — Audit + Document + Fix (selected in the mandatory start question).
- **Baseline commands at `ce2fac9` (clean tree):**
  - `git status --short` → clean.
  - `corepack pnpm --filter @komyuter/shared test` → 4 files / 85 tests passed, exit 0.
  - `corepack pnpm --filter server db:up` → container `server-postgres-1` started, exit 0.
  - `corepack pnpm --filter admin test` → 94 files / 871 tests passed, exit 0.
  - `corepack pnpm --filter server test` → 39 files / 380 passed | 1 skipped (381), exit 0.
- **Searched:** the included files in full; shared geometry files and tests; parity test files; ADR-0036; relevant sections of `docs/ADMIN.md`; detour store tests and draft/ownership tests.
- **Not searched:** unrelated admin/server features, mobile app, generated code.

## Reconstructed state machine

### Machine A — shared geometry rule outcomes (`packages/shared/src/geometry`)

```mermaid
stateDiagram-v2
    [*] --> PathChecked
    PathChecked --> PathValid: checkPathEndpoints ok and checkPathCoverage ok
    PathChecked --> PathInsufficient: fewer than 2 stops
    PathChecked --> PathStartMismatch: empty line or start > 100 m
    PathChecked --> PathEndMismatch: end > 100 m from last and first stop
    PathChecked --> PathStopUncovered: a stop > 150 m from point-to-path line
    PathValid --> [*]
    PathInsufficient --> [*]
    PathStartMismatch --> [*]
    PathEndMismatch --> [*]
    PathStopUncovered --> [*]
    [*] --> DetourChecked
    DetourChecked --> DetourValid: anchors on base, loop start/end ok, anchors > 30 m apart
    DetourChecked --> DetourEntryOffBase: entry > 30 m from base path
    DetourChecked --> DetourExitOffBase: exit > 30 m from base path
    DetourChecked --> DetourStartMismatch: loop start > 30 m from entry or empty loop
    DetourChecked --> DetourEndMismatch: loop end > 30 m from exit
    DetourChecked --> DetourDegenerate: entry/exit <= 30 m apart
    DetourValid --> [*]
    DetourEntryOffBase --> [*]
    DetourExitOffBase --> [*]
    DetourStartMismatch --> [*]
    DetourEndMismatch --> [*]
    DetourDegenerate --> [*]
```

| #   | State                  | Event                              | Guard                                | Action / side effects           | Next state / result        | Evidence              | Certainty |
| --- | ---------------------- | ---------------------------------- | ------------------------------------ | ------------------------------- | -------------------------- | --------------------- | --------- |
| A1  | Initial                | `checkPathGeometry(line, stops)`   | stops < 2                            | return issue                    | `PATH_INSUFFICIENT_STOPS`  | `path.ts:20-49,75-90` | confirmed |
| A2  | Initial                | `checkPathGeometry`                | start > 100 m                        | return issue with distance      | `PATH_START_MISMATCH`      | `path.ts:32-36`       | confirmed |
| A3  | Initial                | `checkPathGeometry`                | end > 100 m from last and first stop | return issue with min distance  | `PATH_END_MISMATCH`        | `path.ts:37-47`       | confirmed |
| A4  | Endpoints ok           | `checkPathCoverage`                | stop point-to-path > 150 m           | return issue with stopIndex     | `PATH_STOP_UNCOVERED`      | `path.ts:56-72`       | confirmed |
| A5  | All path checks pass   | return                             | —                                    | `{ok:true}`                     | Valid                      | `path.ts:48,71,89`    | confirmed |
| A6  | Initial                | `checkPathStopOrder(ids, pathIds)` | null/length/first mismatch           | issue (stopIndex on order diff) | `PATH_STOP_ORDER_MISMATCH` | `path.ts:97-110`      | confirmed |
| A7  | Initial                | `checkDetourGeometry`              | base entry > 30 m                    | issue with entry distance       | `DETOUR_ENTRY_OFF_BASE`    | `path.ts:168-178`     | confirmed |
| A8  | Entry ok               | `checkDetourGeometry`              | base exit > 30 m                     | issue with exit distance        | `DETOUR_EXIT_OFF_BASE`     | `path.ts:179-188`     | confirmed |
| A9  | Anchors on base        | `checkDetourLoop`                  | empty loop/start > 30 m              | issue                           | `DETOUR_START_MISMATCH`    | `path.ts:125-144`     | confirmed |
| A10 | Start ok               | `checkDetourLoop`                  | end > 30 m                           | issue                           | `DETOUR_END_MISMATCH`      | `path.ts:145-151`     | confirmed |
| A11 | Start/end ok           | `checkDetourAnchors`               | entry/exit <= 30 m                   | issue                           | `DETOUR_DEGENERATE`        | `path.ts:113-123`     | confirmed |
| A12 | All detour checks pass | return                             | —                                    | `{ok:true}`                     | Valid                      | `path.ts:152,190-195` | confirmed |

### Machine B — server direction write, derive and import

```mermaid
stateDiagram-v2
    [*] --> Request
    Request --> Rejected: schema or guard fails / 4xx
    Request --> Validated: plotted stops >= 2 and checkPathGeometry ok
    Request --> Patched: metadata-only PUT (no base_polyline)
    Request --> LegacyCreated: POST without stops / stops []
    Validated --> DerivedCandidate: buildDerivedReturn
    DerivedCandidate --> ReturnRotated: closed <= 150 and rotated passes checkPathEndpoints
    DerivedCandidate --> ReturnReversed: otherwise
    ReturnRotated --> DerivedValidated: checkPathGeometry(derived)
    ReturnReversed --> DerivedValidated
    DerivedValidated --> PersistedPair: ok / transaction writes base + return
    DerivedValidated --> Rejected: derived geometry invalid / 422
    Request --> GeometryPatchRejected: PUT base_polyline without stops / 422
    ImportRequest --> ImportValidated: schema ok -> refs ok -> geometry ok
    ImportRequest --> ImportRefused: invalid-arguments / invalid-payload / dangling-reference / invalid-geometry / missing-owner / inactive-owner / target-not-empty
    ImportValidated --> Imported: insert transaction
    PersistedPair --> [*]
    Patched --> [*]
    LegacyCreated --> [*]
    Rejected --> [*]
    GeometryPatchRejected --> [*]
    Imported --> [*]
    ImportRefused --> [*]
```

| #   | State             | Event                               | Guard                                     | Action / side effects                                              | Next state / result       | Evidence                                             | Certainty |
| --- | ----------------- | ----------------------------------- | ----------------------------------------- | ------------------------------------------------------------------ | ------------------------- | ---------------------------------------------------- | --------- |
| B1  | Request           | POST/PUT plotted payload            | stops < 2                                 | throw validation error                                             | Rejected 422              | `directions.ts:536-540`                              | confirmed |
| B2  | Request           | POST/PUT plotted payload            | `checkPathGeometry` fails                 | map issue code to endpoint/coverage copy                           | Rejected 422              | `directions.ts:541-557`                              | confirmed |
| B3  | Request           | POST/PUT plotted payload            | shared geometry ok                        | normalize, validate, persist                                       | Validated                 | `directions.ts:609-646,762-800`                      | confirmed |
| B4  | Validated         | derive                              | base last within 150 m of first stop      | candidate rotated only if `checkPathEndpoints` ok on reversed line | ReturnRotated             | `derive.ts:76-100`                                   | confirmed |
| B5  | Validated         | derive                              | not closed or rotated fails endpoints     | candidate reversed stop order                                      | ReturnReversed            | `derive.ts:83-99`                                    | confirmed |
| B6  | Derived candidate | validate derived                    | `checkPathGeometry` fails                 | throw `Derived return geometry is invalid`                         | Rejected 422              | `directions.ts:460-472`                              | confirmed |
| B7  | Derived candidate | validate derived                    | ok                                        | persist base + return + stops in transaction                       | PersistedPair             | `directions.ts:473-520`                              | confirmed |
| B8  | Request           | PUT `base_polyline` without `stops` | always (any direction)                    | throw `requires stops`                                             | GeometryPatchRejected 422 | `directions.ts:809-813`                              | confirmed |
| B9  | Request           | PUT metadata only                   | no `base_polyline`                        | patch label/origin/destination/is_active                           | Patched                   | `directions.ts:815-855`                              | confirmed |
| B10 | Request           | POST no stops                       | omitted stops                             | insert legacy direction with no stops/derivation                   | LegacyCreated             | `directions.ts:659-704`                              | confirmed |
| B11 | Request           | detour POST/PUT                     | shared `checkDetourGeometry` fails        | throw mapped point/loop message                                    | Rejected 422              | `detours.ts:206-210,305-329`; `validation.ts:73-122` | confirmed |
| B12 | Import            | validate import payload             | schema fails / refs fail / geometry fails | throw refusal reason with row path                                 | ImportRefused             | `dataset-import.ts:150-190`                          | confirmed |
| B13 | Import            | validate import payload             | ok                                        | owner check then insert                                            | Imported                  | `dataset-import.ts:250-330`                          | confirmed |

### Machine C — admin direction save preflight (`saveCycle/rules.ts`)

```mermaid
stateDiagram-v2
    [*] --> BuildingStops
    BuildingStops --> Refused: saveStops < 2 / too-few-stops
    BuildingStops --> Refused: no polyline / no-polyline
    BuildingStops --> PathChecked: checkPathGeometry
    PathChecked --> Refused: PATH_INSUFFICIENT_STOPS / PATH_START_MISMATCH / PATH_END_MISMATCH / PATH_STOP_UNCOVERED
    PathChecked --> OrderChecked: checkPathStopOrder
    OrderChecked --> Refused: PATH_STOP_ORDER_MISMATCH
    OrderChecked --> Accepted: ok / payload built
    Accepted --> [*]
    Refused --> [*]
```

| #   | State         | Event    | Guard            | Action                               | Next state                                                                             | Evidence           | Certainty |
| --- | ------------- | -------- | ---------------- | ------------------------------------ | -------------------------------------------------------------------------------------- | ------------------ | --------- |
| C1  | BuildingStops | validate | saveStops < 2    | return refusal                       | `too-few-stops`                                                                        | `rules.ts:117`     | confirmed |
| C2  | BuildingStops | validate | no polyline      | return refusal                       | `no-polyline`                                                                          | `rules.ts:118`     | confirmed |
| C3  | BuildingStops | validate | geometry issue   | map shared code to refusal code      | `path-start-mismatch` / `path-end-mismatch` / `path-covers-mismatch` / `too-few-stops` | `rules.ts:120-135` | confirmed |
| C4  | PathChecked   | validate | stop order issue | return refusal                       | `path-stop-order-mismatch`                                                             | `rules.ts:139-147` | confirmed |
| C5  | OrderChecked  | validate | all ok           | build payload with label `To <last>` | Accepted                                                                               | `rules.ts:148-157` | confirmed |

### Machine D — admin detour editor explicit loop state (`detourStore.ts`)

```mermaid
stateDiagram-v2
    [*] --> None
    None --> EntryPlaced: click entry
    EntryPlaced --> None: close/openNew
    EntryPlaced --> RefusedOrder: click behind entry
    EntryPlaced --> None: click exit <= 30 m (degenerate refusal)
    EntryPlaced --> Building: click valid exit or swap
    Building --> Ready: latest snap resolves, keys match
    Building --> Error: snap rejects, fallback straight line + warning
    Ready --> Building: move entry/exit, add/remove stop, swap
    Error --> Building: move/retry edit
    Ready --> Ready: validateSave geometry ok -> payload
    Building --> RefusedBuilding: validateSave while building / keys stale
    Error --> RefusedError: validateSave error copy
    None --> RefusedPlacement: validateSave missing entry/exit/stops/loop
    Ready --> RefusedGeometry: checkDetourGeometry fails
    Ready --> Ready: openEdit normal route (saved loop ready)
    None --> None: openEdit moved route (currently loopState ready with null anchors — F2)
    Building --> Building: undo/redo restore building snapshot without build — F1
    Ready --> Ready: undo/redo restore snapshot
    RefusedBuilding --> [*]
    RefusedError --> [*]
    RefusedPlacement --> [*]
    RefusedGeometry --> [*]
    Ready --> [*]
```

| #   | State               | Event                                         | Guard                                                  | Action / side effects                                                                                        | Next state / result                      | Evidence                         | Certainty |
| --- | ------------------- | --------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------- | -------------------------------- | --------- |
| D1  | None                | openNew                                       | —                                                      | reset IDLE, snapSeq increment                                                                                | None                                     | `detourStore.ts:484-502`         | confirmed |
| D2  | None                | openEdit                                      | direction matches target                               | project entry/exit; mode waypoint/entry/exit                                                                 | Ready (F2 when missing nodes)            | `detourStore.ts:503-562`         | confirmed |
| D3  | EntryPlaced         | click exit                                    | order/behind or degenerate <= 30 m                     | refusal order/degenerate                                                                                     | EntryPlaced/Refused                      | `detourStore.ts:561-651`         | confirmed |
| D4  | EntryPlaced/Ready   | click valid exit / move / stop edit / restore | entry/exit/target present                              | `rebuildLoop`: increment seq, set Building, loop null                                                        | Building                                 | `detourStore.ts:331-388,652-850` | confirmed |
| D5  | Building            | snap resolves                                 | latest seq and keys match current composition          | set loopState Ready + loop, warning null, additionalDistance                                                 | Ready                                    | `detourStore.ts:350-385`         | confirmed |
| D6  | Building            | snap rejects                                  | latest seq and keys match                              | fallback straight line, loopState Error, warning `upstream_error`                                            | Error                                    | `detourStore.ts:380-388`         | confirmed |
| D7  | Ready               | validateSave                                  | status/keys/loop ok, geometry ok, label/instruction ok | return ok payload                                                                                            | SaveAccepted                             | `detourStore.ts:997-1147`        | confirmed |
| D8  | Building/Error/None | validateSave                                  | not ready / keys mismatch / error                      | return refusal copy                                                                                          | SaveRefused                              | `detourStore.ts:1003-1035`       | confirmed |
| D9  | Any                 | recordHistory                                 | open                                                   | snapshot `toSnapshot` to past (includes loopState, excludes mapboxWarning)                                   | —                                        | `detourStore.ts:390-404,457-466` | confirmed |
| D10 | Any                 | undo/redo                                     | past/future non-empty                                  | snapSeq += 1 (cancels in-flight build), restore snapshot fields; no rebuild when snapshot status is building | Building stuck (F1); warning desync (F4) | `detourStore.ts:879-914`         | confirmed |
| D11 | Any                 | restoreDraft                                  | saved draft                                            | reproject nodes; loop null; loopState Building if nodes exist else None; rebuildLoop                         | Building/None                            | `detourStore.ts:937-992`         | confirmed |

## Layer verdicts

| Layer             | Verdict | Basis                                                                                                                                                                                                                                        |
| ----------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Structural        | PASS    | All states and outcomes in the four machines are reachable or intentionally terminal; transitions are deterministic; shared rules are pure; no undeclared persisted states.                                                                  |
| Semantic / safety | FAIL    | Finding F1 (`semantic-detour-editor-undo-building-stuck`, Medium) leaves the editor in a stuck `building` loop state after undo/redo while a snapshot from an in-flight build is restored; F2 and F4 are low boundary/state-desync findings. |
| Verification      | PASS    | Baseline suites and parity tests cover the main transitions; F3 records a low verification gap (no generalized derived-return property corpus), not an untested material transition.                                                         |

### Verification coverage map (summary)

| Machine / transition                                                   | Existing tests                                                                                                                                      | Gap                                                                                                            |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| A path/detour rules and boundaries                                     | `packages/shared/src/geometry/path.test.ts` (43 tests), `coords.test.ts` (20), parity fixtures                                                      | none                                                                                                           |
| B plotted write validation, derived band/closed loop, PUT command-only | `apps/server/tests/integration/plotting-save.test.ts` (including legacy PUT 422), `tests/unit/derive.test.ts`, `tests/unit/geometry-parity.test.ts` | no generalized property/corpus test for base-valid => derived-valid (F3)                                       |
| B dataset import geometry                                              | `tests/unit/import-dataset.test.ts` invalid-geometry path + detour tests                                                                            | none material                                                                                                  |
| B detour write validation                                              | `tests/unit/validation.test.ts`, detour integration tests                                                                                           | none material                                                                                                  |
| C direction save preflight                                             | `apps/admin/src/tests/save-cycle.test.ts`, `geometry-parity.test.ts`, `coords.test.ts`                                                              | none                                                                                                           |
| D detour loop state building/ready/error/restore draft                 | `apps/admin/src/tests/detour-store.test.ts` explicit loop-state describe + parity test                                                              | undo/redo restoring building snapshot (F1), openEdit moved route loopState (F2), warning restore (F4) untested |

## Findings

### Semantic / safety layer

#### semantic-detour-editor-undo-building-stuck: Undo/redo can restore a `building` loop state with no in-flight rebuild

- **Severity:** Medium
- **Confidence:** Confirmed from code path; intent _confirmed_ by ADR-0036 decision 7 (explicit `none | building | ready | error` loop state, save requires ready) and the explicit-state tests.
- **Evidence:** `detourStore.ts:331-388` (`rebuildLoop`) sets `loopState: {status:"building", ...keys}` and increments `snapSeq`; `recordHistory` (`457-466`) snapshots the state before a change via `toSnapshot` (`390-404`), which copies `loopState`; `undo`/`redo` (`879-914`) increment `snapSeq` (invalidating any in-flight snap) and restore the snapshot fields, but never call `rebuildLoop` when the restored snapshot has `loopState.status === "building"`. Any in-flight promise resolves with the old `seq` and is ignored by `setFrom`'s `seq !== snapSeq` guard. `validateSave` (`1003-1035`) refuses while status is `building`, and nothing changes the state until another composition edit triggers a new rebuild.
- **Affected states/events:** Machine D D4/D10: Building→(undo/redo)→Building; reachable by placing split and merge (build in flight), placing another waypoint (snapshot captures Building), then undo/redo after the previous in-flight build was cancelled.
- **Impact:** The editor can remain stuck refusing save with "The detour path is still building" indefinitely even though no request is in flight; recoverable only by making another edit that starts a rebuild. No data is corrupted (server never receives an invalid payload), hence Medium.
- **Recommendation:** After restoring a snapshot in `undo`/`redo` (or in a shared restore helper), if restored `loopState.status === "building"`: when `entry` and `exit` (and `target`) exist call `rebuildLoop(set, get, snapFn)` (which sets a fresh latest-wins build); otherwise transition to `loopState: {status:"none"}`, `loop:null`, `additionalDistanceMeters:null`. Add tests with a deferred snapper: pending build → second edit → undo/redo → rebuild resolves ready and `validateSave` becomes ok.

#### semantic-detour-editor-open-edit-stale-loop-ready: `openEdit` marks the saved loop `ready` even when the moved route drops entry/exit

- **Severity:** Low
- **Confidence:** Confirmed; intent _inferred_ from ADR-0036 decision 7 (ready requires the loop built for current keys; stale loop never presented ready) and the M20 placement recovery change.
- **Evidence:** `detourStore.ts:503-562` projects entry/exit with the default 30 m tolerance, computes `reentryMode = !entry ? "entry" : !exit ? "exit" : "waypoint"`, sets `composeError: "The route moved; place the split and merge again."` when reentry mode is entry/exit, but still sets `loop: detour.detour_polyline` and `loopState: {status:"ready", ...detourLoopKeys(entry, exit, detourStops), loop: detour.detour_polyline}` at `550-555`. With a null entry/exit the keys are empty/partial while the loop is the saved old loop. `validateSave` checks `!entry`/`!exit` first (`1004-1018`) and later keys mismatch, so the save is still refused; the map/layer consumes `loop` and renders the stale saved line.
- **Affected states/events:** Machine D D2 (openEdit) with a moved base route dropping one or both nodes.
- **Impact:** The explicit loop-state invariant ("ready loop is built for the current nodes") is violated and a stale detour line is displayed while the editor asks for the split/merge again; save remains safe because entry/exit guards fire first. Low.
- **Recommendation:** In `openEdit`, when `reentryMode !== "waypoint"` (missing entry or exit), set `loop: null`, `loopState: {status:"none"}`, and `additionalDistanceMeters: null` (or keep saved distance only if intended); keep `ready` with the saved loop only for a normal waypoint reopen. Add a moved-route openEdit test asserting `loop === null`, `loopState.status === "none"`, `mode` entry/exit, and save refusal copy.

#### semantic-detour-editor-undo-warning-desync: Undo/redo snapshot restores `loopState` without its `mapboxWarning`

- **Severity:** Low
- **Confidence:** Confirmed.
- **Evidence:** `toSnapshot` (`detourStore.ts:390-404`) omits `mapboxWarning` (and `composeError`); `undo`/`redo` (`879-914`) restore only snapshot fields. A failed snap sets `loopState.status === "error"` and `mapboxWarning: "upstream_error"` (`380-388`); undoing to a previous ready/building snapshot leaves the warning stale, and redoing back to the error snapshot restores Error without the warning. `DetourGroup` displays `mapboxWarning` from the store.
- **Affected states/events:** Machine D D10/D6 warning state after undo/redo.
- **Impact:** UI can show or hide the upstream-error warning inconsistently with the restored loop state; save behavior remains governed by `loopState`, so no invalid save. Low.
- **Recommendation:** Derive `mapboxWarning` from the restored `loopState` on undo/redo (`status === "error" ? "upstream_error" : null`), or include it consistently in snapshots; add a test: snap failure → undo → warning cleared; redo → error state + warning restored.

### Verification layer

#### verification-server-derived-return-property-untested: No generalized property/corpus test proves valid base implies valid derived return

- **Severity:** Low
- **Confidence:** Confirmed; the design intent is explicit in ADR-0036 Consequences and the approved take (property test base valid => derived return valid).
- **Evidence:** `apps/server/tests/unit/derive.test.ts` covers closed-loop rotation, 100–150 m fallback, 151 m, and wrapper issues; `tests/integration/plotting-save.test.ts` covers one valid-band base and the derived validation throw path; `apps/server/tests/unit/geometry-parity.test.ts` runs the fixed shared path/detour fixtures, not derived returns. No test sweeps a corpus of base geometries that pass `checkPathGeometry` and asserts `buildDerivedReturn` output passes `checkPathGeometry`.
- **Affected states/events:** Machine B B4–B7 derived-return candidate and validation invariant.
- **Impact:** A future geometry/tolerance change could silently break the "base valid ⇒ return valid" invariant outside the fixed cases; current logic appears sound for the covered closed/band cases. Low.
- **Recommendation:** Add a deterministic corpus/property-style unit test in `apps/server/tests/unit/derive.test.ts` or `geometry-parity.test.ts`: generate base directions with 2–3 stops and varying end/stop offsets (including closed loop, 100–150 m band, exact tolerance edges), and for every base that passes `checkPathGeometry`, assert `checkPathGeometry(derived.polyline, derived stops locations).ok` and that the derived stops count/order rule holds.

## Cross-machine interactions

- **Shared rules → server:** `validatePlottedPayload`, `persistPlottedPair`, `assertDetourGeometry`, and `dataset-import.ts` consume `checkPathGeometry`/`checkDetourGeometry` issue codes; server maps codes to existing transport copy. Shared check order is the single source of refusal ordering.
- **Shared rules → admin save preflight:** `saveCycle/rules.ts` maps the same path issue codes to `DirectionRefusalCode`; parity fixtures (`PATH_PARITY_FIXTURES`) confirm shared/server/admin agreement on the corpus.
- **Admin detour store → server detour write:** admin requires `loopState.status === "ready"` with matching keys and calls shared `checkDetourGeometry`; server independently enforces `assertDetourGeometry` on POST/PUT. The admin loop-state lifecycle (F1/F2/F4) is the only layer where the save preflight's local state can disagree with its own readiness contract; the server remains authoritative.
- **Server write → import:** both direction writes and dataset import apply `checkPathGeometry`; direction writes additionally derive and validate the return before persisting. Legacy POST no-stops create and legacy zero-stop import remain documented exceptions (ADR-0036 decisions 5–6), not findings.
- **Neighbour audits:** the prior `docs/audits/2027-01-01-shared-geometry-save-gate-state-machine-audit.md` remains the authority for the earlier fix cycle at `fad4959`; this audit covers the redesign at `ce2fac9` and does not re-open accepted decisions.

## Fix loop and re-audit

Mode C. As-found sections above are preserved verbatim through the loop; cycle entries and the final re-audit below are appended/updated as the loop runs. The audit document was created before any fix.

### Cycle log

| Cycle | Findings addressed                                                                                                                                                                                                          | Files changed                                                                                                                                               | Verification                                                                                                                                                                                                                                                                                                                                                                                                            | Delta re-audit result                                                       | Commit                                                                            |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1     | `semantic-detour-editor-undo-building-stuck` (F1), `semantic-detour-editor-open-edit-stale-loop-ready` (F2), `verification-server-derived-return-property-untested` (F3), `semantic-detour-editor-undo-warning-desync` (F4) | `apps/admin/src/features/detours/detourStore.ts`, `apps/admin/src/tests/detour-store.test.ts`, `apps/server/tests/unit/derive.test.ts`, this audit document | `corepack pnpm --filter @komyuter/shared test` → 4 files / 85 tests passed (exit 0); `corepack pnpm --filter admin test` → 94 files / 874 tests passed (exit 0); `corepack pnpm --filter server test` → 39 files / 381 passed, 1 skipped (exit 0); `corepack pnpm exec tsc --noEmit` for shared/admin/server → all exit 0; `eslint` on changed TS files → exit 0; `format:check` → all matched files formatted (exit 0) | All four findings resolved; no new in-boundary findings; final rollup SOUND | `fix(audit): resolve shared geometry redesign audit findings` (this cycle commit) |

### Final re-audit

- **Loop exit:** SOUND. One fix cycle resolved all four findings with no zero-progress, recurring, blocked or intent-decision exit.
- **Final rollup:** **SOUND within audited scope and evidence** — 0 critical · 0 high · 0 medium · 0 low · 0 info confirmed in the audited boundary. The as-found sections above remain verbatim.
- **Resolved findings:**
  - `semantic-detour-editor-undo-building-stuck` (Medium) — `undo` and `redo` now resume a restored `loopState: "building"` snapshot with a fresh `rebuildLoop` call when entry/exit/target exist (or clear it to `none` when they do not), so an undo/redo boundary no longer leaves save permanently refused as "still building". Tests cover undo and redo restoring a building snapshot and resolving to ready with save allowed.
  - `semantic-detour-editor-open-edit-stale-loop-ready` (Low) — `openEdit` now sets `loop: null`, `loopState: { status: "none" }` and `additionalDistanceMeters: null` when the moved base route requires entry or exit re-placement (`reentryMode !== "waypoint"`), so a saved loop is no longer marked ready for missing anchors. Test covers the moved-route open.
  - `verification-server-derived-return-property-untested` (Low) — `derive.test.ts` adds a deterministic property/corpus test across stop distances and end offsets: every base that passes `checkPathGeometry` derives a two-stop return that also passes `checkPathGeometry`.
  - `semantic-detour-editor-undo-warning-desync` (Low) — snapshot restoration in `undo`/`redo` now derives `mapboxWarning` from the restored `loopState` (`error` → `"upstream_error"`, otherwise `null`), so the warning and loop state stay coherent across undo/redo. Test covers execution error → undo clears warning → redo restores error + warning.
- **Residual findings:** none confirmed in scope.
- **Final-state reconstruction (regenerated for the changed transitions; all other as-found rows/states apply unchanged):**

```mermaid
stateDiagram-v2
    [*] --> None
    None --> Building: entry+exit placed / rebuildLoop
    Building --> Ready: snap resolves / keys match
    Building --> Error: snap rejects / upstream_error fallback
    Ready --> Building: composition edit / old loop cleared
    Error --> Building: composition edit / retry rebuild
    Building --> Building: undo/redo restores building / fresh rebuildLoop
    Ready --> Ready: undo restores ready snapshot / warning cleared
    Error --> Error: redo restores error snapshot / warning restored
    None --> None: openEdit non-waypoint / saved loop cleared
```

| #    | State             | Event                | Guard                                                            | Action / next state                                                   | Evidence                                                                  |
| ---- | ----------------- | -------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| D-27 | Building snapshot | undo / redo          | restored `loopState.status === "building"` and entry+exit+target | clear old loop then `rebuildLoop` (new seq); resolves to Ready/Error  | `detourStore.ts` undo/redo; `detour-store.test.ts` building restore tests |
| D-28 | Building snapshot | undo / redo          | restored building without entry/exit/target                      | set `loop: null`, `loopState: none`, `additionalDistanceMeters: null` | `detourStore.ts` undo/redo helper; audit cycle 1                          |
| D-29 | Warning           | undo / redo          | restored loopState status is `error` vs other                    | set `mapboxWarning: "upstream_error"` or `null` from restored state   | `detourStore.ts` undo/redo; warning restore test                          |
| D-30 | OpenEdit          | openEdit moved route | projection drops entry or exit (`reentryMode !== "waypoint"`)    | `loop: null`, `loopState: none`, `additionalDistanceMeters: null`     | `detourStore.ts` openEdit; moved-route test                               |

## Coverage and limitations

- The audit covers the six redesigned machines within the stated boundary; unchanged Save Cycle controller, plotting store, auth/account and restriction machines were not re-audited and their existing audit documents remain authoritative.
- Baseline was collected at clean `ce2fac9` with compose Postgres running (`server-postgres-1`); the server suite requires the local compose database. Re-run after fixes before any SOUND claim.
- Intent for F2 (what `openEdit` should display when route moved past entry/exit) and F4 (warning field restore) is inferred from ADR-0036 decision 7 and existing M20/loop-state tests; no separate ADR line fixes the UI display details.
- Documented non-goals (render heuristics, mobile, dataset-import zero-stop legacy directions, legacy POST no-stops create, DB-level constraints) are not findings in this audit.
- Shared geometry decisions are pure; their machine is a pure evaluation outcome graph. Machine D's extra implicit states (`LoopBuilding`, `LoopError`, `UndoRedoSnapshot`) are explicit `loopState` values reconstructed from code, not persisted columns.

## Post-audit verification addendum — Save Cycle detour half (2027-01-01)

- Follow-up closed the Save Cycle verification gap identified after the initial audit. No production code changed; end-to-end admin tests were added in `apps/admin/src/tests/detourSaveOwnership.test.tsx` under the `save cycle detour verification` describe, wiring the real `SaveCycle` controller's `children.detour` to `useDetourSave().saveDetour` and `useDetourStore.validateSave` + the shared detour geometry rule.
- Covered transitions: a building loop state refuses the Save Cycle detour half as `refused` / `child-save-failed` with the create mutation not called and the editor `lastError` still-building; a ready loop creates the detour with `base_version: 3` and the Save Cycle reaches `saved`.
- Verification: focused `corepack pnpm --filter admin exec vitest run src/tests/detourSaveOwnership.test.tsx` → 1 file / 5 tests passed; full `corepack pnpm --filter admin test` → 94 files / 876 tests passed; `corepack pnpm exec tsc --noEmit -p apps/admin/tsconfig.json` → 0; eslint on the changed test file → 0; `corepack pnpm format:check` → 0. Shared (4 files / 85 tests) and server (39 files / 381 passed + 1 skipped) remain green; Postgres was stopped and removed after the run.
- Controller semantics are unchanged; the existing `2027-01-01-save-cycle-controller-state-machine-audit.md` remains the authority for the controller lifecycle. This addendum closes the documented boundary note that the Save Cycle controller orchestration was not re-audited.
