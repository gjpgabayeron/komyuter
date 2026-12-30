# ADR-0035: Railway Postgres + in-app auth (Better Auth), retiring Supabase (DECIDED)

- **Status**: DECIDED — gates G1 (#104) and G2 (#105) passed 2026-12-31; implementation is
  sequenced in `docs/plans/railway-postgres-migration.md` (PR-A inert foundation, PR-B auth swap,
  PR-C IaC/tooling, staging then production cutover). Spike harnesses stay quarantined on the
  migration branch and never merge to `dev`.
- **Date**: 2026-12-31
- **Supersedes (each in part)**: ADR-0006 (the Supabase Auth provider choice; its posture and its
  no-hand-rolled-JWT warning stand), ADR-0018 §4 (Supabase Cloud as data home; the one-service,
  one-origin topology stands), ADR-0022 Non-goals (the "Buckets and volumes" and "A Railway-hosted
  database" bullets; the rest stands). Banners on those files link both ways.

## Context

Both Supabase projects (staging and production) run on the Free tier and pause after a low-activity
week; resuming is a manual dashboard action. The staging app sleeps on Railway, so idle weeks
generate no database activity, and the production app — which never sleeps — still fails its
`/api/status` database round trip while its project is paused. The observed failure is therefore:
the app is down until a human opens the Supabase dashboard.

Supabase couples two things here. It hosts Postgres/PostGIS, and it hosts GoTrue Auth. ADR-0018 §4
accepted that coupling because `admin_users.user_id` foreign-keys to `auth.users(id)`: no Account
without an identity, enforced by the database. The price is that pausing the project pauses Auth
too — and every admin request verifies its token against GoTrue — so moving only the database
cannot fix availability. Any real fix must move data and identity together, or keep both and pay.

The owner already pays for Railway and will not pay for Supabase. Pro is roughly $35/mo for two
projects ($25/mo org plan including one Micro compute credit, plus ~$10/mo per additional project)
and never pauses, so price — not capability — is what rules the smallest-change option out. That
budget constraint is recorded as a decision input.

Scale matters for what follows: production holds 6 routes, 12 directions, 194 stops and 1 fare
configuration; there is one production Account and six staging Accounts, all admin-created
(invite-only). The server uses no Supabase Storage, Edge Functions, Realtime or PostgREST (the
Data API is denied by migration 0006); the only Supabase-specific surfaces are Postgres hosting and
the GoTrue Auth API.

## Decision

1. **The data home moves to Railway-managed Postgres, one per environment.** The official Railway
   image pinned to major 17 (`ghcr.io/railwayapp-templates/postgres-ssl:17`) is declared in
   `.railway/railway.ts` with a volume, reached over private networking
   (`postgres.railway.internal`), and carries PostGIS. G1 proved this image end to end (#104):
   PostgreSQL 17.12, PostGIS 3.7, the server's exact `ST_GeomFromGeoJSON`/`ST_AsGeoJSON`
   round-trip, geography distance math, and DNS+TCP reachability from inside the app service.
   Database services carry no sleep setting; the already-paid plan keeps them always-on, which is
   the point — the pause failure class is removed rather than worked around. The G1 trial
   service that proved this image was removed once its evidence was recorded, so staging
   matches the declared IaC until cutover; IaC provisions both databases at Phase 4.
2. **Backups are volume backups plus logical dumps — PITR is not adopted now.** Railway PITR
   exists for this image but is gated to Pro workspaces (G1 reproduced `Point-in-time recovery is
only available for Pro workspaces` on an eligible image; it is a plan gate, not a capability
   gap). We do not upgrade the workspace solely for PITR. The substitute is proven: scheduled
   volume backups, `pg_dump` logical dumps (G1 dump→restore reproduced the probe marker and exact
   geometries), and the lossless dataset export/import v1.2 (ADR-0034) as the portable seed and
   rollback path between databases. Revisit trigger: the workspace moves to Pro for another
   reason, or production ever needs a recovery-point objective tighter than the dump cadence. The
   first volume-backup restore drill is a cutover gate, not an assumption.
3. **Authentication moves in-process to Better Auth**, behind the server's existing injectable
   seam (`buildApp({ db, supabase })` becomes a local auth provider), so the SPA contract does not
   change: it stores one access token and sends it as a Bearer token. ADR-0006's warning stands —
   this is a vetted library with its own credential storage and session handling, not hand-rolled
   JWT. G2 mapped every GoTrue behaviour the server uses (#105); the mapping, including where
   composition is required, is:
   | GoTrue today                                                | Better Auth (G2-proven)                                                                                 | Consequence for the port                                                                             |
   | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
   | Per-request `getUser(token)` in the guard                   | Bearer plugin token; `getSession` via `Authorization` header                                            | Guard shape unchanged; SPA untouched                                                                 |
   | Wrong password → unified denial (server-owned)              | `UNAUTHORIZED` error                                                                                    | Server keeps its denial body and throttler                                                           |
   | Invite `createUser` with `email_confirm: true`              | Admin `createUser` **ignores** `emailVerified`; sign-in works only because verification is not required | `requireEmailVerification: false` set explicitly; enabling verification later requires a flow change |
   | 12-character password floor (dashboard policy)              | Enforced on sign-up/password-change; **not** enforced on admin `createUser`                             | Temporary-password generator must emit ≥ 12 characters (verified in PR-B)                            |
   | Password replace ends every session; fresh sign-in returned | `changePassword(revokeOtherSessions)` revokes **all** sessions including the current one                | Re-sign-in fresh — mirrors the existing `password.ts` flow                                           |
   | Force-reset revokes the target's sessions                   | `setUserPassword` alone does **not** revoke; composed with `revokeUserSessions` it does                 | Compose both calls                                                                                   |
   | Logout = global sign-out                                    | `signOut` is current-session-only; `revokeUserSessions` revokes all                                     | Logout composes `revokeUserSessions`                                                                 |
   | `name` from `user_metadata.full_name`                       | Core `user.name` field                                                                                  | Maps directly                                                                                        |
   | `last_sign_in_at`                                           | No core field; sessions carry `createdAt` and are admin-listable                                        | Derive as the latest session `createdAt`                                                             |
4. **The FK guarantee is restored, not dropped.** `admin_users.user_id` re-targets to the Better
   Auth user table in the same database, so "no Account without an identity" remains a database
   constraint — the property ADR-0018 §4 bought from Supabase hosting is kept by moving both sides
   together. Identities are recreated at cutover with forced password change; password hashes and
   sessions are not migrated (seven Accounts total; ending every session is deliberate).
5. **Local development adopts the same stack**: a pinned PG17+PostGIS compose service and the same
   migration runner and auth code as production. This retires the local full Supabase stack, the
   Supabase CLI pin, copied service-role keys, and the test harness's stub `auth.users` trigger —
   local, test and production now run one auth codebase instead of local GoTrue drifting against a
   cloud dashboard.
6. **Migration tooling becomes our own.** The ordered-file runner with its own history table
   replaces `supabase db push` in the guarded pre-deploy step, and the Supabase CLI (~209 MB,
   recorded in ADR-0022) leaves the image. The migration chain moves out of `supabase/` unchanged
   except where decisions 3–4 require it (the `auth.users` FK and the Supabase-role grants).

## Consequences

- **Positive**: the pause failure class is gone — no manual dashboard restore between a user and
  the app. Supabase spend is $0 and everything sits in one IaC file with private networking (the
  IPv6-egress setting and session-pooler workarounds exist only because the database was
  cross-vendor). Local setup shrinks to Docker; CI drops the Supabase CLI boot for server tests.
- **Trade-off**: we now operate auth patching and upgrades ourselves. Mitigation is the ported
  auth test suites as the behavioural specification, pinned dependencies, and ADR-0006's intent
  (vetted library, never hand-rolled verification) rather than its provider.
- **Trade-off**: recovery granularity is the volume snapshot / dump cadence, with no PITR window.
  Accepted at current scale (the whole production dataset is one small export) with the revisit
  trigger in Decision 2. The first volume restore is drilled before production cutover.
- **Trade-off**: single-node Postgres per environment — a restart is seconds-to-minutes of
  downtime, with no HA cluster. Accepted at thesis scale; Patroni HA exists on Railway for the
  official image if scale ever demands it.
- **Risk**: Better Auth major-version churn and Railway image pin drift. Mitigations: exact pins,
  the ported suites gating upgrades, and major-version moves only via Railway's dashboard
  `pg_upgrade` flow, never an image-tag jump over a live data directory.

## Alternatives considered

- **Pay for Supabase Pro (~$35/mo, two projects).** The smallest change — no code, keeps the FK,
  backups and optional PITR — and Pro projects never pause. Rejected on the recorded budget
  constraint: the owner already pays for Railway and will not pay for Supabase.
- **Move only the database to Railway, keep Supabase Auth.** Rejected: a paused project pauses
  GoTrue too, and the guard calls it on every admin request, so availability does not improve. The
  FK would also have to drop, demoting the no-orphan guarantee to an application convention.
- **Self-host GoTrue (or full Supabase) on Railway.** Rejected, as in ADR-0018: operating Auth,
  Kong, PostgREST and Studio across two environments is unjustified for a solo thesis project,
  and PostgREST/Studio/Storage/Realtime are unused here.
- **Clerk free tier for auth.** Viable and held as the fallback if Better Auth fails during the
  port (the G2 stop condition), but rejected as first choice: a new vendor against the
  single-platform goal, with the invite/temp-password flow unproven against its Admin API.
- **Keep-alive pings against the Free-tier pause.** Rejected as an architecture: it games the
  tier's inactivity policy, lapses silently, and still ends in a manual restore when it misses.
  Acceptable only as a stopgap, and the holiday window made it unnecessary.
- **Another managed Postgres (Neon, RDS, …) for data only.** Rejected: identical auth-split
  problem to the database-only move, plus a second vendor, when the app already runs on Railway.

## Evidence

- G1 (#104): pinned image `postgres-ssl:17` → PostgreSQL 17.12 + PostGIS 3.7; server-geometry
  round-trip and geography checks pass; private DNS+TCP from the app container; logical
  dump→restore reproduces exact geometries; PITR blocked by workspace plan (`Pro` required);
  idle cost ≈ $1–2/mo per environment. Audit: `docs/audits/2026-12-31-g1-spike-lifecycle-state-machine-audit.md` (SOUND).
- G2 (#105): Better Auth session, bearer, invite, floor, revocation and field semantics mapped to
  the table in Decision 3; all required behaviours map, three by composition. Audit:
  `docs/audits/2026-12-31-g2-spike-lifecycle-state-machine-audit.md` (SOUND).
- Baselines captured 2026-12-30 from both projects (6 routes / 12 directions / 194 stops /
  1 fare configuration in each), stored outside the repo with the owner.
- Sequencing, cutover gates and rollback live in `docs/plans/railway-postgres-migration.md`; this
  ADR records the decision and its reasons only.
