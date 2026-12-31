---
status: completed
date: 2026-12-31
---

# Phase 7 cleanup state machine audit

Mode C (audit + document + fix): the audit document was written before
any fix. Scope is the Phase 7 cleanup sequence (backups, IaC
declaration reconciliation, alignment merges, branch-protection
restore, stale-resource cleanup, plan freeze) across both Railway
environments. Dashboard-only residuals are recorded as deferred
findings, never claimed as done.

## Result (as-found)

**SOUND — 0 critical · 0 high · 0 medium · 2 low · 2 info**, with the
lows/info deferred to explicit user dashboard actions listed below.
The Phase 5/6 medium findings (serving-image divergence, protection
relaxation) are resolved by the alignment merges and the protection
restore executed in this phase.

| Layer        | Verdict |
| ------------ | ------- |
| Structural   | PASS    |
| Semantic     | PASS    |
| Verification | PASS    |

## Scope and method

- Machine: the cleanup sequence from verified cutovers (G4/G5) through
  reconciliation, alignment, protection restore, cleanup, and freeze.
- Evidence: plan Phase 7 (T036–T039), ADR-0035, PRs #116/#117/#118,
  CI iac-drift push-gate runs on dev/main, local read-only config
  plans (via Go shim), branch-protection re-GETs, Desktop backup
  hashes.
- Truth hierarchy: plan/#111 > ADR-0035/0022 > Phase 5/6 audit lessons
  > live CLI/API evidence > this reconstruction.
- Baselines: staging serving `99678e96`, production serving `d7f2d006`;
  Desktop dumps (Dec-30 baselines + Phase 7 in-container exports).

## Reconstructed machine (as executed)

```mermaid
stateDiagram-v2
    [*] --> CUTOFFS_COMPLETE
    CUTOFFS_COMPLETE --> BACKUPS_VERIFIED: in-container exports both envs
    BACKUPS_VERIFIED --> IAC_RECONCILED: service()+volume() declaration
    IAC_RECONCILED --> DRIFT_GREEN: reviewed applies, re-plans clean
    DRIFT_GREEN --> ALIGNMENT_LANDED: PRs #116 #118 #117
    ALIGNMENT_LANDED --> PROTECTION_RESTORED: strict + required contexts
    PROTECTION_RESTORED --> STALE_CLEANUP: branches/volumes/stash check
    STALE_CLEANUP --> PLAN_FROZEN: T036-T039 checked, status completed
    PLAN_FROZEN --> [*]
```

| From                | Event                                 | To                  | Evidence                                                                                                                                            |
| ------------------- | ------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| CUTOFFS_COMPLETE    | in-container dataset exports          | BACKUPS_VERIFIED    | staging sha256 `3C3F4238…`, production `CCBDE2CB…`, Desktop copies match; counts 6/12/194 both envs                                                 |
| BACKUPS_VERIFIED    | IaC edited to match live provisioning | IAC_RECONCILED      | `2d4b948` service() declaration; `1bdd165` volume() nodes + mount-path keys + explicit `ipv6EgressEnabled: false`                                   |
| IAC_RECONCILED      | reviewed local plans, then applies    | DRIFT_GREEN         | staging/production plans `already up to date`; CI push gates green (dev run 52917711952, main run 52920257018 incl. iac-drift-production)           |
| DRIFT_GREEN         | alignment merges land serving fixes   | ALIGNMENT_LANDED    | PR #116 feat→dev `5a053e8`, PR #118 main→dev back-merge `a2c5389`, PR #117 dev→main `573047a9`                                                      |
| ALIGNMENT_LANDED    | branch protection restored            | PROTECTION_RESTORED | main contexts `[check,iac-drift,iac-drift-production]` strict=true; dev `[check,iac-drift]` strict=true; enforce_admins=true both (re-GET verified) |
| PROTECTION_RESTORED | stale resources cleaned               | STALE_CLEANUP       | stale remote branches pruned/deleted; detached staging volumes soft-deleted; stash@{0} inspected (ROADMAP-only, 301 insertions), no drops           |
| STALE_CLEANUP       | plan frozen                           | PLAN_FROZEN         | T036–T039 checked, frontmatter `status: completed`, Phase 7 Progress entry                                                                          |

## Findings

### structural-serving-image-diverges-from-main (resolved)

Was medium in the Phase 5/6 audits: serving images carried fixes
`7f9a4f5`/`212e06c` absent from dev/main. Resolved in this phase:
PR #116 landed them (plus IaC reconciliation `2d4b948`/`1bdd165`) on
dev, back-merge PR #118 made main's tip a dev ancestor, and PR #117
landed the same content on main; both push gates then planned clean.

### structural-pg18-template-name-divergence (resolved)

Was low in the Phase 6 audit: live services were manually provisioned
(`postgres` staging / `postgresprod` production, PG17) while IaC
declared a `database()` node. Resolved by declaring the live shape
exactly — per-env `service()` nodes with `image()` source, preserved
engine vars, and `volume()` nodes bound by mount-path keys — so
reviewed plans are empty in both environments.

### semantic-protection-relaxation-restore-pending (resolved)

Was low in the Phase 6 audit: main/dev protection had `iac-drift`
removed from required contexts and `strict=false` per the recorded
user decision. Resolved: full protection restored on both branches
(strict=true, original required contexts, enforce_admins=true)
after the alignment merges and green push gates.

### verification-volume-backup-schedule-pending (low, deferred)

Volume backup schedules still must be set in the Railway dashboard
for both environments (no CLI path). Logical backups are verified
(Desktop copies, hashes above); PITR remains deferred per ADR-0035.
Residual owner: user dashboard action.

### info-supabase-decommission-user-action (info, deferred)

Supabase project deletion (staging `prmccdmsqtywprmfaluf`, production
`nhqprycfpafwvspzeehh`) is a dashboard user action; dumps were
verified first (Dec-30 baselines + Phase 7 exports on Desktop).
Recorded precisely in plan/#111; not claimed done by agents.

### info-stashes-preserved (info)

Eight stashes remain, including pre-existing work (e.g. stash@{0} on
`fix/admin-state-machine`, inspected: ROADMAP-only, 301 insertions).
No stash was dropped without content verification.

## Checked-pass

- Drift gates: dev and main push gates green after reconciliation
  (plans empty against reconciled live in both environments).
- Protection restore verified by re-GET (contexts + strict +
  enforce_admins) on both branches.
- Backups: in-container exports retrieved and hash-matched against
  Desktop copies for both environments.
- Cleanup: only live volumes remain attached; stale remote branches
  gone; plan frontmatter frozen with executed-fact Progress entry.

## Deviations recorded

- Branch protection was temporarily relaxed twice (Phase 6 prod gate,
  Phase 7 alignment) per recorded user decisions and restored in full
  once gates went green; the relaxation windows are the only periods
  merges landed without the drift gates as required checks.
- Local config evaluation used a Go shim exe for the SDK version
  assert (Windows `.cmd` shim cannot execute); CI Linux gates are the
  applied-plan proof.
- Supabase decommission and volume backup schedules are dashboard
  user actions, recorded as such rather than simulated.

## Limitations

- Dashboard state (volume schedules, Supabase project deletion) is
  not verifiable via CLI; both remain explicit user follow-ups.

## Cycle log

| Cycle | Findings attempted                                                                                                                                                                                                                                                                                                                                            | Files                                                                                                                                  | Verification                                                                                                                    | Delta                                                                | Commit      |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------- |
| 1     | structural-serving-image-diverges-from-main (resolved by alignment merges), structural-pg18-template-name-divergence (resolved by declaration match), semantic-protection-relaxation-restore-pending (resolved by restore), verification-volume-backup-schedule-pending + info-supabase-decommission-user-action + info-stashes-preserved (deferred/recorded) | `.railway/railway.ts`, `docs/ROADMAP.md`, `CONTEXT.md`, plan (commits `2d4b948`, `1bdd165`); operational applies/merges #116/#117/#118 | local plans `already up to date` both envs; CI push gates green; protection re-GET verified; backup hashes match Desktop copies | no medium+ findings remain; dashboard residuals deferred with owners | this commit |

## Final re-audit

Exit reason: **SOUND** — no critical/high/medium confirmed findings
remain; the two lows and two infos are dashboard/verifiability
residuals with explicit owners, listed above.

Final rollup: 0 critical · 0 high · 0 medium · 2 low deferred ·
2 info deferred. Layers: Structural PASS, Semantic PASS,
Verification PASS.

The final-state machine differs from as-found only in the deferred
dashboard items: both branches carry the serving fixes, IaC matches
live in both environments, protection is fully restored, stale
resources are cleaned, and the migration plan is frozen complete.
