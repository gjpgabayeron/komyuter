---
status: completed
date: 2027-01-01
---

# Save Cycle controller redesign implementation plan

## Objective

Reshape the Save Cycle extracted by
[`docs/plans/save-cycle-extraction.md`](save-cycle-extraction.md) into a stateful controller with
one outcome shape, so partial success cannot be lost and the base versions stop travelling
between the module and the provider. This follows the 2027-01-01 audit
(`docs/audits/2027-01-01-save-cycle-state-machine-audit.md`), which fixed the immediate defects
but recorded that the interface (12-field snapshot, 9 ports, 6 outcome kinds plus flags and a
rebase bag) was wider than the behaviour needs. Governed still by ADR-0020 (versioned save and
conflict re-base) and ADR-0031 (stable stop ids). The admin-visible behaviour does not change.

## Scope and non-scope

- In scope: `apps/admin/src/features/routes/workspace/saveCycle/` — replace `runSaveCycle` and
  its types with a `SaveCycle` controller; migrate the provider's base refs into it; collapse
  the provider's outcome adapter to one `applied` + `status` shape; controller and adapter
  tests.
- Non-scope: `rules.ts` validation and metadata patches (kept as-is), refusal toast copy,
  `beginResolution` / `applyMerged`, draft storage, the child save hooks (candidate 7),
  `RouteWorkspaceValue` and the workspace UI, server code.

## Approach summary

`SaveCycleDeps` groups the dependencies (store, direction, metadata, children, conflict
resolution, warnings) instead of nine flat ports. A `SaveCycle` class owns the base versions,
seed key and metadata version; the provider calls `seed()` / `reset()` / `adopt()` at its
existing transition points and reads `currentBase()` where the draft subscription needs it.
`save()` runs detour → restriction → direction → metadata internally, capturing one ownership
token and updating its own base as it goes. Every ending returns the same envelope:
`{ status, reason?, applied, next? }` — `applied` holds what already persisted (a saved
Direction, written or adopted metadata), so partial success is one concept rather than an
optional field on three failure branches. The provider applies `applied` once, adopts `next`,
then switches on `status` for toasts, dialogs and the conflict plate. Multi-save sequences
(conflict → re-base → save again) become natural controller tests.

## Phases and tasks

### Phase 1: Controller module and tests

Entry criteria: extraction plan `completed`; working tree clean at `c9bcd46`.

Exit criteria: `SaveCycle` controller and deps replace the snapshot/ports/outcome types;
`rules.ts` unchanged; controller node tests cover refusals, ordering, ownership, conflict
re-base, adoption, retry-once, and a multi-save sequence.

- [x] T001 Define `SaveCycleDeps`, `SaveOutcome` envelope and the controller type — `apps/admin/src/features/routes/workspace/saveCycle/index.ts`
- [x] T002 Implement the `SaveCycle` controller with owned base state and `save()` — `apps/admin/src/features/routes/workspace/saveCycle/cycle.ts`
- [x] T003 Rewrite the node tests against the controller, adding a multi-save re-base case — `apps/admin/src/tests/save-cycle.test.ts`

### Phase 2: Provider adapter migration

Entry criteria: Phase 1 tests pass.

Exit criteria: the provider constructs and seeds one controller per workspace, its base refs
move into the controller, `applySaveOutcome` applies `applied` once and switches on `status`,
and the existing workspace harness tests stay green without rewrite.

- [x] T004 Move the provider base refs and their ~8 call sites into the controller — `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx`
- [x] T005 Replace `applySaveOutcome` / `applySavedDirection` with the single-shape adapter — `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx`
- [x] T006 Record progress and check the plan tasks — `docs/plans/save-cycle-controller-redesign.md`

### Phase 3: Local verification

Entry criteria: Phase 2 adapter is green.

Exit criteria: typecheck, lint, prettier and the full admin suite pass locally.

- [x] T007 Run admin `tsc --noEmit`, eslint, prettier and the admin suite (see Verification)

## Dependencies and blockers

- Cut from `c9bcd46` on `feat/save-cycle-extraction`; the prior extraction plan and the
  2027-01-01 audit remain as records.
- No server or API change: payloads, ports and the route workspace context are identical.

## Risks

| Risk                                                               | Likelihood | Impact | Mitigation                                                                                          |
| ------------------------------------------------------------------ | ---------- | ------ | --------------------------------------------------------------------------------------------------- |
| Base-ref migration misses one of the ~8 transition sites           | Medium     | High   | Existing 856-test admin suite pins behaviour; each site maps to a controller call; review diff      |
| Deferred effects applied after a route visit change                | Medium     | High   | Controller owns the ownership token; `applied` effects only produced while owned; adapter re-checks |
| Outcome envelope loses a refusal or conflict branch during rewrite | Medium     | Medium | Refusal codes and toast copy stay verbatim; controller tests pin each ending                        |

## Rollout and rollback

Not applicable: a client-side refactor with no API, schema or stored-data change. Rollback is
reverting the local refactor commit; no migration or release step is involved.

## Verification and definition of done

- `corepack pnpm --filter admin exec tsc --noEmit` exits 0.
- `corepack pnpm --filter admin test` — full admin suite green (≥856 tests).
- `corepack pnpm exec eslint <changed files>` — 0 errors.
- `corepack pnpm exec prettier --check <changed files>` — clean.
- Controller tests cover every outcome status, partial success (`applied.direction` with a
  metadata conflict/refusal), refusal codes, ordering, ownership loss, adoption, retry-once,
  and a multi-save sequence after a re-base.
- `RouteWorkspaceValue` and workspace harness tests unchanged.

## Progress

- 2027-01-01: T001-T007 complete: controller module, provider adapter, 22 controller/rules tests; full admin suite 93 files / 858 tests green; typecheck, eslint and prettier pass.
- 2027-01-01: Completed; audited in
  [`2027-01-01-save-cycle-controller-state-machine-audit.md`](../audits/2027-01-01-save-cycle-controller-state-machine-audit.md)
  (SOUND within audited scope and evidence after one fix cycle).
