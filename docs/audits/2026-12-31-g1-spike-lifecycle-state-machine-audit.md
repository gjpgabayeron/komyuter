---
status: completed
date: 2026-12-31
---

# G1 spike harness lifecycle state machine audit

> **Overall result: CONDITIONAL**
> Findings: 0 critical · 0 high · 2 medium · 5 low · 0 info

## Audit scope and method

- Machine(s) audited: the run-lifecycle machine in `deploy/g1-spike.mjs` —
  an explicit FSM (`TRANSITIONS` map at `deploy/g1-spike.mjs:62-76`, sole
  writer `transition()` at `:78-84`) driving the G1 spike drill steps.
- Audit unit: that single machine, named by the user as "the implemented
  G1 feature" (commit `d6f46f9`, spike harness committed before this audit
  per the user's ordered sequence).
- Boundary — included: `deploy/g1-spike.mjs` in full — the `TRANSITIONS`
  declaration, every `transition()` call site (`:107,127,140,146,161,173,
187,198,204,222,232`), the direct `state` assignment in the catch block
  (`:213`), state readers (`:79,222,231`), the retry backoff timer (`:122`),
  and the `finally` cleanup (`:215-230`). State is in-memory only (`let
state`, `:77`); no persistence.
- Boundary — excluded: Railway provisioning operations (performed in the
  prior session, recorded in the migration plan), the server's geometry
  code (cited only as the drill's intent source), and the plan document
  beyond its role as intent evidence.
- External dependencies: the `pg` driver (resolved via the
  `apps/server/package.json` fallback at `:18-26`), the target Postgres,
  and operator-supplied environment (`G1_PG_URL` or `PGUSER`/`PGPASSWORD`/
  `POSTGRES_DB` + `G1_PROXY_HOST`/`G1_PROXY_PORT`).
- Source-of-truth hierarchy used: plan intent for T007
  (`docs/plans/railway-postgres-migration.md`, G1 result recorded there)
  > code patterns in the harness itself. No spec or test suite exists for
  > the harness; behaviour inferred from code alone is labelled _inferred_.
- Mode: C — Audit + Document + Fix, selected by the user's explicit
  instruction in this conversation ("use mode c", scoped to the
  implemented G1 feature, implementation commit first, then audit+fix
  commit). Recorded under the skill's non-interactive fallback: the
  user's own wording explicitly requested C. Commit grouping follows the
  user's sequence, which precedence puts above the skill default:
  implementation commit `d6f46f9` first (already landed), then this
  cycle's document state plus fixes in one commit.
- Evidence commands run: `node --check deploy/g1-spike.mjs` → exit 0;
  `corepack pnpm exec prettier --check deploy/g1-spike.mjs` → pass;
  bogus-target run `G1_PG_URL=postgresql://u:p@127.0.0.1:1/db node
deploy/g1-spike.mjs --attempts 2` → exit 1, output
  `{"step":"FAILED","from":"CONNECTING","message":"Client has already been
connected. You cannot reuse a client."}` (see finding
  `semantic-connecting-retry-reuses-client`); repo-wide search for
  `g1-spike` → only the harness header and two plan references (no tests).
- Verification baseline (Mode C): the three commands above, recorded
  pre-fix on commit `d6f46f9` code: node-check exit 0, prettier pass,
  bogus run exit 1 with the "already been connected" message.
- Searched: `deploy/g1-spike.mjs` (all 234 lines), plan T007/G1-result
  text, repo-wide `g1-spike` references.
- Not searched: `pg` driver internals (its no-reconnect-after-failed-
  connect semantics are evidenced by the bogus-run output above),
  `apps/server/src/db/queries.ts` beyond the query shapes the drills
  already proved against the live database in the prior session.

## Reconstructed state machine

### G1 spike harness lifecycle

States: `INIT` (initial), `CONNECTING`, `CONNECTED`, `VERSION_VERIFIED`,
`EXTENSION_READY`, `SCHEMA_READY`, `SEEDED`, `ROUND_TRIP_VERIFIED`,
`SPATIAL_VERIFIED`, `MARKER_WRITTEN`, `CLEANED_UP`, `DONE` and `FAILED`
(both terminal — process exit follows immediately, `:231-234` and the
`process.exitCode = 1` at `:214`).

```mermaid
stateDiagram-v2
    [*] --> INIT
    INIT --> CONNECTING: run
    CONNECTING --> CONNECTED: connect-ok
    CONNECTING --> FAILED: attempts-exhausted / throw lastError
    CONNECTED --> VERSION_VERIFIED: version-ok [major matches]
    VERSION_VERIFIED --> EXTENSION_READY: postgis-ok
    EXTENSION_READY --> SCHEMA_READY: schema-ok
    SCHEMA_READY --> SEEDED: seed-ok
    SEEDED --> ROUND_TRIP_VERIFIED: roundtrip-equal
    ROUND_TRIP_VERIFIED --> SPATIAL_VERIFIED: spatial-ok
    SPATIAL_VERIFIED --> MARKER_WRITTEN: marker-ok
    MARKER_WRITTEN --> CLEANED_UP: cleanup-ok [!keep]
    MARKER_WRITTEN --> DONE: keep / cleanup-failed
    CLEANED_UP --> DONE: finish
    CONNECTED --> FAILED: step-error
    VERSION_VERIFIED --> FAILED: step-error
    EXTENSION_READY --> FAILED: step-error
    SCHEMA_READY --> FAILED: step-error
    SEEDED --> FAILED: step-error
    ROUND_TRIP_VERIFIED --> FAILED: step-error
    SPATIAL_VERIFIED --> FAILED: step-error
    MARKER_WRITTEN --> FAILED: step-error
    DONE --> [*]
    FAILED --> [*]
```

All transitions below are `confirmed` (direct code evidence); no
inferred/uncertain transitions are marked, so no legend is needed. The
table is authoritative where the diagram compresses the per-state
step-error rows.

| #   | State               | Event                                  | Guard                         | Action / side effects                                                                                          | Next state (or rejection)                         | Evidence                            | Certainty |
| --- | ------------------- | -------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------- | --------- |
| 1   | INIT                | run                                    | —                             | log `{"step":"CONNECTING"}`                                                                                    | CONNECTING                                        | `deploy/g1-spike.mjs:107`           | confirmed |
| 2   | CONNECTING          | attempt-failed                         | attempt < maxAttempts         | backoff sleep `1000 * 2^(attempt-1)` ms; state unchanged (deliberate no-op stay)                               | CONNECTING (stay)                                 | `deploy/g1-spike.mjs:119-124`       | confirmed |
| 3   | CONNECTING          | connect-ok                             | —                             | connected client kept for all later steps                                                                      | CONNECTED                                         | `deploy/g1-spike.mjs:116-127`       | confirmed |
| 4   | CONNECTING          | attempts-exhausted                     | lastError set                 | throw lastError (`:126`)                                                                                       | FAILED (catch, direct assignment — see finding 1) | `deploy/g1-spike.mjs:205-214`       | confirmed |
| 5   | CONNECTED           | version-ok                             | major == expectedMajor        | record serverVersion/major evidence                                                                            | VERSION_VERIFIED                                  | `deploy/g1-spike.mjs:129-140`       | confirmed |
| 6   | VERSION_VERIFIED    | postgis-ok                             | PostGIS_Version() non-empty   | `create extension if not exists postgis`                                                                       | EXTENSION_READY                                   | `deploy/g1-spike.mjs:142-146`       | confirmed |
| 7   | EXTENSION_READY     | schema-ok                              | —                             | drop + create the three probe tables; `schemaCreated=true`                                                     | SCHEMA_READY                                      | `deploy/g1-spike.mjs:148-161`       | confirmed |
| 8   | SCHEMA_READY        | seed-ok                                | —                             | insert point + linestring via `ST_GeomFromGeoJSON`                                                             | SEEDED                                            | `deploy/g1-spike.mjs:165-173`       | confirmed |
| 9   | SEEDED              | roundtrip-equal                        | coordsEqual (both geometries) | —                                                                                                              | ROUND_TRIP_VERIFIED                               | `deploy/g1-spike.mjs:175-187`       | confirmed |
| 10  | ROUND_TRIP_VERIFIED | spatial-ok                             | within == true && meters < 1  | record distanceMeters evidence                                                                                 | SPATIAL_VERIFIED                                  | `deploy/g1-spike.mjs:190-198`       | confirmed |
| 11  | SPATIAL_VERIFIED    | marker-ok                              | —                             | insert marker row; record markerAt                                                                             | MARKER_WRITTEN                                    | `deploy/g1-spike.mjs:200-204`       | confirmed |
| 12  | MARKER_WRITTEN      | cleanup-ok                             | schemaCreated && !keepSchema  | probe tables dropped (in `finally`)                                                                            | CLEANED_UP                                        | `deploy/g1-spike.mjs:218-222`       | confirmed |
| 13  | MARKER_WRITTEN      | finish (keep/cleanup-failed/no-schema) | state != FAILED (`:231`)      | EVIDENCE log printed (`:233`)                                                                                  | DONE                                              | `deploy/g1-spike.mjs:231-233`       | confirmed |
| 14  | CLEANED_UP          | finish                                 | state != FAILED (`:231`)      | EVIDENCE log printed (`:233`)                                                                                  | DONE                                              | `deploy/g1-spike.mjs:231-233`       | confirmed |
| 15  | any try-state       | step-error                             | —                             | FAILED log `{from, message}`; `process.exitCode = 1`; `finally` still drops tables when schemaCreated && !keep | FAILED (catch, direct assignment — finding 1)     | `deploy/g1-spike.mjs:205-230`       | confirmed |
| 16  | any state           | illegal-transition                     | target ∉ TRANSITIONS[state]   | throw `illegal transition …` (`:79-81`), caught as a row-15 step-error                                         | FAILED (masked — finding 5)                       | `deploy/g1-spike.mjs:78-81,205-214` | confirmed |
| 17  | CONNECTING          | usage-error                            | missing env config            | `process.exit(2)` — no FAILED entry, exit code distinguishes                                                   | process exit 2                                    | `deploy/g1-spike.mjs:42-53`         | confirmed |

State×event completeness: the events above are the machine's whole input
alphabet (step completions, step errors, attempts, cleanup outcomes,
usage errors). For terminal `DONE`/`FAILED` every further event is
impossible-by-invariant — the process ends (`:231-234`, `:214`) and the
`finally`/`state !== "FAILED"` guards at `:222,231` prevent any
post-terminal transition. For non-terminal states, an event with no row
(e.g. `seed-ok` while `CONNECTED`) cannot occur: execution is a single
sequential `try` block (`:106-204`), so only the current step's own
completion/error events exist. Row 2 is the one deliberate no-op
(attempt failure stays in `CONNECTING`); row 16 is the one deliberate
rejection path (illegal transitions throw).

## Layer verdicts

| Layer             | Verdict | Basis                                                                                           |
| ----------------- | ------- | ----------------------------------------------------------------------------------------------- |
| Structural        | FAIL    | `structural-any-step-failed-transition-bypass` (medium)                                         |
| Semantic / safety | FAIL    | `semantic-connecting-retry-reuses-client` (medium)                                              |
| Verification      | PASS    | low findings only (`verification-usage-comment-stale`, `verification-transition-tests-missing`) |

## Findings

### Structural findings

#### structural-any-step-failed-transition-bypass: step failure enters FAILED by direct assignment, bypassing the declared transition map

- Severity: medium
- Confidence: confirmed
- Evidence: `TRANSITIONS` declares a `FAILED` edge from every mid-lifecycle
  state (`deploy/g1-spike.mjs:62-76`) and the header comment asserts
  enforcement ("Illegal transitions throw, so a step can never be skipped
  or re-entered silently", `:60-61`), but the catch block assigns
  `state = "FAILED"` directly (`:213`) instead of calling `transition()`.
  The declared map is therefore not the enforced machine for the failure
  path: `CLEANED_UP`, for example, declares no `FAILED` edge, yet nothing
  in the catch would stop an assignment from there.
- Affected: all try-states, event step-error (rows 4, 15)
- Impact: today the bypass is latent — every catch-reachable state does
  declare a `FAILED` edge, so behaviour is unchanged. But the next edit
  that adds a step after `MARKER_WRITTEN` inside the `try`, or reorders
  states, silently loses the very guarantee the comment claims, with no
  signal at the point of regression.
- Recommendation: replace the direct assignment with `transition("FAILED")`
  in the catch block, so the map stays authoritative for every writer.

#### structural-init-failed-transition-unreachable: the declared INIT → FAILED edge has no writer

- Severity: low
- Confidence: confirmed
- Evidence: `TRANSITIONS.INIT` includes `"FAILED"`
  (`deploy/g1-spike.mjs:63`), but the catch block can only fire after
  `transition("CONNECTING")` (`:107`) has already moved the machine out
  of `INIT`; no code path calls `transition("FAILED")` from `INIT`.
- Affected: INIT, event step-error (no transition-table row)
- Impact: dead declaration — a reader of the map overestimates the
  failure surface during a connection-setup error, which actually exits
  with code 2 via `connectionString()` (`:53`) instead.
- Recommendation: remove `"FAILED"` from `TRANSITIONS.INIT`.

### Semantic / safety findings

#### semantic-connecting-retry-reuses-client: CONNECTING retries reuse a pg client that cannot reconnect

- Severity: medium
- Confidence: confirmed
- Evidence: one `pg.Client` is created before the attempt loop
  (`deploy/g1-spike.mjs:109-112`) and `client.connect()` is retried on
  that same client (`:114-125`). A bogus-target baseline run
  (`G1_PG_URL=postgresql://u:p@127.0.0.1:1/db`, `--attempts 2`) fails
  with `Client has already been connected. You cannot reuse a client.` —
  the second attempt never touches the network. The retry path was never
  exercised during the G1 drills because attempt 1 always succeeded.
- Affected: CONNECTING, events attempt-failed / attempts-exhausted (rows 2, 4)
- Impact: the retry exists precisely for the transient-unavailability
  case (database waking, proxy not yet accepting) — exactly when it
  cannot work. The harness reports a misleading FAILED after ~1 backoff
  instead of actually retrying for up to `maxAttempts` attempts, and the
  reported message blames client reuse, not the connection.
- Recommendation: create a fresh `pg.Client` per attempt inside the loop,
  end failed candidates, and keep only the connected one.

#### semantic-marker-cleanup-failure-silent: cleanup failure is swallowed with no log record

- Severity: low
- Confidence: confirmed
- Evidence: the `finally` cleanup catch is empty apart from a comment
  (`deploy/g1-spike.mjs:224-227`). A failed drop leaves the probe tables
  behind and the run proceeds `MARKER_WRITTEN → DONE` (row 13),
  indistinguishable in the output from the deliberate `--keep` path.
- Affected: MARKER_WRITTEN, event cleanup-failed (row 13)
- Impact: an operator cannot tell from the output that probe tables
  remain on the target database. Bounded blast radius: the next run
  drops and recreates them at its schema step (`:148-150`), so no
  divergence accumulates.
- Recommendation: log the cleanup error as a `CLEANUP_FAILED` JSON line
  in the catch, keeping the swallow (cleanup must not mask the verified
  result).

#### semantic-any-illegal-transition-masked-as-step-failure: an illegal-transition throw is reported as an ordinary step failure

- Severity: low
- Confidence: inferred — latent: every `transition()` call site is legal
  by construction today, so no current path triggers this; the masking
  is inferred from the single catch block's shape.
- Evidence: `transition()` throws on an illegal target (`:79-81`); the
  only catch (`:205`) logs `{step:"FAILED", from, message}` and sets
  exit code 1 — identical output shape for a programming error and a
  drill step failure.
- Affected: any state, event illegal-transition (row 16)
- Impact: if a future edit introduces an illegal transition, the output
  reads as a failed drill step (infrastructure suspect) rather than a
  harness bug, misdirecting the operator's first debugging step.
- Recommendation: defer — distinguishing error kinds needs an error
  taxonomy the harness does not have; recorded as a residual, not fixed
  in this cycle.

### Verification findings

#### verification-usage-comment-stale: header usage note contradicts the pg resolution fallback

- Severity: low
- Confidence: confirmed
- Evidence: the header says "Usage (from apps/server, so `pg`
  resolves)" (`deploy/g1-spike.mjs:6-7`), but the `createRequire`
  fallback resolves `pg` through `apps/server/package.json` from any
  working directory (`:18-26`), and every recorded drill run executed
  from the repo root, e.g. `node deploy/g1-spike.mjs` (plan G1 evidence,
  `docs/plans/railway-postgres-migration.md` T007 result).
- Affected: operator-facing documentation (rung-2 artefact drift)
- Impact: a reader following the comment unnecessarily changes directory
  (and the shown relative path `../../deploy/g1-spike.mjs` is wrong from
  the root); harmless to correctness, mildly misleading for the next
  operator.
- Recommendation: update the usage comment to the repo-root form.

#### verification-transition-tests-missing: no automated test exercises any harness transition

- Severity: low
- Confidence: confirmed
- Evidence: repo-wide search for `g1-spike` finds only the harness and
  two plan references — no test file. The repo's `deploy/` convention is
  hermetic `node --test` suites (`deploy/pre-deploy.test.mjs`,
  `deploy/check-data-plane.test.mjs`). The failure paths (usage exit 2,
  connection-refused → FAILED) are reachable without a database.
- Affected: rows 2, 4, 15, 17 (failure/usage transitions); success-path
  transitions have live drill evidence in the plan instead.
- Impact: regressions in the failure paths — including the
  `semantic-connecting-retry-reuses-client` defect above, which shipped
  unnoticed precisely because no automated run exercises a retry — have
  no tripwire.
- Recommendation: add `deploy/g1-spike.test.mjs` with hermetic tests for
  the usage and connection-refused paths.

## Cross-machine interactions

None found within the audited boundary. The harness is a single-file,
single-run CLI: its only outward consumer is the operator reading the
JSON step/EVIDENCE lines (the migration plan transcribes them), and its
only inbound events are argv flags and environment variables. The `pg`
driver and the target Postgres are external dependencies, not machines
in this unit.

## Fix loop and re-audit (Mode C only)

### Cycle log

| Cycle | Findings addressed                                                                                                                                                                                                                                                                                                                      | Files changed                                           | Verification (exact command → result)                                                                                                                                                                                                                           | Delta re-audit result                                                                               | Commit                                                                                                                 |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1     | structural-any-step-failed-transition-bypass, structural-init-failed-transition-unreachable, semantic-connecting-retry-reuses-client, semantic-marker-cleanup-failure-silent, verification-usage-comment-stale, verification-transition-tests-missing fixed; semantic-any-illegal-transition-masked-as-step-failure deferred (inferred) | `deploy/g1-spike.mjs`, `deploy/g1-spike.test.mjs` (new) | `node --check deploy/g1-spike.mjs` → 0; `node --test deploy/g1-spike.test.mjs` → 3 pass / 0 fail; bogus run `--attempts 2` → exit 1, `connect ECONNREFUSED 127.0.0.1:1` + `{"step":"FAILED"}` (baseline: exit 1, "already been connected"); targeted eslint → 0 | all six fixes confirmed against post-fix code + live failure-path runs; no new in-boundary findings | `fix(deploy): enforce g1 FAILED transition, fresh-client retries, cleanup log` (this commit; implementation `d6f46f9`) |

### Final re-audit

- Loop exit: SOUND, reached in cycle 1. No critical/high/medium confirmed
  findings remain; the full fresh re-audit over the regenerated
  reconstruction (below) passed the SOUND gate. The single residual is
  low/inferred and deferred, which does not block SOUND.
- Final rollup: SOUND (within the audited boundary — `deploy/g1-spike.mjs`
  lifecycle). Final layer verdicts: Structural PASS, Semantic PASS,
  Verification PASS.
- Resolved: `structural-any-step-failed-transition-bypass` (catch now
  calls `transition("FAILED")`, `deploy/g1-spike.mjs:217` — evidenced live
  by transition()'s own `{"step":"FAILED"}` line in the post-fix bogus
  run); `structural-init-failed-transition-unreachable` (edge removed,
  `:63`); `semantic-connecting-retry-reuses-client` (fresh `pg.Client`
  per attempt, `:107-131`; post-fix failure message is the real
  `ECONNREFUSED`, not client reuse);
  `semantic-marker-cleanup-failure-silent` (cleanup catch now logs
  `CLEANUP_FAILED`; live failure-path not exercised — plain log line,
  code-verified); `verification-usage-comment-stale` (header now shows
  the repo-root invocation); `verification-transition-tests-missing`
  (`deploy/g1-spike.test.mjs`, 3/3 hermetic tests pass).
- Residual findings deferred:
  `semantic-any-illegal-transition-masked-as-step-failure` (low,
  inferred) — distinguishing a programming error from a step failure
  needs an error taxonomy the harness does not have; out of minimal-fix
  scope, revisit if the harness grows error kinds. Process follow-up
  (not a machine finding): wire `deploy/g1-spike.test.mjs` into CI's
  deploy test command during PR-C (the workflow enumerates deploy test
  files explicitly).
- Final-state reconstruction: 13 states unchanged. Deltas from as-found:
  (a) `INIT → FAILED` declaration removed — the map now matches the
  writers and the diagram; (b) FAILED entry is exclusively via
  `transition()` (single writer restored: only `state =` sites are the
  declaration `:77` and `transition()` itself `:82`); every try-reachable
  state (`CONNECTING`…`MARKER_WRITTEN`) declares `FAILED`, so the catch's
  `transition("FAILED")` cannot itself throw — including when the caught
  error was an illegal-transition throw, which leaves `state` unchanged;
  (c) `CONNECTING` builds a fresh client per attempt, so row 2's
  deliberate no-op stay now genuinely retries; (d) row 13's
  cleanup-failed path additionally logs `CLEANUP_FAILED` before DONE;
  (e) usage comment corrected. Diagram and remaining table rows
  unchanged.

## Coverage and limitations

- Not verifiable: success-path transitions (`CONNECTED` onward) were not
  re-run live during this audit — the temporary TCP proxy from the G1
  drills was deleted, and re-provisioning one is ops work outside this
  audit's boundary. Their evidence is the recorded drill runs in the
  plan (five PASS runs on commit `d6f46f9` code). The fix cycle re-runs
  the failure paths live; the success path is re-checked against code.
- Inferred intent: the machine has no spec; intended behaviour is taken
  from the plan's T007 description (rung 2) and the harness's own
  comments/map (rung 4). Finding
  `semantic-any-illegal-transition-masked-as-step-failure` depends on
  inferred intent and is deferred accordingly.
- Commands not run: the repo-wide lint/typecheck suites — the harness
  sits outside the TypeScript projects in `pnpm typecheck`, and the
  targeted `node --check` + prettier checks above cover the file itself.
- Audit date: 2026-12-31
