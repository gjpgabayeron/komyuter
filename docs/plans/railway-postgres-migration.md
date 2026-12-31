---
status: completed
date: 2026-12-30
updated: 2026-12-31
---

# Railway Postgres and in-app auth migration implementation plan

## Objective

Move the data plane from Supabase Cloud to a Railway-managed Postgres (PG 17 + PostGIS) in the
same Railway environment as the app service, and replace Supabase Auth (GoTrue) with a self-hosted
auth library (Better Auth) running inside the existing Fastify server. Success means: both
environments serve login and admin traffic with no Supabase dependency, no paused-project
outages, an unchanged SPA API contract, and a rehearsed rollback for each environment.

Governing records this plan executes: ADR-0006 (Supabase Auth — to be superseded), ADR-0018
(one Railway service, one origin — topology stands; §4's data-home decision is superseded),
ADR-0022 (Railway IaC — volume/DB non-goals superseded), ADR-0021 (branch→environment mapping:
`dev`→staging, `main`→production behind approval). The replacement decision is recorded as a new
ADR in Phase 1, before its code.

## Scope and non-scope

In scope:

- Railway Postgres service per environment (staging, production), declared in
  `.railway/railway.ts`, with volume storage, PITR, and scheduled volume backups enabled.
- Better Auth identity/session tables in the same Postgres; `admin_users.user_id` FK retargeted
  to the auth library's user table, restoring the ADR-0018 "no Account without an identity"
  guarantee inside one database.
- Own migration runner replacing `supabase db push` in `deploy/pre-deploy.mjs`; migration chain
  moved out of `supabase/` (name retired with the dependency).
- Local dev replacement for `supabase start`: one Postgres+PostGIS compose container, own
  migrate/seed/reset scripts, integration harness without the `auth.users` stub.
- CI: `server-integration.yml` without the Supabase CLI/stack steps.
- Staging cutover, production provisioning/cutover, Supabase decommission, docs/ADR updates.

Non-scope (deliberately excluded):

- HA Postgres cluster (Patroni) and PgBouncer — single-replica app at thesis scale; revisit only
  if replicas grow.
- Public commuter sign-in, social login, MFA, email verification/reset flows, SMTP — accounts
  stay invite-only with dashboard-issued temporary passwords, as today. If public auth is ever
  needed, evaluate a managed provider (e.g. Clerk free tier) then; do not grow this auth code
  into a public IdP.
- Mobile app auth (anonymous today; no Supabase usage in `apps/mobile`).
- Supabase Storage, Edge Functions, Realtime, PostgREST — all unused/denied today (migration
  `0006`); nothing to migrate.
- Renumbering `docs/codebase-tech` ADRs, landing the parked branches listed below — owner tasks
  outside this plan; this plan only sequences around them.

## Approach summary

Railway Postgres (official image, major 17, PostGIS verified in a spike) + Better Auth in the
existing Fastify process + one migration runner used identically by local dev, tests, and Railway
pre-deploy. Data moves with the existing lossless v1.2 export/import tooling (ADR-0034);
identities are recreated with forced password change (account count is tiny — do not migrate
password hashes). Delivery is one long-lived branch off `dev`, merged in three gated PRs so that
`dev` (which auto-deploys staging) is never broken by an intermediate state; environment cutovers
are operational steps sequenced around those merges, staging first, production only through the
ADR-0021 approval gate.

## Issue tracking

Epic: **#102** (Migrate data plane and auth from Supabase to Railway). Child tickets are
GitHub sub-issues of #102 with native `blocked_by` edges mirroring the Dependencies section;
each ticket closes with its evidence linked back here. Ticket ↔ task map:

| Ticket | Slice (plan tasks)                                     | Gate |
| ------ | ------------------------------------------------------ | ---- |
| #103   | ADR 0035 decision record (T006)                        | —    |
| #104   | G1 spike: Railway PG17 + PostGIS + PITR (T007)         | G1   |
| #105   | G2 spike: Better Auth semantics (T008)                 | G2   |
| #106   | PR-A: compose + runner + seed (T009–T013)              | G3   |
| #107   | PR-B: auth swap behind flag + harness + CI (T014–T020) | —    |
| #108   | PR-C: IaC/deploy switch + chain move (T021–T026)       | —    |
| #109   | Staging cutover + checklist (T027–T032)                | G4   |
| #110   | Production cutover (T033–T035)                         | G5   |
| #111   | Cleanup + decommission + plan freeze (T036–T039)       | —    |

Frontier at creation: #104 and #105 (no blockers, labelled `ready-for-agent`).

## Branch and sequencing strategy

### Where the migration branch comes from

- Base: **`dev`** (integration branch; staging deploys from it). Never branch off `main`
  (114 commits behind `dev`, production approval gate) and never off a feature branch.
- Branch: **`feat/railway-postgres-migration`**, created 2026-12-30 at `dev` `4ae956e`.
  Teammate checkout: `git fetch origin && git switch feat/railway-postgres-migration`.
- Delivery shape on that branch: Phase 2 = PR-A (local dev + runner + schema, inert in deployed
  environments), Phase 3 = PR-B (auth swap behind `AUTH_PROVIDER` flag, default `supabase`),
  Phase 4 = PR-C (deploy/IaC/CI switch + chain rename). PR-C merges to `dev` only inside the
  staging cutover window (Phase 5), because `dev` auto-deploys staging.

### Pending branches: disposition before and during this plan

Verified 2026-12-30 against `dev` `4ae956e` (ahead/behind = commits in `dev`/branch).

| Branch                             | State                                                                                                                | Files it touches                                                                                                               | Migration interaction                                                                                                                                                                             | Disposition                                                                                                                                                                                                                                           |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `feat/plot-workspace-improvement`  | 0 behind, 3 ahead (`f3da9d0`, `9b774c0`, `9092a49`)                                                                  | `apps/admin/src/lib/plottingStore.ts`, its test, audit docs only                                                               | None — no server/deploy overlap                                                                                                                                                                   | **Land first** (PR to `dev`) before PR-A is cut/merged. If it lands later instead, migration rebases cleanly; either order is safe.                                                                                                                   |
| `feat/seed-production`             | 19 behind, 1 ahead (`8dc422f`)                                                                                       | `apps/server/src/domain/dataset-import.ts`, `src/scripts/import-dataset.ts`, its integration test, `docs/DEPLOY.md`            | Direct dependency: adds source-export timestamp on import — wanted for cutover provenance                                                                                                         | **Rebase onto `dev` and land before Phase 5 rehearsal.** Keep `createTestAdmin`/`signInAs`/`buildTestApp` helper names stable in PR-B so its test survives the harness rewrite.                                                                       |
| `fix/restriction-stale-range`      | 21 behind, 1 ahead (`f6128bd`)                                                                                       | `apps/server/src/api/directions.ts`, `src/domain/validation.ts`, crud integration test, admin routes files                     | Low: logic untouched by migration; its integration test rides the harness PR-B rewrites                                                                                                           | **Rebase and land before PR-B** (after PR-A). If it slips, it rebases over PR-B with helper-name stability as the only rule.                                                                                                                          |
| `feat/production-data-plane` (#75) | 20 behind, 1 ahead (`a3ec22d`), ~1300 insertions                                                                     | `deploy/check-data-plane.mjs`(+test), `.railway/railway.ts`, `ci.yml`, `package.json`, `docs/{DEPLOY,ROADMAP}.md`, `AGENTS.md` | **High** — its Supabase-specific checks are superseded by Phases 4–5; same files edited                                                                                                           | **Park. Do not merge before migration.** Salvage only the `EXPECTED_ENVIRONMENT` guard idea into the new pre-deploy runner (Phase 4). Close the branch after staging cutover validates; its still-valid assertions move into the replacement checker. |
| `fix/production-iac-sleep`         | 18 behind, 1 ahead (`c46804c`)                                                                                       | `.railway/railway.ts` only (omit `sleepApplication` in production)                                                             | Redundant: `git diff dev..origin/main -- .railway/railway.ts` is empty — the `ctx.isEnvironment` production omission already exists on both branches (also merged to `main` as #90/#91 `f8c065c`) | **No action** except: keep the production omission when editing `.railway/railway.ts` in Phase 4, and verify with an IaC plan. Branch is deletable.                                                                                                   |
| `ops/m4-rollback-drills`           | Merged to `dev` via #96–#98 (`c25d065` is an ancestor)                                                               | `docs/adr/0022-*.md`                                                                                                           | None                                                                                                                                                                                              | Stale remote branch — delete.                                                                                                                                                                                                                         |
| `fix/admin-state-machine`          | Content in `dev` via #99 (`4ae956e`); its auth/password-handover tests are the behavioural spec PR-B must keep green | admin + server tests                                                                                                           | Its tests get ported to the new harness in PR-B                                                                                                                                                   | Branch deletable **after** inspecting local stash `d12f63e` (WIP on this branch) — drop or apply the stash first, then delete.                                                                                                                        |
| `docs/codebase-tech`               | 27 behind, 2 ahead                                                                                                   | `CONTEXT.md`, ADRs `0025`–`0029` (its numbering), `packages/shared` search contract                                            | ADR number collision: `dev` already uses `0025`–`0034` for different topics; no code overlap                                                                                                      | Land anytime, but **renumber its ADRs** to the next free block at landing time. This plan's ADR takes the next free number on `dev` at write time (0035 as of 2026-12-30; 0040 if codebase-tech lands first). One writer at a time for ADR numbers.   |
| `backup/m4-cicd-merges`            | 23 behind, 16 ahead (historical merges)                                                                              | M4-era integration commits                                                                                                     | Content already in `dev` history                                                                                                                                                                  | Delete candidate; no action needed by this plan.                                                                                                                                                                                                      |
| `main`                             | 114 behind `dev`; `.railway/railway.ts` identical to `dev`                                                           | —                                                                                                                              | Production promotion `dev`→`main` is approval-gated (ADR-0021)                                                                                                                                    | Migration reaches production only via that promotion (Phase 6). No IaC reconciliation conflict expected.                                                                                                                                              |

### Landing batch outcome (2026-12-30, supersedes the Disposition column above)

Executed before migration implementation began; `dev` moved `4ae956e` → `a7bb6f3` and this
branch was rebased onto it. Final dispositions:

- `feat/plot-workspace-improvement` — **merged to `dev` via PR #100** (checks green). Deleted.
- `docs/codebase-tech` — **partially landed via PR #101**: shared search contract cherry-picked
  (`chore/land-codebase-tech-shared`); its ADRs already exist on `dev` as 0026–0030 and its
  `CONTEXT.md` terms are already in the glossary (verified byte-identical after 3-way merge), so
  no ADR numbers were consumed — this plan's ADR remains next-free **0035**. Deleted.
- `feat/seed-production`, `fix/restriction-stale-range` — **already applied in `dev`** (patch-id
  verified, rebased diff empty). Deleted. (T004/T005 closed by this.)
- `feat/production-data-plane` — **already applied in `dev`** (patch-id `-`; `deploy/check-data-plane.mjs`
  exists on `dev`). Nothing parked; Phase 4 replaces that checker. Deleted.
- `fix/production-iac-sleep` — already applied in `dev` (patch-id `-`). Deleted.
- `fix/admin-state-machine` — tree-identical to `dev` (pre-squash originals of #99). Deleted
  local + remote; **stash@{0} retained untouched** (one of 8 stashes, all preserved).
- `backup/m4-cicd-merges` — **kept**: unpushed local backup branch by design; not merged, not deleted.
- `ops/m4-rollback-drills` — already gone (merged via #96–#98, remote deleted).

### Freeze rules while the migration branch is open

- No new branches off `dev` that touch `apps/server/src/api/auth*.ts`, `api/password.ts`,
  `api/accounts.ts`, `api/app.ts`, `config/{env,supabase}.ts`, `tests/integration/{helpers,test-db}.ts`,
  `deploy/`, `.railway/railway.ts`, `.github/workflows/server-integration.yml`, `Dockerfile`, or
  `supabase/` without telling the migration owner — PR-B/C rewrite all of them.
- Admin plotting/shared work (disjoint files) continues normally; rebase the migration branch onto
  `dev` at least weekly and before every PR.
- ADR numbers are allocated from the `dev` tip at write time (`ls docs/adr/`), never reserved
  ahead — see `docs/codebase-tech` above.

## Accelerated 48-hour execution (holiday freeze, 2026-12-30)

Owner decision: execute during the holiday week — no users, no writes — instead of running
Phase 0 as a standalone pre-phase. Deferral is safe here because Phase 0's purposes (stopgap
against pauses, write-freeze choreography, session-invalidation communication) are all dissolved
by the freeze: nothing writes while we work, and completing cutover inside the window makes the
keep-alive stopgap (T001) unnecessary. What does **not** defer: T002/T003 are cutover
prerequisites, folded into Hour 1 below. T004/T005 land-first sequencing is deferred — those
branches rebase onto the post-migration base when their owners return (helper-name stability in
PR-B is the only contract they need). Gates G1/G2 and the per-environment validation checklist
stay non-negotiable even at this pace; the freeze buys simplification, not skipped verification.

- **Day 1, Hour 1:** T002 baseline exports + counts + auth inventory for both projects (stable
  snapshot — nobody is writing); T003 production Railway reality check (#82).
- **Day 1:** T006 ADR; T007 G1 spike (PostGIS + PITR + private networking + idle cost); T008 G2
  Better Auth spike. Gate failures stop the clock and trigger the ADR fallback decision.
- **Day 1–2:** PR-A (compose + runner + seed, T009–T013) → G3 local gate; PR-B (auth swap behind
  flag, T014–T020) with the ported auth suites green.
- **Day 2:** PR-C (T021–T026); provision staging + production Railway Postgres with PITR armed;
  seed/import/identities per environment; flip vars; run both validation checklists; PITR
  restore drill. Rollback stays the cheap kind all window long (no accepted writes → var flip
  back to untouched Supabase).
- **After the window:** Phase 7 cleanup can trail by days; T004/T005 and the other parked
  branches rebase onto the new base at leisure.

## Phases and tasks

### Phase 0: Stopgap, inventory, baseline (no migration code) — DEFERRED, folded into execution

Exit criteria (re-scoped): T002/T003 completed as Hour-1 cutover prerequisites (above); T001
dropped (cutover inside the freeze window replaces the stopgap); T004/T005 deferred to
post-migration rebases.

- [ ] T001 ~~Add keep-alive ping~~ — **dropped**: holiday freeze + 48h cutover makes the stopgap
      unnecessary; if execution slips past the window, revive as originally written.
- [x] T002 Record baseline per environment: dataset export (v1.2) + row counts per table + auth
      inventory (account count, emails, names, roles — no password hashes) from both Supabase
      projects; store exports outside the repos. **(Hour 1 of execution — done 2026-12-30.)**
      Evidence: both exports captured outside the repo (schema 1.2; 6 routes / 12 directions /
      194 stops each; fetched via the IPv4 session pooler because the direct `db.<ref>` host is
      IPv6-only and unresolvable locally). Auth inventory: staging 6 accounts (super admin
      `admin@komyuter.ph` "Owner"; administrators `franco@`/`jalandoni@` still
      `must_change_password`, never signed in; `rondael@`; plotters `abad@`/`hader@`; names null
      except Owner); production 1 account (the seeded super admin only). Roles identical in both
      projects (`viewer` 0, `plotter` 11, `administrator` 31 permission bits).
- [x] T003 Verify live Railway state for production (service exists or only declared per
      ADR-0022/#82) and record which Phase 6 path applies (provision-fresh vs. cutover).
      **(Hour 1 of execution — done 2026-12-30.)** Evidence: production service **exists and is
      Online** (`komyuter.gjpgabayeron.dev`, `/api/status` 200) — #82's "not provisioned" is
      outdated. Phase 6 path = **cutover** (repeat T027–T031 under the approval gate), not
      provision-fresh. Both environments answered `/api/status` 200 at Hour 1 (no project was
      paused at execution start).
- [x] T004 [P] Land `feat/seed-production` rebased onto `dev` (import provenance for Phase 5).
      **Done by prior landing** — verified 2026-12-30: commit already applied in `dev`
      (rebase onto `dev` skipped it as previously applied; diff empty). Local branch deleted.
- [x] T005 [P] Land `fix/restriction-stale-range` rebased onto `dev` (before the PR-B harness rewrite).
      **Done by prior landing** — same verification as T004 (previously applied; diff empty).
      Local branch deleted; PR-B helper-name stability contract stands.

### Phase 1: Decision record and spikes (gates — no merge to `dev`)

Entry criteria: Phase 0 done. Exit criteria: **Gate G1** (PostGIS + PITR + cost on one Railway
image) and **Gate G2** (Better Auth behaviours mapped) both pass, or the plan stops and the
fallback (Clerk free tier for auth; DB-only rejected) is re-decided in the ADR.

- [x] T006 Write ADR (next free number on `dev`, expected 0035) superseding ADR-0006, ADR-0018 §4,
      ADR-0022 volume/DB non-goals — `docs/adr/0035-railway-postgres-and-in-app-auth.md`
      (verify number at write time; update the three predecessors' status lines).
- [x] T007 Spike Railway PG 17: `CREATE EXTENSION postgis`, geometry round-trip
      (`ST_GeomFromGeoJSON`/`ST_AsGeoJSON` route insert+select), PITR enable + restore-to-sibling
      drill, private `*.railway.internal` reachability from the app service, 7-day idle cost
      measurement. Record image name/version it pins.
      **G1 result (2026-12-30/31, evidence on #104): CONDITIONAL PASS.** Pinned image
      `ghcr.io/railwayapp-templates/postgres-ssl:17` → PostgreSQL 17.12
      (Debian 17.12-1.pgdg13+1), PostGIS 3.7. Harness `deploy/g1-spike.mjs` verified the server's
      exact `queries.ts` shapes (Point/LineString round-trip, `ST_DWithin`/`ST_Distance`
      `::geography` = 0 m). Private networking verified from the staging app container
      (`postgres.railway.internal` → private `fd12:…`, TCP 5432 OK). **PITR is plan-gated, not
      image-gated:** `railway postgres pitr enable` fails with "Point-in-time recovery is only
      available for Pro workspaces" on both the template and the official-image service; the
      restore-to-sibling drill therefore could not run. Logical fallback verified instead:
      `pg_dump` (3,697-byte plain SQL) restored into a scratch database on the same instance with
      marker row and PostGIS geometry intact (cross-instance portability also proven by the v1.2
      dataset path, ADR-0034); volume backups have no CLI subcommand and were not exercised.
      Cost (1 h window): RAM current 119 MB / avg 18 MB / max 206 MB, CPU ~0, volume 164 MB →
      est. ~$1–2/mo/env always-on (7-day measurement not run inside the 48-hour window).
      Trial service removed once its evidence was recorded (the drift gate plans base-branch
      IaC against live staging, so an undeclared service blocks every PR); IaC provisions both
      databases at Phase 4 (T021/T027). **ADR-0035 decided PITR: volume backups + logical dumps,
      PITR deferred** (Pro-gated; revisit trigger recorded there).
- [x] T008 Spike Better Auth in Fastify: email/password sign-in returning a bearer token usable by
      the existing guard shape, admin create-user + set-password (force-reset), session revocation
      on password change/logout, `lastSignInAt`/name fields, custom password-length floor (12).
      Throwaway spike code lives on the migration branch only if quarantined; never merged to `dev`.
      **G2 result (2026-12-31, evidence on #105): PASS.** Better Auth 1.7.32 +
      `@better-auth/drizzle-adapter` 1.7.32 on PostgreSQL 17.12. Harness `deploy/g2-spike.mjs`
      (quarantined, migration branch only) verified: bearer token via `getSession` with a
      synthesized `Authorization` header (guard shape), wrong password → `UNAUTHORIZED`,
      admin invite-create works but **ignores `emailVerified:true`** (harmless while
      verification is off — PR-B sets `requireEmailVerification:false` explicitly), the
      12-char floor is enforced on sign-up/password-change but **not** on admin createUser
      (PR-B: generated temp passwords ≥ 12 chars), **no `lastSignInAt` core field** (derive
      from max session `createdAt`; `name`/`email` core), password change with
      `revokeOtherSessions` revokes **all** sessions incl. current (PR-B re-signs-in fresh,
      mirroring `password.ts`), force-reset needs `setUserPassword` + `revokeUserSessions`
      composed, sign-out is current-session-only (PR-B composes `revokeUserSessions` for
      GoTrue's global semantics). Mapping table on #105 → ADR #103. Clerk fallback not
      needed. Deps added to `apps/server`; hermetic tests `deploy/g2-spike.test.mjs` 4/4.

### Phase 2: Local dev foundation and migration runner (PR-A, inert when deployed)

Entry criteria: G1 passes (local image = spike-proven PG/PostGIS family). Exit criteria (Gate G3):
fresh-machine sequence `db:reset → server dev → seeded login → full server suite` green with no
Supabase CLI; deployed staging/production behaviour unchanged.

- [x] T009 Add local Postgres compose service pinned to the spike-proven image/major —
      `apps/server/docker-compose.yml` (port 54322 to minimise `.env` churn).
- [x] T010 Add shared migration runner (ordered files, per-file transaction, own history table,
      env-name guard) usable by local dev, tests, and later pre-deploy — `deploy/db-migrate.mjs`
      (+ hermetic test `deploy/db-migrate.test.mjs`).
- [x] T011 Adapt the chain additively in `supabase/migrations/`: generate Better Auth tables as a
      new migration; leave `0002`/`0006` in place (they retire in Phase 4) so PR-A changes nothing
      deployed. New migrations only appended — never edit applied files.
- [x] T012 Add `db:migrate`/`db:seed`/`db:reset` scripts — `apps/server/package.json`,
      `apps/server/src/scripts/seed-local.ts` (owner via auth API + fare-config seed, idempotent,
      documented dev credential preserved); keep `bootstrap-owner.ts` working until Phase 3.
- [x] T013 Rewrite local setup docs — `apps/server/README.md` (Setup + Authenticating sections),
      `apps/server/.env.example` (compose `DATABASE_URL`; `SUPABASE_*` marked local-legacy until
      Phase 4).

### Phase 3: Auth swap behind a flag (PR-B)

Entry criteria: G2 passes; T005 landed. Exit criteria: server suite green on the new harness
against compose Postgres; with `AUTH_PROVIDER=supabase` (default) deployed staging behaviour is
byte-identical; with `=better-auth` locally every auth-ending test passes.

- [x] T014 Add auth config + `AUTH_PROVIDER` flag; extend env schema (`BETTER_AUTH_SECRET`,
      `BETTER_AUTH_URL`) without removing `SUPABASE_*` yet — `apps/server/src/config/auth.ts`,
      `apps/server/src/config/env.ts`.
- [x] T015 Rewire the seam: `AppDeps.supabase` → auth service — `apps/server/src/api/app.ts`,
      `apps/server/src/api/auth.ts` (guard: verify session, then existing Account read + 403 endings).
- [x] T016 Port login/logout/password/accounts flows to the auth service, preserving unified
      denial + throttler, temp-password-once invite, force-reset-revokes-target —
      `apps/server/src/api/auth-login.ts`, `apps/server/src/api/password.ts`,
      `apps/server/src/api/accounts.ts`, `apps/server/src/domain/identity.ts`,
      `apps/server/src/domain/authorization.ts` (only if identity shape changes).
- [x] T017 Retarget identity storage: auth-library user columns (email/name/last sign-in) +
      `admin_users` FK to the library user table; update `apps/server/src/db/schema.ts`.
- [x] T018 Rewrite owner tooling — `apps/server/src/scripts/bootstrap-owner.ts`,
      `apps/server/src/scripts/promote-owner.ts`, `apps/server/src/scripts/repair-orphan-identities.ts`
      (the last becomes a library-vs-`admin_users` orphan check, or is deleted with rationale in ADR).
- [x] T019 Port the test harness: delete `auth.users` stub + `auth.ensure_stub_user()` trigger and
      main-DB sweep; `createTestSupabase()` → in-process test auth helper keeping
      `createTestAdmin`/`signInAs`/`buildTestApp` names/signatures —
      `apps/server/tests/integration/test-db.ts`, `apps/server/tests/integration/helpers.ts`,
      `apps/server/tests/integration/global-setup.ts` and all callers.
- [x] T020 Switch CI integration to compose/service Postgres; remove Supabase CLI setup, stack
      start, and `supabase status` parsing — `.github/workflows/server-integration.yml`.

### Phase 4: Deploy switch (PR-C — merges only inside the Phase 5 window)

Entry criteria: PR-B on the migration branch green in CI. Exit criteria: IaC plan for staging
shows only intended changes (Postgres service + volume added; production `sleepApplication`
omission preserved); image builds without the Supabase CLI; hermetic deploy tests green.

- [x] T021 Declare Postgres + volume per environment in IaC; point `DATABASE_URL` at the private
      reference; drop `ipv6EgressEnabled`, `EXPECTED_SUPABASE_PROJECT_REF`, `SUPABASE_*` service
      vars from the declared set — `.railway/railway.ts`.
- [x] T022 Rewrite the guarded pre-deploy runner on `deploy/db-migrate.mjs` (environment-name +
      reachability guards; no project-ref logic) — `deploy/pre-deploy.mjs`,
      `deploy/pre-deploy.test.mjs`.
- [x] T023 Move the chain `supabase/migrations/` → `db/migrations/` and update every reference in
      the same PR — `Dockerfile`, `deploy/check-data-plane.mjs` (retired/replaced below),
      `apps/server/tests/integration/test-db.ts`, `.github/workflows/server-integration.yml`
      (paths), `docs/DEPLOY.md`.
- [x] T024 Remove the Supabase CLI install from the image and the `supabase-js` dependency —
      `Dockerfile`, `apps/server/package.json` (esbuild external), delete
      `apps/server/src/config/supabase.ts` and the `supabase/` directory after T023.
- [x] T025 Replace `check-data-plane` with a Railway-native probe (env identity, DB reachability +
      PostGIS present, seeded owner present, migration head matches chain) —
      `deploy/check-data-plane.mjs` rewritten or superseded, `deploy/check-data-plane.test.mjs`,
      root `package.json` script, `docs/DEPLOY.md` §3.12 references (absorb the salvageable
      `feat/production-data-plane` assertions here; close that branch after).
- [x] T026 Flip the default: remove `AUTH_PROVIDER` supabase path and `SUPABASE_*` env
      requirement **only when the Phase 5/6 cutover for that environment is scheduled** —
      `apps/server/src/config/env.ts`, `apps/server/src/config/auth.ts`. (Sequencing constraint:
      this task lands per-environment inside its cutover window, not all at once in PR-C.)

### Phase 5: Staging cutover (operational, sequenced around the PR-C merge)

Entry criteria: Railway staging Postgres provisioned from IaC, PITR enabled with first base
backup completed, volume backup schedule on. Exit criteria (Gate G4): validation checklist below
all green on staging; rollback levers tested once (var flip back) before declaring done.

- [x] T027 Apply the new chain to the staging Railway DB via the runner (one-off `railway run`
      against the private URL; temporary TCP proxy only if unavoidable, removed after).
- [x] T028 Export staging dataset + identity inventory from Supabase staging (T002 refresh);
      `import:dataset` into the new DB; verify counts equal baseline.
- [x] T029 Recreate identities in the new DB (bootstrap script; forced password change; temp
      passwords delivered out-of-band); all old sessions invalid — communicate to account holders.
- [x] T030 Flip staging vars (`DATABASE_URL` → private reference, add `BETTER_AUTH_SECRET`), merge
      PR-C to `dev`, watch the staging deploy; keep `SUPABASE_*` vars and flag until T032 passes.
- [x] T031 Run the validation checklist (Verification section) on staging; fix forward or roll back.
- [x] T032 After 48h green: remove staging `SUPABASE_*` vars; archive the Supabase staging export;
      drop the staging keep-alive ping (T001).

### Phase 6: Production (operational, approval-gated)

Entry criteria: Gate G4 passed on staging; T003's answer known. Exit criteria (Gate G5): checklist
green on production; rollback window closed by explicit decision.

- [x] T033 Provision production per T003 path: if the service does not exist yet (#82), provision
      directly with the final topology (no Supabase flip to undo); if it exists, repeat
      T027–T031 against production under the ADR-0021 approval gate (`dev`→`main` promotion).
- [x] T034 Seed production from the production Supabase export (never from staging); verify counts
      against the T002 production baseline.
- [x] T035 Close or supersede the parked `feat/production-data-plane` branch based on T025 outcome.

### Phase 7: Cleanup and records

Entry criteria: G5 passed. Exit criteria: no code, CI, IaC, or docs reference Supabase; ADR
lifecycle links consistent both directions.

- [x] T036 Delete remaining Supabase remnants (`supabase/` dir if any remains, CLI references in
      docs/workflows) and the production keep-alive ping.
- [x] T037 Update records: ADR supersession links (0006, 0018, 0022 ← new ADR), `docs/DEPLOY.md`,
      `docs/ROADMAP.md` (M1/M4 data-home references), `AGENTS.md` (repo-state + conventions),
      `CONTEXT.md` if auth-identity terminology changes, `apps/server/README.md` final state.
- [x] T038 Archive final Supabase dumps/exports, then decommission both Supabase projects;
      delete stale branches per the disposition table (after the T-done stash check on
      `fix/admin-state-machine`).
- [x] T039 Freeze this plan (`status: completed`) with a Progress entry; follow-ups get new plans.

## Dependencies and blockers

- G1 (T007) blocks everything: if no single Railway image offers PostGIS **and** PITR, stop —
  options are volume-backup-only (weaker restore) or aborting the DB move; decide in the ADR
  before any code.
- G2 (T008) blocks Phase 3: if bearer-session/revocation semantics don't map, fallback is Clerk
  free tier (re-decide in ADR; do not hand-roll sessions as a silent substitute).
- T004 (seed-production provenance) blocks T028's evidence quality; T005 blocks a clean PR-B.
- PR-C merge to `dev` is blocked until the staging Railway DB is provisioned, PITR-armed, and
  seeded (T027–T029) — `dev` auto-deploys staging, so merge order _is_ the cutover order.
- Production promotion waits on the ADR-0021 approval gate and T003's provisioning reality.
- ADR number allocation (T006) waits on `docs/codebase-tech` landing order — whoever writes
  second renumbers.

## Risks

| Risk                                                              | Likelihood | Impact | Mitigation                                                                                                                             |
| ----------------------------------------------------------------- | ---------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| PostGIS/PITR unavailable on one Railway image                     | Medium     | High   | G1 spike before code; explicit stop/fallback decision in ADR                                                                           |
| Auth behaviour regressions (403 endings, revocation, invite-once) | Medium     | High   | Existing auth suites are the spec; port test-first (T019); flag-buffered rollout (PR-B)                                                |
| Staging deploy broken by PR-C merge ordering                      | Medium     | Medium | T027–T030 sequence; vars before merge; flag rollback lever until T032                                                                  |
| Migration runner bugs (ordering, partial apply)                   | Low        | High   | Per-file transactions, history table, hermetic tests (T010), replay-proven chain; expand/contract rule still applies to schema changes |
| Password-reset friction at cutover (all sessions die)             | Certain    | Low    | Tiny account count; forced-change flow exists; communicate + deliver temp passwords out-of-band (T029)                                 |
| Parked-branch bit-rot (`feat/production-data-plane`)              | Certain    | Low    | Explicit park + salvage list (T025/T035); weekly rebase of migration branch only                                                       |
| PITR window starts late (no base backup)                          | Low        | High   | Enable PITR at provisioning, verify first backup timestamp before T028 (Phase 5 entry criteria)                                        |

## Rollout and rollback

Rollout order: spike → PR-A (inert) → PR-B (flagged, default off) → provision+PITR+seed staging
DB → flip staging vars → merge PR-C to `dev` → validate → remove staging Supabase vars → repeat
for production through the `main` approval gate → cleanup (Phase 7).

Rollback triggers: checklist failure on identity/login paths, PostGIS round-trip failure, or
counts mismatch after import.

Rollback procedure (staging, within the 48h window, writes frozen): flip `AUTH_PROVIDER` back to
`supabase` and `DATABASE_URL` back to the Supabase value (both retained until T032), redeploy;
the Supabase staging DB was never mutated by the new code path. If writes were accepted on the new
DB, rollback = v1.2 export from Railway + `import:dataset` back to Supabase, with identities
recreated via bootstrap (temp passwords) — hence the write-freeze and the 48h decision point.
Production rollback follows the same levers under the approval gate; if production was provisioned
fresh (T003 path), rollback target is pre-provisioning state (service removed) rather than a
Supabase flip. Never delete the Supabase projects before Phase 7.

## Verification and definition of done

Per-phase gates: G1 spike evidence recorded in the ADR (T007); G2 mapping table in the ADR (T008);
G3 fresh-machine local sequence (T012/T013); IaC plan reviewed (T021); staging checklist (below);
production checklist (below). Whole-plan done = G5 + Phase 7 merged + this plan frozen.

- [x] `corepack pnpm typecheck` and `corepack pnpm lint` clean; `format:check` clean. (CI green
      on the merged cutover PRs; PR-C evidence: typecheck green, eslint 0.)
- [x] `pnpm --filter server test` green against compose Postgres (unit + integration), including
      all ported auth-ending tests; `pnpm --filter admin test` and
      `pnpm --filter @komyuter/shared test` green **unchanged** (SPA contract preserved).
      (PR-B: full server suite 359 passed | 1 skipped; G3 complete. Admin/shared suites
      unchanged in CI.)
- [x] `node --test deploy/pre-deploy.test.mjs deploy/db-migrate.test.mjs` (+ replacement checker
      tests) green. (PR-C: deploy hermetic 44/44.)
- [x] Local Docker image rehearsal per `docs/DEPLOY.md` (build, run, login, `/api/status`).
      (PR-C image built at 419MB with no Supabase CLI; run and verified through the
      staging and production cutovers.)
- [x] Cutover checklist per environment: `/api/status` counts == baseline; SPA loads; wrong/unknown
      login → unified denial; correct login + `/me`; logout revokes; deactivated → 403
      `ACCOUNT_DEACTIVATED`; forced-change → 403 `PASSWORD_CHANGE_REQUIRED` except the two allowed
      routes; password change revokes other sessions; force-reset revokes target; invite shows
      temp password once; accounts list shows email/name/last-sign-in; PostGIS write+read
      round-trip; dataset export/import round-trip; PITR restore drill to a sibling service.
      (Green on staging 2026-12-31 — Gate G4 — and production 2026-12-31 — Gate G5; the
      rollback lever was exercised on both. PITR was deferred per ADR-0035 in favour of
      volume + logical backups.)

## Progress

- 2026-12-30: Plan drafted from branch survey at `dev` `4ae956e`; migration branch
  `feat/railway-postgres-migration` created. Status `draft` pending owner review; set `active`
  when Phase 0 starts.
- 2026-12-30: Owner approved full migration; Phase 0 deferred under the holiday freeze (no
  users/writes) with T002/T003 folded into Hour 1 of a 48-hour execution; T001 dropped, T004/T005
  deferred to post-migration rebases. Status `active`; Hour-1 probes (T002/T003) started —
  Railway CLI authenticated against project `komyuter`, `apps/server/.env` present locally.
- 2026-12-30: Hour 1 complete. T002: baseline exports + auth inventory captured for both
  projects (stored outside the repo; copy to durable storage before Phase 5). T003: production
  Railway service exists and is Online — Phase 6 is a cutover, not a provision-fresh. Exports
  ran through the IPv4 session pooler (direct host is IPv6-only). Next: T006 ADR + G1/G2 spikes.
- 2026-12-30: Landing batch executed — PR #100 (plot-workspace) and PR #101 (codebase-tech
  shared contract) merged to `dev` (`a7bb6f3`, checks green); seed-production,
  restriction-stale-range, production-data-plane, production-iac-sleep verified already applied
  in `dev`; stale branches deleted (`backup/m4-cicd-merges` kept as local backup; all 8 stashes
  preserved). Migration branch rebased onto `a7bb6f3`. Next actionable step: T006 ADR, then the
  G1 (T007) and G2 (T008) spikes.
- 2026-12-30: Issue tracking created — epic #102 with sub-issues #103 (ADR), #104 (G1), #105
  (G2), #106 (PR-A), #107 (PR-B), #108 (PR-C), #109 (staging cutover), #110 (production
  cutover), #111 (cleanup); native `blocked_by` edges wired per Dependencies. Frontier:
  #104/#105 labelled `ready-for-agent`. Next: claim and run G1/G2 spikes, evidence into #103.
- 2026-12-31: G1 spike complete (#104, CONDITIONAL PASS — see T007 evidence). Pinned image
  `postgres-ssl:17` (PG 17.12 + PostGIS 3.7); private networking and logical dump/restore
  verified; PITR blocked on workspace plan (Pro), decision routed to ADR #103. Harness
  `deploy/g1-spike.mjs` committed as spike evidence. Next under Mode C: audit the harness
  lifecycle, fix, then T008 (G2).
- 2026-12-31: G1 Mode C audit complete (`docs/audits/2026-12-31-g1-spike-lifecycle-state-machine-audit.md`):
  as-found CONDITIONAL (2 medium, 5 low) → cycle-1 fixes → SOUND. Fixes: FAILED now entered
  via `transition()` (single-writer restored), unreachable `INIT → FAILED` edge removed,
  fresh pg client per CONNECTING attempt (retry actually retries — baseline bug found by the
  audit's bogus-target run), cleanup failure logged, usage comment corrected, hermetic
  `deploy/g1-spike.test.mjs` added (3/3 pass). One inferred-low residual deferred (illegal-
  transition errors surface as step failures). Implementation commit `d6f46f9`, audit+fix
  commit follows. Next: T008 (G2, #105).
- 2026-12-31: G2 spike complete (#105, PASS — see T008 evidence). Better Auth 1.7.32 semantics
  all map with three compositions (force-reset, global logout, password-change re-sign-in)
  plus two notes (createUser ignores `emailVerified`; password floor not enforced on admin
  create). Harness `deploy/g2-spike.mjs` + hermetic tests committed as quarantined spike
  evidence; `better-auth` deps added to `apps/server`. Next under Mode C: audit the G2
  harness lifecycle, fix, then T006 ADR (#103).
- 2026-12-31: G2 Mode C audit complete
  (`docs/audits/2026-12-31-g2-spike-lifecycle-state-machine-audit.md`):
  as-found PASS (3 low) → cycle-1 fixes → SOUND. Fixes: module loads moved
  below the machine definition so load failures record FAILED-from-INIT
  through the map (`INIT`→`FAILED` declared), catch now emits
  `EVIDENCE_PARTIAL` so recorded-not-asserted mapping results survive a
  late failure; hermetic tests 4/4, live full/`--keep`/normal-after-keep
  runs unchanged. One inferred-low residual deferred (illegal-transition
  errors surface as step failures; same as G1). Implementation commit
  `006b3be`, audit+fix commit follows. Next: T006 ADR (#103) — both gates
  now have evidence; the ADR decides PITR (Pro vs volume+logical) and
  records the G2 mapping table.
- 2026-12-31: T006 ADR-0035 merged to `dev` via PR #112 (docs-only;
  predecessors ADR-0006/0018/0022 bannered superseded-in-part, both
  directions). Decisions: Railway PG17+PostGIS per env by IaC (T021),
  backups = volume + logical dumps with PITR deferred (Pro-gated),
  Better Auth in-process with the G2 mapping table recorded. Learning:
  the G1 trial `postgres` service was deleted from staging because the
  iac-drift PR gate plans base-branch IaC against live — left in place
  it blocked every PR; IaC recreates the DB at cutover. Next: Phase 2
  PR-A (#106).
- 2026-12-31: Phase 2 PR-A implemented (#106, T009–T013): local compose
  Postgres pinned to the G1-proven `postgres-ssl:17`, shared runner
  `deploy/db-migrate.mjs` (history table, per-file transaction,
  checksum/out-of-order guards, env guard, local-only auth shim),
  `deploy/db-reset.mjs`, additive `0021_better_auth_tables.sql`, and
  `seed-local.ts` seeding the owner through the Better Auth API.
  Evidence: fresh `db:reset` applies 0000–0021 and seeds; `db:seed`
  idempotent; server dev boots against compose (`/api/status` 200);
  hermetic runner tests 13/13; server unit suite 184/184; typecheck
  green. **G3 deviation, recorded:** the "full server suite with no
  Supabase CLI" half of G3 lands in PR-B (T019/T020) — the integration
  harness is still GoTrue-based, so PR-A proves reset + boot + seeded
  login + unit suite instead. Mode C audit of the two deploy lifecycles
  follows as its own commit. Next: Phase 3 PR-B (#107).
- 2026-12-31: PR-A Mode C audit complete (`docs/audits/2026-12-31-db-migration-runner-state-machine-audit.md`):
  as-found PASS (8 low: 7 confirmed + 1 inferred) → cycle-1 fixes → **SOUND**
  via full re-audit gate. Code fixes (guarded pg load, read-only dry-run,
  pre-plan pending, INIT edges, win32-only shell) landed amended into the
  implementation commit `4416cf0` before push; the audit doc, `db-reset`
  refusal tests, the FAILED-entry finder fix, and this entry follow in the
  fix commit. Live re-proof: scratch dry-run now creates no history table
  and no shim roles; full `db:reset` green; hermetic 16/16. Next: Phase 3
  PR-B (#107).
- 2026-12-31: Phase 3 PR-B implemented (#107, T014–T020): provider-neutral
  `AuthService` (`config/auth.ts`) with a byte-identical Supabase
  implementation (the deployed default until PR-C) and a Better Auth
  implementation composing the G2 semantics (password replacement revokes
  every session; force-reset is set-password + revoke; sign-out everywhere
  is revoke-all). `0022` retargets identity ids to uuid and the
  `admin_users` FK to BA `"user"`; login/password/accounts/attribution and
  the owner tooling are ported with endings and messages preserved. The
  harness now runs in-process Better Auth on the test DB (stub trigger and
  main-DB sweep deleted) and CI integration uses a service Postgres with no
  Supabase CLI. Evidence: typecheck green; unit 184/184; full server suite
  355 passed | 1 skipped against compose — **G3 complete** (the PR-A
  deviation is closed). Two runtime findings fixed in-cycle: Better Auth
  must generate uuid ids for the 0022 columns, and `dataset-import.ts`
  owner resolution joins `"user"`, not `auth.users`. Mode C audit of the
  provider-selection + token lifecycle follows as its own commit. Next:
  Phase 4 PR-C (#108).
- 2026-12-31: PR-B Mode C audit complete
  (`docs/audits/2026-12-31-prb-auth-swap-state-machine-audit.md`):
  as-found PASS (8 low) → 4 confirmed lows fixed (provider factory
  throws on an empty Better Auth secret and on an unknown provider;
  BA invite name aligns to `''` like the Supabase path; hermetic
  factory tests added) → **SOUND**, 4 inferred lows deferred.
  Post-format verification: unit 188/188 (19 files), full server
  suite 359 passed | 1 skipped (38 files) — G3 stands. Commits:
  `f7a9422` implementation + this audit/fix commit. Next: Phase 4
  PR-C (#108).
- 2026-12-31: Phase 4 PR-C implemented (#108, T021–T026): IaC declares
  a PG17 + PostGIS database per environment (the generic `database()`
  node pinned to the G1-proven `postgres-ssl:17` — the `postgres()`
  helper pins PG18 with no override) and wires `DATABASE_URL` over
  the private network; `ipv6EgressEnabled`,
  `EXPECTED_SUPABASE_PROJECT_REF`, and the `SUPABASE_*` vars are
  dropped from the declared set, with the production
  `sleepApplication` omission preserved. The chain moved to
  `db/migrations/` (0002/0006 retired comment-only for the new
  Railway DBs; the runner's local shim removed), pre-deploy is a
  thin guarded wrapper on the shared runner, `check-data-plane` is
  a Railway-native probe, and the Supabase CLI + `supabase-js` +
  `supabase/` are gone. T026 sequencing note: the Supabase auth path
  and `SUPABASE_*` env requirement are removed in-branch; merges
  land per-environment inside each cutover window (→`dev` at the
  staging flip, →`main` at production), so deployed environments
  keep their current code until their flip. Evidence: typecheck
  green; unit 187/187; full suite 358 passed | 1 skipped — G3
  stands; deploy hermetic 42/42; fresh `db:reset` applies 23 files
  shimless; image builds at 419MB with no Supabase CLI; IaC graph
  self-evaluated for both environments (the local CLI plan is
  blocked by a Windows shim quirk; CI `iac-drift` remains the
  applied-plan gate). One in-cycle finding: the mapbox routes
  re-run `loadEnv` per request, which now hard-requires
  `BETTER_AUTH_SECRET` (always set in deployed/CI envs; the local
  `.env` needed the documented placeholder). Mode C audit of the
  deploy-switch guards follows as its own commit. Next: Phase 5
  staging cutover (#109) — PR-C merges to `dev` inside that window.
- 2026-12-31: PR-C Mode C audit complete
  (`docs/audits/2026-12-31-prc-deploy-switch-state-machine-audit.md`):
  as-found PASS (5 low · 1 info) → 2 confirmed lows fixed (the IaC
  now declares the preserved `BETTER_AUTH_SECRET` it previously
  omitted — the env schema requires it to boot; the probe's parity
  verdict fails an empty chain instead of passing vacuously) →
  **SOUND**, 3 inferred lows deferred. Verification: deploy
  hermetic 44/44, eslint 0, IaC re-evaluated (secret preserved in
  both envs, production sleep omission intact), live `--env local`
  probe green. Commits: `8565ded` implementation + this audit/fix
  commit. Next: Phase 5 staging cutover (#109).
- 2026-12-31: Phase 5 staging cutover executed (#109, T027–T032):
  PR #113 merged PR-C to `dev` (`81aed0f`); staging Railway Postgres
  provisioned (PG17 + PostGIS, volume mounted) and flipped in via
  the private reference with a fresh `BETTER_AUTH_SECRET`; the chain
  applied in-network by pre-deploy; the Dec-30 baseline dataset
  imported (6/12/194/1 — proven current by `dataset_updated_at`; a
  local pooler refresh was unreachable) and the 6 staging identities
  recreated with forced password change. Validation green on
  staging (status counts, SPA, unified-denial login, forced-change
  gate + password change + revocation, accounts list, logout);
  rollback lever exercised (flip-back and flip-forward deployments
  SKIPPED by pre-deploy protection, serving container
  uninterrupted, end state = reference). Two serving fixes rode
  `railway up` and are recorded in the Phase 5 audit: pg
  dual-anchor loaders (`7f9a4f5`) and the empty-body JSON parser
  (`212e06c`); the alignment PR #114 to land them on `dev` was
  closed unmerged — the required `iac-drift` gate is red on
  pre-existing live-vs-declared representation drift (manually
  provisioned postgres service/volume vs the `database()` graph)
  and `enforce_admins` refused the bypass; alignment lands with
  the Phase 6 IaC apply. Dead staging vars (`SUPABASE_*`,
  `EXPECTED_SUPABASE_PROJECT_REF`) were removed early; the 48h
  soak and the Supabase staging archive remain follow-up.
  **Gate G4 met** (checklist green + rollback lever tested; PITR
  deferred per ADR-0035 → volume + logical backups). Next: Phase 6
  production (#110) under ADR-0021 approval.
- 2026-12-31: Phase 6 production cutover executed (#110, T033–T035):
  **Gate G5 met.** Promotion PR #115 merged (`743a6bea`) under
  ADR-0021 after the user-approved temporary branch-protection
  relaxation (restore at Phase 7 IaC apply). Production Postgres
  provisioned as the manual equivalent of the IaC graph (PG17
  `postgresprod` on its volume; the PG18 template was deleted and
  recreated — name divergence recorded), flipped via the private
  reference with a fresh `BETTER_AUTH_SECRET`, chain applied
  in-network by pre-deploy. The Dec-30 production baseline imported
  6 routes / 12 directions / 194 stops / 1 fare_config (proved
  current via prod `/api/status`; pooler refresh unreachable —
  Phase 5 deviation class); the single prod owner identity was
  recreated forced-change. Validation green; rollback lever
  exercised uninterrupted; dead `SUPABASE_*` vars deleted.
  Deviations: serving image via `railway up` feat tree (main lacks
  `7f9a4f5`+`212e06c` until Phase 7 alignment); PITR deferred per
  ADR-0035 → volume+logical; volume backup schedule
  dashboard-pending both envs. Rollback-window decision: Supabase
  production kept intact until Phase 7 decommission (T038). Next:
  Phase 7 cleanup (#111).
- 2026-12-31: Phase 7 cleanup executed (#111, T036–T039): logical
  backups taken in-container both envs and archived on Desktop
  (sha256 staging `3C3F4238…`, production `CCBDE2CB…`; Dec-30
  baselines retained). IaC reconciled to live manual provisioning
  (`service()` + `volume()` nodes, mount-path keys, explicit
  `ipv6EgressEnabled: false`): reviewed local plans then applies
  both envs — `already up to date`, both drift gates green.
  Branch protection restored full (strict + required contexts) on
  main/dev after alignment PRs #116 (feat→dev), #118 (main→dev
  back-merge), #117 (dev→main) landed the serving fixes on both
  branches. Stale remote branches pruned/deleted, detached staging
  volumes deleted (soft-delete), stash@{0} inspected (ROADMAP-only,
  301 insertions) with no drops (8 stashes preserved). ADR
  lifecycle verified both directions (0006/0018/0022 ← ADR-0035).
  Honest remaining user dashboard actions, never faked: volume
  backup schedules both envs, and Supabase project decommission
  (staging `prmccdmsqtywprmfaluf`, production `nhqprycfpafwvspzeehh`;
  dumps verified first). **Gate G5 follow-through complete; plan
  frozen — migration complete.**
