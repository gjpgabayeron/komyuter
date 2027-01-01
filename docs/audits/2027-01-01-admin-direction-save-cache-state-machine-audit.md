---
status: completed
date: 2027-01-01
---

# Admin direction-save wire-cache state machine audit

> **Overall result: CONDITIONAL**
> Findings: 0 critical · 0 high · 3 medium · 1 low · 0 info

## Audit scope and method

- Machine audited: **Admin direction-save wire-cache lifecycle** — the implicit state
  machine connecting the admin's direction-save payload types, the server's two POST /
  two PUT response branches, and the cache projection performed by
  `useSaveDirectionMutation` / `useReplaceDirectionMutation` and `patchRouteFromSave`.
  Form: flag/response-driven implicit machine over request variants, wire responses and
  React Query cache projection.
- Audit unit: the coupled admin wire-contract and cache-projection state around the
  branch's one-wire-contract change. The branch touched 29 files; all were inventoried.
  Only the admin cache/save code carries an implicit state machine; shared schemas and
  types are static declarations, server handlers are request-scoped projections over the
  pre-existing versioned-write lifecycle, and docs/tests are records. The audited unit is
  therefore the admin direction-save wire-cache machine, with the server direction
  handlers and shared response schemas as contract evidence.
- Boundary — included:
  - `apps/admin/src/features/routes/routesApi.ts` (wire payload/response type aliases and
    direction save/replace functions);
  - `apps/admin/src/features/routes/routeCache.ts` (direction-save cache projection and
    metadata cache projection);
  - `apps/admin/src/features/routes/useRouteQueries.ts` (direction save/replace and route
    mutation hooks that invoke cache projections);
  - `apps/admin/src/features/detours/useDetourSave.ts` (branch-touched create response
    warning handling);
  - `apps/admin/src/features/routes/workspace/saveCycle/index.ts`,
    `rules.ts`, `RouteWorkspaceProvider` callback types that feed `saveDirection` /
    `replaceDirection`;
  - `apps/admin/src/features/detours/target.ts`, `fares/api.ts` (branch-touched
    type-only consumers);
  - tests touching the above, chiefly
    `apps/admin/src/tests/directionCache.test.tsx` and
    `apps/admin/src/tests/overviewCache.test.ts`.
- Boundary — excluded: internals of the already-audited Save Cycle controller
  (`docs/audits/2027-01-01-save-cycle-controller-state-machine-audit.md`), workspace
  conflict-resolution merge logic, shared geometry/detour editor state
  (`docs/audits/2027-01-01-shared-geometry-redesign-state-machine-audit.md`), the
  pre-existing server versioned-write state machine, admin page/UI presentation state,
  auth, mobile, export. Those are cited only where the audited machine crosses them.
- External dependencies: server direction handlers
  (`apps/server/src/api/directions.ts`), shared wire schemas
  (`packages/shared/src/schemas/domain.ts`), React Query cache and `refreshOverviewCache`,
  localStorage overview mirror.
- Source-of-truth hierarchy used: project decisions (`docs/adr/0037-one-wire-contract.md`,
  `docs/adr/0020-concurrent-plotting-safety.md`, `docs/adr/0011-*.md`, `docs/plans/one-wire-contract.md`)
  > shared schemas and server runtime wire responses > admin code and tests > test names and
  > comments. Inferred elements are labelled in the reconstruction.
- Mode: **C — Audit + Document + Fix** (selected at audit start).
- Verification baseline (recorded before any fix; HEAD `7633ec3`, working tree clean):
  - `git status --short` → clean.
  - `corepack pnpm --filter @komyuter/shared test` → 5 files / 95 tests passed.
  - `corepack pnpm --filter admin test` → 94 files / 876 tests passed.
  - `corepack pnpm --filter admin exec tsc --noEmit` → exit 0.
  - `corepack pnpm --filter server exec tsc --noEmit` → exit 0.
  - `corepack pnpm --filter server test` → 40 files passed, 382 passed / 1 skipped (383), exit 0.
  - Note: the local corepack wrapper prints `$ vitest run` to stderr, which made some
    PowerShell pipelines surface an exit-code warning even when Vitest reported all tests
    passing; the underlying test runs completed with the counts above.
- Commit authorization: the repository's established workflow for this branch is one
  conventional commit per verified phase/cycle by the agent; cycle commits (document state
  plus that cycle's fixes) are authorized under Mode C and follow commitlint's
  `type(scope): description` convention.
- Searched: every file in `git diff --name-status origin/dev...HEAD`; the included admin
  files in full; server direction/detour branch ranges; shared schema definitions and
  tests; the three branch-added/modified test suites and the direction cache tests.
- Not searched: unrelated admin features, server auth/accounts/export/mobile code,
  runtime database rows, or the full bodies of prior-audit machines outside their cited
  interfaces.

## Reconstructed state machine

### Admin direction-save wire-cache lifecycle

The machine is implicit in the union of three request paths, two response-variant sets and
the cache projection hook. The admin declares only the plotted save/replace signatures
(`DirectionSaveResult`), while the server also exposes legacy non-plotted create and
metadata-only update branches on the same endpoints.

```mermaid
stateDiagram-v2
    [*] --> Idle

    Idle --> AwaitingPlotted: saveDirection [stops.length > 0] or replaceDirection [stops.length > 0 and base_polyline]
    Idle --> AwaitingNonPlotted: saveDirection [stops omitted]
    Idle --> AwaitingMetadata: replaceDirection [stops omitted and base_polyline omitted]
    Idle --> RejectedRequest: saveDirection/replaceDirection [stops empty or base_polyline missing] / server 4xx

    AwaitingPlotted --> PlottedCommitted: 200/201 DirectionSaveResult / patchRouteFromSave, refreshOverviewCache, invalidate directions
    AwaitingPlotted --> RejectedRequest: HTTP error / VERSION_CONFLICT / no cache patch
    AwaitingNonPlotted --> LegacyCreateResponse: 201 DirectionCreateResult [no version, no return_direction]
    AwaitingNonPlotted --> RejectedRequest: 4xx [empty stops etc.]
    AwaitingMetadata --> MetadataResponse: 200 DirectionUpdateResult or null [no return_direction]
    AwaitingMetadata --> RejectedRequest: 4xx / VERSION_CONFLICT

    LegacyCreateResponse --> RuntimeFailure: onSuccess typed DirectionSaveResult / cached detail or overview present
    LegacyCreateResponse --> PartialCommitNoCrash: onSuccess / neither cached detail nor overview present
    MetadataResponse --> RuntimeFailure: onSuccess typed DirectionSaveResult / result null or cached detail or overview present
    MetadataResponse --> PartialCommitNoCrash: onSuccess / non-null result and neither cached detail nor overview present

    PlottedCommitted --> [*]
    RuntimeFailure --> [*]
    PartialCommitNoCrash --> [*]
    RejectedRequest --> [*]
```

Legend: `RuntimeFailure` is a thrown `TypeError` inside the mutation's `onSuccess`;
`PartialCommitNoCrash` clears the overview mirror and invalidates the directions list but
does not patch any cached detail/overview (and, for the legacy create, cannot supply the
missing version). The nominal admin UI path always produces a plotted request, so
`LegacyCreateResponse` and `MetadataResponse` are only reachable through the exported API
surface or future callers that follow the widened payload types.

### Transition table

| From                                                                       | Event [guard]                                                                                                                     | To                   | Actions / effects                                                                                                                                                                                                                                                                                                                                                                         | Evidence                                                                                                                                                                  | Certainty                                                                                                   |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Idle                                                                       | `saveDirection(payload)` [`payload.stops` non-empty]                                                                              | AwaitingPlotted      | POST `/routes/:routeId/directions`; server validates plotted payload in one transaction; response 201 `DirectionSaveResult`                                                                                                                                                                                                                                                               | `apps/admin/src/features/routes/routesApi.ts:163-172`; `apps/admin/src/features/routes/workspace/saveCycle/rules.ts:144-152`; `apps/server/src/api/directions.ts:630-670` | Confirmed                                                                                                   |
| Idle                                                                       | `saveDirection(payload)` [`stops` omitted]                                                                                        | AwaitingNonPlotted   | POST enters legacy insert branch; returns `DirectionCreateResult` with no `version`, no `return_direction`                                                                                                                                                                                                                                                                                | `apps/server/src/api/directions.ts:673-716`; `packages/shared/src/schemas/domain.ts:174-178`                                                                              | Confirmed; reachable only through the exported API type (`routesApi.ts:64`), not the current workspace path |
| Idle                                                                       | `saveDirection(payload)` [`stops: []`]                                                                                            | RejectedRequest      | Server 422 `Direction must have a non-empty stop list`; no `onSuccess`, no cache projection                                                                                                                                                                                                                                                                                               | `apps/server/src/api/directions.ts:630-632`                                                                                                                               | Confirmed                                                                                                   |
| Idle                                                                       | `replaceDirection(payload)` [`stops` non-empty and `base_polyline` present]                                                       | AwaitingPlotted      | PUT plotted branch; validates payload; returns `DirectionSaveResult`                                                                                                                                                                                                                                                                                                                      | `apps/admin/src/features/routes/routesApi.ts:175-184`; `apps/server/src/api/directions.ts:777-808`                                                                        | Confirmed                                                                                                   |
| Idle                                                                       | `replaceDirection(payload)` [`stops` omitted and `base_polyline` omitted]                                                         | AwaitingMetadata     | PUT metadata-only branch; updates label/origin/destination/is_active and returns full `DirectionUpdateResult` or `null` (no `return_direction`)                                                                                                                                                                                                                                           | `apps/server/src/api/directions.ts:819-864`; `packages/shared/src/schemas/domain.ts:180-183`                                                                              | Confirmed; reachable only through exported API type (`routesApi.ts:67`), not the current workspace path     |
| Idle                                                                       | `replaceDirection(payload)` [`stops` present without `base_polyline`, or `base_polyline` present without `stops`, or `stops: []`] | RejectedRequest      | Server 422 validation; no `onSuccess`, no cache projection                                                                                                                                                                                                                                                                                                                                | `apps/server/src/api/directions.ts:773-783,813-817`                                                                                                                       | Confirmed                                                                                                   |
| Idle                                                                       | `saveDirection`/`replaceDirection` success response is 4xx/409                                                                    | RejectedRequest      | Hook has no `onSuccess` patch; save cycle surfaces conflict/refusal                                                                                                                                                                                                                                                                                                                       | `apps/admin/src/features/routes/useRouteQueries.ts:205-241`; prior Save Cycle audit                                                                                       | Confirmed                                                                                                   |
| AwaitingPlotted                                                            | 200/201 `DirectionSaveResult`                                                                                                     | PlottedCommitted     | `patchRouteFromSave`: if detail cached, replace directions with `[toDirection(result), toDirection(result.return_direction)]` (base/return child lists set to `[]`); if overview cached, update `base_polyline`, `return_polyline`, `stops: result.stops`; `refreshOverviewCache` clears localStorage mirror and invalidates overview; invalidate `routeKeys.directions(result.route_id)` | `apps/admin/src/features/routes/useRouteQueries.ts:205-241`; `apps/admin/src/features/routes/routeCache.ts:24-81`                                                         | Confirmed                                                                                                   |
| AwaitingNonPlotted                                                         | 201 `DirectionCreateResult`                                                                                                       | LegacyCreateResponse | Response lacks `version` and `return_direction`; TypeScript still treats it as `DirectionSaveResult` because `CreateDirectionPayload` allows omitted stops                                                                                                                                                                                                                                | `apps/admin/src/features/routes/routesApi.ts:64,163-172`; `apps/admin/src/features/routes/useRouteQueries.ts:210-219`                                                     | Confirmed; defect recorded below                                                                            |
| AwaitingMetadata                                                           | 200 `DirectionUpdateResult` / `null`                                                                                              | MetadataResponse     | Response lacks `return_direction`; TypeScript treats it as `DirectionSaveResult` because `ReplaceDirectionPayload` allows metadata-only payload                                                                                                                                                                                                                                           | `apps/admin/src/features/routes/routesApi.ts:67,175-184`; `apps/server/src/api/directions.ts:861-864`                                                                     | Confirmed; defect recorded below                                                                            |
| LegacyCreateResponse                                                       | `onSuccess(result)` [cached detail or overview exists]                                                                            | RuntimeFailure       | `patchRouteFromSave` dereferences `result.return_direction` in `toDirection`/overview patch → `TypeError`; no consistent cache projection                                                                                                                                                                                                                                                 | `apps/admin/src/features/routes/routeCache.ts:54-80`; `apps/admin/src/features/routes/useRouteQueries.ts:210-218`                                                         | Confirmed                                                                                                   |
| LegacyCreateResponse                                                       | `onSuccess(result)` [neither cache exists]                                                                                        | PartialCommitNoCrash | Cache updaters skip missing cache; overview mirror cleared and directions list invalidated; response still lacks version for any future detail patch                                                                                                                                                                                                                                      | `apps/admin/src/features/routes/routeCache.ts:55-80`; `apps/admin/src/features/routes/useRouteQueries.ts:210-218`                                                         | Confirmed                                                                                                   |
| MetadataResponse                                                           | `onSuccess(result)` [result `null` or cached detail/overview exists]                                                              | RuntimeFailure       | `result.route_id` or `result.return_direction` dereference throws; no consistent cache projection                                                                                                                                                                                                                                                                                         | `apps/admin/src/features/routes/routeCache.ts:54-80`; `apps/server/src/api/directions.ts:861-864`                                                                         | Confirmed                                                                                                   |
| MetadataResponse                                                           | `onSuccess(result)` [non-null and neither cache exists]                                                                           | PartialCommitNoCrash | Cache updaters skip missing cache; mirror/list invalidation only; full detail children not projected                                                                                                                                                                                                                                                                                      | `apps/admin/src/features/routes/routeCache.ts:55-80`; `apps/admin/src/features/routes/useRouteQueries.ts:210-218`                                                         | Confirmed                                                                                                   |
| PlottedCommitted / PartialCommitNoCrash / RuntimeFailure / RejectedRequest | —                                                                                                                                 | [*]                  | Terminal for one mutation lifecycle                                                                                                                                                                                                                                                                                                                                                       | —                                                                                                                                                                         | Inferred (implicit machine)                                                                                 |

### Other touched cache-projection commands checked

These are stateless projection helpers invoked by mutation `onSuccess` hooks, not
independent state machines. They were checked against the same wire contract:

- `patchRouteMeta` (route metadata `PUT` → `Route` without `direction_count`): detail and
  overview fields are updated by route id; list row merge `{ ...row, ...route }` preserves
  the cached `direction_count` (`routeCache.ts:85-128`; server response contract
  `packages/shared/src/schemas/domain.ts:191-198`). PASS.
- `patchRouteCreated` / `patchRouteDeleted`: list/overview/detail cache transitions remain
  consistent with the shared overview full-stop array and deletion purge
  (`routeCache.ts:132-179`); no branch-introduced regression found. PASS.
- `useDirectionsQuery` typed `DirectionSummary[]`; its consumers read only direction
  metadata/base geometry, while stops come from `useDirectionStopsQuery`; `buildDetourTarget`
  takes `DirectionSummary` (`apps/admin/src/features/detours/target.ts`). PASS.
- `useDetourSave` create branch now returns `restrictionWarnings: []`; server POST
  `/directions/:directionId/detours` returns `DetourSaveResult` with `direction_version`
  and no warnings, while PUT returns `DetourUpdateResult` with `restriction_warnings`
  (`useDetourSave.ts:249-262,206-218`; `apps/server/src/api/detours.ts:255-273,418-423`). PASS.
- `saveCycle/index.ts` metadata port `Promise<Route>` / `MetadataApplied.written.updated: Route`
  only participates in the metadata cache path; direction port stays `DirectionSaveResult`
  and the workspace `validateDirectionSave` always supplies `stops`
  (`saveCycle/index.ts:77-81`; `rules.ts:97,144-152`). PASS for current callers; the
  exported payload-type guard is the subject of the findings below.

## Layer verdicts

| Layer             | Verdict | Basis                                                                                                                                                                                                                                                                       |
| ----------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Structural        | PASS    | Request/response/cache states and transitions reconstructed; every state is reachable in the implicit machine; nominal plotted path deterministic; rejection paths have no cache side effects; no trap/dead-end states beyond rejection terminals. Guard gaps are semantic. |
| Semantic / safety | FAIL    | 3 medium findings: exported admin payload types permit server response branches whose shapes do not match the hook's typed `onSuccess` projection; cache projection erases the cached detail's child lists on every plotted save.                                           |
| Verification      | PASS    | Baseline admin/shared/server tests and typechecks green; 1 low finding leaves the direction-cache overview assertion testing the superseded lean-stop projection.                                                                                                           |

## Findings

### Structural findings

None.

### Semantic / safety findings

#### semantic-direction-save-cache-create-unplotted-payload-allowed: Admin create payload type permits the server's legacy non-plotted response

- **Severity**: Medium · **Confidence**: High
- **Evidence**:
  - `apps/admin/src/features/routes/routesApi.ts:64` declares
    `CreateDirectionPayload = z.infer<typeof createDirectionSchema>`; the shared schema
    makes `stops` optional (`packages/shared/src/schemas/domain.ts:324-330`).
  - `saveDirection` always declares `Promise<DirectionSaveResult>`
    (`routesApi.ts:163-172`) and `useSaveDirectionMutation`'s `onSuccess` unconditionally
    calls `patchRouteFromSave(queryClient, result)` (`useRouteQueries.ts:205-219`).
  - `patchRouteFromSave` dereferences `result.return_direction` when patching cached
    detail/overview (`routeCache.ts:54-80`), but the server POST returns
    `DirectionCreateResult` without `version` or `return_direction` when stops are omitted
    (`apps/server/src/api/directions.ts:630-634,673-716`;
    `packages/shared/src/schemas/domain.ts:174-178`).
  - Current workspace preflight always includes `stops` (`rules.ts:144-152`), so the
    invalid event is not exercised by today's UI; it is reachable through the exported
    API/type surface or any future caller.
- **Affected states/events**: `Idle → AwaitingNonPlotted → LegacyCreateResponse →
RuntimeFailure / PartialCommitNoCrash`.
- **Impact**: An accepted request variant produces a response shape the admin's `onSuccess`
  projection cannot handle; if a detail/overview cache is present it throws after the
  server write succeeded, leaving caches inconsistent and the UI without the saved
  direction; without caches it performs a partial commit and loses the version.
- **Recommendation**: Restrict the admin `CreateDirectionPayload` to the plotted contract
  (require `stops` in the type) so the exported save API cannot select the legacy branch;
  keep the server's shared input schema broad for its own legacy API. Add a compile-time
  type guard test if practical.

#### semantic-direction-save-cache-replace-metadata-payload-allowed: Admin replace payload type permits the server's metadata-only response

- **Severity**: Medium · **Confidence**: High
- **Evidence**:
  - `apps/admin/src/features/routes/routesApi.ts:67` declares
    `ReplaceDirectionPayload = z.infer<typeof updateDirectionSchema>`; the shared schema is
    `createDirectionSchema.partial()` plus optional `is_active`/`base_version`
    (`packages/shared/src/schemas/domain.ts:332-337`), so `stops` and `base_polyline` are
    both optional.
  - `replaceDirection` declares `Promise<DirectionSaveResult>` and
    `useReplaceDirectionMutation.onSuccess` calls `patchRouteFromSave` unconditionally
    (`routesApi.ts:175-184`; `useRouteQueries.ts:226-241`).
  - The server PUT has a metadata-only branch when stops are omitted and returns full
    `DirectionUpdateResult` (or `null`) without `return_direction`
    (`apps/server/src/api/directions.ts:813-864`;
    `packages/shared/src/schemas/domain.ts:180-183`).
  - The current workspace always sends `stops` (`rules.ts:144-152`), so today's UI takes
    the plotted branch; the exported API and type permit the metadata variant.
- **Affected states/events**: `Idle → AwaitingMetadata → MetadataResponse →
RuntimeFailure / PartialCommitNoCrash`.
- **Impact**: A metadata-only replace acknowledged by the server is typed as a plotted save
  result; the cache projection reads `result.return_direction` (or `result.route_id` for a
  `null` response) and throws, or partially commits without projecting the saved detail.
- **Recommendation**: Narrow `ReplaceDirectionPayload` to the plotted replace contract
  (`base_polyline` and `stops` required; `base_version` as already required by the server
  handler at runtime), leaving the metadata-only PUT and the `directionUpdateResultSchema`
  available to any future dedicated admin metadata path.

#### semantic-direction-save-cache-cached-child-lists-erased: Plotted save overwrites cached direction children with empty arrays

- **Severity**: Medium · **Confidence**: High
- **Evidence**:
  - `toDirection` sets `detours: []` and `restrictions: []` for both the base and derived
    return direction (`apps/admin/src/features/routes/routeCache.ts:24-46`).
  - `patchRouteFromSave` replaces the cached `RouteDetail.directions` with those two
    projected directions whenever a detail cache exists (`routeCache.ts:55-64`).
  - The shared cached detail type is `directionDetailSchema`, whose `detours` and
    `restrictions` arrays are the server's real child lists
    (`packages/shared/src/schemas/domain.ts:154-159`); `GET /routes/:routeId` produces full
    `DirectionDetail[]` from `loadDirectionFull` (`apps/server/src/api/routes.ts` detail
    handler; wire-contract test `apps/server/tests/integration/wire-contract.test.ts`).
  - No current admin reader consumes `direction.detours` / `direction.restrictions`
    (separate queries own those lists), which is why the data loss is not visible in the
    UI today, but the cache no longer matches the server state or its own strict type
    contract after every save.
- **Affected states/events**: `AwaitingPlotted → PlottedCommitted` (`patchRouteFromSave`
  detail-cache transition).
- **Impact**: Latent cache-state corruption: any consumer that later reads the cached
  `RouteDetail` as a full aggregate (or a cache comparison/test) sees empty child arrays
  for every saved direction, and the lost lists cannot be recovered without refetching the
  route detail. All saves pay this divergence even when the server preserved detours and
  restrictions.
- **Recommendation**: Preserve cached children by `direction_id` when patching detail
  (carry `current.directions` children into the projected base/return), or explicitly mark
  the patch as a summary-only projection if a stricter split is designed; update the cache
  test to cover preservation.

### Verification findings

#### verification-direction-save-cache-lean-stop-test-wave-through: Direction-cache test still asserts the retired lean-stop overview contract

- **Severity**: Low · **Confidence**: High
- **Evidence**:
  - `apps/admin/src/tests/directionCache.test.tsx:210-262` is named "patches the overview
    entry's polylines and lean stops..." and asserts the overview stop keys are exactly
    `location`, `name`, `stop_id`, `type` (lines 251-258).
  - Its fake stops contain only those four fields and are cast
    (`as unknown as DirectionSaveResult["stops"]` at lines 131-138, 148-156); `saveResult`
    also omits `stops` and `return_direction` (lines 37-58).
  - The branch changed the shared overview contract to full `stopSchema[]`
    (`packages/shared/src/schemas/domain.ts`, `overviewRouteSchema`) and `routeCache.ts`
    now stores full `result.stops`; the wire-contract integration test verifies full stops.
    Because the fixture is lean, the admin test passes without proving the new projection;
    its assertion would fail if the fixture were upgraded to a real full `Stop`.
  - `routeCache.patchRouteFromSave` has no test asserting preservation of direction child
    lists (the finding above) and no test of full stop field propagation beyond keys.
- **Affected states/events**: Verification mapping for `AwaitingPlotted → PlottedCommitted`
  overview/detail cache projection.
- **Impact**: Regression of the overview full-stop projection or detail child preservation
  would not be caught by the admin suite; the test's name/comment document obsolete intent.
- **Recommendation**: Upgrade fixtures to complete `Stop` records (typed without unsafe
  casts if feasible), update the test name/comment/assertion to the full-stop contract,
  and add assertions for child-list preservation in the detail cache patch.

## Cross-machine interactions

- **Save Cycle controller ↔ direction-save wire contract**: the controller invokes
  `persistDirection` with a payload guaranteed to contain `stops`
  (`saveCycle/rules.ts:144-152`; `saveCycle/index.ts:77-81`), so the current UI path always
  crosses from `Idle` to `AwaitingPlotted` and never reaches the defective legacy/metadata
  branches. That keeps the findings' user-visible impact latent while the exported API
  types remain unsafe. The controller's own lifecycle was audited separately and remains
  SOUND within its scope; branch changes there are type-only.
- **Server direction versioned-write machine ↔ admin cache**: `PUT`/plotting writes still
  return `DirectionSaveResult` with `version`, `return_direction`, and
  `restriction_warnings` (`apps/server/src/api/directions.ts:665-670,802-807`); the
  overview/wire contract remains the server runtime payload. The legacy non-plotted POST
  still omits `version`, matching issue #127; the admin type guard is the unit boundary
  this audit fixes.
- **Metadata route cache ↔ list count**: server `PUT /api/admin/routes/:routeId` returns a
  route without `direction_count` (`direction_count` exists only on list/create summaries);
  `patchRouteMeta` merges the list row to preserve it (`routeCache.ts:121-127`). No
  regression; this was a branch-conscious guard.
- **Detour create warning path**: branch changed `useDetourSave` to return
  `restrictionWarnings: []` on create; server POST detours returns no warnings while PUT
  does (`apps/server/src/api/detours.ts:255-273,418-423`). Matches the shared
  `DetourSaveResult` / `DetourUpdateResult` split; no finding.
- **Directions list query ↔ consumers**: branch typed the list as `DirectionSummary[]`;
  `useDirectionsQuery` consumers and `buildDetourTarget` read only summary fields; stops
  are fetched via `useDirectionStopsQuery`. No consumer reads direction children from the
  list; no finding.

## Fix loop and re-audit

### Cycle log

| Cycle | Findings addressed                                                                                                                                                                                                                                             | Fixes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Verification                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Commit                                                                                                                                                                                                   |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `semantic-direction-save-cache-create-unplotted-payload-allowed`, `semantic-direction-save-cache-replace-metadata-payload-allowed`, `semantic-direction-save-cache-cached-child-lists-erased`, `verification-direction-save-cache-lean-stop-test-wave-through` | `apps/admin/src/features/routes/routesApi.ts` (plotted save/replace payload types require `stops`, and replace requires `base_polyline`/`base_version`; legacy non-plotted and metadata-only response branches unreachable through typed admin API); `apps/admin/src/features/routes/routeCache.ts` (`toDirection` keeps existing cached detours/restrictions by `direction_id`; `patchRouteFromSave` passes existing direction entries); `apps/admin/src/tests/directionCache.test.tsx` (full typed Stop/DirectionSaveResult fixtures, full Stop overview assertion, new child-list preservation test) | `corepack pnpm --filter admin exec tsc --noEmit` → exit 0; `corepack pnpm --filter admin test` → 94 files / 877 tests passed (baseline 876, +1 new test); `corepack pnpm --filter @komyuter/shared test` → 5 files / 95 tests passed; `corepack pnpm --filter server test` → 40 files passed, 382 passed / 1 skipped (383), exit 0; `corepack pnpm exec eslint <3 changed code files>` → exit 0; `corepack pnpm exec prettier --check <3 changed code files + audit doc>` → exit 0 | Delta re-audit: payload guards reject the two alternate server response variants at compile time; cached child lists survive a save; overview test now exercises full Stop propagation; no new findings. | `69adf14` - `fix(admin): guard admin direction-save wire cache` (one cycle commit: this document plus three changed admin files) |

### Final re-audit

- Loop exit: **SOUND** reached after the full fresh Workflows A–C re-audit over the final
  tree (as-found sections above remain verbatim as the initial snapshot).
- Final rollup: **SOUND within audited scope and evidence** — 0 critical, 0 high,
  0 medium, 0 low open; no residual findings remain.
- Resolved in Cycle 1: `semantic-direction-save-cache-create-unplotted-payload-allowed`,
  `semantic-direction-save-cache-replace-metadata-payload-allowed`,
  `semantic-direction-save-cache-cached-child-lists-erased`,
  `verification-direction-save-cache-lean-stop-test-wave-through`.
- Final-state reconstruction (regenerated): the admin type surface now selects only the
  plotted save/replace contract. `CreateDirectionPayload` requires `stops` and
  `ReplaceDirectionPayload` requires `stops`, `base_polyline` and `base_version`
  (`apps/admin/src/features/routes/routesApi.ts:64-84`); the server's legacy non-plotted
  create and metadata-only update branches therefore no longer form reachable transitions
  through the typed admin API. The plotted-committed path preserves cached detours and
  restrictions by direction id while replacing stops (`routeCache.ts:24-47,51-93`).

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> AwaitingPlotted: saveDirection / replaceDirection [plotted payload type]
    Idle --> RejectedRequest: server 4xx / VERSION_CONFLICT / missing base_version
    AwaitingPlotted --> PlottedCommitted: 201/200 DirectionSaveResult
    AwaitingPlotted --> RejectedRequest: HTTP error / conflict
    PlottedCommitted --> [*]
    RejectedRequest --> [*]
```

| From                               | Event [guard]                                                                | To               | Actions / effects                                                                                                                                        | Evidence                                                                     | Certainty                   |
| ---------------------------------- | ---------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------- |
| Idle                               | `saveDirection(payload)` / `replaceDirection(payload)` typed plotted payload | AwaitingPlotted  | POST plots or PUT plots in one transaction; returns `DirectionSaveResult`                                                                                | `routesApi.ts:64-84,163-184`; `server/src/api/directions.ts:634-670,777-808` | Confirmed                   |
| Idle                               | request fails validation/conflict/HTTP error                                 | RejectedRequest  | hook has no `onSuccess` patch; save cycle surfaces conflict/refusal                                                                                      | `useRouteQueries.ts:205-241`                                                 | Confirmed                   |
| AwaitingPlotted                    | `DirectionSaveResult`                                                        | PlottedCommitted | `patchRouteFromSave` keeps existing cached detours/restrictions per direction id, updates stops and overview; invalidates directions and overview mirror | `routeCache.ts:24-93`; `useRouteQueries.ts:205-241`                          | Confirmed                   |
| PlottedCommitted / RejectedRequest | —                                                                            | [*]              | terminal for one mutation lifecycle                                                                                                                      | —                                                                            | Inferred (implicit machine) |

- Full fresh re-audit over all 29 branch-touched files found no new in-boundary
  findings: the remaining type-only consumers (`target.ts`, `fares/api.ts`,
  `saveCycle/index.ts`, `useDetourSave.ts`), metadata/create/delete cache projections,
  shared strict schemas and server wire producers remain as recorded in the PASS checks
  above and in the server wire-contract integration suite.
- Verification after fixes: `corepack pnpm --filter admin exec tsc --noEmit` exit 0;
  admin 94 files / 877 tests passed; shared 5 files / 95 tests passed; server 40 files,
  382 passed / 1 skipped, exit 0; eslint exit 0 on the 3 changed code files; prettier
  `--check` exit 0 on the 3 code files and this document.

## Coverage and limitations

- Covered all 29 branch-touched files by inventory; audited the only implicit state
  machine in them in depth (admin direction-save wire-cache lifecycle), with contract
  evidence from shared schemas and server handlers. The pre-existing Save Cycle controller,
  shared geometry rule engine and server versioned-write machine were not re-audited; prior
  audits and the branch diff establish their unchanged status where touched.
- Root `pnpm lint` / `pnpm format:check` were not run in the baseline due to the known
  local corepack/global pnpm version mismatch; package-scoped typechecks and tests were run
  and are cited. Post-fix lint/format checks on changed files are recorded in the cycle
  log when available.
- Type-level findings are evidenced by the declared TypeScript aliases and schema
  inference; no runtime negative test was possible without inventing an unsupported admin
  call path. A compile-time guard test is recommended in the fix if the test setup includes
  it.

## Post-audit note — operation-contracts restructure (2027-01-01)

The admin route API and server direction handlers were subsequently restructured into operation
contracts on the dedicated `@komyuter/shared/contracts` subpath (ADR-0038; commits
`df30f4c..5e16b13`, with the required-version fix `e844d05`). Line references in this record
describe its `7633ec3` baseline and remain as historical evidence; the current machine is covered
by `docs/audits/2027-01-01-operation-contracts-direction-save-state-machine-audit.md` (SOUND) and
its post-audit cross-system verification addendum. The Cycle 1 fixes remain in place (admin
exposes only the plotted save/replace contract; cached detours and restrictions survive a save;
the overview test carries full `Stop` fixtures).
