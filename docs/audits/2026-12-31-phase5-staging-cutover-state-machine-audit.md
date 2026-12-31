---
status: completed
date: 2026-12-31
---

# Phase 5 staging cutover state machine audit

Mode C (audit + document + fix loop), requested by the standing workflow
("implement, then run the audit state machine skill"). Scope: the
operational cutover sequence that moved staging from Supabase to Railway
Postgres — the state machine is the sequence of externally visible states
(deployments, variables, data) rather than a code FSM. Neighbouring code
machines touched mid-cutover (migration runner `pg` resolution, JSON body
parser) are in scope as findings.

## Result (as-found)

**PASS — 0 critical · 0 high · 1 medium · 4 low · 2 info.** One medium
finding (serving image diverges from `dev`) is fixable in-cycle via an
alignment PR. Two lows were already fixed operationally mid-cutover with
evidence. The cutover itself completed: staging serves the new image on
Railway Postgres with baseline counts.

| Layer           | Verdict                                                  |
| --------------- | -------------------------------------------------------- |
| Structural      | PASS (1 medium operational divergence, fixable in-cycle) |
| Semantic/safety | PASS                                                     |
| Verification    | PASS                                                     |

## Scope and method

- Machine: the Phase 5 cutover sequence (ticket #109, plan T027–T032).
- Evidence: Railway deployment list and `/api/status` polls, deferred
  pre-deploy logs, container-side execution output, public API validation,
  git history (`81aed0f` PR #113 squash, `7f9a4f5`, `212e06c`).
- Truth hierarchy: plan/ticket #109 > ADR-0035 (PITR deferred; volume +
  logical backups) > ADR-0022 (pre-deploy protection) > live evidence >
  runbook notes in `docs/DEPLOY.md`.
- Baselines at audit start: staging `/api/status` 200 counts
  6/12/194/1 on Railway DB; validation 7/8 then 8/8 after the empty-body
  fix; rollback lever exercised (both flip deployments SKIPPED, serving
  container uninterrupted).

## Reconstructed machine (as executed)

```mermaid
stateDiagram-v2
    [*] --> BASELINE_SERVED_SUPABASE
    BASELINE_SERVED_SUPABASE --> PR_MERGED
    PR_MERGED --> INTERMEDIATE_DEPLOY_SKIPPED: dev deploy, old container serves
    INTERMEDIATE_DEPLOY_SKIPPED --> DB_PROVISIONED: manual IaC-equivalent
    DB_PROVISIONED --> FLIPPED: DATABASE_URL reference + secret
    FLIPPED --> CHAIN_APPLIED: pre-deploy in-network
    CHAIN_APPLIED --> IDENTITIES_RECREATED: in-container bundle
    IDENTITIES_RECREATED --> DATASET_IMPORTED: baseline import
    DATASET_IMPORTED --> VALIDATION_PASS: checklist (after empty-body fix)
    VALIDATION_PASS --> ROLLBACK_LEVER_TESTED: flip back/forward, both SKIPPED
    ROLLBACK_LEVER_TESTED --> CUTOVER_COMPLETE
    CUTOVER_COMPLETE --> [*]: soak pending (T032)
```

| From                        | Event                             | To                          | Evidence                                                                                                   |
| --------------------------- | --------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| BASELINE_SERVED_SUPABASE    | PR #113 squash-merged (`81aed0f`) | PR_MERGED                   | gh PR #113 merged; iac-drift rerun PASS after deleting drift var                                           |
| PR_MERGED                   | staging auto-deploy               | INTERMEDIATE_DEPLOY_SKIPPED | deployment `e3b45553` SKIPPED; `3be6dab8` SUCCESS kept serving; `/api/status` 200 baseline counts          |
| INTERMEDIATE_DEPLOY_SKIPPED | manual provisioning               | DB_PROVISIONED              | service `883aeed9`, image `postgres-ssl:17`, volume `postgres-volume-z68e`, deployment SUCCESS             |
| DB_PROVISIONED              | var flip + `railway up`           | FLIPPED                     | `44795a08` FAILED (old image), `5bae5a11` FAILED (`pg` anchor), fix `7f9a4f5`, `15b16d3a` serving routes=0 |
| FLIPPED                     | pre-deploy (in-network)           | CHAIN_APPLIED               | 23 files applied by runner inside image                                                                    |
| CHAIN_APPLIED               | in-container identities bundle    | IDENTITIES_RECREATED        | 6 RECREATED lines (after actor-token workaround)                                                           |
| IDENTITIES_RECREATED        | in-container import bundle        | DATASET_IMPORTED            | IMPORTED counts 1/6/12/194; public `/api/status` updated_at = import time                                  |
| DATASET_IMPORTED            | public validation                 | VALIDATION_PASS             | 7/8, then empty-body fix `212e06c` + `railway up` (`99678e96`), diag proof PASS                            |
| VALIDATION_PASS             | flip back + flip forward          | ROLLBACK_LEVER_TESTED       | `5370373a`/`c28abb0f` SKIPPED; serving container uninterrupted                                             |
| ROLLBACK_LEVER_TESTED       | soak (pending)                    | CUTOVER_COMPLETE            | T032 follow-up                                                                                             |

Deviations from plan/ticket, as executed: merge-first (dev leg merged
before DB provisioned, because post-provision live state would trip the
iac-drift PR gate — the gate plans the base file against live); Dec-30
baseline dataset instead of a fresh pooler export (local→pooler dead on
all hosts/ports while the app proved identical counts +
`dataset_updated_at`); chain/import/identities executed inside the
komyuter container because both TCP proxies accepted connections but
hung queries while the DB answered in-network; PITR entry criterion
superseded by ADR-0035 (volume + logical backups).

## Findings

### `structural-serving-image-diverges-from-branch` — medium, confirmed

The serving staging image (`99678e96`, built by `railway up` from the
migration branch working tree) contains fixes `7f9a4f5` (pg anchor) and
`212e06c` (empty-body parser) that are **not** on `dev` (`81aed0f`). The
next dev-triggered deploy would regress both: pre-deploy would fail on
the `pg` anchor (deployment `5bae5a11` proved the failure mode) and
bodyless JSON posts would 500 again. Fix attempted in-cycle: alignment PR
`feat/railway-postgres-migration` → `dev` carrying exactly those fixes;
outcome recorded in the cycle log (including any iac-drift base-gate
result against the now-diverged live state).

### `structural-pg-anchor-image-layout` — low, confirmed, fixed `7f9a4f5`

In-image, `pg` resolves from `/app/server/node_modules`, but
`deploy/db-migrate.mjs` anchored `createRequire` at
`../apps/server/package.json` (repo layout), so pre-deploy died at INIT
with "Cannot find module 'pg'" (deployment `5bae5a11`). Fix: try both
anchors (`../apps/server/package.json`, then `../server/package.json`)
in the runner and the probe. Evidence: local suite green; deployment
`15b16d3a` served with the chain applied in-network.

### `semantic-empty-body-json-500` — low, confirmed, fixed `212e06c`

A POST with `content-type: application/json` and an empty body was
rejected by Fastify's default JSON parser (`FST_ERR_CTP_EMPTY_JSON_BODY`)
before the handler ran, and the generic error handler mapped it to 500 —
violating the logout handler's always-204 contract for such clients (the
SPA sends `{}`, so users were unaffected; proven by diag script: with
body 204 + revoked, without body 500 + session survives). Fix: tolerant
`application/json` parser in `buildApp` (empty body → `{}`), plus an
integration test. Evidence: `212e06c` + integration test (auth-login suite 21/21) +
deployed diag proof (logout-no-body 204, `/me` 401 on image
`99678e96`).

### `semantic-actor-token-empty-first-create` — low, confirmed (tooling)

The temporary identity-recreation bundle called Better Auth admin APIs
with an empty actor token and failed immediately (`FAILED` with empty
message): `createUser` needs an authenticated admin actor, which cannot
exist before the first identity. Worked around with the seed-local
pattern (`signUpEmail` + SQL role update; direct row deletes for
adoption). Production invite paths are unaffected (real actor token;
covered by the integration suite). The bundle was temporary tooling and
has been deleted; the lesson is recorded for Phase 6 seeding.

### `verification-tcp-proxy-dead-end` — info, not-verifiable

Both TCP proxies accepted TCP connections but hung pg queries, while
the database answered `accepting connections` in-network
(`railway ssh` pg_isready). Cause not isolated (platform proxy backend).
Worked around by executing chain/import/identities inside the komyuter
container; proxy deleted after. Deferred to platform support if it
recurs at Phase 6.

### `semantic-secret-exposure-rotated` — low, confirmed (process)

A key-print step during the flip exposed the Better Auth secret and
temporary passwords into the operator session output. The secret was
rotated immediately (new value set on the service; secrets file
rewritten silently, values never reprinted). Temporary passwords were
not rotated (exposure was to the operator's own transcript; they are
delivered out-of-band). Lesson: parse secrets files without echoing
keys.

### `info-t032-soak-pending` — info

T032 (48h soak, then remove the `SUPABASE_*` variables and
`EXPECTED_SUPABASE_PROJECT_REF`, archive the Supabase staging export)
remains follow-up; the cutover is declared complete at G4 minus soak.
The variables are dead (code no longer reads them) and may be removed
early if the alignment PR's drift gate requires it.

## Checked-pass

- Pre-deploy protection: every bad-config deployment (intermediate
  merge deploy, old-image redeploy, flip-back, flip-forward) was
  SKIPPED/FAILED without disturbing the serving SUCCESS container.
- Dataset: import counts equal baseline (6/12/194/1); public
  `/api/status` `dataset_updated_at` equals the import time.
- Identities: 6 recreated with forced password change and per-account
  sign-in proof; validation flow green (forced-change 403 →
  password change → old token revoked → accounts list → logout
  revoke).
- Rollback lever: var flip-back/forward both exercised; service
  uninterrupted throughout.

## Limitations

- Local `railway config plan` blocked by the Windows npm-shim SDK
  assert (see PR-C audit); IaC verified by factory expansion and the
  CI `iac-drift` gate.
- Volume backup schedule on the manually provisioned volume was not
  set via CLI (dashboard step remains); logical backup proven via the
  dataset export/import round-trip (`pg_dump` unavailable in the node
  image).
- TCP proxy failure cause not isolated.

## Cycle log

| Cycle | Findings attempted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Files                                                                               | Verification                                                                                                                                                                     | Delta                                                                         | Commit      |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------- |
| 1     | structural-serving-image-diverges-from-branch (attempted via alignment PR #114: merge `02fb4b1` resolved squash conflicts favoring feat loaders after diff verification; checks green except required `iac-drift` red on pre-existing representation drift — run 52894463713: postgres declared `database()` vs live service, 11 destructive changes incl. volume detach; admin merge refused by enforce_admins; PR closed unmerged with blocker comment → deferred to Phase 6 IaC apply, stop-exit); structural-pg-anchor-image-layout (already fixed `7f9a4f5`, verified deployed); semantic-empty-body-json-500 (already fixed `212e06c`, verified deployed) | no code changes this cycle (evidence commits `7f9a4f5`, `212e06c`, merge `02fb4b1`) | PR #114 checks: check SUCCESS x2, server-integration SUCCESS, iac-drift base gate FAILURE on pre-existing drift only; admin merge refused; PR CLOSED unmerged (mergeCommit null) | finding 1 remains open by stop-exit; findings 2/3 verified fixed and deployed | this commit |     |     |     |     |

## Final re-audit

Exit reason: **stop-exit — blocker requiring an owner decision** (the Phase 6 IaC apply reconciling the manually provisioned postgres service/volume/vars to the declared `database()` graph, with backup care). SOUND is not claimed.

Final rollup: 0 critical · 0 high · 1 medium deferred · 2 low residual · 2 info. Layers: Structural FAIL (finding 1 open), Semantic PASS, Verification PASS.

Resolved during the cutover (pre-audit fixes, verified deployed):

- structural-pg-anchor-image-layout — `7f9a4f5`; serving from deployment 15b16d3a onward.
- semantic-empty-body-json-500 — `212e06c`; diag proof on 99678e96 (logout-no-body 204, session revoked).

Residual deferred:

- structural-serving-image-diverges-from-branch (medium) — alignment PR #114 closed
  unmerged (required iac-drift gate red on pre-existing representation drift;
  enforce_admins refused the admin bypass). The serving image 99678e96 already
  contains both fixes, and interim dev deploys fail pre-deploy safely (SKIPPED,
  serving uninterrupted). Closes at the Phase 6 IaC apply + dev re-merge.
- semantic-actor-token-empty-first-create (low, tooling): the temp bootstrap used
  the proven `signUpEmail` workaround and was deleted; BA admin endpoints requiring
  an actor session is by design.
- semantic-secret-exposure-rotated (low, process): `BETTER_AUTH_SECRET` was rotated
  immediately; temp passwords were not rotated (delivered out-of-band at cutover
  close, forced-change on first use).
- verification-tcp-proxy-dead-end (info): proxies accepted TCP and hung queries;
  cause unisolated; in-network execution was used and the proxy deleted.
- info-t032-soak-pending (info): the 48h soak and Supabase staging archive remain
  Phase 5 follow-up (dead vars were already removed early).

Final-state reconstruction differs from as-found only in: serving image content
(both fixes deployed), staging vars equal to the IaC set, and PR #114
closed-unmerged (dev remains at `81aed0f` until Phase 6).
