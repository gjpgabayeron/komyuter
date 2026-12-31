---
status: completed
date: 2026-12-31
---

# Save Cycle extraction implementation plan

## Objective

Move the Save Cycle out of `RouteWorkspaceProvider` so that the save rules — refusal
validation, the ordered half sequence (detour → restriction → direction → metadata), base
version threading, ownership checks, and conflict re-base — live in one plain-TypeScript
module whose interface is the test surface. The provider becomes the adapter that binds
hooks, toasts, dialogs, cache patches and draft clearing. The behaviour the admin sees does
not change. Recorded in `docs/ROADMAP.md` §Architecture review recommendations, candidate 1
(Strong); governed by ADR-0020 (versioned save and conflict re-base) and ADR-0031 (stable
stop ids).

## Scope and non-scope

- In scope: the Save Cycle module at
  `apps/admin/src/features/routes/workspace/saveCycle/`, its unit tests, the provider adapter
  that delegates to it, and the metadata helpers the cycle owns (`isRouteMetaDirty`,
  `routeMetaPatch`).
- Non-scope: draft persistence and debounce, the URL mirror, history patching, `beforeunload`,
  the leave/navigation guards, the conflict resolver dialog and `beginResolution` merge logic
  (they stay in the provider), the Esc/editing-session rules (candidate 5), merging
  `useDetourSave` / `useRestrictionSave` themselves (candidate 7), and shrinking the
  `RouteWorkspaceValue` context interface.

## Approach summary

A stateless module: `runSaveCycle(snapshot, ports)` accepts an explicit snapshot of the
workspace state (store state, route query, start base versions, dirty flags) and injected
ports (live store read, snap resolution, the two child saves, direction persist, metadata
persist, direction-conflict resolution, a warning-state sink), and returns one discriminated
`SaveOutcome` (`saved | adopted | refused | conflict | superseded | deleted`) carrying the
next base values for the provider to write into its existing refs. Refusals are codes; toast
copy and `offerReload` stay in the provider. The module retries a clean-merge direction
conflict once through its resolution port. `index.ts` is the public interface; `rules.ts`
holds pure validation/payload/metadata helpers; `cycle.ts` holds orchestration. The provider
keeps its refs, context value and every other effect, and implements the ports as thin
adapters over the existing hooks and store.

## Phases and tasks

### Phase 1: Module and its tests

Entry criteria: the extraction decisions are agreed (grilling rounds 1–2).

Exit criteria: the Save Cycle module exists with unit tests that run in the node environment
without jsdom and cover refusal codes, half ordering, ownership loss, conflict re-base,
adoption and the single retry.

- [x] T001 Add the public interface and types — `apps/admin/src/features/routes/workspace/saveCycle/index.ts`
- [x] T002 Add pure rules: refusal derivation, direction payload build, `isRouteMetaDirty` and `routeMetaPatch` — `apps/admin/src/features/routes/workspace/saveCycle/rules.ts`
- [x] T003 Add the cycle orchestration and retry-once conflict loop — `apps/admin/src/features/routes/workspace/saveCycle/cycle.ts`
- [x] T004 [P] Add unit tests hitting the interface with fakes — `apps/admin/src/tests/save-cycle.test.ts`

### Phase 2: Provider adapter

Entry criteria: Phase 1 unit tests pass.

Exit criteria: `RouteWorkspaceProvider` delegates `savePlot` and `saveAll` to the module
through ports, keeps its context value and all other behaviour unchanged, and the existing
admin suite is green without rewriting the harness tests.

- [x] T005 Replace provider `savePlot` with the direction port and outcome mapping — `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx`
- [x] T006 Replace provider `saveAll` with `runSaveCycle`, ports and outcome application — `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx`
- [x] T007 Import `isRouteMetaDirty` / `routeMetaPatch` from the module — `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx`

### Phase 3: Records and verification

Entry criteria: Phase 2 adapter is green.

Exit criteria: the roadmap links this plan, formatting and typecheck pass, and the full admin
suite is green.

- [x] T008 Link this plan from the roadmap candidate entry — `docs/ROADMAP.md`
- [x] T009 Run prettier, lint, typecheck and the admin suite (see Verification)

## Dependencies and blockers

- The `chore/roadmap-architecture-review` PR (#123) carries the roadmap section this plan
  links to; this branch is cut from it.
- No server change is required: the API contract, ports and payloads stay identical.

## Risks

| Risk                                                       | Likelihood | Impact | Mitigation                                                                                  |
| ---------------------------------------------------------- | ---------- | ------ | ------------------------------------------------------------------------------------------- |
| Behaviour drift hidden by a passing refactor               | Medium     | High   | Existing harness tests stay untouched as regression pinning; new module tests pin each rule |
| Ownership or base-version threading regressed in `saveAll` | Medium     | High   | Ownership token and base values passed explicitly in snapshot/outcome; tests per half       |
| Outcome mapping loses a toast or conflict branch           | Medium     | Medium | Provider adapter maps every outcome and refusal code to today's copy, branch by branch      |

## Rollout and rollback

Not applicable: a client-side refactor with no API, schema or stored-data change. The
rollback is `git revert` of the merge; no migration or release step is involved.

## Verification and definition of done

- `corepack pnpm --filter admin test` — the full admin suite (713 existing tests plus the new
  Save Cycle unit tests) is green.
- `corepack pnpm typecheck` and `corepack pnpm lint` pass.
- `corepack pnpm exec prettier --check` on changed files passes.
- The module's unit tests run in the default node environment with no jsdom directive and
  cover: each refusal code, detour → restriction → direction → metadata ordering, ownership
  loss → `superseded`, child and metadata conflict re-base, base-direction adoption, the
  one-time clean-merge retry, and the conflict outcome shapes.
- `RouteWorkspaceProvider` keeps its context interface and the workspace harness tests are
  not rewritten.

## Progress

- 2026-12-31: Plan created; roadmap candidate 1 links this plan (T008).
- 2026-12-31: T001-T009 complete: Save Cycle module, provider adapter, 17 unit tests; full admin suite 93 files / 852 tests green; typecheck and lint pass.
- 2027-01-01: Completed; follow-up interface redesign recorded in
  [`save-cycle-controller-redesign.md`](save-cycle-controller-redesign.md).
