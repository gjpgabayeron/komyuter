---
status: completed
date: 2026-12-31
---

# PR-C deploy-switch state-machine audit (Mode C)

**Overall result: PASS — 0 critical · 0 high · 0 medium · 5 low · 1 info.**
Four findings are fixed in cycle 1 (two confirmed lows, one confirmed low
in the probe, and the IaC declaration below); the inferred lows are
deferred with reasons. Re-audit after the fix cycle: **SOUND** (see the
loop sections at the end).

## Scope and method

- **Mode:** C (audit + document + fix), selected by the standing workflow
  for this migration: implementation commit `8565ded` first, then this
  audit document, then fixes in a separate commit.
- **Audit unit:** the deploy-switch lifecycles introduced by PR-C —
  Machine A, the guarded pre-deploy wrapper (`deploy/pre-deploy.mjs`,
  implicit log-step machine, thin wrapper with no declared TRANSITIONS
  map); Machine B, the data-plane probe (`deploy/check-data-plane.mjs`,
  implicit sequential-check machine). Neighbouring writer checked:
  Machine C, the shared runner delta (`deploy/db-migrate.mjs` local-shim
  removal and `db/migrations` default, already audited for PR-A).
- **Boundary:** included — the two rewritten deploy scripts, their
  hermetic tests, the IaC graph in `.railway/railway.ts`, and the env
  schema change they depend on (`BETTER_AUTH_SECRET` required). Excluded
  — the runner's apply loop (audited under PR-A), the G1/G2 spike
  harnesses (audited), application auth flows (audited under PR-B).
- **Truth hierarchy:** plan Phase 4 (T021–T026) and ticket #108 >
  ADR-0035/ADR-0022 > file headers > tests > live probes.
- **Evidence commands (pre-fix baselines, exact):** `pnpm --filter
server typecheck` → exit 0; unit suite → 19 files / 187 tests pass;
  full `pnpm --filter server test` → 38 files, 358 passed | 1 skipped;
  `node --test deploy/*.test.mjs` → 42 pass / 0 fail; targeted eslint →
  exit 0. Live probes: `node deploy/check-data-plane.mjs --env local` →
  exit 0, all four checks ok against the seeded compose DB;
  pre-deploy with `EXPECTED_ENVIRONMENT=production` against
  `RAILWAY_ENVIRONMENT_NAME=staging` → `USAGE Environment mismatch …`,
  exit 2, nothing spawned. IaC graph self-evaluated by expanding the
  factory for both environments (the local `railway config plan` CLI
  evaluation is blocked by a Windows npm-shim quirk: the SDK assert
  shells `railway --version` via `execFileSync`, which cannot execute
  the `.cmd` shim; CI `iac-drift` on Linux remains the applied-plan
  gate).

## Machine A — pre-deploy wrapper (`deploy/pre-deploy.mjs`)

States: `INIT` (entry) → `VALIDATING` → `REFUSED` (terminal, exit 2:
missing variable, unknown `EXPECTED_ENVIRONMENT`, environment mismatch,
runner not found) | `SPAWNING` (after the `PRE_DEPLOY` log line) →
`DONE` (terminal; exit = runner status, signal-killed runner → 1) |
`FAILED_SPAWN` (terminal, exit 1: `result.error`) | `FATAL` (terminal,
exit 1: unexpected throw in `main`). Production confirmation is added
only on the `production` branch of `runnerArgs` (`:58-62`), which the
runner independently requires.

```mermaid
stateDiagram-v2
    [*] --> VALIDATING
    VALIDATING --> REFUSED: invalid env (exit 2)
    VALIDATING --> SPAWNING: env ok + runner exists
    SPAWNING --> DONE: runner exit status propagated
    SPAWNING --> FAILED_SPAWN: spawn error (exit 1)
    VALIDATING --> FATAL: unexpected throw (exit 1)
    REFUSED --> [*]
    DONE --> [*]
    FAILED_SPAWN --> [*]
    FATAL --> [*]
```

| From       | Event                                     | To                             | Evidence               |
| ---------- | ----------------------------------------- | ------------------------------ | ---------------------- |
| INIT       | entry (isMain)                            | VALIDATING                     | `pre-deploy.mjs:70-77` |
| VALIDATING | missing/blank var, bad EXPECTED, mismatch | REFUSED (exit 2)               | `:33-52`, probe exit 2 |
| VALIDATING | runner path missing                       | REFUSED (exit 2)               | `:79-88`               |
| VALIDATING | guards pass                               | SPAWNING (`PRE_DEPLOY` logged) | `:90-101`              |
| SPAWNING   | spawn error                               | FAILED_SPAWN (exit 1)          | `:102-110`             |
| SPAWNING   | runner exits (any code / signal)          | DONE (exit = status ?? 1)      | `:111`                 |
| any        | unexpected throw                          | FATAL (exit 1)                 | `:118-122`             |

## Machine B — data-plane probe (`deploy/check-data-plane.mjs`)

States: `INIT` → `SELECTING` (parse args, validate identity, local
`.env` autoload) → `REFUSED` (terminal, exit 2) | `PROBING` →
`REPORTING` → `DONE` (exit 0 iff every recorded check passed, else 1) |
`FATAL` (exit 1). Inside `PROBING`: `REACHABILITY` failure records one
failing check and returns early (remaining checks skipped — correct,
nothing else is knowable); `POSTGIS`, `PARITY`, and `OWNER` are
independent try/catch steps that record and continue.

```mermaid
stateDiagram-v2
    [*] --> SELECTING
    SELECTING --> REFUSED: usage/identity refusal (exit 2)
    SELECTING --> PROBING: target chosen
    PROBING --> REPORTING: reachability failed (early return)
    PROBING --> REPORTING: all checks recorded
    REPORTING --> DONE: exit 0/1 by verdict
    SELECTING --> FATAL: unexpected throw (exit 1)
    REFUSED --> [*]
    DONE --> [*]
    FATAL --> [*]
```

| From      | Event                                   | To                   | Evidence                       |
| --------- | --------------------------------------- | -------------------- | ------------------------------ |
| INIT      | entry                                   | SELECTING            | `check-data-plane.mjs:171-199` |
| SELECTING | parse/identity/DATABASE_URL/dir refusal | REFUSED (exit 2)     | `:173-218`                     |
| SELECTING | target + chain loaded (`TARGET` logged) | PROBING              | `:218-229`                     |
| PROBING   | connect fails                           | REPORTING (1 check)  | `:118-124`                     |
| PROBING   | postgis / parity / owner queries        | REPORTING (4 checks) | `:125-169`                     |
| REPORTING | summary printed                         | DONE (exit 0/1)      | `:230-235`                     |

## Neighbouring Machine C — runner delta

`deploy/db-migrate.mjs` lost its `LOCAL_SHIM` (the PR-A shim existed
only to replay 0002/0006 on bare Postgres; both are now retired
comment-only, and 0022's backfill is `to_regclass`-guarded). Verified
live: fresh `db:reset` applied all 23 files shimless
(`HISTORY_READY applied: []` → 23× `APPLIED` → `SEEDED` →
`RESET_COMPLETE`), and grep finds no shim/supabase references in the
runner or its tests. No new transitions; the PR-A audit's verdict
stands for the apply loop.

## Findings (as-found)

### structural-iac-auth-secret-undeclared — low, confirmed

The IaC variables for both environments (self-evaluated graph) contain
no `BETTER_AUTH_SECRET`, but `env.ts` now requires it (`min(1)`) and
the entry point throws on a missing value. Until an operator sets the
variable at provisioning, the first PR-C deploy crash-loops — a safe
failure, but an undeclared requirement that only surfaces at cutover.
Impact: cutover friction, not silent misbehaviour. Fix: declare
`BETTER_AUTH_SECRET: preserve()` in the IaC env (value still set by
the operator at provisioning; `preserve()` invents nothing) with a
comment naming the boot requirement.

### semantic-probe-empty-chain-vacuous-pass — low, confirmed

`planParity([], [])` yields `pending: [], unknown: []`, so an existing
but empty `--dir` against an unmigrated database records
migration-parity `ok: true` ("0 applied, chain head none"). The
seeded-owner check still fails that target overall, but the parity
check itself is vacuously green exactly when the chain path is wrong.
Fix: a `parityVerdict` helper that fails an empty chain explicitly,
unit-tested.

### semantic-probe-identity-operator-supplied — low, inferred, deferred

With neither `EXPECTED_ENVIRONMENT` nor `RAILWAY_ENVIRONMENT_NAME`
set, `--env` is trusted as stated; pointing `--env production` at a
local `DATABASE_URL` would probe the local DB under a production
label. Mitigations already present: the `TARGET` log prints the
claimed env and the reachability detail prints host/database. The
probe is an operator tool run with deliberate credentials; deferred.

### structural-predeploy-runner-seam-env-override — low, inferred, deferred

`DB_MIGRATE_PATH` is honored verbatim in deployed environments if set
(`resolveRunnerPath`, `:65-68`); only an `existsSync` check stands
between the wrapper and an arbitrary script path. The variable is
operator-controlled (same trust as `DATABASE_URL` itself) and is not
declared in IaC; it exists as the hermetic-test seam, inherited from
the retired wrapper. Deferred.

### semantic-mapbox-loadenv-per-request-secret — low, inferred, deferred

Neighbouring writer: `registerMapbox` re-runs `loadEnv(process.env)`
per request (`apps/server/src/api/mapbox.ts:358,454`), which now
throws without `BETTER_AUTH_SECRET` — observed live as nine unit
failures until the local `.env` gained the placeholder. Deployed and
CI environments always set the secret, and the failure is loud (500
on mapbox routes only). Pre-existing pattern; deferred.

### verification-nonloopback-tls-unproven — info, not-verifiable

Both the probe and the runner use
`ssl: { rejectUnauthorized: false }` for non-loopback hosts. The
Railway private endpoint dialect is unproven until the Phase 5
provisioning rehearsal runs the probe/runner against it. Recorded as
a cutover checklist item; the probe run at provisioning is the
evidence.

## Checked pass

- Wrapper guard order: env validation before the runner-existence
  check and before any spawn (mismatch probe: exit 2, no spawn);
  production confirmation only via the `production` branch of
  `runnerArgs`, matching the runner's own flag requirement.
- Status propagation: spawn error → `PRE_DEPLOY_FAILED` exit 1;
  signal-killed runner → `status ?? 1` exit 1; runner exit codes
  propagate (`deploy/pre-deploy.test.mjs`, 10 hermetic tests).
- Probe independence: postgis/parity/owner record failures without
  masking each other; reachability failure short-circuits to a
  single-check report and exit 1 (no hang, no `client.end()` on a
  never-connected client).
- Parity strictness: both pending and unknown applied migrations
  fail the check; chain head is reported on success.
- IaC graph (both envs, self-evaluated): PG17 `database.postgres`
  node, `DATABASE_URL` reference to it, no `SUPABASE_*` /
  `EXPECTED_SUPABASE_PROJECT_REF` / `ipv6EgressEnabled`, production
  `sleepApplication` omission intact, staging `sleepApplication:
true`, `EXPECTED_ENVIRONMENT` literals correct.
- Image: builds at 419MB with no Supabase CLI in its history
  (was 697MB with the CLI installed).

## Limitations

- The applied IaC plan against live Railway state was not run locally
  (`railway config plan` CLI evaluation fails on this Windows host —
  see Scope); the graph was verified by direct factory expansion.
  CI `iac-drift` plans the same file on Linux at every push.
- Non-loopback TLS behaviour against the Railway private endpoint is
  unproven until Phase 5 (see the info finding above).

## Fix and re-audit loop (Mode C)

### Cycle 1

| Finding                                                                        | Fix                                                                                                                                                                                                                                                                               | Files                                                                                    | Verification                                                                                                                                                                                                                                                                                                                            | Delta result                    | Commit        |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------------- |
| structural-iac-auth-secret-undeclared; semantic-probe-empty-chain-vacuous-pass | IaC env declares `BETTER_AUTH_SECRET: preserve()` in both environments (operator sets the value at provisioning); exported `parityVerdict` fails an empty chain and the probe parity record uses it; 2 hermetic tests added (empty-chain failure, exact/pending/unknown verdicts) | `.railway/railway.ts`, `deploy/check-data-plane.mjs`, `deploy/check-data-plane.test.mjs` | `node --test deploy/*.test.mjs` → 44 pass / 0 fail; `node --check` both files → 0; targeted eslint → 0 (railway.ts ignore warning only); IaC factory re-evaluated (secret preserve in both envs, production sleep omission intact); live `node deploy/check-data-plane.mjs --env local` → exit 0, parity `23 applied, chain head 0022…` | fixed-verified; no new findings | _this commit_ |

### Final re-audit

**SOUND** via the full re-audit gate.

- Layer verdicts after cycle 1: Structural PASS · Semantic PASS ·
  Verification PASS.
- Rollup: 0 critical · 0 high · 0 medium · 3 low deferred ·
  1 info not-verifiable.
- Resolved: `structural-iac-auth-secret-undeclared` (IaC declares
  the preserved secret in both environments; factory re-evaluation
  confirms) and `semantic-probe-empty-chain-vacuous-pass`
  (`parityVerdict` fails an empty chain; the probe uses it;
  hermetic tests and the live probe are green).
- Deferred: `semantic-probe-identity-operator-supplied`,
  `structural-predeploy-runner-seam-env-override`, and
  `semantic-mapbox-loadenv-per-request-secret` (all low, inferred —
  operator-trust-boundary seams or a pre-existing pattern whose
  failures are loud); `verification-nonloopback-tls-unproven`
  (info, not-verifiable until the Phase 5 rehearsal).
- Final-state reconstruction differs from as-found only in: the IaC
  env gains `BETTER_AUTH_SECRET` (preserve) in both environments,
  and the probe parity verdict gains the empty-chain guard.
  Machines A and B are otherwise unchanged (delta re-audit:
  neighbouring transitions and writers re-checked, no new
  findings).
