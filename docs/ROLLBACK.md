# ROLLBACK — recovering a bad deploy or a bad migration

This is the runbook for the two ways a deployment here goes wrong: the migration step refuses or
fails, and the migration step succeeds at something harmful. It is the operating companion to
`docs/DEPLOY.md` §3.4, where the pre-deploy step is described, and to
`docs/adr/0022-railway-platform-utilization.md` §3 (which primitive carries the step) and §7.3 (the
provenance line this runbook reads). The topology beneath it is `docs/adr/0018-deployment-topology.md`
§5 — migrations are an explicit step before the new container goes live, never container boot.

**Status: rewritten for the Railway Postgres target and in-process auth (ADR-0035).** The migration step
is the image's guarded `deploy/pre-deploy.mjs` wrapper over `deploy/db-migrate.mjs`, running against the
environment's Railway Postgres (private network only), with history in `schema_migrations` and the chain
at `db/migrations/`. The [exercise log](#exercise-log) keeps the two 2026-11-10 staging drills that met
M4's exit criterion; they ran through the former Supabase pre-deploy path. The [drills](#drills) below
are the Railway-native procedure for this runner and chain — they have **not** been re-run on the Railway
Postgres stack. The 2026-12-31 cutover exercised the rollback lever on both environments
(`docs/plans/railway-postgres-migration.md`, frozen `completed`).

## Rule zero: establish what is actually running

Everything below branches on two facts, and both are cheap to get wrong by assuming.

**Which commit the container is serving.** The server logs a provenance line once at boot, before
`listen` — which is the load-bearing part, because the deploy whose revision matters most is the one
that never becomes healthy:

```bash
railway logs -d --lines 500 | grep "deployment provenance"
```

A healthy answer names `commitSha`, `branch`, `environment` and `deploymentId`. If the line is absent,
you are either not reading deployment logs (`-d`) or the container never got as far as boot.

**Which revision the platform thinks is current, and what preceded it.** `railway logs` answers what
is running; this answers what else could be:

```bash
railway deployment list -s komyuter -e staging --json --limit 20
```

Read the statuses, not just the newest row: a `FAILED` deployment with a `SUCCESS` one behind it is
the shape of a failed pre-deploy, and the successful one is the image still serving.

**What the schema thinks it is.** The migration history is the third record, and it is the one that
disagrees silently when a chain half-applied. The runner can read it without changing anything — the
image carries the wrapper, the runner and the chain, and the container holds `DATABASE_URL` on the
private network:

```bash
railway ssh -s komyuter -e staging -- node /app/deploy/db-migrate.mjs --env staging --dry-run
```

In production add `-e production` and `--confirm-production` (the guard requires it even for a dry run).
The JSON log's `HISTORY_READY` line lists the applied names and `PLANNED` the pending ones; `--dry-run`
writes nothing. To read the rows directly, `railway connect postgres` (staging) or `railway connect
postgresprod` (production) opens a psql shell against the database service: `select name, checksum,
applied_at from schema_migrations order by name;`.

Cross-check that history against the image: the migrations the running container carries are the ones
at `db/migrations/` in the commit rule zero named. **The runner refuses to plan when the two disagree**
— an applied migration missing from the directory, a checksum drift against the recorded history, or a
pending file sorting before the last applied migration. A history row with no local file therefore means
someone applied SQL outside the chain, and the next run stops rather than applying around it; see Path A.

## Triage

```mermaid
flowchart TD
  A[Deployment failed or the site behaves badly] --> B{Boot provenance line\nnames the new commit?}
  B -- No, previous commit --> C{Did the pre-deploy\napply anything?}
  B -- Yes, new commit --> D{Site healthy?}
  C -- Nothing applied --> E[Path A: failed pre-deploy]
  C -- Some migrations applied --> F[Path B: the chain half-applied]
  D -- No --> G{Site and schema,\nor code alone?}
  D -- Yes, but wrong --> G
  G -- Schema is harmful --> H[Path B: compensating migration]
  G -- Code is the problem --> I[Path C: redeploy the previous image]
  H --> J{Recovery fails?}
  I --> J
  J -- Yes --> K[Last resort: restore]
```

The first question is the one that decides whether anything was written. If the provenance line still
names the **previous** commit, no new container is serving — but that does **not** mean no new SQL ran,
because the pre-deploy step runs before the container does. Answer "did it apply anything" from the
migration history, never from the fact that the deploy failed.

## Path A — the pre-deploy failed

The intended property, and ADR-0022 §3.1's whole point: a failing pre-deploy **fails the deployment**
instead of shipping a new container against an old schema. Measured during the 2026-11-10 staging
drills: the previous deployment kept serving throughout. That is Drill 1.

The wrapper's own refusals and the runner's step failures are different cases:

**A1 — the wrapper refused, before the runner ran.** The log carries
`{"step":"USAGE","message":…}`: a missing `DATABASE_URL`, `RAILWAY_ENVIRONMENT_NAME` or
`EXPECTED_ENVIRONMENT`, a mismatch between `RAILWAY_ENVIRONMENT_NAME` and `EXPECTED_ENVIRONMENT`, or a
value outside `local`/`staging`/`production`. Nothing has been applied and nothing needs undoing: the
guard exists precisely so a misdirected or under-configured deployment cannot migrate the wrong
database. Fix the variable, redeploy.

**A2 — the runner refused during connect or plan.** The runner's JSON ends in `FAILED` before any
`APPLYING_FILE` line: a usage guard exited 2 (`USAGE`: missing or bad `--env`, `--env production`
without `--confirm-production`, non-postgres `DATABASE_URL`), the database was unreachable or
credentials were wrong (`FAILED` from `CONNECTING`), or the history and the chain disagreed
(`FAILED` from `HISTORY_READY`: applied migration missing from the directory, checksum drift, or an
out-of-order pending file). Nothing has been applied by this run. For a connection problem, correct
it and redeploy. For a history refusal, restore the missing file or revert the edited file to its
recorded content — **never edit an applied file to a different content**; if the divergence was
deliberate, reconcile `schema_migrations` as Path B describes.

**A3 — the runner failed while applying.** The log reaches `APPLYING_FILE` for the failing file and
ends `FAILED` from `APPLYING`, with `appliedNow` and `pending` in the record. Each file runs in its own
transaction, and its history row commits with it: the files before the failing one **are** applied and
recorded, and the failing file is rolled back and has no history row. The previous container may now
be serving against a schema that is **ahead of it**. Confirm from the history which versions landed,
then choose:

- **Fix forward**, when the failing migration is wrong and the applied prefix is compatible with the
  running image: correct the file (it was never applied, so editing it is allowed), push, deploy.
- **Path B**, when the applied prefix is not compatible with the running image: write a compensating
  migration for what landed and treat it as Path B from there.

Then, whichever of A1–A3 it was:

1. **The previous deployment is still serving.** Leave it there while you work — that is the state to
   preserve, not to escape.
2. **Fix forward** by pushing a correction to the environment's branch (`dev` → staging, `main` →
   production), or **redeploy the previous image** if you would rather return to a known state first
   (Path C). Production adds the approval gate: a `main` merge builds and waits, so a failed
   production pre-deploy costs nothing but a failed deployment record.
3. **Verify** with the checklist below before declaring it recovered. A deploy that reports `SUCCESS`
   is not the same as a service that can write.

**The drill's whole point** is that this path leaves the site up. If a failed pre-deploy ever takes
the URL down, that is a defect in the pipeline, not an accepted cost.

## Path B — a migration applied and is harmful

The rule that governs everything else here: **never edit a migration that has been applied.**

Editing it does not change the database, and it destroys the only faithful record of what ran —
the runner now enforces this: `schema_migrations` stores the SHA-256 of each applied file, and a
changed file (or a deleted one) makes every later run refuse before it applies anything. A fresh
environment (a local reset, a new database) would also replay different SQL than production did, so
the two silently diverge — and the divergence is invisible until something breaks in a way that only
one of them can reproduce. The history table remembers a version and its checksum, not a reason.

1. **Write a new compensating migration**, next version number, that undoes the harm while keeping the
   data. It is additive by construction: drop the constraint, restore the column, recreate the index,
   reverse the `UPDATE` — whatever the harmful migration did, expressed as a forward step.
2. **Apply it through a new deployment** (push to the environment's branch) where time allows, because
   that is the path with the guard, the record and the approval gate. Where the harm is active and
   waiting is worse, apply it directly with the same runner the pre-deploy runs, over a tunnel to the
   private database:
   - Open the tunnel: `railway connect postgres --tunnel-only` (staging) or
     `railway connect postgresprod --tunnel-only` (production); alternatively
     `railway tcp-proxy create --port 5432 --service <postgres|postgresprod>`, which must be removed
     afterwards (`railway tcp-proxy delete`).
   - From a checkout carrying the new migration, with `DATABASE_URL` set to the tunnel URL:

     ```bash
     node deploy/db-migrate.mjs --env staging --dry-run   # read the plan first
     node deploy/db-migrate.mjs --env staging
     ```

     Production appends `--confirm-production`; use the target environment's name, never `--env local`
     for a deployed database. The runner takes one connection, one transaction per file, and no pooler
     — a plain tunnel, not transaction-mode pooling.

   The image also carries the runner and the chain, so
   `railway ssh -s komyuter -e <env> -- node /app/deploy/db-migrate.mjs --env <env> --dry-run` reads
   the history from inside the service; it can only apply files that are already in the running image,
   so a new compensating migration still travels through a deployment or the local runner over a tunnel.

3. **Redeploy the previous image** if the new code is what is incompatible — see Path C. A
   compensating migration makes the schema safe for the old code; it does not put the old code back.
4. **Verify** with the checklist below. For this path, the counts check is not a formality: it is the
   only observation that distinguishes "the harm is undone" from "the harmful migration also dropped
   rows".

**There is no `repair` command.** The runner has no equivalent of the former `supabase migration
repair`: deleting or editing a row in `schema_migrations` does not touch the schema and does not undo
anything, and clearing a row whose effect is still in place makes the next run re-apply a migration
that already ran. A manual `delete from schema_migrations where name = '…'` is legitimate for exactly
one thing — making the record match the directory after a file was deliberately removed and its effect
already reversed by a compensating migration (for example a drill's cleanup, below). It is never a
rollback.

## The expand/contract rule — mandatory, not stylistic

Every migration must be readable by the **image that is currently serving**, because the pre-deploy
step can move the schema while that image is still the one answering requests. Two facts make this
binding rather than advisory:

- **The pre-deploy step runs before production approval** (measured 2026-11-10; ADR-0022's verification
  gap 1 is answered). An unapproved production deployment has already migrated, so the schema is ahead
  of the code by however long the approval waits.
- **A failed deployment does not undo an applied migration.** The previous container is serving until
  something replaces it, and it is serving against whatever schema the failed attempt left.

So a change to a column or table that the running image touches is never one migration. It is four
phases across at least two deployments:

| Phase        | What lands                                                    | Safe because                                  |
| ------------ | ------------------------------------------------------------- | --------------------------------------------- |
| **Expand**   | New nullable column, new table, new index, widened constraint | The old image neither reads nor writes it.    |
| **Backfill** | Data written into the new shape by new code                   | Old and new images can both run against it.   |
| **Enforce**  | `NOT NULL`, a validated constraint, the new index required    | Verified only after the backfill is complete. |
| **Contract** | Drop the old column, table or permissive constraint           | The old image is gone from every environment. |

Two consequences worth stating because they are where this goes wrong in practice:

- **The old column is dropped in a later release than the one that stopped using it.** Dropping it in
  the same release leaves a window — approval latency in production, a failed container that never
  replaced the previous one — in which the serving image still selects a column that no longer exists.
- **A constraint added with `NOT VALID` is enforceable against new rows immediately and existing rows
  only after `VALIDATE CONSTRAINT`.** That is the tool for enforce-after-backfill, and it is also the
  reason Drill 2's `CHECK (false) NOT VALID` breaks the write path without touching a single row.

When in doubt, split. A migration that must be finished forward is the expensive case this rule
exists to avoid.

## Path C — the code is the problem, not the schema

The cluster of commands here is smaller than it looks, and `railway rollback` is not one of them — the
pinned CLI has no such subcommand.

| Goal                                         | How                                                                         |
| -------------------------------------------- | --------------------------------------------------------------------------- |
| Redeploy the **latest** deployment unchanged | `railway redeploy -s komyuter -e staging` (the CLI offers no target id)     |
| Return to a **specific earlier** deployment  | the dashboard's deployment list, or `railway down` to remove the newest one |
| Return the **source** to an earlier revision | `git revert` on the branch, push, let the pipeline build it                 |

`railway redeploy` is the wrong tool for a rollback: it redeploys the latest, which is the bad one.
`railway down -s komyuter -e staging` removes the most recent deployment and leaves the previous one
active — the CLI's own description is "Remove the most recent deployment" — but it deletes a record
you may still want, so prefer the dashboard when you are not certain the previous deployment is the
one you want serving. In production add `-e production` and remember the approval gate on the way back.

**Reverting the source and reverting the image are not the same operation.** A `git revert` builds a
new image from the reverted tree, and the pre-deploy step then runs again — against a schema the
harmful release already changed. That is exactly the case the expand/contract rule exists for: a
revert is only clean if the schema moved additively. Where it did not, a compensating migration
(Path B) comes first, and the revert follows it.

## Last resort — restore the database

The backup story is now Railway's (ADR-0035): each environment has a Railway Postgres with a volume, so
the in-platform mechanism is **volume backups** configured in the Railway dashboard, and the portable
mechanism is a **logical `pg_dump`**. Neither is point-in-time recovery:

- **Volume backups are dashboard-scheduled.** Schedules are a dashboard action (recorded as pending in
  the migration plan's cleanup); verify they exist for both volumes (`postgres-volume-z68e` staging,
  `postgresprod-volume` production) before relying on them. There is no CLI subcommand for volume
  backups.
- **A logical dump is the operator-taken copy.** Logical dumps were taken in-container for both
  environments on 2026-12-31 and archived off-platform (2026-12-30 baselines retained); the 2026-12-31
  migration's G1 spike verified that a plain-SQL dump restores into a scratch database with exact
  geometries.
- **No PITR.** The workspace is not Pro (`railway postgres pitr` reports `Point-in-time recovery is
only available for Pro workspaces`); ADR-0035 records the deferral and its revisit trigger.

So the last resort is **the most recent backup that predates the change**, and the data-loss window is
_everything written since that backup_ — every route, direction and stop the team plotted in between.
That asymmetry is the reason the step below is a precondition rather than a suggestion:

> **Before any migration that can lose or rewrite data, take a dump and move it off the machine.**

```bash
railway ssh -s postgres -e staging -- pg_dump --format=plain --no-owner --no-privileges > "backup-$(date +%F-%H%M).sql"
```

The database container's `PG*` variables are already set, so the dump needs no connection flags; for
production use `-s postgresprod -e production`. A matching local `pg_dump` over the tunnel in Path B is
an equivalent form.

The dataset export (`GET /api/admin/export/dataset`, the lossless v1.2 format, ADR-0034) is a second,
narrower recovery artifact: it covers the dataset itself, not accounts or auth identities, and ADR-0035
names it the portable seed and rollback between databases. Its importer (`pnpm --filter server
import:dataset`) seeds an empty target; it is not a substitute for a dump.

A restore from a volume backup is performed in the Railway dashboard against the database volume; a
logical dump is restored with `psql` into the database (after making room for it, since a plain dump
recreates objects). Either way, a restore is a **schema and data** operation: the deployed image is
untouched, so after a restore confirm that the image and the restored schema still agree — the history
now says whatever the backup contained, so read it with the runner's `--dry-run` before the next deploy
— and redeploy the image that matches (`docs/DEPLOY.md` §3.6's provenance line is how you know which).

## Verification checklist

Run all of it before calling any of the paths above "recovered". Checks 1–3 can pass while the service
is unable to write, which is why 4 and 5 exist; 6–8 prove the security posture survived the change.
The payloads and their order are in `docs/DEPLOY.md`'s local rehearsal, checks 1–9 — follow those
rather than reconstructing them.

| #   | Check                 | Observable pass                                                                                         |
| --- | --------------------- | ------------------------------------------------------------------------------------------------------- |
| 1   | Postgres reachability | `GET /api/status` returns the dataset counts, not 500                                                   |
| 2   | Sign-in               | `POST /api/auth/login` returns 200 with an `access_token`, accepted by `/api/auth/me`                   |
| 3   | Route read            | `GET /api/admin/routes` with that token returns the expected routes                                     |
| 4   | Write path            | Create a route, a direction with a `LineString`, two ordered stops; geometry survives; delete the route |
| 5   | Counts                | `/api/status` matches the pre-incident baseline, not merely "plausible"                                 |
| 6   | CSP                   | `connect-src 'self' https://tiles.openfreemap.org;` and **no** API origin                               |
| 7   | Foreign `Origin`      | A non-allow-listed `Origin` is refused `403`                                                            |
| 8   | Dev credential        | `ALLOW_DEV_CREDENTIAL=false` refuses the documented dev credential `401`                                |
| 9   | Provenance            | The boot line names the commit you intend to be serving                                                 |

Counts move in specific ways while exercising check 4 — one direction brings its auto-derived return
direction and its own stops, deleting a stop that is still a direction terminal is `409`, and a fare
config's delete is a soft delete. `docs/DEPLOY.md`'s check 9 states them; read it before recording a
mismatch as damage.

## Exercise log

Both drills were run on 2026-11-10, on staging, through the Supabase-CLI pre-deploy step that preceded
the Railway Postgres cutover. Each row carries the artifact that makes it a record rather than a
claim: a deployment id, a log excerpt, the API responses that bracket the change. They are the record
that met M4's exit criterion (`docs/ROADMAP.md` §M4) and are kept verbatim; the Railway-native
procedure is under [Drills](#drills) and has not been run against this stack yet.

| Date       | Environment | Failure mode                  | Drill file(s)                     | Observed                                                                                                                                                                                                 | Evidence                                                               | Restored |
| ---------- | ----------- | ----------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------- |
| 2026-11-10 | staging     | Failed pre-deploy (Drill 1)   | `9999_drill_broken_migration.sql` | Deployment `c9c74522` **FAILED**; `supabase db push` → `SQLSTATE 42601`; `9999` stayed local-only in the history; `0181ad21` (`3114144`) kept serving; counts unchanged                                  | deployment ids, pre-deploy log excerpt, `/api/status` before/after     | n/a      |
| 2026-11-10 | staging     | Applied-but-harmful (Drill 2) | `9998_…`, compensating `9999_…`   | `9998` applied by `411f2140` (SUCCESS); probe create → `500` (`violates check constraint "m4_drill_no_insert"`); `9999` applied by `d14ef19e` (SUCCESS); probe create → `201`; counts 6/12/194 unchanged | deployment ids, both API responses, server log excerpts, `/api/status` | yes      |

## Drills

The two drills below are the Railway-native equivalents of the 2026-11-10 exercises, written for
`deploy/db-migrate.mjs` and `db/migrations/`. They have not been run on the Railway Postgres stack;
run them on staging (or a scratch database) before leaning on them in an incident.

Both travel through **staging only**, as pull requests merged to `dev` — which is PR-only (required
`check` and `iac-drift`, enforced for admins too), and is what staging tracks. Neither drill file
reaches `main`. A drill migration on `main` would be a production deployment that either fails the
pre-deploy (Path A, noisy) or applies a deliberate constraint to production data (Path B, unacceptable).
Check `git log --all --oneline -- db/migrations/` before any promotion, and again at release time.

**One coupling was found by running the drills once.** The drill versions `9998`/`9999` collided with
fixtures in `deploy/check-data-plane.test.mjs`, which once pinned those numbers as "a remote version
with no local file". The fixture now derives the version from the files actually present
(`ABSENT_VERSION`), so a drill migration cannot break that suite again.

The migrations directory is in `build.watchPatterns`, so a drill file alone triggers the rebuild and
deploy the drill needs.

### Drill 1 — a failing migration blocks the deploy and nothing is applied

**Pass/fail.** Passes only when all four are observed: the deployment ends `FAILED`; the previous
container is still serving; the drill migration is absent from `schema_migrations`; and the site never
stops answering. Any of them missing is a finding, not a variation.

1. Add `db/migrations/9999_drill_broken_migration.sql` containing SQL that is unambiguously invalid —
   a deliberate syntax error is the point, because the drill is about the pipeline, not about a
   plausible bug.
2. Commit and push to `dev`. Staging rebuilds and the pre-deploy step runs.
3. Observe, in order:
   - `railway deployment list -s komyuter -e staging --json` shows the newest deployment `FAILED` and
     the one behind it `SUCCESS`.
   - `railway logs -d --lines 500 | grep "deployment provenance"` still names the **previous** commit —
     the failed one never booted.
   - `/api/status` still returns counts, and a sign-in still succeeds: the previous deployment kept
     serving.
   - The failed deployment's log carries the wrapper's `{"step":"PRE_DEPLOY",…}` line and the runner's
     JSON ending in `FAILED`, with `APPLYING_FILE` naming `9999_drill_broken_migration.sql` and no
     `APPLIED` for it. That record is the primary evidence; the independent confirmation is a runner
     `--dry-run` (above) listing it pending and a psql query of `schema_migrations` returning no row
     for it.
4. **Clean up.** Delete the file, commit, push, and confirm the next deployment succeeds and the
   runner reports `{"step":"DONE", "appliedNow":0, …}`. Then confirm the drill version never entered
   `schema_migrations` — if it did, that is a finding: the pre-deploy would have applied it. Nothing
   else needs undoing, which is the property being proven.

### Drill 2 — a harmful-but-reversible migration is undone by a compensating one

This drill exercises Path B by breaking the **write path** while deleting nothing, so the recovery is
a genuine compensating migration and no data is at risk.

**Pass/fail.** Passes only when: the write path fails after the drill migration; the site stays
readable throughout (checks 1 and 3 of the checklist still pass); the compensating migration restores
the write path; counts are unchanged across the whole exercise. A count that moved is a failed drill,
not a rounding error.

1. Add `db/migrations/9998_drill_break_writes.sql`:

   ```sql
   ALTER TABLE routes ADD CONSTRAINT m4_drill_no_insert CHECK (false) NOT VALID;
   ```

   `NOT VALID` is what makes this harmless and instructive at once: existing rows are never scanned,
   so nothing is deleted and reads keep working, while every insert and update to `routes` is now
   refused. That is the write path, and only the write path.

2. Commit, push to `dev`, let the deployment finish. It will succeed — the runner only fails when a
   file fails, and this SQL is valid.

3. **Observe the break.** The verification checklist separates cleanly: 1–3 pass (status, sign-in,
   route read) and 4 fails (`23514`, a check-constraint violation on insert, rather than a 500 that
   could mean anything). Record the before/after counts in the exercise log here — this is the evidence
   that the drill broke writes without moving data.

4. Add `db/migrations/9999_drill_recover_writes.sql`:

   ```sql
   ALTER TABLE routes DROP CONSTRAINT m4_drill_no_insert;
   ```

   Commit, push, and let the next deployment apply it through the pre-deploy step. Writing the repair
   as a **new** migration rather than reverting the drill file is the point of the drill: it is the
   same move Path B prescribes.

5. **Confirm recovery.** The full checklist passes, including the write path round trip, and
   `/api/status` counts are identical to step 3's before-count.

6. **Clean up.** The runner has no `repair` command, and it refuses a run when an applied migration is
   missing from `db/migrations/`, so deleting the drill files alone leaves the next pre-deploy failing
   on exactly that refusal (the previous container keeps serving). Do the file deletion and the history
   bookkeeping as one cleanup: delete **both** drill files, and remove their two rows from
   `schema_migrations` through the database service's shell (`railway connect postgres` / `postgresprod`):

   ```sql
   delete from schema_migrations
    where name in ('9998_drill_break_writes.sql', '9999_drill_recover_writes.sql');
   ```

   The schema is already in the compensated state — the constraint was dropped by the compensating
   migration — so the record now agrees with the directory truthfully; this is the one legitimate use
   of manual history deletion, and it is not a rollback. Commit and push the deletion, confirm the
   next deployment's runner logs `DONE` with `appliedNow: 0` and no refusal, and confirm the write path
   still passes.

## What this runbook deliberately does not do

- **It does not automate any of it.** A rollback button would have to decide between three paths on
  evidence the platform does not hold; the operator reads the provenance line and the history instead.
- **It does not restate the deploy procedure.** `docs/DEPLOY.md` owns environment setup, the variables,
  the auth policy and the write-path payloads. This file assumes all of that is in place and asks only
  what to do when it is not.
- **It does not cover a Railway outage.** That is an incident, not a rollback: the remedy is to wait,
  and ADR-0018 already records that the app depends on Railway.
