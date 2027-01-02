# ROADMAP — Komyuter admin dashboard milestones

This file is the **milestone authority** for the admin dashboard: the order of work, what each
milestone delivers, and the condition that closes it.

`docs/ADMIN.md` §6 keeps the admin-surface roadmap items (`R1`–`R8`) with the FR/SC references that
nothing else duplicates. This file groups those items into milestones and owns the **sequence and the
exit criteria**. Where the two disagree about _order_, this file wins; where they disagree about _what
an item means_, `ADMIN.md` wins.

## How to read this

A milestone is **not** closed because its code merged. It is closed when its exit criterion is
demonstrably true, and each milestone is given exactly one criterion that can be observed by someone
other than the author. Where a milestone delivers a decision, the decision is recorded in `docs/adr/`
before its code; ADRs are referenced from the milestone that implements them.

Milestone ids (`M1`, `M2a`, …) are stable — reference them in commit messages and specs rather than
restating the milestone name.

## Milestone overview

| ID       | Milestone                          | Delivers                                                                                                      | Depends on |
| -------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------- |
| **M1**   | Staging environment (thin deploy)  | One Railway service live on Railway Postgres (ADR-0035), owner Account bootstrapped                           | —          |
| **M2a**  | Authorization core                 | Roles, Permissions, Super Admin, grant-subset guard                                                           | M1         |
| **M2b**  | User-management surfaces           | Account lifecycle, attribution, session revocation, read-only workspace                                       | M2a        |
| **M2c**  | Collaboration safety               | Version stamp, per-user drafts, three-way merge with a resolver                                               | M1         |
| **M2d**  | Admin state-machine hardening      | All 59 audit findings closed: creation invariant, save freeze, aggregate versioning, state fixes              | M2b, M2c   |
| **M3**   | v1 — complete route modeling       | `R3` loading restrictions, `R5` shared fare rule, route header + detour switcher                              | M2a        |
| **M4**   | Reliable CI and CD                 | Merge to `dev` → staging, merge to `main` → production behind approval, migration gate, IaC, rollback runbook | M3         |
| **M5**   | v1.1 — plotting power and polish   | `R6`, `R7`, `R8`, `FR-004`, power-editor features                                                             | M4         |
| **M6**   | Sandbox playground                 | Algorithms in `@komyuter/shared` behind a real navigation endpoint                                            | M5         |
| _mobile_ | Commuter app (outside this record) | —                                                                                                             | M6         |

## Dependencies

The sequence is not a preference — four edges are hard, and the rest are tracking order.

- **Everything depends on M1.** There is no environment to plot into and no Account to plot as until the
  app is reachable. This is why the deploy is deliberately thin and deliberately first.
- **M2a is what unblocks groupmate plotting.** Distinct Directions do not collide, so once Roles and
  Accounts exist, several people can plot different routes at the same time. M2a — not M2b, not M2c —
  is the milestone that turns "the dataset can grow" from an intention into a fact.
- **M2c must land before several plotters share one Direction.** Until there is a version stamp, the
  save path is a blind overwrite whose copy claims a concurrency check the server does not perform, so
  shared-direction plotting before M2c is silent data loss. It does **not** block distinct-route
  plotting.
- **M2b depends on M2a** and hardens what M2a exposes: attribution and read-only degradation are
  honesty and accountability, not dataset growth. They gate neither M3 nor the plotters.
- **M2d closes M2b and M2c rather than extending them.** Both are code-landed; their exit criteria
  were never evidenced as closed. M2d's first section is that evidence, and its remaining work is the
  59 findings from `docs/audits/2026-12-05-admin-state-machines.md`. It gates no later milestone, but
  shared-Direction plotting is not trustworthy until its P0 tranche lands.
- **M3 depends on M2a** for Accounts only; the route-modeling work itself is independent of M2b and
  M2c.
- **M4 depends on M3** because the migration gate needs a schema change to gate, and `0015` (restriction
  kind) is the first
  one to arrive after M1.
- **M5 and M6 depend on M4** in that their releases are expected to travel the pipeline rather than be
  deployed by hand.
- **The mobile app depends on M6** for its algorithm contract: the navigation endpoint built there is
  the one the commuter app will call.

M2a, M2b and M2c are **tracking splits, not gates**. If working in a different order turns out to be
easier — for example landing the version stamp before the Account lifecycle — that is allowed, provided
the M2c-before-shared-direction-plotters edge above still holds.

## M1 — Staging environment (thin deploy)

**Goal.** Get the admin dashboard onto a real URL before any feature work, to prove hosting, database,
auth and configuration end to end — and to unblock everything after it.

**Deliverables.**

- ADR-0018 implemented: a single Railway service running the Fastify API, which also serves the built
  admin SPA from the same origin via `@fastify/static`.
- `apps/server`: a real `start` script, and an SPA history fallback that **excludes `/api/*`** so
  `NotFound.tsx` and the API's own 404s do not compete for the same handler.
- `apps/admin/.env.production` committed with an intentionally empty `VITE_API_URL` — production is
  same-origin, and this stops a machine-local `apps/admin/.env` from baking `localhost:3000` into a
  release build.
- A Railway Postgres database as the **staging** data plane
  (`docs/adr/0021-branching-and-environments.md`,
  `docs/adr/0035-railway-postgres-and-in-app-auth.md`):
  `db/migrations/*.sql` applied by the shared runner. Production has
  its own database.
  `apps/server/src/scripts/seed-local.ts` is **not** applied to a
  deployed environment — the documented dev credential must not exist
  in either one.
- A one-off owner-bootstrap script (Better Auth secret) that creates the first **Account** and its auth
  identity, since no dashboard surface can exist before the first Account.
- The Railway service configured per `docs/adr/0022-railway-platform-utilization.md`: Dockerfile
  builder, `dev` branch, watch patterns, health check on `GET /api/status`, and the
  `asia-southeast1-eqsg3a` region.
- Railway service variables: `DATABASE_URL`, `BETTER_AUTH_SECRET`,
  `ADMIN_ORIGINS`, `ALLOW_DEV_CREDENTIAL=false`, `MAPBOX_SECRET_TOKEN` — and deliberately **not**
  `ADMIN_EMAIL`/`ADMIN_PASSWORD`, which only the bootstrap script consumes (ADR-0022 §9).
- `envSchema` no longer requires `ADMIN_EMAIL`/`ADMIN_PASSWORD`; `loadAdminCredentials()` requires them of
  the two contexts that actually use them — the bootstrap script and the integration harness — so the
  service boots on the variable set above (ADR-0022 §9.1).

**Exit criterion.** A second person opens the deployed URL, signs in as the owner Account, and plots a
route end to end; the shipped CSP contains no API origin; a foreign `Origin` is refused, and the
documented dev credential is refused.

## M2a — Authorization core

**Goal.** Replace the binary "is this user present in `admin_users`?" rule with Roles and Permissions,
without changing what any current Account is able to do.

**Deliverables.**

- ADR-0019 implemented: permission constants declared once in `@komyuter/shared` (explicit `1 << n`,
  never positional) plus the capability module derived from them.
- A `roles` table (name, position, permission set) and `admin_users.role_id`.
- **Super Admin** as an immutable ownership property — the single owner Account.
- The existing single authorization seam (`isAdminUserId` in `apps/server/src/api/auth.ts`) extended to
  check capabilities server-side; `GET /api/admin/me` returns the effective set.
- The **grant-subset** guard: you may not create or edit a Role carrying a Permission you do not hold,
  and you may not modify or assign a Role at or above your position.
- Invite-only provisioning.

**Exit criterion.** An Account whose Role lacks a capability is refused (403) by the corresponding
endpoint and served (200) by one it holds; creating a Role with a subset of the creator's Permissions
succeeds while granting a Permission the creator lacks is rejected; the Super Admin cannot be demoted,
deactivated or deleted by any caller, including itself.

## M2b — User-management surfaces

**Goal.** Make the access model usable and honest: the surfaces that manage Accounts, and a UI that
never offers an action the Account cannot perform.

**Deliverables.**

- Create an Account (email plus a server-generated temporary password) with a Role; change a Role;
  deactivate and reactivate; force a password reset on another Account within your reach.
- Session revocation on deactivation; a Role change applies on the next request without a new sign-in.
- The last-owner lockout guard: the schema trigger that makes the Super Admin undeactivatable as well as
  undemotable and undeletable.
- `created_by` / `updated_by` attribution on every entity (ADR-0025).
- Full read-only workspace degradation: map, selection and pan keep working, while add stop, snap,
  rewire, detour and restriction editing, delete and save are **absent**, the properties show values
  read-only, and the action bar reduces to read-only status. The Fares, Export and Accounts surfaces
  degrade from the same effective set.

**Exit criterion.** A write-less Account can open the workspace and every mutating affordance is absent
rather than merely failing; deactivating an Account revokes its live session on the next request; a Role
change takes effect without a new sign-in; every route, direction, stop, detour and restriction written
from M2b onward records who created and last updated it.

**State at 2026-12-05.** Code-landed as `40f73dd` (PR #49). Closure evidence for this exit criterion is
tracked in **M2d**: the audit found session and account-lifecycle defects that keep the milestone open.

## M2c — Collaboration safety

**Goal.** Let more than one person plot the same dataset without silently destroying each other's work.

**Deliverables.**

- ADR-0020 implemented: a version stamp on the route and direction save path, and a 409 when the base
  is stale — making the existing conflict copy true rather than aspirational.
- ADR-0031 implemented: stop ids survive a save — the payload carries them, the save updates in place
  and deletes only what is gone — including the derived return's stops.
- Per-user draft slots, replacing the single-slot `localStorage` draft.
- A client-side three-way merge (base = the draft's loaded snapshot, mine = the draft, theirs = the
  server's current state) with a resolver UI.
- The stop list and metadata merged semantically (union; order conflicts resolved by the plotter).
- The polyline **never merged** — take one side, then re-snap.

**Exit criterion.** Two sessions based on the same version converge through the resolver with no stop,
name or instruction lost, and the resulting geometry is one of the two snapped polylines; two plotters
on different routes keep their own drafts across a reload.

**State at 2026-12-05.** Code-landed as `e6730bd` (PR #59). The version stamp, per-user drafts, merge and
resolver exist, but the audit found the creation path outside the protocol and several base/merge
handling defects; closure evidence is tracked in **M2d**.

## M2d — Admin state-machine hardening

**Goal.** Close the 59 state-transition defects recorded in
`docs/audits/2026-12-05-admin-state-machines.md`, and supply the closure evidence M2b and M2c never had.
This milestone fixes transitions; it does not add product surface.

**Deliverables.**

- **P0 — data integrity and privilege** (W1, W2, W3, W4, A2, A3): one active base Direction enforced in
  the schema and API; the save cycle frozen with a bounded timeout; lossless stop hydration; a save epoch
  so an async completion cannot write across a Route switch; the forced-change and owner-active
  invariants enforced server-side.
- **P1 — concurrency and state correctness** (S, N, W, D, R, F findings): one **Direction Version**
  governs the base polyline, its detours and its restrictions, and every positional write
  compare-and-swaps it; draft ownership and leave guards become transition-level; session, account,
  detour, restriction and fare machines close their stranded and stale states.
- **P2 — UX hardening and documentation** (P, X findings): search, map, overview-cache and error-surface
  defects; the stale `docs/ADMIN.md` claim.
- The execution plan — work packages, sizes, dependencies, migrations and test strategy — is
  `docs/audits/2026-12-05-admin-state-machines-plan.md`.
- ADR-0020 is amended (creation is not a save; the Direction Version's aggregate scope), ADR-0019 is
  amended (owner must be active, same-password refusal, reset ordering), and `CONTEXT.md` gains the
  terms **Save cycle**, **Draft ownership** and **Direction Version**.

**Exit criterion.** Every tracker ID is `Done` with a test reference or `Won't fix` with a rationale;
each P0 defect has a red-first reproduction; CI runs the server integration suite and the provider
harness; the migrations are applied to staging and `pnpm check:data-plane` passes there.

## M3 — v1: complete route modeling

**Goal.** Finish the route model so the dataset can be plotted completely, then cut the first release.

**Deliverables.**

- `R3` — loading restrictions over `R1`'s editor: a polyline index range with one kind
  (`no_loading`, `no_unloading`, or `both`).
- `R5` — extract the LTFRB fare rule into `@komyuter/shared` as `fareCalculator`, and rewire the admin
  fare validators and the mobile app onto it.
- The route header and detour switcher (ADR-0033): 48 px shell header, route and branch popovers,
  detour management moved out of the bottom-left card.
- The `v1.0.0` release itself.

**Exit criterion.** Every entity in the domain model — routes, directions, stops, detours, detour stops,
restrictions, fare configs — can be created, edited and removed from the admin UI; the restriction-kind
migration is applied to **staging** through the M1 migration path; tag `v1.0.0` exists and staging is
deployed.

**Status: complete.** R1, R3, R4, R5 and ADR-0033 landed on `feat/m3-complete-route-modeling`, with
shared/server/admin suites green; the migrations are applied to staging, `v1.0.0` is tagged, and
staging is deployed.

## M4 — Reliable CI and CD

**Goal.** Make deploying routine rather than manual, with schema changes gated.

**Deliverables.**

- Merge to `dev` deploys staging; merge to `main` deploys production behind **Railway's native
  deployment approval** (`docs/adr/0022-railway-platform-utilization.md` §4); a version tag records the
  release (`docs/adr/0021-branching-and-environments.md`).
- Migrations run as the service's **pre-deploy step** (`preDeploy`, the image's guarded
  `deploy/pre-deploy.mjs` wrapper over the shared `deploy/db-migrate.mjs` runner), which is ADR-0018
  §5's "explicit deploy step before the new container goes live, never at container boot" implemented
  natively (ADR-0022 §3). This supersedes M1's manual form of the same step.
- Adoption of `.railway/railway.ts` IaC (ADR-0022 §2), gated on a spike confirming that one authoring
  file can express a per-environment `source.branch` — with the fallback ADR-0022 §2.3 prepares for the
  case where it cannot. `railway.json`/`railway.toml` are never created: the format stops being read on
  2026-12-01.
- A `railway config plan --detailed-exit-code` drift check, so configuration in source and
  configuration on the platform cannot diverge silently.
- A written rollback runbook, exercised at least once.

**Exit criterion.** A merge to `main` produces a production deploy through the pipeline with no manual
shell work, including the migration step; `railway config plan` reports no drift; a deliberately broken
migration is rolled back using the runbook.

**Status (2026-12-31): closed.** The pipeline is merged and live in both environments. `.railway/railway.ts`
covers staging and production with `ctx.isEnvironment`, including a Railway Postgres per environment
(staging `postgres`, production `postgresprod`, PG17 + PostGIS, `asia-southeast1-eqsg3a`); the guarded
pre-deploy runner is in the image and wired into the service; the drift jobs gate `dev` and `main`; and
the import/export scripts, data-plane probe, domain cutover procedure and rollback runbook are in place.
The Railway Postgres cutover from Supabase completed on 2026-12-31 (`docs/plans/railway-postgres-migration.md`,
frozen `completed`): production was seeded from the T002 baseline (6 routes / 12 directions / 194 stops /
1 fare config) with an active Super Admin owner and the full chain through `0022`, deployed through the
approval-gated pipeline, and the rollback lever was exercised on both environments with checklists G4/G5
green. Both rollback drills (#81) ran on staging on 2026-11-10 through the former Supabase pre-deploy
path and are recorded in `docs/ROLLBACK.md` §Exercise log; the runbook's Railway-native drill procedure
has not been re-run. No tag is cut in M4 (`v1.0.0` is M3's release). The former Supabase projects await
decommission in their dashboard, and volume backup schedules remain a dashboard action.

## M5 — v1.1: plotting power and polish

**Goal.** Close the documented planned items and add the editor power that makes bulk plotting fast for
several people.

**Deliverables.**

- `R6` — overview / network page: a read-only map of all routes plus stats.
- `R7` — export UI wired to `GET /api/admin/export/dataset`.
- `FR-004` — fare type on route rows.
- `R8` — dataset import replacing the disabled placeholder; this is also the seed-data import path.
- Power-editor features: bulk import from GPX or JSON, vertex-level polyline editing, direction
  duplication with offset geometry, and batch stop operations.

**`R4` left this milestone.** The Mapbox geocoding proxy shipped ahead of M5 as the fix for #16: the POI
pill was live in the workspace (`PoiSearchBar`), but the production CSP's `connect-src` refused
`nominatim.openstreetmap.org`, so search was dead in every deployed build — and widening `connect-src`
instead is refused (`specs/009-auth-quick-wins/contracts/csp-policy.md`). The proxy is same-origin, so no
CSP directive changed.

What it serves now is Mapbox **Search Box `/forward`**: one call returns located candidates, so the map
can dot every hit and preview one on hover. The classic geocoding endpoint was dropped on measured data,
not taste — with a hard `bbox`, "SM City Iloilo" returned a road in Leganes and `types=poi` returned
nothing. Two behaviours follow from the answer: a confident one (a single hit, or a top hit whose name
_is_ the query) marks the place and flies, while an ambiguous one lists, dots and frames the candidates.
The pill renders outside `<Map>`, where `useMap()` resolves to nothing, so both camera requests travel
through the store to `PoiFocuser`, which lives inside the map.

**Exit criterion.** A second person exports a dataset from staging, imports it into a fresh environment,
and gets the same routes; a direction can be plotted from a GPX trace without hand-placing every stop;
the release reaches production through the M4 pipeline.

## M6 — Sandbox playground

**Goal.** Test the main algorithms from the admin UI before mobile development commits to them.

**Deliverables.**

- The canonical algorithms (routing, fare, detour) implemented in `@komyuter/shared` and exposed
  through a real navigation endpoint in `apps/server` — the ADR-0017 seam, so the contract tested here
  is the one the mobile app will call.
- A playground surface in the admin app that runs a chosen route or origin–destination pair through the
  algorithms and shows the result.
- A checked-in golden set of hand-verified route plans, beside `navbench/fixtures/`
  (`navbench/fixtures/oracle/` is generated), as the regression baseline.

**Exit criterion.** A plotted route can be run through routing, fare and detour computation from the
admin UI and the result shown with its distance, fare and transfer count; results are compared against
the checked-in golden set, and a divergence fails visibly.

## Decided, not yet scheduled

These ADRs are agreed and unimplemented. They sit outside the milestone sequence above, and each names
its own prerequisite.

- **ADR-0026 — service area.** One stored polygon, enforced at stop and direction save and at
  navigation.
- **ADR-0027 — dataset versions and publish.** Whole-dataset snapshots behind a per-environment
  pointer; supersedes ADR-0020's "no server-side revision history" clause. Its publish gate requires
  **stable stop ids** (§9).
- **ADR-0028 — direction waypoints.** Shape waypoints, snap modes and manual segments. It rewrites what
  a direction save carries, and it too requires stable stop ids (§10).
- **ADR-0029 — open routing and geocoding.** Provider interfaces replace Mapbox on the critical path.
- **ADR-0030 — mobile renderer and Geo-AR.** MapLibre on both surfaces; Geo-AR only.

**Why they bear on M2c.** ADR-0020's version stamp is M2c's own deliverable, and M2c also lands
ADR-0031: stop ids are stable from the first save, for both Directions of the pair. ADR-0027 and
ADR-0028 required that before they could be implemented; the requirement is met, and neither ADR is
implemented yet.

## Architecture review recommendations (2026-12-31)

The 2026-12-31 architecture review (`improve-codebase-architecture` audit) found nine places where a
module's interface is larger, or its implementation more duplicated, than the work warrants. They
are recorded here in recommended order: the three **Strong** candidates first, then the five **Worth
exploring**, then the one **Speculative**. None is a milestone — each changes shape, not product
surface — and each travels the M4 pipeline as a `chore/*` or `refactor/*` pull request to `dev`. An
item that changes a rule the ADRs own records that decision before its code. The audit report itself
is not checked in; these entries are the record.

**Strong — the recommended next work.**

1. **Pull the Save Cycle out of `RouteWorkspaceProvider`** (in-process). One module owns route
   queries, draft persistence, conflict merge, history patching and navigation guards, so save rules
   can only be tested through a jsdom harness. Deepening: a plain-TypeScript Save Cycle module behind
   a small interface — ownership token, base versions, ordered cycle, conflict re-base — with the
   provider as the adapter that binds hooks and toasts. ADR-0020's rule is enforced in one place.
   Plans: `docs/plans/save-cycle-extraction.md` and
   `docs/plans/save-cycle-controller-redesign.md` (both completed — the controller owns the base
   versions and returns one outcome envelope). Audits:
   `docs/audits/2027-01-01-save-cycle-state-machine-audit.md` and
   `docs/audits/2027-01-01-save-cycle-controller-state-machine-audit.md`.
2. **Share one geometry truth** (in-process). The server reimplements distances already in
   `@komyuter/shared`, and the admin copies the endpoint rule with a different result shape, so
   save-time and publish-time validation can disagree. Deepening: every distance, tolerance and
   path-validity rule lives once in shared geometry, consumed by server validation, server derive
   and admin save validation (ADR-0028 §8). Plan: `docs/plans/shared-geometry-truth.md`
   (completed — canonical tolerances and path rules in `packages/shared/src/geometry/`; loop-close
   unified at 150 m; server stop coverage on direction write). The geometry-truth redesign shipped
   in `ce2fac9` and is recorded in `docs/adr/0036-shared-geometry-rules.md`: `GeometryIssue` rule
   codes with one check order, point-to-path stop coverage, derived-return validation with
   conditional 150 m rotation, command-only geometry writes (`PUT` requires stops; legacy
   no-stop `POST` creation retained), dataset-import geometry validation, and explicit admin detour
   loop state (`none | building | ready | error` with `ready` + shared detour geometry required to
   save). Audits: `docs/audits/2027-01-01-shared-geometry-save-gate-state-machine-audit.md`
   (historical first delivery) and
   `docs/audits/2027-01-01-shared-geometry-redesign-state-machine-audit.md` (SOUND; its post-audit
   addendum verifies the Save Cycle detour half end to end).
3. **One wire contract in `@komyuter/shared`** (in-process). Route, Stop, Direction and Detour are
   described four times — shared types, shared schemas, server entities, admin `routesApi` — and the
   copies have drifted. Deepening: one schema per wire entity in shared, with server and admin
   types derived from it (ADR-0025, ADR-0034). Plan: `docs/plans/one-wire-contract.md` (completed —
   strict zod read and response schemas in `packages/shared/src/schemas/domain.ts`, inferred entity
   and envelope types, shared enum lists feeding drizzle `pgEnum`, server and admin duplicates
   deleted). The rule is recorded in `docs/adr/0037-one-wire-contract.md`; PR #128 was reshaped to
   per-operation contracts on a dedicated `@komyuter/shared/contracts` subpath with runtime
   response parsing on server and admin in every environment (`docs/adr/0038-operation-contracts.md`),
   proven by `apps/server/tests/integration/wire-contract.test.ts` (contract-driven strict parse of
   every in-scope admin success payload). Audits:
   `docs/audits/2027-01-01-admin-direction-save-cache-state-machine-audit.md` and
   `docs/audits/2027-01-01-operation-contracts-direction-save-state-machine-audit.md` (both SOUND;
   the latter's post-audit addendum records the Save Cycle contract-parse and shared geometry
   cross-system tests). Follow-ups: #126 (overview over-fetches full stops) and #127 (non-plotted
   direction create omits `version`).

**Worth exploring — recorded after the Strong three.**

4. **Deploy scripts: one target and guard module** (local-substitutable). Environment guards, pg
   resolution and chain listing are rewritten in `db-migrate`, `check-data-plane`, `pre-deploy` and
   `db-reset`, and they have drifted: a modified applied migration fails one script and passes the
   other. Deepening: one guard module every script imports (ADR-0035 §6).
5. **One editing-session controller for the four stores** (in-process). "Which editor is live" spans
   the plotting, detour, detour-preview and restriction stores, with the header, page and provider
   each writing them directly. Deepening: one module owns opening, closing, Esc order and undo/redo
   routing. **Completed** — ADR-0039 replaced this with one editing session over one direction
   document; `docs/plans/editing-session-controller.md` is the plan and progress record (phases 0–5
   landed; only optional T120, the batch `PATCH` direction endpoint, remains open). The surrounding
   systems and follow-up candidates are surveyed in
   `docs/plans/editing-session-post-redesign-survey.md`.
6. **One child-write save protocol** (in-process). Detour and restriction saves each carry their own
   outcome, ownership check and conflict mapping, and the Save Cycle repeats re-base and warning
   union for both. Deepening: one protocol, two thin adapters, one outcome shape (ADR-0020 §M2d).
7. **Server read-model seam** (in-process). Row-to-wire mapping is hand-built in every handler,
   `iso()` is copied in seven modules, and the overview endpoint over-fetches full directions.
   Deepening: one read-model module — mappers, attribution resolver, direction guard, summary
   loader — extending the `version.ts` seam.
8. **One route-metadata module** (in-process). The same five Route metadata fields are compared and
   normalised with different default rules in five places, including inside the provider file.
   Deepening: one pure module for fields, defaults, dirty check, patch, equality and merge.

**Speculative — recorded last.**

9. **Storage seam: one adapter, one draft store** (local-substitutable). Four storage paths handle
   persistence differently, the `StorageLike` seam is copied verbatim, and two barrels re-export
   nothing. Deepening: one storage adapter over `StorageLike`, one draft store for all three key
   families, and the pass-through barrels deleted.

## Post-redesign survey of the editing stack (2027-01-02)

After ADR-0039 phases 0–5 the editing core is settled, so
`docs/plans/editing-session-post-redesign-survey.md` inventories the systems around it — the
plotting facade, editor adapters and draft persistence, Save Cycle, provider glue, routing
precedence, map scene, wire/query layer and the three storage families — and records ten gaps
and dual paths with a set of candidate follow-ups. It is a facts-and-candidates survey, not a
milestone and not an ADR. The candidates overlap existing items above (candidate 6 child-write
protocol, candidate 9 storage seam) and optional T120.

The sharpest candidates, in suggested order:

- **A. Diff-driven child saves.** Persist detour and restriction halves from
  `buildSavePlan`'s diff rather than the open editor view, retiring the committed-change dead
  end where the cycle refuses `child-save-failed` because no dirty editor is open.
- **B. Delete the dead reducer save/draft/Escape machine.** `SaveState`, save effects/intents and
  Escape intents have no production runner; the live paths are the Save Cycle, the provider
  draft writer and `plotting/routing.ts`.
- **C. Unify draft persistence on one session payload.** Collapse the legacy `DraftPayload` and
  the separate detour/restriction slots into one `SerializedSession` restore path, deciding
  whether a restored preview reopens its editor.
- **H. Provider-level integration tests.** Cover `applyDraft` → restore, detour-only save and
  the `child-save-failed` guard at the provider seam.

The remaining candidates (provider decomposition, session-owned routing precedence, one scene
path for overview/conflict, splitting `reduce.ts`, doc refresh, T120) are recorded with their
trade-offs in the survey.

## Deferred and out of scope

These items are deliberately **not** in any milestone. Two of them carry a risk worth stating plainly
rather than leaving to be discovered.

### Traces and trust-score calibration — mobile-gated

There is no `traces` table, no traces API and no shared trace types, and `specs/001` records the
clarification that trace ingestion and trust scoring were deferred. A **Trace** is produced by the
commuter app, which sits after M6. So no amount of admin work produces calibration data: the MHD trust
score (ADR-0003) is implemented but stays **uncalibrated**, and calibration is nobody's deliverable.

Risk: calibration data accumulates in real time, so it cannot be back-filled at the end. If the thesis
needs a calibrated trust score, the only levers are starting the mobile app earlier or adding an
interim ingestion path (for example accepting uploaded GPX rides) — the second was considered and
rejected here in favour of keeping the admin scope closed.

### Fare and distance ground truth — offline by choice

Per-leg fare and distance ground truth is field-survey data, not plotting output. It lives outside the
repo (a spreadsheet or thesis appendix) and is reconciled against the LTFRB rule by hand. No admin
surface, table or endpoint is added for it. `R5` is where it could later become real assertions: once
`fareCalculator` lives in `@komyuter/shared`, surveyed fares are test fixtures rather than a dataset.

### PR preview environments — not in M4

An ephemeral deploy per pull request needs a per-PR database and environment. That cost is not
justified at this scale, so M4 ships two long-lived environments (staging and production) and nothing
else. `docs/adr/0022-railway-platform-utilization.md`'s non-goals record the other platform features
refused for this project and why — CDN caching (actively unsafe here, because one origin serves the SPA
and `/api/*`), buckets, application volumes, WAF Under Attack Mode, static outbound IP and shared
variables. (Database volumes are a separate matter, declared per environment by ADR-0035.)

### The CI gap — closed

`apps/server`'s integration suite now runs in the path-filtered `.github/workflows/server-integration.yml`
(closed in M2d, green since 2026-12-06, run `47616231623`). It runs on `ubuntu-latest` against a
service Postgres (`ghcr.io/railwayapp-templates/postgres-ssl:17`, the same image local and Railway use),
exports the test environment, and runs `pnpm --filter server test`; the suite recreates its own
`komyuter_test` database from `db/migrations/` and drops it afterwards. The path filter covers
`apps/server/**`, `packages/shared/**`, `db/**`, `deploy/**`, `pnpm-lock.yaml` and the workflow itself,
so unrelated pull requests stay database-free.

**History.** The original M2d workflow ran against a Supabase CLI stack; PR-B/PR-C replaced it with the
service Postgres and `db/migrations/` (ADR-0035). Until 2026-12-06 the job had never passed — it failed
in `supabase start` rather than in the suite (`supabase/seed.sql` still wrote the dev Account the way
it did before M2a, and a clean database refused the row on `admin_users.role_id NOT NULL`). The lesson
worth keeping: a CI job that has never gone green is unverified, not passing.

**What remains** is a repository setting, not workflow code: adding `Server integration` to the required
checks on the protected branches (`dev` and `main`). The platform's "wait for CI" setting (ADR-0022
§5.4) refuses a red pipeline but does not make the check required by itself.

### Out of scope by existing decision

- ETA anywhere in navigation output (ADR-0009).
- Vehicle-specific restricted zones and multi-vehicle routing (ADR-0012).
- Any full rewrite of the Node CRUD server, and pgRouting (ADR-0017).
- Multi-region datasets — one region, Iloilo City (ADR-0010).
- The commuter mobile app itself; it consumes M6's contract but is not part of this record.

## Sequencing rationale

The order follows from six statements about the project, in its own terms.

1. **M1 before everything.** Admin Web App v1 is deployed first, to test the project's stability and its
   capacity for rapid development. The deploy is thin because the value is in the environment existing
   — hosting, database, auth and configuration proven end to end — not in what it contains.
2. **M2 before M3.** Plotting routes is how the dataset grows, and the plotters are other people, so
   growing the dataset requires Accounts before it requires more route-modeling features. M2a is the
   specific unlock.
3. **M3 is v1.** v1 is defined as the app plus the complete route model, so v1 is released at the end of
   M3 rather than at the end of all plotting work. Splitting at this point keeps the release-critical
   path clear of the least-defined work — the power-editor features sit in M5.
4. **M4 before M5**, so that v1.1 is the release which proves the pipeline rather than the release which
   waits for it.
5. **M6 after M5.** Once all advanced admin features are implemented, the next step is a sandbox
   playground to test the main algorithms before mobile development begins.
6. **Mobile last**, consuming the navigation contract M6 establishes.

## Open question — the M4 / M5 order

This was flagged during planning and resolved one way so the record could be written; it is the single
place where two stated intentions disagreed.

- The milestone list puts CD **after** the advanced plotting work: deploy → access control → advanced
  plotting → **then** CD.
- The release plan says **"CD is proven by v1.1"** — but v1.1 is itself part of the advanced plotting
  work, so it cannot both follow CD and be the thing that proves it.

This record resolves it as **M4 (CD) → M5 (v1.1 proves it)**, because that reading satisfies the more
specific statement and leaves the pipeline with a real release to be proven by.

**To flip the order:** move the `M4` row below `M5` in the overview table; set M5's _Depends on_ to `M3`
and M4's to `M5`; and restate M4's exit criterion as "the first version tag published after CD lands
deploys through the pipeline". Nothing else in this document depends on which way it goes.
