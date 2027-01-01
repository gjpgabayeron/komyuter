---
status: completed
date: 2027-01-01
---

# Admin direction-save operation-contract state machine audit

> **Overall result: CONDITIONAL**
> Findings: 0 critical · 0 high · 1 medium · 1 low · 0 info

## Audit scope and method

- Machine audited: **Admin direction-save operation-contract lifecycle** — the implicit
  state machine connecting the admin operation-contract adapter (`requestOperation`), the
  direction save/replace API wrappers, and the cache projection performed by
  `useSaveDirectionMutation` / `useReplaceDirectionMutation` and `patchRouteFromSave`.
  Form: response-driven implicit machine over request preparation, the axios
  request/response envelope, strict operation-response parsing, and React Query cache
  projection.
- Audit unit: the admin operation-contract and direction-save cache lifecycle after the
  operation-contracts restructure on PR #128. The branch touched 39 files; all were
  inventoried. The shared operation contracts and schemas are static declarations, the
  server direction handlers are request-scoped branch selections over the pre-existing
  versioned-write lifecycle, and the remaining changed files are other endpoint adapters
  or docs/tests. Because the same operation contracts also type the detour and restriction
  admin payloads through `OperationBody`, those request contracts were checked as part of
  the boundary; no additional uncoupled stateful machine was found in the redesign.
- Boundary — included:
  - `apps/admin/src/lib/contracts.ts` (path-parameter interpolation, axios send, strict
    response parsing);
  - `apps/admin/src/features/routes/routesApi.ts` (operation-derived types and direction
    save/replace wrappers);
  - `apps/admin/src/features/routes/routeCache.ts` (direction-save cache projection);
  - `apps/admin/src/features/routes/useRouteQueries.ts` (direction save/replace mutation
    hooks and their `onSuccess` effects);
  - `apps/admin/src/features/detours/useDetourSave.ts` and
    `apps/admin/src/features/restrictions/useRestrictionSave.ts` (typed callers of the
    versioned detour/restriction operations);
  - `packages/shared/src/contracts/{operation,admin}.ts`, `packages/shared/package.json`
    and `packages/shared/src/schemas/domain.ts` (contracts and composed request/response
    schemas);
  - `apps/server/src/api/directions.ts` (branch selection and response parsing for the
    direction POST/PUT contracts), with `detours.ts` and `restrictions.ts` as evidence for
    the versioned-write base-version requirement;
  - admin direction cache tests (`apps/admin/src/tests/directionCache.test.tsx`), shared
    contract tests (`packages/shared/src/contracts/admin.test.ts`) and the server
    contract-driven integration test (`apps/server/tests/integration/wire-contract.test.ts`).
- Boundary — excluded: internals of the already-audited Save Cycle controller
  (`docs/audits/2027-01-01-save-cycle-controller-state-machine-audit.md`), shared
  geometry/detour editor state
  (`docs/audits/2027-01-01-shared-geometry-redesign-state-machine-audit.md`), the payload
  type guard and cache-preservation machine audited in
  `docs/audits/2027-01-01-admin-direction-save-cache-state-machine-audit.md`, the
  pre-existing server versioned-write state machine, other endpoint UI/cache flows,
  Mapbox `snapPreview`, pixel-level UI, auth, accounts, export, mobile and migrations.
  Those are cited only where the audited machine crosses them.
- External dependencies: the shared axios client and its request/response interceptors
  (`apps/admin/src/lib/api.ts`), request-health reporting, React Query caches, the
  overview localStorage mirror, the Save Cycle controller error classifier, server
  direction handlers and `versionedWrite`, shared zod schemas.
- Source-of-truth hierarchy used: project decisions (`docs/adr/0037-one-wire-contract.md`,
  `docs/adr/0038-operation-contracts.md`, `docs/adr/0020-concurrent-plotting-safety.md`,
  `docs/plans/one-wire-contract.md`, and the prior accepted audits) > shared operation
  contracts and schemas plus server runtime handlers/tests > admin code and tests > test
  names and comments. Inferred elements are labelled in the reconstruction.
- Mode: **C — Audit + Document + Fix** (selected at audit start).
- Verification baseline (recorded before any fix; HEAD `5e16b13`, working tree clean):
  - `git status --short` → clean.
  - `corepack pnpm --filter @komyuter/shared test` → 6 files / 100 tests passed.
  - `corepack pnpm --filter admin test` → 94 files / 877 tests passed.
  - `corepack pnpm --filter admin exec tsc --noEmit` → exit 0.
  - `corepack pnpm --filter server exec tsc --noEmit` → exit 0.
  - `corepack pnpm --filter server test` → 41 files passed, 383 passed / 1 skipped (384),
    exit 0 (run with local compose Postgres started via
    `corepack pnpm --filter server db:up`).
- Commit authorization: the repository's established workflow for this branch is one
  conventional commit per verified phase/cycle by the agent; cycle commits (document state
  plus that cycle's fixes) are authorized under Mode C and follow commitlint's
  `type(scope): description` convention.
- Searched: every file in `git diff --name-status origin/dev...HEAD`; the included admin
  and shared files in full; server direction/detour/restriction branch ranges; shared
  schema definitions and tests; the branch test suites and direction cache tests; the
  prior audit and ADRs.
- Not searched: unrelated admin features, server auth/accounts/export/mobile code,
  runtime database rows, or full bodies of prior-audit machines outside their cited
  interfaces.

## Reconstructed state machine

### Admin direction-save operation-contract lifecycle

The machine is implicit in the union of the operation-contract adapter, the axios
envelope unwrapping, strict response parsing and the direction mutation `onSuccess`. The
admin direction API imports only the plotted create/replace operation contracts, so the
typed admin path cannot select the legacy CREATE or metadata-only PUT branches; those
branches remain reachable through the shared contracts and server handlers and are
recorded in the server branch table below. Admin does not runtime-parse request bodies;
the request schemas define the typed payload shape and the server's Fastify schemas remain
the request-validation authority (ADR-0038 decision 2).

```mermaid
stateDiagram-v2
    [*] --> Idle

    Idle --> RequestRejected: saveDirection/replaceDirection [missing path parameter] / buildUrl throws before HTTP
    Idle --> AwaitingHttp: saveDirection/replaceDirection [typed plotted operation body] / buildUrl and api.request send method, path, query and body
    AwaitingHttp --> EnvelopeRefused: 2xx envelope success:false / axios interceptor rejects ApiError, no cache patch
    AwaitingHttp --> HttpRejected: non-2xx or network / axios interceptor rejects ApiError, no cache patch
    AwaitingHttp --> EnvelopeUnwrapped: 2xx envelope success:true / reportRequestSuccess and response.data = body.data
    EnvelopeUnwrapped --> ParseRejected: response fails operation schema / parseOperationResponse throws ZodError, no cache patch
    EnvelopeUnwrapped --> ResponseParsed: response matches operation schema / parsed typed response returned
    ResponseParsed --> SaveSucceeded: direction mutation onSuccess / patchRouteFromSave, clear overview mirror, invalidate directions
    SaveSucceeded --> [*]
    RequestRejected --> [*]
    EnvelopeRefused --> [*]
    HttpRejected --> [*]
    ParseRejected --> [*]
```

Legend: `RequestRejected` and `ParseRejected` are thrown errors, not envelope refusals;
`EnvelopeUnwrapped` has already reported request success before the operation schema is
parsed. Every failure terminal leaves the React Query caches and overview mirror
untouched. `ParseRejected` throws a `ZodError`, which the Save Cycle controller maps to
its generic `save-failed` refusal rather than an `ApiError` code. The transition is
terminal for one save/replace mutation lifecycle.

### Transition table

| #   | State                                                                            | Event                                       | Guard / condition                                                                                      | Action / side effects                                                                                                                                  | Next state (or rejection) | Evidence                                                                                                                                                                                   | Certainty                                |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| 1   | Idle                                                                             | `saveDirection(routeId, payload)`           | `routeId` path parameter present; `payload` is `OperationBody<createDirectionPlottedOperation>`        | `buildUrl` interpolates and encodes `:routeId`; `api.request` sends POST `/api/admin/routes/:routeId/directions` with `data: payload`                  | AwaitingHttp              | `apps/admin/src/lib/contracts.ts:18-46`; `apps/admin/src/features/routes/routesApi.ts:182-190`; `apps/admin/src/lib/api.ts:88-97`; `packages/shared/src/contracts/admin.ts:154-164`        | Confirmed                                |
| 2   | Idle                                                                             | `replaceDirection(directionId, payload)`    | `directionId` path parameter present; payload from `replaceDirectionPlottedOperation`                  | `buildUrl` encodes `:directionId`; `api.request` sends PUT `/api/admin/directions/:directionId` with `data: payload`                                   | AwaitingHttp              | `apps/admin/src/lib/contracts.ts:18-46`; `apps/admin/src/features/routes/routesApi.ts:193-201`; `packages/shared/src/contracts/admin.ts:187-197`                                           | Confirmed                                |
| 3   | Idle                                                                             | `saveDirection` / `replaceDirection`        | A required path parameter is `undefined`                                                               | `buildUrl` throws `Missing path parameter "<name>" for <METHOD> <path>` before any HTTP request                                                        | RequestRejected           | `apps/admin/src/lib/contracts.ts:18-31` (throw at line 26)                                                                                                                                 | Confirmed                                |
| 4   | AwaitingHttp                                                                     | 2xx response with envelope `success: true`  | Axios resolves; response interceptor sees success envelope                                             | `reportRequestSuccess()` runs first; `response.data` is replaced by `body.data`; `requestOperation` then calls `parseOperationResponse`                | EnvelopeUnwrapped         | `apps/admin/src/lib/api.ts:99-106`; `apps/admin/src/lib/contracts.ts:38-48`                                                                                                                | Confirmed                                |
| 5   | AwaitingHttp                                                                     | 2xx response with envelope `success: false` | Axios resolves; response interceptor sees envelope error                                               | Rejects `ApiError(code, message, status, currentVersion, token)`; no `onSuccess` and no cache projection                                               | EnvelopeRefused           | `apps/admin/src/lib/api.ts:103-116`                                                                                                                                                        | Confirmed                                |
| 6   | AwaitingHttp                                                                     | Non-2xx response or network/transport error | Response error interceptor runs                                                                        | `reportRequestFailure()` for undefined status or `>= 500`; maps envelope/401/network to `ApiError`; no `onSuccess` and no cache projection             | HttpRejected              | `apps/admin/src/lib/api.ts:120-209`                                                                                                                                                        | Confirmed                                |
| 7   | EnvelopeUnwrapped                                                                | Response data satisfies operation response  | `operation.response.parse(data)` succeeds                                                              | `requestOperation` returns the parsed response typed as `OperationResponse<typeof operation>`                                                          | ResponseParsed            | `apps/admin/src/lib/contracts.ts:48`; `packages/shared/src/contracts/operation.ts:59-63`; `packages/shared/src/schemas/domain.ts:163-172`                                                  | Confirmed                                |
| 8   | EnvelopeUnwrapped                                                                | Response data violates operation response   | `operation.response.parse(data)` throws                                                                | Throws `ZodError` after `reportRequestSuccess`; no `onSuccess` and no cache projection; Save Cycle treats as generic `save-failed`                     | ParseRejected             | `apps/admin/src/lib/contracts.ts:48`; `apps/admin/src/lib/api.ts:101`; `docs/adr/0038-operation-contracts.md:79-82`; `apps/admin/src/features/routes/workspace/saveCycle/cycle.ts:465-504` | Confirmed                                |
| 9   | ResponseParsed                                                                   | Save/replace mutation `onSuccess(result)`   | `useSaveDirectionMutation` or `useReplaceDirectionMutation` resolves with parsed `DirectionSaveResult` | `patchRouteFromSave(queryClient, result)`; `refreshOverviewCache(queryClient, routeKeys.overview)`; invalidate `routeKeys.directions(result.route_id)` | SaveSucceeded             | `apps/admin/src/features/routes/useRouteQueries.ts:205-241`; `apps/admin/src/features/routes/routeCache.ts:51-94`; `apps/admin/src/features/routes/useRouteQueries.ts:65-70`               | Confirmed                                |
| 10  | SaveSucceeded / RequestRejected / EnvelopeRefused / HttpRejected / ParseRejected | —                                           | None                                                                                                   | No further transition for this mutation lifecycle; React Query invalidation may trigger reads                                                          | [*]                       | `apps/admin/src/features/routes/useRouteQueries.ts:205-241`; prior Save Cycle audit                                                                                                        | Inferred (terminal for implicit machine) |

### Server direction wire branches (contract evidence)

The shared operation table exposes both branches on the same paths. Server handlers
choose the branch from the request body and parse the matching operation response.

| Path / request branch          | Guard                                                                                                   | Server action / effects                                                                                             | Contract / parse                                                                    | Evidence                                                                                      | Certainty |
| ------------------------------ | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------- |
| POST plotted create            | `body.stops.length > 0`                                                                                 | `validatePlottedPayload`; `persistPlottedPair`; load full direction; returns plotted result with `return_direction` | `createDirectionPlottedOperation` → `directionSaveResultSchema` (201)               | `apps/server/src/api/directions.ts:621-686`; `packages/shared/src/contracts/admin.ts:154-164` | Confirmed |
| POST legacy non-plotted create | `body.stops` omitted                                                                                    | Legacy insert branch; response omits `version` and `return_direction`                                               | `createDirectionLegacyOperation` → `directionCreateResultSchema` (201)              | `apps/server/src/api/directions.ts:689-735`; `packages/shared/src/contracts/admin.ts:166-176` | Confirmed |
| POST invalid empty stops       | `body.stops` present and `stops.length === 0`                                                           | Refuses before branch work; no response parse                                                                       | 422 validation error                                                                | `apps/server/src/api/directions.ts:643-645`                                                   | Confirmed |
| PUT plotted replace            | `body.base_version` present; `stops.length > 0`; `base_polyline` present                                | `validatePlottedPayload`; `versionedWrite` with base version; load full; returns plotted result                     | `replaceDirectionPlottedOperation` → `directionSaveResultSchema` (200)              | `apps/server/src/api/directions.ts:756-831`; `packages/shared/src/contracts/admin.ts:187-197` | Confirmed |
| PUT metadata-only update       | `body.base_version` present; `stops` and `base_polyline` omitted; `base_polyline` without stops refused | `versionedWrite`; load full direction; response is `DirectionUpdateResult` or `null`, no `return_direction`         | `updateDirectionMetadataOperation` → `directionUpdateResultSchema.nullable()` (200) | `apps/server/src/api/directions.ts:838-891`; `packages/shared/src/contracts/admin.ts:199-209` | Confirmed |
| PUT invalid combinations       | `stops: []`, or `base_polyline` without stops, or missing `base_version`                                | Refuses before branch work; no response parse                                                                       | 422 / validation error                                                              | `apps/server/src/api/directions.ts:767-768,795-803,838-840`                                   | Confirmed |

## Layer verdicts

| Layer             | Verdict | Basis                                                                                                                                |
| ----------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Structural        | PASS    | State inventory, initial state, reachability, event completeness, determinism, traps and terminality checked; no structural finding. |
| Semantic / safety | FAIL    | Medium `semantic-contracts-versioned-writes-base-version-optional` (operation request guards admit a payload the server refuses).    |
| Verification      | PASS    | Only low `verification-request-operation-contract-uncovered`; no medium-or-higher verification finding.                              |

## Findings

### Structural findings

None.

### Semantic / safety findings

#### semantic-contracts-versioned-writes-base-version-optional: Versioned detour/restriction operation request schemas leave `base_version` optional

- Severity: medium
- Confidence: confirmed — ADR-0038 decision 2 requires operation request schemas to include `base_version` for versioned writes; the four detour/restriction operations reuse shared input schemas where `base_version` is optional, while the server refuses a missing body `base_version`.
- Evidence:
  - `docs/adr/0038-operation-contracts.md:28-35` — request schemas describe the accepted operation shape, including `base_version` for versioned writes; request bodies remain server-validated.
  - `packages/shared/src/contracts/admin.ts:269-285` — `createDetourOperation` and `updateDetourOperation` compose `createDetourSchema` / `updateDetourSchema` unchanged.
  - `packages/shared/src/contracts/admin.ts:307-323` — `createRestrictionOperation` and `updateRestrictionOperation` compose `createRestrictionSchema` / `updateRestrictionSchema` unchanged.
  - `packages/shared/src/schemas/domain.ts:343-356` — `base_version` is optional (line 355); `domain.ts:358-360` derives update schema with `.partial()` so `base_version` is optional there too.
  - `packages/shared/src/schemas/domain.ts:362-371` — `createRestrictionSchema` has optional `base_version` (line 370); `domain.ts:373-377` derives update schema with `.partial()`.
  - `apps/server/src/api/detours.ts:199,302` and `apps/server/src/api/restrictions.ts:85,168` — server handlers call `requireBodyBaseVersion` and refuse a payload without body `base_version`.
  - `apps/admin/src/features/routes/routesApi.ts:94-103` — exported `SaveDetourPayload`, `UpdateDetourPayload`, `SaveRestrictionPayload`, `UpdateRestrictionPayload` are derived via `OperationBody` from those contracts, so TypeScript accepts payloads with `base_version` omitted.
  - `apps/admin/src/features/detours/useDetourSave.ts:208,251` and `apps/admin/src/features/restrictions/useRestrictionSave.ts:64-73` — current callers always supply `base_version`, so today's hooks do not hit the mismatch.
- Affected: operation request contracts for `createDetourOperation`, `updateDetourOperation`, `createRestrictionOperation`, `updateRestrictionOperation`; the Idle → AwaitingHttp guard/payload typing for those four admin operations; exported admin payload types in `routesApi.ts`.
- Impact: the admin API type surface and shared request contracts accept a body the server always rejects, contradicting ADR-0038's accepted-shape rule and the "request schemas stay in step with Fastify validation" documentation intent. Current UI hooks are unaffected because they supply `base_version`; a future caller following the exported type would pass TypeScript and fail at runtime with a server 4xx.
- Recommendation: in `packages/shared/src/contracts/admin.ts`, define request schemas for these four operations that extend the shared input schemas with required `base_version: z.number().int().min(1)` (keeping the shared domain input schemas and server validation unchanged), use them in the four operation definitions, adjust admin type fallout (`useDetourSave`'s patch builder should express its partial patch without `base_version` before spreading the supplied value), and add shared contract tests that reject missing and accept present `base_version`.

### Verification findings

#### verification-request-operation-contract-uncovered: Admin `requestOperation` runtime parsing has no admin-layer test

- Severity: low
- Confidence: confirmed — no admin test exercises `requestOperation`, `parseOperationResponse`, or the operation contracts; the direction cache tests mock the route API module, bypassing the adapter.
- Evidence:
  - `docs/adr/0038-operation-contracts.md:41-47` — decision 4 requires admin `requestOperation` to build the URL from the contract path/params, send method/query/body through axios, and strictly parse the response; Mapbox is excluded.
  - `apps/admin/src/lib/contracts.ts:18-48` — implements `buildUrl` missing-parameter throw/encoding, axios send and strict parse.
  - `apps/admin/src/tests/directionCache.test.tsx:30-38` — mocks `@/features/routes/routesApi` and replaces `saveDirection` / `replaceDirection` with `vi.fn()`, so the adapter and parser are not executed.
  - Search of `apps/admin` tests for `requestOperation|parseOperationResponse|contracts` → no matches. Shared `packages/shared/src/contracts/admin.test.ts` tests parser/schema invariants only; server `apps/server/tests/integration/wire-contract.test.ts` drives the server through operation request schemas and server-side response parsing, not the admin adapter.
- Affected: transitions Idle → AwaitingHttp / RequestRejected and EnvelopeUnwrapped → ResponseParsed / ParseRejected; path-parameter interpolation, method/query/body forwarding, strict response parsing and missing-parameter refusal.
- Impact: a regression in admin URL building, query/body forwarding, HTTP method selection or strict response parsing would still pass the admin suite; ADR-0038 decision 4 has no admin-level regression gate.
- Recommendation: add a hermetic admin test (for example `apps/admin/src/tests/requestOperation.test.ts`) following the axios adapter pattern in `apps/admin/src/tests/geocodeApi.test.ts`: assert encoded path parameter interpolation and HTTP method/query forwarding, request body pass-through with a parsed response, rejection on malformed envelope data, and the exact missing-path-parameter error before any HTTP call.

## Cross-machine interactions

- **Save Cycle controller.** Direction save (`cycle.ts:465-504`) and metadata save (`cycle.ts:286-312`) await the admin API promise. Known `ApiError` codes (`VERSION_CONFLICT`, `NOT_FOUND`, `DIRECTION_EXISTS`, `CONFLICT`) get their special outcomes; any other thrown error, including the `ZodError` thrown by `requestOperation` strict parsing, becomes a generic `refused` / `save-failed` outcome carrying `error.message`. No cache patch runs on failure. This is consistent with ADR-0038's accepted thrown-parse-error consequence and is not recorded as a separate finding.
- **Axios interceptors and request health.** `reportRequestSuccess()` runs at `apps/admin/src/lib/api.ts:101` before the success envelope is unwrapped (lines 104-105) and before `parseOperationResponse` (contracts helper line 48). A strict parse failure after a 2xx therefore still counts as a request success and surfaces a `ZodError`, not an `ApiError`. This ordering is pre-existing response-interceptor behavior plus the ADR-0038 parse contract; recorded as an accepted limitation, not a finding.
- **Server versioned write and response parse.** Direction writes persist before the handler parses the response (for example plotted create `directions.ts:651` then parse `directions.ts:685`; plotted replace write `directions.ts:866` then parse `directions.ts:891`). A response/schema mismatch reaches the central error handler (`apps/server/src/api/app.ts:134-158`) as a 500 while the write may already have committed. ADR-0038 records this consequence deliberately; schema drift is also caught by the contract-driven integration suite.
- **Overview localStorage mirror.** `refreshOverviewCache` clears the overview localStorage mirror and invalidates `routeKeys.overview` (`useRouteQueries.ts:65-70`); it runs only in `onSuccess` after a parsed response. The save/replace hooks also invalidate `routeKeys.directions(result.route_id)`.
- **Detour/restriction adapters.** `createDetour`, `updateDetour`, `createRestriction`, `updateRestriction` in `routesApi.ts` use the same `requestOperation` adapter and export payload types derived from the four affected operation contracts; the medium finding is therefore also visible at their admin API type boundary.

## Coverage and limitations

- Not verifiable: production/server log output or metrics for a parse-mismatch 500, and any deployed-environment probe; this audit used local tests, typechecks and source inspection only.
- Inferred intent: the admin direction API does not expose the legacy create or metadata-only replace operation branches because `routesApi.ts` imports only the plotted operation contracts; this is confirmed from admin code and consistent with ADR-0038, with the server branches remaining explicit contract evidence.
- Commands not run: manual browser/E2E flows, repo-wide `pnpm lint`/`format:check` at baseline (targeted lint/format were not part of the baseline counts), and any deployed environment check.
- Audit date: 2027-01-01.

## Fix loop and re-audit

### Cycle log

| Cycle | Findings addressed                                                                                                                 | Fixes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Verification                                                                                                                                                                                                                                                                                                                                                                                                 | Delta result                                                                                                                                      | Commit    |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| 1     | `semantic-contracts-versioned-writes-base-version-optional` (medium) and `verification-request-operation-contract-uncovered` (low) | `packages/shared/src/contracts/admin.ts`: added `detourCreateRequestSchema`, `detourUpdateRequestSchema`, `restrictionCreateRequestSchema` and `restrictionUpdateRequestSchema`, each extending the shared input schema with required `base_version`, and wired them into the four versioned detour/restriction operations. Shared schemas and server Fastify validation are unchanged. `packages/shared/src/contracts/admin.test.ts`: added runtime rejection/acceptance tests for required `base_version` and type-level guards. `apps/admin/src/features/detours/useDetourSave.ts`: `buildEditPatch` now types its partial patch as `Omit<UpdateDetourPayload, "base_version">` before the caller supplies `base_version`. Added `apps/admin/src/tests/requestOperation.test.ts` covering encoded path interpolation, method/query forwarding, body pass-through, strict response parsing rejection and the missing-path-parameter refusal before HTTP. | `corepack pnpm --filter @komyuter/shared test` → 6 files / 102 tests passed, exit 0; `corepack pnpm --filter admin test` → 95 files / 881 tests passed, exit 0; `corepack pnpm --filter server test` → 41 files passed, 383 passed / 1 skipped (384), exit 0; shared/admin/server `tsc --noEmit` → exit 0; `corepack pnpm exec eslint` on the changed files → exit 0; `corepack pnpm format:check` → exit 0. | Both findings resolved; delta re-audit found no new findings; the reconstructed machine is unchanged and the previously failing guards now align. | `e844d05` |

### Final re-audit

- Loop exit: Cycle 1 — all confirmed findings resolved, no residual critical/high/medium/low verification findings; SOUND within the audited scope.
- Final rollup: **SOUND** within the audited scope.
- Resolved in Cycle 1: `semantic-contracts-versioned-writes-base-version-optional` (medium) and `verification-request-operation-contract-uncovered` (low).
- Residual findings: none. The accepted limitations recorded under Cross-machine interactions remain accepted: raw `ZodError` from admin strict parsing maps to Save Cycle's generic `save-failed` after `reportRequestSuccess`; server response-parse failures after a committed write become 500 by ADR-0038 design.
- Final-state reconstruction: the transition table and Mermaid diagram above remain the current machine. The four versioned detour/restriction operation request schemas now require `base_version` (`packages/shared/src/contracts/admin.ts`), so the admin `OperationBody` payload types and shared request guards agree with the server's `requireBodyBaseVersion` checks. The admin adapter is now covered by `apps/admin/src/tests/requestOperation.test.ts` (4 tests), and the shared contract tests cover the required-version guards (7 tests).
- Fresh re-audit gate (all three layers re-checked against the final tree at `e844d05`): Structural PASS (no state/transition changes; all transitions remain deterministic and reachable as reconstructed); Semantic/safety PASS (medium finding fixed; versioned write guards now require `base_version` consistently across shared contracts, admin types and server handlers); Verification PASS (low finding fixed; targeted tests plus full shared/admin/server suites, typechecks, lint and formatting green). Overall result: **SOUND** within the audited scope.

## Post-audit verification addendum — cross-system gaps (2027-01-01)

After the audit closed at SOUND, cross-system verification tests were added without production code changes (commits `4f7f225`, `dd02ef9`):

- **Save Cycle ↔ operation contracts.** `apps/admin/src/tests/save-cycle.test.ts` now wires the controller's dependencies to the real admin adapters (`saveDirection`, `replaceDirection`, `updateRoute`) with a mocked axios adapter returning malformed `{ success: true, data: {} }` envelopes. Create, replace and metadata saves map the thrown `ZodError` to `refused` / `save-failed`, apply no cache patch and leave the base versions unchanged. The same file asserts the Save Cycle's plotted direction payload satisfies `directionCreatePlottedRequestSchema` and `directionReplacePlottedRequestSchema` with `base_version`.
- **Shared geometry ↔ operation contracts.** `apps/server/tests/integration/wire-contract.test.ts` proves that a structurally schema-valid plotted payload (`directionCreatePlottedRequestSchema.safeParse` succeeds) whose polyline does not cover a middle stop is refused by the server's shared geometry rule (`validatePlottedPayload` / `checkPathGeometry`) with 422 `VALIDATION_ERROR`, and persists no direction. The geometry rule remains a server-side semantic guard behind the contract, not part of the request schema.
- Verification after the follow-up: shared 6 files / 102 tests passed; admin 95 files / 884 tests passed; server 41 files, 384 passed / 1 skipped (385); shared/admin/server `tsc --noEmit` exit 0; eslint and `format:check` clean. The audit rollup remains **SOUND** within the audited scope; controller/provider semantics and accepted limitations are unchanged.
