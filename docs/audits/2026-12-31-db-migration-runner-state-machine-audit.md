---
status: completed
date: 2026-12-31
---

# Migration runner and reset orchestrator state machine audit

## Audit scope and method

- Mode: **C — Audit + Document + Fix**, per the standing same-workflow
  instruction (implementation commit `4472914` landed first; this audit,
  its fixes, and the re-audit follow as their own commit, as for G1/G2).
- Audit unit: the two coupled deploy lifecycles landed in PR-A —
  `deploy/db-migrate.mjs` (shared migration runner) and
  `deploy/db-reset.mjs` (reset orchestrator). Coupled because
  `db-reset`'s MIGRATING step _is_ `db-migrate`'s whole lifecycle,
  invoked as a subprocess under an exit-code contract.
- Excluded neighbours: `apps/server/src/scripts/seed-local.ts` (db-reset's
  SEEDING step; an imperative script flow with no declared machine — its
  loopback guard and sign-in proof were live-verified in PR-A; see
  cross-machine interactions), the SQL chain contents, `docker-compose.yml`.
- Truth hierarchy: plan Phase 2 / T009–T013 and #106 acceptance >
  ADR-0035 > the files' own header/USAGE contracts > hermetic tests >
  live probes run 2026-12-31.
- Evidence commands (pre-fix baselines, exact): `node --check`
  both files → 0; `node --test deploy/db-migrate.test.mjs` → 13 pass /
  0 fail; targeted eslint on the four PR-A code files → 0;
  `pnpm --filter server typecheck` → 0; live `db:reset` 0000–0021 +
  seed, `db:seed` idempotent rerun, standalone `db:migrate` DONE,
  dev-server `/api/status` 200, unit suite 184/184 (all PR-A
  verification against commit `4472914`). Audit probes today:
  `state = ` assignment grep on both files; refused-connection probe
  (`--env local --attempts 1` against `127.0.0.1:1`); scratch-database
  dry-run probe (fresh DB, `--dry-run`, then `to_regclass` + role count,
  scratch dropped).
- Searched: both files in full (468 and 180 lines at `4472914`), the
  hermetic test file, plan Phase 2. Not searched: `seed-local.ts`
  internals (boundary), `pg` library internals.

## Reconstructed state machine

### Migration runner lifecycle (`deploy/db-migrate.mjs`)

Entry-semantics convention (as in the G1/G2 audits): the state logged on
entry is the state whose work is about to run; `transition()` is the
single writer.

```mermaid
stateDiagram-v2
    [*] --> INIT
    INIT --> LOADING
    LOADING --> CONNECTING
    CONNECTING --> HISTORY_READY
    HISTORY_READY --> PLANNED
    PLANNED --> APPLYING: pending and not dry-run
    PLANNED --> DONE: dry-run or nothing pending
    APPLYING --> APPLYING: next file
    APPLYING --> DONE: all files committed
    LOADING --> FAILED
    CONNECTING --> FAILED
    HISTORY_READY --> FAILED
    PLANNED --> FAILED
    APPLYING --> FAILED
}
    INIT --> FAILED
    APPLYING --> DONE
    DONE --> [*]
    FAILED --> [*]
```

| From             | Event / guard                             | To            | Evidence                                                       |
| ---------------- | ----------------------------------------- | ------------- | -------------------------------------------------------------- |
| —                | process start                             | INIT          | declaration :245                                               |
| INIT             | transition("LOADING")                     | LOADING       | :343; files listed + LOADED logged :344-345                    |
| LOADING          | files read                                | CONNECTING    | :347; fresh `pg.Client` per attempt :282                       |
| CONNECTING       | connected                                 | HISTORY_READY | :362; TARGET logged credential-free :353-360                   |
| HISTORY_READY    | history read (+DDL, +local shim)          | PLANNED       | :380; DDL :363, shim :373-378 (local only)                     |
| PLANNED          | pending > 0 && !dryRun                    | APPLYING      | :403                                                           |
| PLANNED          | dryRun or pending empty                   | DONE          | :390-401                                                       |
| APPLYING         | file committed (BEGIN…sql…history…COMMIT) | APPLYING      | self-loop :404-427                                             |
| APPLYING         | last file committed                       | DONE          | :429-437                                                       |
| any in-try state | step throws                               | FAILED        | catch :438-450 records from/message/pending/appliedNow, exit 1 |
| (pre-machine)    | UsageError (parse/guard/autoload)         | — exit 2      | :302-333, logged {step:USAGE}; deliberate per header :21-22    |

### Reset orchestrator lifecycle (`deploy/db-reset.mjs`)

```mermaid
stateDiagram-v2
    [*] --> INIT
    INIT --> COMPOSE_DOWN
    COMPOSE_DOWN --> COMPOSE_UP
    COMPOSE_UP --> DB_READY: pg_isready probe ok
    DB_READY --> MIGRATING
    MIGRATING --> SEEDING: runner exit 0
    SEEDING --> DONE: seed exit 0
    COMPOSE_DOWN --> FAILED
    COMPOSE_UP --> FAILED
    DB_READY --> FAILED
    MIGRATING --> FAILED
    SEEDING --> FAILED
    INIT --> FAILED
    DONE --> [*]
    FAILED --> [*]
```

| From             | Event / guard                               | To           | Evidence                                                               |
| ---------------- | ------------------------------------------- | ------------ | ---------------------------------------------------------------------- |
| —                | process start                               | INIT         | declaration :55                                                        |
| (pre-machine)    | resolved host non-loopback or URL invalid   | — exit 2     | `resolveLoopbackTarget` :76-100, called before try :103; header :10-14 |
| INIT             | transition("COMPOSE_DOWN")                  | COMPOSE_DOWN | :106; `docker compose down -v` :107-109                                |
| COMPOSE_DOWN     | exit 0                                      | COMPOSE_UP   | :111-114                                                               |
| COMPOSE_UP       | `pg_isready` probe status 0 within 30 tries | DB_READY     | :115-142                                                               |
| COMPOSE_UP       | 30 probes all fail                          | FAILED       | throw :139                                                             |
| DB_READY         | transition("MIGRATING")                     | MIGRATING    | :142-143 (pass-through state)                                          |
| MIGRATING        | runner subprocess exit 0                    | SEEDING      | :144-147                                                               |
| SEEDING          | seed subprocess exit 0                      | DONE         | :150-162; RESET_COMPLETE :165                                          |
| any in-try state | `runStep` throws (spawn error / nonzero)    | FAILED       | catch :166-177, message names the step; exit 1                         |

Persistence mapping: the runner's only durable machine-adjacent state is
the `schema_migrations` history table — each file's history row commits
in the same transaction as the file (`db-migrate.mjs:413-424`), which is
what makes crash-and-rerun resume exact. `db-reset` is stateless across
runs by design (it destroys and recreates the volume).

## Layer verdicts

As-found rollup: **PASS** — 0 critical · 0 high · 0 medium · 8 low
(7 confirmed, 1 inferred) · 0 info.

| Layer             | Verdict | Basis                                                                                                         |
| ----------------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| Structural        | PASS    | 2 low confirmed; every state reachable or declared-with-reason, deterministic, single-writer verified by grep |
| Semantic / safety | PASS    | 3 low confirmed + 1 low inferred; guards, transactions, and exit-code contracts hold                          |
| Verification      | PASS    | 2 low confirmed; hermetic suite covers guards/planning, live runs cover the success path                      |

## Findings

### Structural findings

#### `structural-init-load-failure-unrecorded` — low, confirmed (migration runner)

The `pg` resolution (`db-migrate.mjs:39-47`) runs at module top level,
above the machine (`TRANSITIONS` :234-243, `state` :245). If both the
direct `require("pg")` and the `apps/server/package.json` fallback throw,
the process dies with a raw stack trace: `INIT → FAILED` (:235) has no
writer, because the only `transition("FAILED")` sits in `main()`'s catch
(:440), unreachable before `main()` runs. This breaks the file's own
stated contract (:19, "FAILED is entered only through transition()") for
exactly one failure class. Parse/guard failures are not this finding:
they are `UsageError`s exiting 2 pre-machine by documented design
(:21-22, :327-333).

Recommendation: resolve `pg` below `transition()` in a guarded block
that records FAILED through the map and exits 1 (the G2 fix shape).

#### `structural-init-failed-transition-unreachable` — low, confirmed (reset orchestrator)

`TRANSITIONS.INIT` declares `FAILED` (`db-reset.mjs:45`), but no path
reaches the catch from INIT: `resolveLoopbackTarget()` (:103) runs
before the try and exits 2 on refusal (:88, :97) — deliberate,
documented pre-flight behaviour (:13-14) — and the catch (:166-177) is
only entered after `transition("COMPOSE_DOWN")` succeeds. A declared
edge with no writer invites a future editor to route real failure
through it untested. (G1 audit precedent: remove the dead edge.)

Recommendation: `INIT: ["COMPOSE_DOWN"]`.

### Semantic / safety findings

#### `semantic-dry-run-writes-before-plan` — low, confirmed (migration runner)

`--dry-run` is documented "connect, read history, print the plan,
apply nothing" (:58), but the `HISTORY_DDL` execution (:363) and, under
`--env local`, the shim (:373-378) run unconditionally before the
dry-run branch (:390). Live probe 2026-12-31 on a fresh scratch
database: `--env local --dry-run` printed `LOCAL_SHIM`, created
`public.schema_migrations` (`to_regclass` → `t`), and created the
cluster-wide `anon`/`authenticated` roles (count 2). On a pristine
deployed database a pre-flight dry-run therefore writes objects the
operator did not ask for.

Recommendation: in dry-run, read history only when the table already
exists (`to_regclass` probe); skip the DDL and the shim.

#### `semantic-plan-failure-records-empty-pending` — low, confirmed (migration runner)

`pendingNames` is assigned (:382) only after `planMigrations` returns
(:381). The two refusal classes inside `planMigrations` — checksum
drift and out-of-order (:210-227) — throw before that assignment, so
their FAILED records report `pending: []` (:446) even though the
pending set is exactly what an operator needs. (Failure during
LOADING/CONNECTING correctly reports `pending: []`: unknown yet.)

Recommendation: compute pending names before calling `planMigrations`.

#### `semantic-seed-spawn-shell-true` — low, confirmed (reset orchestrator)

The seed step spawns with `shell: true` (`db-reset.mjs:161`), which
live `db:reset` runs flagged with Node's DEP0190 deprecation warning.
The argument list is constant (:150-162) so there is no injection path,
and on Windows `shell: true` is required for the `corepack.cmd` shim;
the defect is the unconditional shell on POSIX, where it is both
deprecated and unnecessary.

Recommendation: `shell: process.platform === "win32"`.

#### `semantic-any-illegal-transition-masked-as-step-failure` — low, inferred (both)

The catches assume `transition("FAILED")` is always legal. That holds
for every in-try state (each declares FAILED), so the only detour is a
`console.log` throw after `transition("DONE")` (`db-migrate.mjs:392-400`,
`:430-437`), which would surface as `FATAL` (:462-467) and lose the
originating error. No writer can produce an illegal transition today;
distinguishing error classes needs a small taxonomy that is out of
minimal-fix scope. Deferred, as in the G1/G2 audits.

### Verification findings

#### `verification-failed-path-untested` — low, confirmed (migration runner)

The hermetic suite (13 tests) covers parsing, the env guard, checksum
and planning, directory listing, and four CLI usage refusals
(`db-migrate.test.mjs:226-266`) — but nothing drives a step failure
into the FAILED record. Probe today: `DATABASE_URL` at `127.0.0.1:1`
with `--attempts 1` → exit 1, `FAILED` from CONNECTING with the
ECONNREFUSED message: the path works and is unrecorded. (Such a test
also exercises `candidate.end()` on a refused socket, :288.)

Recommendation: CLI test asserting status 1 and a FAILED record with
`from: "CONNECTING"`, and no `/already been connected/` masking.

#### `verification-db-reset-refusal-untested` — low, confirmed (reset orchestrator)

There is no `deploy/db-reset.test.mjs`. The loopback refusal
(`db-reset.mjs:76-100`) is the safety property the header promises
(:10-14: a copied deployment `.env` can never make this script tear
down a remote database), and it has never been executed by a test —
only the happy path ran live.

Recommendation: spawn tests for a non-loopback URL and an invalid URL,
asserting exit 2 with the USAGE record (docker is never invoked on
either path, so both are hermetic).

Checked and passing (evidence in code/probes above): single-writer
invariant in both files (grep `state = `: only the declaration and
`transition()` in each); FAILED declared from every try-reachable
state, so the catch's transition cannot throw; fresh `pg.Client` per
connect attempt (`db-migrate.mjs:282`, the G1 lesson — the refused
probe shows a genuine ECONNREFUSED, not a reuse error); per-file
transaction with the history row committing atomically (:413-424) and
ROLLBACK errors swallowed without masking the original (:422);
LF-normalised checksums (:172-178) live-proven on a Windows checkout;
credential-free TARGET logging (:353-360); the env guard pure and
pre-connect (:132-169, hermetic matrix); local `.env` autoload never
shadowing a shell `DATABASE_URL` (:311-321, live-proven); db-reset's
readiness loop only reachable after a successful compose-up
(`runStep` throws first, :112), so its timeout message is honest;
APPLYING self-loop with per-file APPLIED records (:404-427).

## Cross-machine interactions

- **db-reset → db-migrate (subprocess):** exit-code contract — 0 =
  DONE, 1 = FAILED (step named in db-reset's message), 2 = usage
  refusal surfacing as `db-migrate exited with code 2`. `DATABASE_URL`
  is injected explicitly via `childEnv` (`db-reset.mjs:104`, `:146`),
  and the runner's default `--dir` resolves from its own module URL,
  so the child is cwd-independent (live-proven).
- **db-reset → seed-local (subprocess, excluded machine):** a seed
  failure lands as FAILED from SEEDING. seed-local's own loopback
  guard is a second line of defence behind db-reset's pre-flight
  refusal; its internals are out of this audit's boundary.
- **Runner shim ↔ integration harness stub:** the local-only shim
  (`db-migrate.mjs:373-378`) and the test harness's stub `auth.users`
  both retire with the harness port in PR-B (T019); neither exists in
  deployed environments.

## Fix loop and re-audit (Mode C only)

### Cycle log

| Cycle | Findings attempted | Files changed | Verification (exact) | Delta re-audit | Commit |
| ----- | ------------------ | ------------- | -------------------- | -------------- | ------ |
| 1     | —                  | —             | —                    | —              | —      |

### Final re-audit

_Pending cycle 1._

## Coverage and limitations

- The success path was live-proven pre-fix (PR-A verification); the
  cycle log records exactly which live checks were re-run post-fix.
- The `pg`-load failure path (fix for
  `structural-init-load-failure-unrecorded`) is code-verified only:
  `pg` resolves in this environment, and breaking resolution
  hermetically would need environment surgery. Same limitation was
  recorded for the identical G2 fix.
- `seed-local.ts` internals were not audited (declared boundary);
  its DB-touching behaviour was live-proven in PR-A.
