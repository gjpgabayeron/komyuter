---
status: completed
date: 2026-12-31
---

# Phase 6 production cutover state machine audit

Mode C (audit + document + fix): the audit document was written before
any fix. Scope is the Phase 6 production cutover sequence machine
(promotion, provisioning, flip, in-network chain application, identity
recreation, dataset import, validation, rollback lever) plus the
branch-protection relaxation that unblocked it. Deferred items close
at Phase 7 (#111) by design; code findings from Phases 2–5 audits are
neighbours, not re-audited here.

## Result (as-found)

**CONDITIONAL — 0 critical · 0 high · 1 medium · 3 low · 1 info.**
SOUND is not claimed: the medium finding closes only at the Phase 7
IaC apply, which is the named stop-exit.

| Layer        | Verdict |
| ------------ | ------- |
| Structural   | FAIL    |
| Semantic     | PASS    |
| Verification | PASS    |

## Scope and method

- Machine: the production cutover sequence from the live Supabase
  baseline through promotion, provisioning, flip, seeding, validation,
  and the rollback-lever test.
- Evidence: plan Phase 6 (T033–T035), ADR-0021 promotion path,
  ADR-0035 (PG17 pin, PITR deferred), PR #115, Railway CLI listings,
  public `/api/status` and validation-probe outputs recorded live.
- Truth hierarchy: plan/#110 > ADR-0035/0021 > Phase 5 audit lessons >
  live CLI/API evidence > this reconstruction.
- Baselines: production baseline export 2026-12-30 (counts 6/12/194/1,
  proven current by `dataset_updated_at` 2026-11-09); Phase 5 staging
  cutover completed under Gate G4.

## Reconstructed machine (as executed)

```mermaid
stateDiagram-v2
    [*] --> BASELINE_SUPABASE_PROD
    BASELINE_SUPABASE_PROD --> PROMOTION_MERGED: dev→main PR #115 merged
    PROMOTION_MERGED --> DB_PG18_TEMPLATE_CREATED: railway add --database postgres
    DB_PG18_TEMPLATE_CREATED --> DB_PG17_RECREATED: PG18 deleted, PG17 postgresprod
    DB_PG17_RECREATED --> FLIPPED: DATABASE_URL reference + BETTER_AUTH_SECRET
    FLIPPED --> CHAIN_APPLIED: railway up, pre-deploy in-network
    CHAIN_APPLIED --> OWNER_RECREATED: in-container identity bundle
    OWNER_RECREATED --> DATASET_IMPORTED: prod baseline import
    DATASET_IMPORTED --> VALIDATION_PASS: public checklist green
    VALIDATION_PASS --> ROLLBACK_LEVER_TESTED: var flip-back/forward
    ROLLBACK_LEVER_TESTED --> G5_MET: dead vars deleted, T035 closed
    G5_MET --> [*]
```

| From                     | Event                                 | To                       | Evidence                                                                                                                                                           |
| ------------------------ | ------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| BASELINE_SUPABASE_PROD   | dev→main promotion merged             | PROMOTION_MERGED         | PR #115 squash `743a6bea`, mergedAt 2026-12-31T05:15:01Z; required `check` + `iac-drift-production` green                                                          |
| PROMOTION_MERGED         | template database created             | DB_PG18_TEMPLATE_CREATED | service `9566c0f7`, image `postgres-ssl:18` (violates ADR-0035 PG17 pin)                                                                                           |
| DB_PG18_TEMPLATE_CREATED | PG18 deleted, PG17 recreated          | DB_PG17_RECREATED        | service `postgresprod` `51021a8e`, image `postgres-ssl:17`, `server_version` 17.12, volume `81220daa` at `/var/lib/postgresql/data`                                |
| DB_PG17_RECREATED        | vars flipped, image redeployed        | FLIPPED                  | `DATABASE_URL=${{postgresprod.DATABASE_URL}}` + fresh `BETTER_AUTH_SECRET`; deployment `d7f2d006` SUCCESS after SKIPPED `93b9b389`/`056f3b77`/`2f176b8e`           |
| FLIPPED                  | pre-deploy applies chain in-network   | CHAIN_APPLIED            | `/api/status` 200 with all-zero stats (empty DB, `dataset_updated_at: null`)                                                                                       |
| CHAIN_APPLIED            | owner identity recreated in-container | OWNER_RECREATED          | `RECREATED admin@komyuter.ph administrator super=true`, user_id `3aaf39fc-a030-489b-af9a-89c29a5c81e9`, forced-change                                              |
| OWNER_RECREATED          | prod baseline imported                | DATASET_IMPORTED         | fare 1 / routes 6 / directions 12 / stops 194; `dataset_updated_at` = import time 2026-12-31T05:43:06Z                                                             |
| DATASET_IMPORTED         | public validation checklist           | VALIDATION_PASS          | SPA 200; wrong-login 401; forced-gate 403 `PASSWORD_CHANGE_REQUIRED`; password-change 200 + old-token revoked; accounts count=1; logout 204; empty-body logout 204 |
| VALIDATION_PASS          | rollback lever exercised              | ROLLBACK_LEVER_TESTED    | flip-back to saved Supabase URL and forward to reference: serving uninterrupted 200 counts throughout                                                              |
| ROLLBACK_LEVER_TESTED    | dead vars deleted, T035 closed        | G5_MET                   | `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`/`EXPECTED_SUPABASE_PROJECT_REF` deleted; `origin/feat/production-data-plane` already absent remotely (cherry `-` proof) |

## Findings

### structural-serving-image-diverges-from-main (medium, deferred Phase 7)

Serving production image `d7f2d006` was built by `railway up` from the
feat tree (`5ec7aae`) and contains the pg-anchor fix `7f9a4f5` and the
empty-body fix `212e06c`. Main (`743a6bea`, the dev→main promotion)
contains neither: alignment PR #114 closed unmerged in Phase 5 because
the required staging `iac-drift` gate was red on pre-existing
live-vs-declared representation drift. A future deploy from main would
regress both fixes (pre-deploy `pg` resolution fails in-image; bodyless
JSON posts return 500 instead of reaching handlers). Impact: latent —
production is correct today, and any main-sourced redeploy fails
pre-deploy safely (SKIPPED, serving uninterrupted) rather than serving
broken code. Resolution: land the alignment at the Phase 7 IaC apply.

### structural-pg18-template-name-divergence (low, deferred Phase 7)

The CLI template path created a PG18 database service (the helper pins
`:18` with no override), violating the ADR-0035 PG17 pin; it was
deleted and recreated as PG17 under the project-unique name
`postgresprod`, while IaC declares a `database()` node named
`postgres`. The live reference is therefore
`${{postgresprod.DATABASE_URL}}`. Impact: staging/production/local PG17
parity is preserved where it matters (engine + PostGIS); the name and
node-kind divergence is documentation debt until the Phase 7 apply
reconciles live services to the declared graph.

### semantic-protection-relaxation-restore-pending (low, deferred Phase 7)

Per explicit user decision ("Relax gate temporarily"), branch
protection was relaxed to merge PR #115: main requires
`[check, iac-drift-production]` with `strict=false`; dev requires
`[check]` with `strict=false`; `enforce_admins` kept true on both. The
staging `iac-drift` gate still runs in CI as a signal but no longer
blocks. Impact: merges can land while staging live-vs-declared drift
persists. Restoration (re-add `iac-drift` required + `strict=true` on
both branches) is a Phase 7 step gated on the IaC apply.

### verification-volume-backup-schedule-pending (low)

Volume backup schedules cannot be set via the CLI path used for manual
provisioning (dashboard step), on either environment. Logical backup
is proven (dataset export/import round-trip, Phase 5; prod baseline
import, Phase 6). Impact: point-in-time volume restore is unavailable
until the dashboard schedules are set; PITR remains deferred per
ADR-0035 (Pro-gated).

### info-rollback-window-decision

Gate G5's exit criterion "rollback window closed by explicit
decision" is recorded here and in #110: the Supabase production
project stays intact (data untouched; the failed/skipped deploys never
migrated it) until Phase 7 decommission (T038). The rollback lever was
exercised live (flip-back/forward, serving uninterrupted), so the
window closes by keeping Supabase as the fallback until Phase 7
explicitly archives and decommissions it.

## Checked-pass

- Promotion gates: `check` and `iac-drift-production` green on PR #115
  (base-main gate matched live production pre-provision).
- Pre-deploy protection: every bad-config deployment was SKIPPED with
  the previous SUCCESS container serving uninterrupted.
- Dataset: imported counts equal the T002 production baseline
  (6/12/194/1) and `dataset_updated_at` equals the import time.
- Identities: single production owner recreated with forced password
  change; sign-in proof per recreation; validation flow green
  including empty-body logout.
- Dead configuration removed: `SUPABASE_*` vars and
  `EXPECTED_SUPABASE_PROJECT_REF` deleted on production komyuter.

## Deviations recorded

- Promotion merged before provisioning (merge-first), because
  post-provision live state would trip the base-branch drift gates —
  same class as Phase 5.
- Production baseline (2026-12-30) imported instead of a fresh export:
  the local→Supabase pooler path was unreachable (Phase 5 evidence);
  baseline currency proven by production `/api/status`
  `dataset_updated_at` 2026-11-09 with identical counts.
- In-container execution via `railway ssh` for identities/import
  (local private DNS unavailable; the Phase 5 TCP-proxy dead end was
  not reused).
- PITR deferred per ADR-0035: backups are volume backups (schedule
  pending, above) plus logical dataset dumps.

## Limitations

- Local `railway config plan` evaluation is blocked by the Windows
  npm-shim assert in the IaC SDK (the CLI's version probe cannot
  execute the `.cmd` shim); IaC graph verification used direct factory
  expansion plus CI gates.
- Volume backup schedules remain a dashboard step on both
  environments.
- The Phase 5 TCP-proxy failure cause was never isolated; it was
  bypassed, not fixed.

## Cycle log

| Cycle | Findings attempted                                                                                                                                                                                                                                                                                                                                                    | Files                                                                                     | Verification                                                                                                                                                                        | Delta                                                                                | Commit      |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------- |
| 1     | structural-serving-image-diverges-from-main (attempted via PR #115 promotion + recorded deferral), structural-pg18-template-name-divergence (remediated live by PG17 recreation), semantic-protection-relaxation-restore-pending (user-decided temporary), verification-volume-backup-schedule-pending (dashboard deferral), info-rollback-window-decision (recorded) | none (operational cutover; evidence in PR #115, deployment `d7f2d006`, public validation) | prod `/api/status` counts 6/12/194/1 with import-time `dataset_updated_at`; validation probe all-pass; rollback flips uninterrupted; dead vars deleted; T035 branch absent remotely | cutover verified end-to-end; medium + lows remain open by Phase 7 design (stop-exit) | this commit |

## Final re-audit

Exit reason: **stop-exit — Phase 7 owns the remaining items** (IaC
apply + alignment re-merge, protection restore, volume backup
schedules, Supabase decommission). SOUND is not claimed.

Final rollup: 0 critical · 0 high · 1 medium deferred · 3 low · 1 info.
Layers: Structural FAIL (serving-image divergence open), Semantic
PASS, Verification PASS.

The final-state machine differs from as-found only in the deferred
items above: both environments now serve their databases from Railway
Postgres (PG17), production identities and data are live on the new
database, and the remaining work is alignment and decommission at
Phase 7 (#111).
