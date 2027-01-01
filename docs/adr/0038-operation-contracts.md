# ADR-0038: Operation contracts with runtime response parsing (DECIDED)

- **Status**: Decided — implemented
- **Date**: 2027-01-01
- **Amends**: [ADR-0037](./0037-one-wire-contract.md) §2 and its "runtime validation on the admin side" non-goal
- **Related**: `docs/adr/0020-concurrent-plotting-safety.md`, `docs/adr/0031-stop-identity-across-saves.md`, `docs/adr/0036-shared-geometry-rules.md`, `docs/plans/one-wire-contract.md`

## Context

ADR-0037 made the shared zod schema the single authority for a domain wire shape, but the
schemas were type-only: no production or admin runtime path parsed a response, and the only
enforcement was the server integration suite. The server still returned hand-built objects and
rows without checking them, and the admin trusted axios data through a type assertion. An
operation's HTTP method, path, path parameters, query, success status and response were also
declared only in the handler and the admin API module, separately from its schema. Nothing tied
those pieces to one contract, so the two sides could drift at runtime even while `tsc` passed.

PR #128 is reshaped in place to close that gap: contracts move to a dedicated
`@komyuter/shared/contracts` subpath as **operation contracts**, and responses are strict-parsed
at runtime in development, test and production on both sides.

## Decision

1. **Operation contracts live on a dedicated shared subpath.** `@komyuter/shared/contracts`
   (`packages/shared/src/contracts/`) exports the operation vocabulary and the admin operation
   table. The root barrel is unchanged; domain read/response schemas stay in
   `src/schemas/domain.ts` and the contracts compose them.
2. **One contract per operation, including branch variants.** An operation is
   `{ id, method, path, request: { params?, query?, body? }, response, successStatus }`.
   `ADMIN_OPERATIONS` is the complete ordered table of in-scope admin operations. The direction
   endpoints have distinct contracts per server branch: plotted create vs legacy non-plotted
   create, and plotted replace vs metadata-only update. Request schemas describe the operation's
   accepted shape, including `base_version` for versioned writes; request bodies are not
   runtime-parsed by the admin helper and remain validated by the server's existing Fastify
   schemas.
3. **The server strict-parses every in-scope success payload, in every environment.** Each
   handler passes its response data through `parseOperationResponse(operation, data)` before
   returning the envelope. A mismatch throws and reaches the existing central error handler as a
   500 rather than widening or stripping silently. Request validation behaviour is unchanged.
   Branch handlers select the contract for the branch they took.
4. **The admin strict-parses every in-scope response, in every environment.** The admin's
   `requestOperation` builds the URL from the contract path and params, sends method/query/body
   through the existing axios client (and its success-envelope unwrapping), then parses `data`
   with the contract's response schema. The returned type is the parsed contract response, not a
   type assertion. The Mapbox `snapPreview` call stays outside the operation table because its
   response naming already mismatches the admin type (`distance_meters` vs camelCase
   `SnappedPath`); fixing that is separate work.
5. **The contract is still never attached as a Fastify `response` schema.** ADR-0037's reason
   stands: Fastify's serializer strips undeclared fields and would make additive payload changes
   breaking. Runtime parsing adds enforcement without changing serialization or the wire.
6. **Verification is driven by the contract table.** The server integration suite invokes every
   operation through its contract request schemas, strict-parses every response, and asserts the
   set of exercised ids equals `ADMIN_OPERATIONS`. Shared contract tests cover operation/table
   invariants and type-level shape checks; a server unit test keeps drizzle `pgEnum` labels equal
   to the shared enum tuples.

## Alternatives considered

- **Leave the contract type-only and test-only (ADR-0037 status quo).** Rejected: a runtime
  mismatch could ship and reach the dashboard before any test noticed, and the user asked for
  runtime parsing in dev/test/prod.
- **Create a separate npm package for the contracts.** Rejected for now: a subpath in
  `@komyuter/shared` gives explicit isolation and imports without another package, version and
  workspace link; it can be split later if the boundary needs separate release cadence.
- **Parse responses in a single axios interceptor or server hook.** Rejected: the interceptor
  does not know which operation was called (and branches share paths), so the contract would be
  inferred from the URL rather than named; the operation table is the explicit source.
- **Runtime-parse requests with the operation schemas on both sides.** Rejected: it would duplicate
  or change server validation and risk changing request behaviour, contrary to wire-neutral.
- **Split the direction create/update endpoints so each branch has one contract path.** Rejected:
  endpoint changes are out of scope and belong to the follow-up issues (#126, #127); branch
  contracts model today's wire exactly.
- **Attach the schemas as Fastify response schemas.** Still rejected per ADR-0037 §2.
- **Bring the Mapbox preview into the contract table now.** Rejected: it has a pre-existing
  field-naming mismatch and is outside this restructure; modelling it would force a wire change.

## Consequences

- A response shape change that is not reflected in the contract fails at request time (500 on
  the server; a thrown parse error in the admin) in every environment, and fails the integration
  suite before merge. A schema bug can therefore turn a previously tolerated read into a 500 —
  deliberate, because the contract is the truth.
- Admin callers get a runtime-verified response matching `OperationResponse<typeof op>` rather
  than an unchecked cast.
- Method, path, params, success status and response shape for an in-scope endpoint live in one
  shared place; adding an endpoint requires adding its contract to `ADMIN_OPERATIONS`, which the
  completeness assertion enforces.
- The server's Fastify request schemas remain the validation authority. Operation request schemas
  are type/test documentation and must be kept in step by hand when a Fastify request schema
  changes.
- The root `@komyuter/shared` barrel is unaffected; consumers opt into the subpath.

## Non-goals

- Payload or validation changes, splitting endpoints, or fixing follow-ups #126 and #127.
- Mapping `snapPreview` to a contract or resolving its field-naming mismatch.
- Runtime request validation in the admin or replacing Fastify request validation.
- Accounts/Roles DTOs, the independent export contract, `apps/mobile`, and database migrations.
- Attaching Fastify `response` schemas or changing serialization.
