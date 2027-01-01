# ADR-0036: Shared geometry rules, tolerances and validation policy (DECIDED)

- **Status**: Decided — implemented
- **Date**: 2027-01-01
- **Supersedes**: the implicit per-layer tolerance/path-validity copies described in ADR-0028 §8

## Context

ADR-0028 §8 requires validation to be explicit and shared between save and
publish. Before this decision the server reimplemented distances in
`apps/server/src/domain/derive.ts` and `validation.ts`, while the admin kept
its own endpoint and stop-coverage wrappers and several tolerance literals.
The copies drifted: the 100 m endpoint rule, the 150 m loop-close rule, the
30 m detour on-line rule and the coverage rule were interpreted differently
by layer, and the admin detour save gate could accept geometry the server
rejected.

The branch also needed one explicit answer for stop coverage: a stop on the
middle of a long straight segment is on the path even when no vertex lies
within the tolerance.

## Decision

1. **One geometry rule module.** `packages/shared/src/geometry/` owns the
   canonical tolerances (`ENDPOINT_TOLERANCE_METERS = 100`,
   `DETOUR_ON_LINE_TOLERANCE_METERS = 30`,
   `LOOP_CLOSE_TOLERANCE_METERS = 150`,
   `STOP_COVERAGE_TOLERANCE_METERS = 150`), the math (`coords.ts`) and the
   path/detour rules (`path.ts`). The server validation, server derive and
   admin save preflight consume these functions directly; no layer keeps a
   second tolerance literal or a private copy of a rule.
2. **Structured outcomes with one check order.** Rules return
   `GeometryCheck` — `{ ok: true }` or
   `{ ok: false; issue: GeometryIssue }` where `GeometryIssue.code` is from
   the stable `GeometryIssueCode` union (`PATH_INSUFFICIENT_STOPS`,
   `PATH_START_MISMATCH`, `PATH_END_MISMATCH`, `PATH_STOP_UNCOVERED`,
   `PATH_STOP_ORDER_MISMATCH`, `DETOUR_ENTRY_OFF_BASE`,
   `DETOUR_EXIT_OFF_BASE`, `DETOUR_START_MISMATCH`,
   `DETOUR_END_MISMATCH`, `DETOUR_DEGENERATE`). `checkPathGeometry` checks
   endpoints before coverage; `checkDetourGeometry` checks entry on base,
   exit on base, loop start, loop end, then non-degeneracy. Callers translate
   codes to their own copy/transport errors; they never re-derive the
   decision.
3. **Stop coverage is point-to-path.** `checkPathCoverage` measures each
   stop against the polyline with `distanceToPolylineMeters` (point-to-
   segment, tolerance 150 m), not against the nearest vertex.
4. **Derived return validation.** `buildDerivedReturn` keeps the 150 m
   loop-close detection for stop rotation, but rotates the reversed stop
   list only when the candidate return satisfies the shared 100 m endpoint
   rule; otherwise it keeps the unrotated reversed order. The server
   validates the derived return body with `checkPathGeometry` before
   persisting it, so a valid base always yields a valid derived return.
5. **Command-only geometry writes.** A plotted direction's geometry is
   written through one validation path that validates the base, derives the
   return, validates the derived return and persists both atomically. `PUT
/api/admin/directions/:id` with `base_polyline` and omitted `stops` is
   rejected in every case (including legacy no-stop directions); metadata
   patches remain allowed. The legacy `POST` without stops remains as the
   explicit single-direction create path.
6. **Imported geometry is validated, never silently bypassed.** Dataset
   import validates every direction with at least one stop and every detour
   using the same shared rules and refuses with `invalid-geometry` plus
   row-level paths and issue codes.
7. **Detour loop building is an explicit state.** The admin detour store
   models the loop as `none | building | ready | error` keyed by the current
   entry/exit/stop keys. A stale loop is never presented as ready; save
   requires a `ready` loop matching the current pair and applies the shared
   `checkDetourGeometry` rule. Placement uses the same shared anchor rule
   (inclusive 30 m degenerate boundary). Restoring an undo/redo snapshot follows the same
   contract: a restored `building` state resumes the rebuild, and the warning for an
   `error` state is derived from the restored loop state, so undo/redo cannot leave a
   stuck building state or a stale warning.
8. **Render heuristics stay out of shared policy.** The 60 m highlight,
   20 m overlap heuristic, POI cluster radius, flat-earth display offsets and
   0.005° snapping tolerance remain clearly admin-side display helpers; they
   are not validation truth.

## Consequences

- Server save-time and admin save-time decisions agree for the same input;
  the shared parity fixture corpus exercises path and detour rules across
  shared, server and admin.
- The server owns geometry truth; the admin keeps only ephemeral interaction
  state (pending snap, loop-building status, render helpers).
- Changing a tolerance or a check order is a one-file change in
  `packages/shared/src/geometry/`, reviewed against the parity fixtures and
  both suites.
- No database-level geometry validation, tolerance UI or environment
  override was added; the validation remains in-process at every write
  boundary.
