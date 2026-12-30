---
status: completed
date: 2026-12-31
---

# G2 spike harness lifecycle state machine audit

> **Overall result: PASS**
> Findings: 0 critical · 0 high · 0 medium · 3 low · 0 info

## Audit scope and method

- Machine(s) audited: the run-lifecycle machine in `deploy/g2-spike.mjs` —
  an explicit FSM (`TRANSITIONS` map at `deploy/g2-spike.mjs:73-90`, sole
  writer `transition()` at `:93-99`) driving the Better Auth semantics
  drill steps for migration-plan task T008 / issue #105.
- Audit unit: that single machine, named by the user as the implemented
  G2 feature (commit `006b3be`, spike harness committed before this audit
  per the user's ordered sequence). The Better Auth session semantics the
  drill exercises are an external dependency's behaviour, evidenced by
  the drill steps, not code inside this unit.
- Boundary — included: `deploy/g2-spike.mjs` in full — the `TRANSITIONS`
  declaration, every `transition()` call site (`:266,305,315,360,392,413,
430,458,484,516,554,563,579`), state readers (`:94,550,563,578`), the
  retry backoff (`:287`), pool/auth construction (`:273-303`), and the
  `finally` cleanup (`:556-576`). State is in-memory only (`let state`,
  `:92`); no persistence.
- Boundary — excluded: Better Auth / drizzle-adapter internals, the
  scratch PostgreSQL container, Railway resources, and server code
  (`apps/server` was touched only to add the two spike dependencies).
- External dependencies: `better-auth`, `@better-auth/drizzle-adapter`,
  `drizzle-orm`, `pg` (loaded at `:36-42`, resolved via the
  `apps/server/package.json` fallback at `:28-34`), the target scratch
  Postgres, and `G2_PG_URL`.
- Convention note: this harness emits each transition on **entry** to a
  step (e.g. `PASSWORD_FLOOR_VERIFIED` at `:360` precedes the floor
  checks at `:363-390`), unlike the G1 harness's completion semantics.
  `FAILED{from}` therefore reads "failed while in step X". Internally
  consistent; audited as such.
- Source-of-truth hierarchy used: plan intent for T008 / ticket #105
  acceptance (`docs/plans/railway-postgres-migration.md` T008;
  `docs/audits/2026-12-31-g1-spike-lifecycle-state-machine-audit.md` for
  the established harness conventions) > code patterns in the harness
  itself. Behaviour inferred from code alone is labelled _inferred_.
- Mode: C — Audit + Document + Fix, selected by the user's explicit
  instruction in this conversation ("same workflow … Mode C", scoped to
  the implemented G2 feature, implementation commit first, then
  audit+fixes commit). Commit grouping follows the user's sequence:
  implementation commit `006b3be` first (already landed), then this
  cycle's document state plus fixes in one commit.
- Evidence commands run (pre-fix baseline on `006b3be` code):
  `node --check deploy/g2-spike.mjs` → exit 0;
  `corepack pnpm exec prettier --check deploy/g2-spike.mjs
deploy/g2-spike.test.mjs` → pass;
  `node --test deploy/g2-spike.test.mjs` → 4 pass / 0 fail;
  live `--keep` run against the scratch DB → exit 0 with
  `SIGNOUT_VERIFIED → DONE` (no `CLEANED_UP`, tables retained);
  live normal run immediately after → exit 0 with `CLEANED_UP → DONE`
  (drop-at-start proven); search for `state = ` in the harness → only
  the declaration (`:92`) and `transition()` (`:97`); search for
  `g2-spike` repo-wide → harness, its test, and plan references only.
- Searched: `deploy/g2-spike.mjs` (all 581 lines),
  `deploy/g2-spike.test.mjs`, plan T008 text and G2 result.
- Not searched: Better Auth internals (its session/revocation semantics
  are evidenced behaviourally by the drill runs recorded in the plan and
  on #105), `pg` pool internals beyond the fresh-pool-per-attempt shape.

## Reconstructed state machine

### G2 spike harness lifecycle

States: `INIT` (initial), `CONFIGURING`, `SCHEMA_READY`, `SEEDED`,
`PASSWORD_FLOOR_VERIFIED`, `SIGNIN_VERIFIED`, `BEARER_VERIFIED`,
`FIELDS_VERIFIED`, `REVOCATION_VERIFIED`, `FORCE_RESET_VERIFIED`,
`SIGNOUT_VERIFIED`, `CLEANED_UP`, `DONE` and `FAILED` (both terminal —
process exit follows, `:578-581` prints DONE/EVIDENCE, `:555` sets exit
code 1).

```mermaid
stateDiagram-v2
    [*] --> INIT
    INIT --> CONFIGURING: run
    CONFIGURING --> SCHEMA_READY: connect-ok
    SCHEMA_READY --> SEEDED: ddl-ok
    SEEDED --> PASSWORD_FLOOR_VERIFIED: step-entry
    PASSWORD_FLOOR_VERIFIED --> SIGNIN_VERIFIED: step-entry
    SIGNIN_VERIFIED --> BEARER_VERIFIED: step-entry
    BEARER_VERIFIED --> FIELDS_VERIFIED: step-entry
    FIELDS_VERIFIED --> REVOCATION_VERIFIED: step-entry
    REVOCATION_VERIFIED --> FORCE_RESET_VERIFIED: step-entry
    FORCE_RESET_VERIFIED --> SIGNOUT_VERIFIED: step-entry
    SIGNOUT_VERIFIED --> CLEANED_UP: cleanup-ok [!keep]
    SIGNOUT_VERIFIED --> DONE: keep / cleanup-failed
    CLEANED_UP --> DONE: finish
    CONFIGURING --> FAILED: step-error
    SCHEMA_READY --> FAILED: step-error
    SEEDED --> FAILED: step-error
    PASSWORD_FLOOR_VERIFIED --> FAILED: step-error
    SIGNIN_VERIFIED --> FAILED: step-error
    BEARER_VERIFIED --> FAILED: step-error
    FIELDS_VERIFIED --> FAILED: step-error
    REVOCATION_VERIFIED --> FAILED: step-error
    FORCE_RESET_VERIFIED --> FAILED: step-error
    SIGNOUT_VERIFIED --> FAILED: step-error
    DONE --> [*]
    FAILED --> [*]
```

All transitions below are `confirmed` (direct code evidence) except
row 18, marked inferred. The table is authoritative where the diagram
compresses the per-state step-error rows.

| #   | State                   | Event                                  | Guard                                                       | Action / side effects                                                                                                                                           | Next state (or rejection)         | Evidence                            | Certainty |
| --- | ----------------------- | -------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------- | --------- |
| 1   | INIT                    | run                                    | —                                                           | transition to CONFIGURING; resolve URL; fresh pool per attempt; build drizzle + Better Auth instance                                                            | CONFIGURING                       | `deploy/g2-spike.mjs:266-303`       | confirmed |
| 2   | INIT (pre-machine)      | load-error                             | —                                                           | top-level `await load(...)` throws before the machine starts; uncaught crash, no FAILED record (finding 1)                                                      | process exit (stack trace)        | `deploy/g2-spike.mjs:36-42`         | confirmed |
| 3   | CONFIGURING             | attempt-failed                         | attempt < maxAttempts                                       | candidate pool ended; backoff `1000 * 2^(attempt-1)` ms; state unchanged (deliberate no-op stay)                                                                | CONFIGURING (stay)                | `deploy/g2-spike.mjs:283-289`       | confirmed |
| 4   | CONFIGURING             | connect-ok                             | —                                                           | connected pool kept for all later steps                                                                                                                         | SCHEMA_READY                      | `deploy/g2-spike.mjs:278-305`       | confirmed |
| 5   | CONFIGURING             | attempts-exhausted                     | lastError set                                               | throw lastError (`:291`)                                                                                                                                        | FAILED (catch via `transition()`) | `deploy/g2-spike.mjs:546-555`       | confirmed |
| 6   | CONFIGURING             | usage-error                            | missing `G2_PG_URL`                                         | `process.exit(2)` — no FAILED entry, exit code distinguishes                                                                                                    | process exit 2                    | `deploy/g2-spike.mjs:61-68,267`     | confirmed |
| 7   | SCHEMA_READY            | ddl-ok                                 | —                                                           | drop + create the four Better Auth tables statement-by-statement; `schemaCreated=true`; record pgVersion                                                        | SEEDED                            | `deploy/g2-spike.mjs:305-315`       | confirmed |
| 8   | SEEDED                  | step-entry                             | —                                                           | bootstrap admin sign-up + role promotion; operator invite-create via admin API                                                                                  | PASSWORD_FLOOR_VERIFIED           | `deploy/g2-spike.mjs:315-360`       | confirmed |
| 9   | PASSWORD_FLOOR_VERIFIED | step-entry                             | signUp rejects 11-char (asserted); admin path recorded only | floor probes (`captureRejection` / `expectReject`)                                                                                                              | SIGNIN_VERIFIED                   | `deploy/g2-spike.mjs:360-392`       | confirmed |
| 10  | SIGNIN_VERIFIED         | step-entry                             | —                                                           | operator sign-ins A/B; wrong-password rejection asserted                                                                                                        | BEARER_VERIFIED                   | `deploy/g2-spike.mjs:392-413`       | confirmed |
| 11  | BEARER_VERIFIED         | step-entry                             | —                                                           | token A resolves; bogus and missing tokens resolve to no session                                                                                                | FIELDS_VERIFIED                   | `deploy/g2-spike.mjs:413-430`       | confirmed |
| 12  | FIELDS_VERIFIED         | step-entry                             | —                                                           | user fields recorded; sessions admin-listable (≥ 2, `createdAt` present)                                                                                        | REVOCATION_VERIFIED               | `deploy/g2-spike.mjs:430-458`       | confirmed |
| 13  | REVOCATION_VERIFIED     | step-entry                             | —                                                           | password change revokes B (asserted); A-survival recorded; fresh sign-in C                                                                                      | FORCE_RESET_VERIFIED              | `deploy/g2-spike.mjs:458-484`       | confirmed |
| 14  | FORCE_RESET_VERIFIED    | step-entry                             | —                                                           | `setUserPassword` alone recorded (no revoke); composed `revokeUserSessions` asserted; sign-in D                                                                 | SIGNOUT_VERIFIED                  | `deploy/g2-spike.mjs:484-516`       | confirmed |
| 15  | SIGNOUT_VERIFIED        | step-entry                             | —                                                           | sign-out revokes D (asserted), E survives (recorded); `revokeUserSessions` revokes E (asserted)                                                                 | (stays until finally)             | `deploy/g2-spike.mjs:516-545`       | confirmed |
| 16  | SIGNOUT_VERIFIED        | cleanup-ok                             | schemaCreated && !keepSchema                                | tables dropped (in `finally`)                                                                                                                                   | CLEANED_UP                        | `deploy/g2-spike.mjs:557-563`       | confirmed |
| 17  | SIGNOUT_VERIFIED        | finish (keep/cleanup-failed/no-schema) | state != FAILED (`:578`)                                    | EVIDENCE log printed (`:580`)                                                                                                                                   | DONE                              | `deploy/g2-spike.mjs:578-581`       | confirmed |
| 18  | CLEANED_UP              | finish                                 | state != FAILED (`:578`)                                    | EVIDENCE log printed (`:580`)                                                                                                                                   | DONE                              | `deploy/g2-spike.mjs:578-581`       | confirmed |
| 19  | any try-state           | step-error                             | —                                                           | FAILED log `{from, message}`; `transition("FAILED")`; `process.exitCode = 1`; `finally` still drops tables when schemaCreated && !keep and always ends the pool | FAILED                            | `deploy/g2-spike.mjs:546-576`       | confirmed |
| 20  | any state               | illegal-transition                     | target ∉ TRANSITIONS[state]                                 | throw `illegal transition …` (`:94-96`), caught as a row-19 step-error                                                                                          | FAILED (masked — finding 3)       | `deploy/g2-spike.mjs:93-99,546-555` | inferred  |
| 21  | any state (success)     | evidence-emission                      | state != FAILED                                             | `EVIDENCE` printed once at end; recorded checks are lost on any row-19 failure (finding 2)                                                                      | DONE (same step)                  | `deploy/g2-spike.mjs:578-581`       | confirmed |

State×event completeness: the input alphabet is {run, load-error,
attempt-failed, attempts-exhausted, usage-error, step-entry completions,
step-error, cleanup-ok, cleanup-failed/keep, illegal-transition}. For
terminal `DONE`/`FAILED` every further event is impossible-by-invariant
— the process ends and the `state !== "FAILED"` / `state !== "FAILED"`
guards at `:563,578` prevent post-terminal transitions. For
non-terminal states, events with no row cannot occur: execution is a
single sequential `try` block (`:265-545`), so only the current step's
own events exist. Row 3 is the one deliberate no-op; rows 2, 6, 20 are
the rejection/exit paths.

## Layer verdicts

| Layer             | Verdict | Basis                                                                                                                 |
| ----------------- | ------- | --------------------------------------------------------------------------------------------------------------------- |
| Structural        | PASS    | `structural-init-load-failure-unrecorded` (low) only                                                                  |
| Semantic / safety | PASS    | `semantic-step-failure-evidence-loss` (low), `semantic-any-illegal-transition-masked-as-step-failure` (low, inferred) |
| Verification      | PASS    | hermetic tests exist (4/4), live success/keep/failure paths all exercised with recorded output                        |

## Findings

### Structural findings

#### structural-init-load-failure-unrecorded: module-load failures crash before the machine starts

- Severity: low
- Confidence: confirmed
- Evidence: the six dynamic loads (`deploy/g2-spike.mjs:36-42`) execute at
  module top level, before `TRANSITIONS`/`state` are initialised
  (`:73-92`) and outside the `try` (`:265`). If a load fails — the
  realistic case is running the quarantined spike in a checkout where
  `apps/server` dependencies were never installed — the process dies
  with an uncaught stack trace and exit code 1, the same code as a
  step failure, with no `{"step":"FAILED"}` record. `INIT` is therefore
  not the true entry point; real entry (module evaluation) precedes it
  undeclared (row 2). The `transition()` function declaration is hoisted
  but `TRANSITIONS` is a const in the temporal dead zone at that point,
  so the loads cannot report through the machine as written.
- Affected: INIT (pre-machine), event load-error (row 2)
- Impact: operator-facing only — the stack trace is informative, but the
  JSON-lines contract every other failure honours is broken exactly in
  the fresh-environment case the quarantine creates, and exit code 1
  collides with genuine step failures.
- Recommendation: declare `INIT → FAILED`, move the load block below
  `transition()`'s definition, and wrap it so a failure logs
  `FAILED{from: INIT}` through the map and exits 1.

### Semantic / safety findings

#### semantic-step-failure-evidence-loss: a mid-run failure discards all recorded checks

- Severity: low
- Confidence: confirmed
- Evidence: checks accumulate into `evidence.checks` throughout the run
  (`deploy/g2-spike.mjs:261,355,387,403,432,451,474,506,530,545`), but
  `EVIDENCE` is printed only when `state !== "FAILED"` (`:578-581`). The
  catch block (`:546-555`) logs only `{from, message}`. Several recorded
  values exist precisely because they are _not_ asserted — they capture
  unexpected Better Auth semantics for the ADR (`passwordFloor.adminCreate`,
  `passwordChange.currentSessionSurvives`, `forceReset.setPasswordAloneRevokes`,
  `signOutScope.otherSurvivesSignOut`). A failure in any later step
  destroys those earlier mapping results.
- Affected: all try-states, event step-error (row 19 vs row 21)
- Impact: observability only — exit codes and the FAILED record are
  correct — but for this harness the accumulated evidence _is_ the
  deliverable (the ADR mapping table). A late infrastructure failure
  would force a full re-run to recover results already observed.
- Recommendation: in the catch block, after entering FAILED, also log
  the accumulated evidence as `EVIDENCE_PARTIAL`.

#### semantic-any-illegal-transition-masked-as-step-failure: an illegal-transition throw is reported as an ordinary step failure

- Severity: low
- Confidence: inferred — latent: every `transition()` call site is legal
  by construction today (verified against the map); the masking is
  inferred from the single catch block's shape. The FAILED log's
  `message` does carry the text `illegal transition …`, so the signal
  is recoverable by reading the message.
- Evidence: `transition()` throws on an illegal target (`:94-96`); the
  only catch (`:546-555`) logs `{step:"FAILED", from, message}` and sets
  exit code 1 — the same record shape as a drill step failure (row 20).
- Affected: any state, event illegal-transition (row 20)
- Impact: if a future edit introduces an illegal transition, the output
  reads as a failed drill step (infrastructure suspect) rather than a
  harness bug; the message text is the only distinguisher.
- Recommendation: defer — same residual as the G1 audit
  (`semantic-any-illegal-transition-masked-as-step-failure` there);
  distinguishing error kinds needs an error taxonomy out of minimal
  scope for a quarantined spike.

### Verification findings

None. The hermetic suite (`deploy/g2-spike.test.mjs`, 4 tests) covers
usage exits and the refused-connection FAILED path; the success, `--keep`,
and cleanup paths were exercised live during this audit with recorded
output (see Audit scope). Transition logging is complete on every path
except findings 1–2 above, which are the observability gaps themselves.

Checked and passed (no finding): single-writer invariant (only `:92`
declaration and `:97` assignment inside `transition()`); every
try-reachable state declares `FAILED`, so the catch's
`transition("FAILED")` cannot itself throw — including when the caught
error _is_ an illegal-transition throw, since `state` is unchanged then;
`--keep` path declared (`SIGNOUT_VERIFIED → DONE`, `:86`) and live-proven;
cleanup compensation on failure paths (`finally` drops tables when
`schemaCreated && !keepSchema`, always ends the pool, guards
`CLEANED_UP`/`DONE` on FAILED); fresh pool per connect attempt with
failed candidates ended (`:274-289` — the G1 lesson applied); partial-DDL
failure leaves `schemaCreated=false` so cleanup is skipped, but the next
run drops at its schema step regardless (recoverable, live-proven by the
normal run after `--keep`); hardcoded spike secret/passwords (`:252-259,295`)
are labelled spike-only against a local scratch database and are
quarantined to this branch; the `;`-split DDL contains no semicolons
inside literals.

## Cross-machine interactions

None found within the audited boundary. The harness is a single-file,
single-run CLI coupled to Better Auth only as an external dependency
whose session semantics it probes. Its outward consumer is the operator
transcribing EVIDENCE lines into the plan/#105/ADR; inbound events are
argv flags and `G2_PG_URL`. The G1 harness's lifecycle is a sibling, not
a coupled machine (no shared state between the two files).

## Fix loop and re-audit (Mode C only)

### Cycle log

| Cycle | Findings addressed                                                           | Files changed                                 | Verification (exact command → result)                                                                                                                                                                   | Delta re-audit result                                | Commit        |
| ----- | ---------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------- |
| 1     | structural-init-load-failure-unrecorded, semantic-step-failure-evidence-loss | deploy/g2-spike.mjs, deploy/g2-spike.test.mjs | `node --check` → 0; `node --test deploy/g2-spike.test.mjs` → 4 pass (incl. new EVIDENCE_PARTIAL assertion); live full/`--keep`/normal-after-keep runs → exit 0, evidence identical; targeted eslint → 0 | Fixed findings verified; no new in-boundary findings | (this commit) |

### Final re-audit

- Loop exit: SOUND — full fresh re-audit gate passed after cycle 1; no
  critical/high/medium confirmed findings remain.
- Final rollup: PASS — 0 critical · 0 high · 0 medium · 1 low (inferred,
  deferred) · 0 info.
- Resolved: `structural-init-load-failure-unrecorded` — module loads moved
  below the `transition()` definition into a guarded block; `INIT` declares
  `FAILED`; a load failure now logs through the map and exits 1 (verified
  by code inspection plus unchanged live runs; the path itself cannot be
  exercised hermetically). `semantic-step-failure-evidence-loss` — the
  catch now emits `EVIDENCE_PARTIAL` with the accumulated checks after
  entering FAILED; asserted by the hermetic refused-connection test.
- Residual findings deferred:
  `semantic-any-illegal-transition-masked-as-step-failure` (low,
  inferred) — distinguishing error kinds needs an error taxonomy out of
  minimal scope for a quarantined spike; same residual as the G1 audit.
- Final-state reconstruction: identical to the as-found machine except:
  `INIT` declares `FAILED` and load failures enter it via the load catch
  (row 2 is now a recorded INIT→FAILED transition instead of an uncaught
  crash); the row-19 catch additionally emits `EVIDENCE_PARTIAL`; usage
  exit-2 paths now run before the module loads (codes unchanged). Diagram
  and remaining table rows unchanged.

## Coverage and limitations

- Not verifiable: the load-failure path of finding 1 cannot be exercised
  hermetically without breaking the installed `apps/server`
  dependencies; it is established by code evidence (`:36-42` precede
  `:73-92` and the `try` at `:265`). Its fix is verified by code
  inspection plus the unchanged live runs.
- Inferred intent: the machine has no spec; intended behaviour is taken
  from plan T008 / issue #105 (rung 2) and the G1 audit's established
  harness conventions (rung 3). Finding
  `semantic-any-illegal-transition-masked-as-step-failure` depends on
  inferred intent and is deferred accordingly.
- Commands not run: repo-wide lint/typecheck suites — the harness sits
  outside the TypeScript projects in `pnpm typecheck`; the targeted
  `node --check`, prettier, eslint-capable file checks and the hermetic
  suite cover the file itself. (Targeted eslint on both files was run
  at implementation time and passed; see the cycle log for this cycle's
  exact verification.)
- Audit date: 2026-12-31
