---
status: completed
date: 2027-01-01
---

# Shared geometry truth implementation plan

> **Post-delivery update (2027-01-01):** The first implementation described below was later
> redesigned on the same branch in commit `ce2fac9` (`refactor(shared): share geometry rules, issue
codes and validation policy`). The redesign replaced the ad-hoc rule result shapes with the
> `GeometryIssue` API, changed stop coverage from nearest-vertex to point-to-path, made geometry
> writes command-only with derived-return validation, added dataset-import geometry validation and
> the explicit detour loop state. Current authority is `docs/adr/0036-shared-geometry-rules.md` and
> `docs/audits/2027-01-01-shared-geometry-redesign-state-machine-audit.md` (SOUND, including its
> post-audit Save Cycle verification addendum). The old function names and nearest-vertex wording
> below are preserved as the historical first-delivery record; do not treat them as current API.

## Objective

Make `@komyuter/shared` the single home for every distance primitive, metre
tolerance and path-validity rule that the server and the admin both rely on, so
save-time and publish-time validation cannot disagree. Today the server
re-implements the haversine distance already in shared (`apps/server/src/domain/derive.ts`),
`apps/server/src/domain/validation.ts` carries a third copy and the admin's
`detourStore.ts` a fourth; the admin duplicates the endpoint rule with a
different result shape, and the closed-loop tolerance is 100 m on the server
against 150 m in the admin. Recorded in `docs/ROADMAP.md` §Architecture review
recommendations, candidate 2 (Strong); governed by ADR-0028 §8 (validation is
explicit and shared by save and publish) and §9 (the server owns geometry; the
client owns interaction).

Two behaviour changes are deliberate and recorded here rather than in a new
ADR (no ADR fixes numeric tolerance values):

- **Loop-close tolerance unified at 150 m.** `buildDerivedReturn`'s closed-loop
  detection moves from 100 m to 150 m, matching the admin's
  `LOOP_CLOSE_TOLERANCE_METERS`.
- **Stop coverage is enforced on direction write.** `POST`/`PUT` direction
  validation rejects a polyline that does not pass every stop, using the admin's
  existing nearest-vertex-within-150-m rule. The admin already refused this
  client-side (`path-covers-mismatch`); the server becomes the authority.

The canonical tolerance set lives in one shared module and nowhere else:

| Constant                          | Value | Meaning                                            |
| --------------------------------- | ----- | -------------------------------------------------- |
| `ENDPOINT_TOLERANCE_METERS`       | 100   | polyline endpoint must land on the first/last stop |
| `DETOUR_ON_LINE_TOLERANCE_METERS` | 30    | detour entry/exit must lie on the base polyline    |
| `LOOP_CLOSE_TOLERANCE_METERS`     | 150   | a polyline closing on its start point / stop       |
| `STOP_COVERAGE_TOLERANCE_METERS`  | 150   | every stop must have a vertex within this distance |

## Scope and non-scope

- In scope: shared geometry modules (`tolerances.ts`, `coords.ts`, `path.ts`)
  and their colocated unit tests; server `derive.ts`, `validation.ts` and
  `directions.ts` rewired onto shared; admin `lib/coords.ts` thinned to
  admin-only helpers with shared symbols imported directly from
  `@komyuter/shared`; `detourStore.ts` losing its own projection/distance copies
  and metre constants; the admin files that import shared geometry symbols
  updated to import them from the package; `saveCycle/rules.ts` mapping the new
  shared result shapes to the existing refusal codes; server unit/integration
  tests for the two behaviour changes; `docs/ADMIN.md` validation bullets and
  the `docs/ROADMAP.md` candidate entry.
- Non-scope (documented): `features/overlap/overlap.ts` flat-earth render
  offsets, `features/routes/poiScope.ts` cluster distance, the UI layout pixels
  in `features/routes/workspace/geometry.ts`, render-only heuristics
  (`DetourGroup` 60 m highlight, `divergingSegments` 20 m threshold,
  `nearestCoordIndex` 0.005° window), `apps/mobile` (no shared imports today),
  the dataset importer (`domain/dataset-import.ts` still writes without
  validation), and segment-distance stop coverage as a stronger rule than the
  nearest-vertex check (ADR-0028 waypoint validation remains future work).

## Approach summary

`packages/shared/src/geometry/` gains `tolerances.ts` (the table above),
`distanceToPolylineMeters(point, line)` in `coords.ts` (minimum
`distanceToSegment` over the polyline), and `path.ts` holding pure,
non-throwing result functions: `pathEndpointsOnStops(polyline, stopLocations,
toleranceMeters)` returning `{ ok: true } | { ok: false; reason:
"start_mismatch" | "end_mismatch" | "insufficient_stops"; distanceMeters }`,
`pathCoversStops(polyline, stopLocations, toleranceMeters)` returning
`{ ok: true } | { ok: false; stopIndex; distanceMeters }`, and
`checkDetourLoopEndpoints(loop, entry, exit, toleranceMeters)` returning
`null | { reason: "start" | "end" | "degenerate"; distanceMeters }`. Callers map
their own stop objects to `readonly CoordinatePair[]`. Methods `pathCoversStops`
keeps the admin's nearest-vertex semantics and `pathEndpointsOnStops` keeps the
server's start/end/loop fallback order.

The server keeps its throwing boundary: `assertPointOnLine` and
`assertDetourLoopEndpoints` become thin wrappers over the shared rules, throwing
the same `validationError` messages; `derive.ts` drops its haversine copy and
uses the shared distance and tolerance; `directions.ts` gains the coverage check
after the endpoint check. The admin's `lib/coords.ts` stops re-exporting shared
symbols — every consumer imports them from `@komyuter/shared` — and its
`pathEndsOnStops`/`pathCoversStops` delegate to shared, with `rules.ts` mapping
`insufficient_stops` to the existing `too-few-stops` refusal and a failed
coverage to `path-covers-mismatch`. `detourStore.ts` deletes its
`distanceToSegmentMeters`/`distanceToLineMeters` copy, its `EARTH_RADIUS_METERS`
and its local 30 m constants, using `distanceToPolylineMeters` and
`DETOUR_ON_LINE_TOLERANCE_METERS`. `DEFAULT_DETOUR_SNAP_TOLERANCE_METERS` is
removed in favour of `DETOUR_ON_LINE_TOLERANCE_METERS` as the
`projectPointOnPolyline` default. Tests move to where the rule lives: shared
geometry assertions in colocated `packages/shared/src/geometry/*.test.ts`,
admin-only helper and refusal-code tests stay in the admin, server wrapper and
route tests stay in the server.

## Phases and tasks

### Phase 1: Shared geometry truth module

Entry criteria: decisions agreed (grilling rounds 1–2).

Exit criteria: `packages/shared` builds and its full test suite (existing plus
the new colocated geometry tests) is green; no consumer changed yet.

- [x] T001 Add the canonical tolerances and their doc comments — `packages/shared/src/geometry/tolerances.ts`
- [x] T002 Add `distanceToPolylineMeters`, point `projectPointOnPolyline` at the shared 30 m constant, drop `DEFAULT_DETOUR_SNAP_TOLERANCE_METERS` — `packages/shared/src/geometry/coords.ts`
- [x] T003 Add `pathEndpointsOnStops`, `pathCoversStops` and `checkDetourLoopEndpoints` — `packages/shared/src/geometry/path.ts`
- [x] T004 Re-export geometry modules from the package entry — `packages/shared/src/index.ts`
- [x] T005 [P] Add colocated geometry tests covering every rule, the gap cases (`distanceToSegment`, projection fraction/terminal vertex/empty line/boundary at 30 m, exact 100/150 m boundaries, failing `stopIndex`) — `packages/shared/src/geometry/coords.test.ts`, `packages/shared/src/geometry/path.test.ts`

### Phase 2: Server adopts shared geometry

Entry criteria: Phase 1 green.

Exit criteria: server unit suite green; the closed-loop detection works at
150 m; direction `POST`/`PUT` reject an uncovered stop with a `422` validation
error; no local haversine or segment-distance copy remains in
`apps/server/src/domain`.

- [x] T006 Use shared distance and `LOOP_CLOSE_TOLERANCE_METERS` in the derived return; drop the local haversine and `ENDPOINT_TOLERANCE_METERS` — `apps/server/src/domain/derive.ts`
- [x] T007 Rewrite `assertPointOnLine` and `assertDetourLoopEndpoints` as wrappers over shared rules keeping today's error messages; drop the local `distanceToSegment`/`haversineMeters`/`DETOUR_ON_LINE_TOLERANCE_METERS` copy — `apps/server/src/domain/validation.ts`
- [x] T008 Enforce stop coverage in `validatePlottedPayload` after the endpoint check — `apps/server/src/api/directions.ts`
- [x] T009 Update derive/validation unit tests and add the 150 m loop-rotation and coverage `422` integration tests — `apps/server/tests/unit/derive.test.ts`, `apps/server/tests/unit/validation.test.ts`, `apps/server/tests/integration/plotting-save.test.ts`

### Phase 3: Admin adopts shared geometry

Entry criteria: Phase 1 green; shared exports stable.

Exit criteria: the admin imports shared geometry symbols directly from
`@komyuter/shared`; `lib/coords.ts` holds only admin-only helpers;
`detourStore.ts` uses shared distances and tolerances; the admin suite is green
with assertion-level tests moved to shared.

- [x] T010 Remove the shared re-export hub from `lib/coords.ts`; delegate `pathEndsOnStops`/`pathCoversStops` to shared and drop the duplicated constants — `apps/admin/src/lib/coords.ts`
- [x] T011 Replace `detourStore.ts` local distance/projection copies and 30 m constants with shared `distanceToPolylineMeters`, `DETOUR_ON_LINE_TOLERANCE_METERS` (and the shared loop-close constant) — `apps/admin/src/features/detours/detourStore.ts`
- [x] T012 Map shared rule results to the existing refusal codes (`insufficient_stops` → `too-few-stops`, coverage failure → `path-covers-mismatch`) — `apps/admin/src/features/routes/workspace/saveCycle/rules.ts`
- [x] T013 Update the admin modules that imported shared geometry through `@/lib/coords` to import from `@komyuter/shared` — `apps/admin/src/lib/plottingStore.ts`, `apps/admin/src/lib/connections.ts`, `apps/admin/src/lib/overlap.ts`, `apps/admin/src/features/detours/DetourGroup.tsx`, `apps/admin/src/features/restrictions/restrictionHelpers.ts`, `apps/admin/src/features/routes/RouteList.tsx`, `apps/admin/src/features/routes/properties/RouteGroup.tsx`, `apps/admin/src/tests/detour-store.test.ts`
- [x] T014 Move shared-rule assertions out of the admin test into shared colocated tests; keep admin wrapper/refusal-code tests — `apps/admin/src/tests/coords.test.ts`, `apps/admin/src/tests/save-cycle.test.ts`

### Phase 4: Records and verification

Entry criteria: Phases 2 and 3 green.

Exit criteria: docs describe the unified validation; the roadmap entry records
this plan as delivered; all gates pass; PR opened to `dev`.

- [x] T015 Refresh the validation bullets in `docs/ADMIN.md` to name the shared rules and the server-side stop-coverage enforcement; annotate the roadmap candidate entry — `docs/ADMIN.md`, `docs/ROADMAP.md`
- [x] T016 Run the gates (see Verification), update Progress, commit per phase, push the branch and open the PR to `dev` (PR #125)

## Dependencies and blockers

- No database migration or API-shape change: direction `POST`/`PUT` keep the
  `{ success, data | error }` envelope and the existing validation error shape;
  only a new refusal path (uncovered stop) is added to an already-validating
  route.
- The server integration half needs local compose Postgres
  (`pnpm --filter server db:up`); if it is not available the integration tests
  are written and the unit/shared/admin gates still run before the PR.

## Risks

| Risk                                                          | Likelihood | Impact | Mitigation                                                                             |
| ------------------------------------------------------------- | ---------- | ------ | -------------------------------------------------------------------------------------- |
| A shared distance formula differs subtly from a deleted copy  | Low        | High   | Shared haversine is byte-identical to the server copy; tests pin exact distances       |
| Server stop-coverage enforcement rejects data the admin saved | Medium     | High   | Reuse the admin's exact nearest-vertex-within-150-m rule; integration test pins a pass |
| Loop-close change from 100 m to 150 m alters derived returns  | Low        | Medium | Explicit 150 m boundary test; change recorded in this plan                             |
| Import churn in the admin breaks a module                     | Medium     | Medium | Typecheck plus the full admin suite gate the phase                                     |

## Rollout and rollback

A refactor with one additively stricter server validation. Rollout is the
normal merge to `dev`. Rollback is `git revert` of the merge; no schema,
migration or stored-data change is involved, and the tolerance changes have no
persisted state.

## Verification and definition of done

- `corepack pnpm --filter @komyuter/shared test` — existing suites plus the new
  colocated geometry tests are green.
- `corepack pnpm --filter admin test` — full suite green.
- `corepack pnpm --filter server test` unit half green; integration half green
  when compose Postgres is up (records the coverage `422` and 150 m loop cases).
- `corepack pnpm typecheck`, `corepack pnpm lint`, `corepack pnpm format:check`
  pass.
- No haversine or point-to-segment distance implementation remains outside
  `packages/shared/src/geometry/` (grep for `6_371_000` and `Math.asin`).
- No duplicated tolerance literal (30/100/150 m) remains in the server domain or
  the admin detour store where a shared constant exists.

## Progress

- 2027-01-01: Plan created on `feat/shared-geometry-truth`; scope, unified
  tolerances, shared rule shapes, test ownership and workflow agreed in
  grilling rounds 1–2.
- 2027-01-01: T001-T005 complete: canonical tolerances, shared distance/rule
  modules and 42 colocated geometry tests; shared suite 64 tests green.
- 2027-01-01: T006-T008 complete: server derive/validation rewired onto shared
  geometry (150 m loop close, shared throwing wrappers) and stop coverage
  enforced on direction write; server unit suite 189 tests green.
- 2027-01-01: T010-T014 complete: admin re-export hub removed, detour store on
  shared distances/30 m constant, save rules map shared results to the existing
  refusal codes, importers point at `@komyuter/shared`; admin suite 93 files /
  849 tests green, typecheck green.
- 2027-01-01: T009, T015 complete: server unit 189 tests green, full server
  suite 38 files / 363 passed (1 skipped) with compose Postgres; the stop-identity
  integration fixture now draws a polyline through every stop vertex; docs and
  roadmap refreshed.
- 2027-01-01: T016 complete: shared, admin and server gates green, typecheck and
  formatting pass, branch pushed and PR #125 opened to `dev`.
- 2027-01-01: Redesigned in `ce2fac9` (GeometryIssue rules, point-to-path coverage, command-only
  geometry writes + derived validation, dataset-import validation, explicit detour loop state);
  ADR-0036 records the policy; redesign Mode C audit SOUND in `ca770c6`; Save Cycle detour
  verification gap covered in `de93941`.
