---
status: completed
date: 2027-01-01
---

# One wire contract implementation plan

## Objective

Make `@komyuter/shared` the single authority for the wire shape of every admin-facing domain
entity, so the server, the admin dashboard and the shared package can no longer describe the same
payload differently. Today Route, Stop, Direction, Detour, DetourStop, Restriction and
FareConfiguration are described up to four times — shared hand-written types
(`packages/shared/src/types/domain.ts`), shared create/update body schemas
(`packages/shared/src/schemas/domain.ts`), server entity interfaces
(`apps/server/src/domain/entities.ts` plus hand-built handler literals) and admin API types
(`apps/admin/src/features/routes/routesApi.ts`, `apps/admin/src/features/fares/api.ts`,
`apps/admin/src/features/routes/overview/helpers.ts`) — and the copies have drifted.

Recorded in `docs/ROADMAP.md` §Architecture review recommendations, candidate 3 (Strong); related
decisions `docs/adr/0025-attribution-as-account-references.md`,
`docs/adr/0020-concurrent-plotting-safety.md`,
`docs/adr/0031-stop-identity-across-saves.md` and
`docs/adr/0034-lossless-dataset-export.md`. The governing rule for this work is recorded in
`docs/adr/0037-one-wire-contract.md` (T001).

The work is **wire-neutral**: the server's actual JSON responses are the truth, the shared schemas
and derived types are corrected to describe them, and no request/response payload or validation
behaviour changes. Genuine wire inconsistencies the schemas expose are recorded in **Follow-ups**
rather than fixed here.

## Scope and non-scope

- In scope: the seven domain wire entities (Route, Stop, Direction, Detour, DetourStop,
  Restriction, FareConfiguration) and every admin-consumed read/save/delete envelope
  (`RouteSummary`, `RouteDetail`, `DirectionSummary`, `DirectionDetail`, `DirectionSaveResult`,
  `DirectionSaveResult` variants for the non-plotted create, `DetourSaveResult`,
  `RestrictionSaveResult`, overview payload, delete result shapes); the shared enums
  (`StopType`, `DirectionKind`, `RestrictionKind`) and their value lists; the server's entity and
  read-model types (`apps/server/src/domain/entities.ts`) and in-scope handler response types; the
  drizzle `pgEnum` value lists (`apps/server/src/db/schema.ts`); the admin wire types in
  `routesApi.ts`, `fares/api.ts` and the overview cache consumers.
- Non-scope (documented): Accounts/Roles DTOs (`apps/server/src/domain/authorization.ts` and
  `apps/admin/src/features/accounts/`); the export contract (`packages/shared/src/schemas/export-dataset.ts`,
  `types/export-dataset.ts`) which stays independent per ADR-0034 §3; `apps/mobile` (no
  `@komyuter/shared` import today); admin UI/view types (`RouteMetaDraft`, `DraftStop`,
  `DetourSavePayload`, `OverviewRoute`, `DetourDraftSnapshot`, …) which stay local; the duplicated
  `iso()` helper and the overview over-fetch, which belong to roadmap candidate 7 (server
  read-model seam); database migrations (the enum values are unchanged).

## Approach summary

Shared zod schemas own each wire shape. Read entity schemas are named after the entity
(`routeSchema`, `stopSchema`, `directionSchema`, `detourSchema`, `detourStopSchema`,
`restrictionSchema`, `fareConfigurationSchema`); endpoint envelopes are composed from them
(`routeSummarySchema`, `routeDetailSchema`, `directionSummarySchema`, `directionDetailSchema`,
`directionSaveResultSchema`, `detourSaveResultSchema`, `restrictionSaveResultSchema`, the
overview schema and delete result schemas). The existing input schema that collides —
`detourStopSchema` (used only by `createDetourSchema` inside shared) — is renamed
`detourStopInputSchema`. Every entity and envelope TypeScript type is `z.infer`ed from its schema;
`packages/shared/src/types/domain.ts` keeps only the types not derived from schemas
(`AttributedAccount`, `Attribution`), and the `@komyuter/shared` barrel exports stay stable in
name.

The shared enum schema is the single spelling of each value list: the TS unions are inferred, the
existing `*_VALUES` exports derive from `z.enum(...).options`, and drizzle's `pgEnum(...)` consumes
the same tuple. Read schemas describe the server's current runtime payload exactly — including
fields the hand-written copies omitted (`version` on Route and Direction, `ar_marker_enabled` on
Stop, `is_active` on FareConfiguration, `direction_count`, `active_route_count`,
`direction_version`, `restriction_warnings`) and excluding fields the wire does not emit
(`direction_kind`, `derived_from_stop_id`). Schemas are used for types only — no Fastify `response`
schema is attached, so no production serialization or field stripping is introduced; the contract
is proven by a strict integration test that parses each endpoint's success payload against its
shared response schema and rejects unknown keys.

Server read-model loaders and in-scope handlers are typed against the shared entity/envelope types,
and the server's duplicate interface declarations (`apps/server/src/domain/entities.ts`, the
`PlotStopInput` and `DetourStopInput` copies) are removed. The admin's wire payload/response types
are derived from the shared schemas and its local wire duplicates removed. All edits are committed
per phase on `feat/one-wire-contract` and merged to `dev` through one pull request.

## Phases and tasks

### Phase 1: Decision record

Entry criteria: grilling rounds 1–2 agreed (scope, schema-first authority, wire-neutral policy,
type-only response schemas, server/admin derivation, enum authority, strict contract test,
follow-ups).

Exit criteria: ADR-0037 exists and is committed before any code change in this plan.

- [x] T001 Add ADR-0037 recording the one-wire-contract rule (shared zod schema is the single
      authority per wire entity; response schemas are type-only, never Fastify response serializers;
      the export contract stays independent; enum lists are owned by shared) — `docs/adr/0037-one-wire-contract.md`

### Phase 2: Shared wire contract

Entry criteria: T001 committed.

Exit criteria: `packages/shared` builds and its full suite is green; the read entity schemas,
endpoint response schemas and inferred types exist; the shared barrel still exports every
previously exported symbol (except the renamed `detourStopInputSchema`); no consumer changed yet.

- [x] T002 Make the shared enums the single spelling: `STOP_TYPE_VALUES`, `DIRECTION_KIND_VALUES`
      and `RESTRICTION_KIND_VALUES` derive from the zod enum options, and `StopType`,
      `DirectionKind`, `RestrictionKind` infer from the schemas — `packages/shared/src/schemas/domain.ts`,
      `packages/shared/src/types/domain.ts`
- [x] T003 Add read wire entity schemas for Route, Stop, Direction, Detour, DetourStop, Restriction
      and FareConfiguration describing the server's current runtime payload (attribution
      `{ userId, name } | null`, ISO-string timestamps, `version` on Route and Direction,
      `ar_marker_enabled` on Stop, `is_active` on FareConfiguration; not `direction_kind` or
      `derived_from_stop_id`) — `packages/shared/src/schemas/domain.ts`
- [x] T004 Rename the input `detourStopSchema` to `detourStopInputSchema`; add the admin-consumed
      endpoint response schemas composed from the entity schemas (route summary/detail, direction
      summary/detail, direction save result, the non-plotted direction create result that omits
      `version`, detour save result, restriction save result, overview with its actual full stop
      payload replacing the lean `overviewStopSchema`, and the delete result shapes) —
      `packages/shared/src/schemas/domain.ts`
- [x] T005 Infer every entity and envelope type from its schema, delete the hand-written entity
      interfaces and keep only `AttributedAccount` / `Attribution`; keep the `@komyuter/shared`
      barrel unchanged — `packages/shared/src/types/domain.ts`, `packages/shared/src/schemas/domain.ts`,
      `packages/shared/src/index.ts`
- [x] T006 [P] Add colocated schema tests for the read entity schemas, response envelopes, enum
      options and the input `detourStopInputSchema` rename — `packages/shared/src/schemas/domain.test.ts`

### Phase 3: Server adoption

Entry criteria: Phase 2 green; shared exports stable.

Exit criteria: server typecheck and unit suite green; no local duplicate of a shared wire entity,
envelope or input schema remains under `apps/server/src`; drizzle enum lists come from shared with
no migration.

- [x] T007 Delete the local entity interfaces in `apps/server/src/domain/entities.ts`
      (`StopEntity`, `DetourEntity`, `DetourStopEntity`, `RestrictionEntity`, `DirectionEntity`,
      `DirectionSummaryEntity`) in favour of the shared types and type every loader's return
      against them — `apps/server/src/domain/entities.ts`
- [x] T008 Type every in-scope handler response (routes, directions, stops, detours, restrictions,
      fare configs) against the shared entity/envelope types, and derive the local input duplicates
      from the shared input schemas (`PlotStopInput`, server `DetourStopInput`) —
      `apps/server/src/api/routes.ts`, `apps/server/src/api/directions.ts`,
      `apps/server/src/api/stops.ts`, `apps/server/src/api/detours.ts`,
      `apps/server/src/api/restrictions.ts`, `apps/server/src/api/fare-configs.ts`,
      `apps/server/src/domain/derive.ts`
- [x] T009 Feed the drizzle `pgEnum` value lists from the shared enum options (values unchanged, no
      migration) — `apps/server/src/db/schema.ts`

### Phase 4: Admin adoption

Entry criteria: Phase 2 and Phase 3 green.

Exit criteria: admin suite and typecheck green; no hand-written wire entity, envelope or payload
type remains under `apps/admin/src`; UI/view types stay local and unchanged in behaviour.

- [x] T010 Derive the admin route-family wire types from the shared schemas and delete the local
      duplicates (`RouteSummary`, `StopEntity`, `DirectionEntity`, `RouteDetail`,
      `DirectionSaveResult`, `DetourStopEntity`, `DetourStopInput`, `DetourEntity`, payload types,
      `RestrictionSaveResult`) — `apps/admin/src/features/routes/routesApi.ts`
- [x] T011 Derive the fare wire types (`FareConfigListItem`, `FareConfigDetail`) from the shared
      schemas — `apps/admin/src/features/fares/api.ts`
- [x] T012 Adjust the remaining shared-type consumers to the widened inferred types without
      changing UI behaviour (overview view model, plotting/detour stores) —
      `apps/admin/src/features/routes/overview/helpers.ts`, `apps/admin/src/lib/plottingStore.ts`,
      `apps/admin/src/features/detours/detourStore.ts`

### Phase 5: Contract verification and records

Entry criteria: Phases 2–4 green.

Exit criteria: the strict wire-contract suite passes against compose Postgres; the roadmap
candidate is annotated and the follow-up defects are filed; all gates pass and the PR is open to
`dev`.

- [x] T013 Add the strict wire-contract integration suite: call every in-scope admin endpoint and
      strict-parse its success payload against the matching shared response schema (unknown keys
      rejected) — `apps/server/tests/integration/wire-contract.test.ts`
- [x] T014 [P] Annotate the roadmap candidate 3 entry with this plan and the delivered schemas, and
      file the two defects recorded below as GitHub issues — `docs/ROADMAP.md`
- [x] T015 Run the full gates (see Verification), commit per phase, push the branch and open the PR
      to `dev`

## Dependencies and blockers

- The server integration half (T013 and the existing integration suites) needs local compose
  Postgres (`corepack pnpm --filter server db:up`) or the path-filtered `server-integration`
  workflow, whose filter already covers `apps/server/**` and `packages/shared/**`.
- No database migration and no wire payload change: drizzle enum values are unchanged and every
  schema describes an existing response.
- Implementation starts only after the plan review supplies the go signal; this plan is committed as
  `in-review` first.
- The admin derivation (T010–T012) depends on the shared inferred types (Phase 2) and the server
  read shapes being fixed (Phase 3), so a mismatch fails the typecheck before the contract test
  exists.

## Risks

| Risk                                                                         | Likelihood | Impact | Mitigation                                                                                                    |
| ---------------------------------------------------------------------------- | ---------- | ------ | ------------------------------------------------------------------------------------------------------------- |
| A read schema faithfully describes the old type instead of the runtime wire  | Medium     | High   | Write each read schema from the handler's actual output shape; T013 strict-parses every endpoint response     |
| Deriving admin payloads from schemas widens accepted types (optional fields) | Medium     | Medium | Typecheck gates T010–T012; no runtime validation or payload change; any revealed looseness is a type-only fix |
| Overview's aligned full-stop schema widens `OverviewRouteEntity` stops       | Medium     | Medium | Compile-only change; verify the overview view model and caches in T012                                        |
| Drizzle `pgEnum` rejects the zod-derived tuple at the type level             | Low        | Low    | Values are identical literals; if typing fights, keep the drizzle tuple and hold a shared-values parity test  |
| Someone attaches the read schemas as Fastify response schemas later          | Low        | Medium | ADR-0037 records the type-only decision; response serialization would strip fields the admin relies on        |

## Rollout and rollback

A refactor with no schema, migration or payload change; rollout is the normal merge to `dev`.
Rollback is `git revert` of the merge. No persisted state is touched, and no stored-data transform
is involved.

## Verification and definition of done

- `corepack pnpm --filter @komyuter/shared test` — existing suites plus the new colocated schema
  tests are green.
- `corepack pnpm --filter admin test` — full suite green.
- `corepack pnpm --filter server test` — unit half green; integration half green with compose
  Postgres, including the strict wire-contract suite.
- `corepack pnpm typecheck`, `corepack pnpm lint`, `corepack pnpm format:check` pass.
- No hand-written duplicate of a shared wire entity, response envelope or input schema remains in
  `apps/server/src` or `apps/admin/src` (grep for the deleted interface names and for local
  entity shapes).
- Every in-scope success endpoint is strict-parsed against a shared response schema in
  `apps/server/tests/integration/wire-contract.test.ts`.
- Each enum value list is declared once in `packages/shared/src/schemas/domain.ts`; the server's
  drizzle enums and the shared TS unions consume it.
- No route declares a Fastify `response` schema (the contract is type-only in production).

## Follow-ups (recorded, not fixed here)

The wire-neutral work describes these truthfully; fixing them is separate work.

- **Overview payload mismatch**: `overviewRouteSchema` declares lean `overviewStopSchema` stops,
  while `GET /api/admin/routes/overview` emits the full `StopEntity[]` (the over-fetch also tracked
  under roadmap candidate 7). The aligned schema describes the full stops; the over-fetch gets a
  GitHub issue.
- **Non-plotted direction create omits `version`**: `POST /api/admin/routes/:routeId/directions`
  (non-plotted path) returns no `version`, while every other direction response carries it. The
  endpoint schema describes the omission; the inconsistency gets a GitHub issue.
- **Fields present in DB/export but on no wire response**: `direction_kind` and
  `derived_from_stop_id` are not added to the read schemas because no endpoint emits them.
- **Duplicated `iso()` helper** in seven server modules — remains roadmap candidate 7 (read-model
  seam).
- **Admin payload types lacked `stop_order` / `detour_id`**: derived types expose the input
  schema's optional fields; no request shape or runtime behaviour changes.
- **Out of scope**: Accounts/Roles DTOs, the independent export contract (ADR-0034 §3), `apps/mobile`,
  admin UI/view types, and database migrations.

## Progress

- 2027-01-01: Plan created on `feat/one-wire-contract`; grilling rounds 1–2 settled scope (all
  seven domain wire entities plus admin-consumed envelopes; Accounts/Roles and mobile out),
  schema-first authority with inferred types, wire-neutral behaviour policy, type-only response
  schemas proven by a strict integration contract test, server/admin derivation, shared enum
  authority including drizzle, the two-file shared module layout and naming, ADR-0037 first, and
  the recorded follow-ups.
- 2027-01-01: T001 done — `docs/adr/0037-one-wire-contract.md` records the one-wire-contract rule
  and is committed before any code change.
- 2027-01-01: T002–T006 done — shared zod schemas own the read entities and response envelopes
  (strict), enums own their value lists, `detourStopSchema` renamed `detourStopInputSchema`, all
  entity/envelope types inferred, and colocated schema tests added; shared suite 95 tests green.
- 2027-01-01: T007–T009 done — server entity interfaces deleted in favour of shared inferred types,
  in-scope handler responses typed against shared entities/envelopes, input duplicates derived from
  shared schemas, drizzle enums fed from shared value tuples; server typecheck and 205 unit tests green.
- 2027-01-01: T010–T012 done — admin route/fare wire types inferred from shared schemas, local
  duplicates deleted, direction list typed as the summary payload, metadata cache keeps
  `direction_count`, test fixtures carry the real fields; admin typecheck and tests green.
- 2027-01-01: T013–T015 done — strict wire-contract integration suite added and green against
  compose Postgres; roadmap candidate 3 annotated; follow-ups #126 (overview over-fetch) and #127
  (non-plotted direction create omits `version`) filed; all gates run and the plan is complete.

## Addendum — operation contracts restructure (2027-01-01)

PR #128 was reshaped in place after the plan completed. The entity-only, type-only contract is
replaced by per-operation contracts on a dedicated shared subpath with runtime response parsing
in development, test and production, recorded in `docs/adr/0038-operation-contracts.md` (which
amends ADR-0037 §2). The sections above remain the record of the completed entity work; this
addendum records the restructure.

- `packages/shared/src/contracts/` is exported as `@komyuter/shared/contracts`: the operation
  contract type and `parseOperationResponse`, the 30 in-scope admin operation contracts (both
  direction create branches and both direction PUT branches as separate contracts), and the
  ordered `ADMIN_OPERATIONS` table. The root barrel and domain schemas are unchanged.
- The four versioned detour/restriction operation request contracts extend their shared input
  schemas with required `base_version`; the shared domain input schemas and server Fastify
  validation stay unchanged.
- Every in-scope server handler returns its success payload through
  `parseOperationResponse` in every environment; request validation is unchanged. A contract
  mismatch surfaces as the central error handler's 500.
- Admin route and fare API calls go through `requestOperation`, which sends the contract's
  method/path/query/body and strict-parses the unwrapped payload with the operation's response
  schema. `snapPreview` stays raw — its pre-existing `distance_meters` vs camelCase body
  mismatch is out of scope.
- `apps/server/tests/integration/wire-contract.test.ts` drives all 30 operations through their
  contract request schemas, strict-parses every response, and asserts the exercised ids equal
  `ADMIN_OPERATIONS`. It also proves a schema-valid plotted payload whose polyline does not cover
  a middle stop is refused by the shared geometry rule with 422 and persists no direction.
  `apps/server/tests/unit/enum-drift.test.ts` keeps drizzle `pgEnum` labels equal to the shared
  enum tuples. Colocated contract tests cover operation/table invariants and the required
  `base_version` on the four versioned detour/restriction request contracts.
  `apps/admin/src/tests/requestOperation.test.ts` covers the admin contract adapter (path
  encoding, method/query/body forwarding, strict parse rejection and missing-parameter refusal).
  Save Cycle tests in `apps/admin/src/tests/save-cycle.test.ts` wire the real `saveDirection`,
  `replaceDirection` and `updateRoute` adapters and assert create, replace and metadata response
  parse failures become `refused` / `save-failed` without a cache patch.
- Wire-neutral: no request/response payload, endpoint split, validation rule or database
  migration changed; #126 and #127 remain open follow-ups. The strict runtime parse retires this
  plan's "type-only in production" and "no runtime validation on the admin side" statements.
- Verification: shared suite green (6 files / 102 tests), admin suite green (95 files / 884
  tests), server suite green with compose Postgres (41 files, 384 passed / 1 skipped; unit +
  integration, including the contract-driven wire-contract suite), typecheck/lint/format:check
  clean.
