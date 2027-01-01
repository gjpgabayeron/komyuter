# ADR-0037: One wire contract owned by shared schemas (DECIDED)

> **AMENDED IN PART** by [ADR-0038](./0038-operation-contracts.md) (2027-01-01). Decision 2's
> "response schemas are type-only" and the "runtime validation on the admin side" non-goal are
> retired: in-scope admin responses are now strict-parsed at runtime on both server and admin,
> in every environment, through operation contracts in `@komyuter/shared/contracts`. The
> schemas remain never attached as Fastify `response` schemas, so serialization is unchanged.

- **Status**: Decided — implemented
- **Date**: 2027-01-01
- **Related**: `docs/adr/0020-concurrent-plotting-safety.md`, `docs/adr/0025-attribution-as-account-references.md`, `docs/adr/0031-stop-identity-across-saves.md`, `docs/adr/0034-lossless-dataset-export.md`, `docs/adr/0036-shared-geometry-rules.md`, `docs/adr/0038-operation-contracts.md`

## Context

Every admin-facing domain entity was described up to four times: the shared hand-written
types (`packages/shared/src/types/domain.ts`), the shared create/update body schemas
(`packages/shared/src/schemas/domain.ts`), the server's entity interfaces and handler
literals (`apps/server/src/domain/entities.ts`, `apps/server/src/api/*`), and the admin
API types (`apps/admin/src/features/routes/routesApi.ts`, `apps/admin/src/features/fares/api.ts`).
The copies drifted from the runtime payload — omitted `version`, `is_active`,
`ar_marker_enabled`, `direction_count`, `active_route_count`, and carried fields no
endpoint emits — and nothing in the toolchain could detect a new drift. The enum value
lists lived in three places (shared TS constants, shared zod enums, drizzle `pgEnum`).

`docs/ROADMAP.md` §Architecture review recommendations, candidate 3 records the
recommendation. The delivered plan is `docs/plans/one-wire-contract.md`.

## Decision

1. **The shared zod schema is the single authority for a wire shape.** For each entity
   and admin-consumed envelope in scope, `packages/shared/src/schemas/domain.ts` declares
   one read/response schema describing the server's actual JSON, and every TypeScript type
   (entity, envelope, payload) is `z.infer`ed from it. `types/domain.ts` keeps only types
   that are not derived from a schema. No layer re-declares a wire shape by hand.
2. **Response schemas are type-only.** They are never attached as Fastify `response`
   schemas: Fastify's serializer strips fields not declared on the schema, and the admin
   relies on the full payload. The contract is proven at test time instead: an integration
   suite strict-parses every in-scope success payload against its shared schema, so an
   undeclared field fails the build. Production serialization behaviour does not change.
3. **Wire-neutral adoption.** The server's runtime responses are the truth the schemas
   are corrected to; no request/response payload, validation rule or database migration
   changes as part of this contract. Genuine wire inconsistencies surfaced while writing
   the schemas are recorded as follow-ups, not silently fixed.
4. **Shared enum lists are the single spelling.** Each value list is declared once as a
   shared zod enum; the TS union is inferred, the existing `*_VALUES` runtime export is
   derived from the enum options, and the server's drizzle `pgEnum` consumes the same
   tuple. Enum changes are therefore a one-file change plus a migration only when values
   actually change.
5. **The export contract stays independent.** `schemas/export-dataset.ts` and
   `types/export-dataset.ts` are not derived from the entity schemas: the export is
   validated against its own checked-in fixture per ADR-0034 §3, and its broader field set
   (including `direction_kind`, `derived_from_stop_id`) is deliberate.
6. **Consumers derive; duplicates are deleted.** The server's entity interfaces and the
   admin's wire payload/response interfaces are removed in favour of the shared inferred
   types, so `tsc` catches drift between the shared contract and either consumer. UI/view
   models and drafts remain local.

## Alternatives considered

- **Attach the schemas as Fastify response schemas.** Rejected: serialization would
  strip fields the admin consumes today (including attribution and version fields) and
  would turn an additive payload change into a breaking one, contrary to wire-neutral.
- **Generate the schemas from the database schema or from OpenAPI.** Rejected: the
  database has fields that are deliberately not on the wire (`direction_kind`,
  `derived_from_stop_id`) and numeric columns in string mode, so generation would
  codify storage details instead of the wire.
- **Derive the export contract from the new entity schemas.** Rejected: the export has
  a wider contract and its own independent validation (ADR-0034 §3); coupling it would
  conflate two authorities.
- **Keep hand-written interfaces beside the schemas and add type assertions.** Rejected:
  that is the drift this decision removes.

## Consequences

- A payload change is a one-file edit in the shared schema; the server and admin
  typechecks fail until every consumer follows.
- The strict wire-contract integration test (compose Postgres) rejects any unknown key in
  an in-scope success payload, so runtime drift is caught even where types were widened.
- `@komyuter/shared` remains the only package describing the wire; Accounts/Roles DTOs,
  `apps/mobile` and the export contract are untouched by this rule until separately
  adopted.
- Adding a Fastify `response` schema later would silently contradict this decision and
  requires a new ADR rather than a local route edit.

## Non-goals

- Accounts/Roles DTOs, the export contract, `apps/mobile`, admin UI/view types.
- Fixing the recorded follow-up defects (overview over-fetch; non-plotted direction create
  omitting `version`) or the duplicated server `iso()` helper.
- Runtime validation on the admin side, database migrations, and payload changes.
