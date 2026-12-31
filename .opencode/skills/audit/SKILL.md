---
name: audit
description: Report-only defect hunt over a named scope. Use when the user asks to audit an area ("audit X", "find issues in X", "re-audit", "second pass", "is this safe to ship"), or when the same defect class keeps coming back. Do not use it to review a diff against standards and a spec (that is code-review), to diagnose a known-broken behaviour (that is diagnosing-bugs), or to review untrusted-input handling (that is security-audit). If a report already covers the scope, extend that report; never open another file for the same audit.
---

# Audit

A single-agent, report-only procedure for finding defects in a named scope. The
deliverable is a report with a bounded, decidable exit. Finding nothing is a
result, not a failure.

This skill exists because an unbounded audit is unfalsifiable: every pass finds
something, every Low becomes work, every fix adds surface for the next pass.
The rules below are the fence around that loop. They are not advisory.

## 1. Scope before reading code

Write down, in one sentence each: what is in scope, what is out, and the base
commit the diff or area starts from.

- Default session: the diff since the last audit baseline, **or** one named
  feature area. Nothing else.
- A whole-app pass is allowed only at a milestone boundary or after an
  architectural change.
- Mid-session widening is refused. A defect outside the scope is logged as
  `out of scope, unverified` with its `file:line` and dropped — not chased.
- If a report already covers this scope, extend that report. One audit, one
  file, however many passes.

## 2. The rubric

Quote this block verbatim in every report header. Severity is impact if the
state is reached multiplied by likelihood in normal multi-account use. It is not
a code-quality score.

```text
High   wrong data, wrong authorization, wrong money formula, or data loss or
       corruption reachable by a normal workflow.
Medium a workflow that gets stuck, silently no-ops, or reports success for
       something that did not happen; recoverable by reloading.
Low    a reasoning defect with a narrow trigger, cosmetic, or a latent hazard.
Test   the suite is green but a real transition is unasserted.
```

`Critical` is retired. It graded a strict subset of `High` ("silent,
unrecoverable corruption"), and a top bucket that is never used trains agents to
inflate the one below it. The urgency it carried is now a separate **stop-ship**
flag, not a bucket: any finding whose trigger is reachable by a routine workflow
_and_ leaves the dataset or identity state wrong is reported immediately rather
than waiting for the report to finish. The flag changes nothing about grading.

A `Test` finding counts on its own. "All gates are green" has never closed an
audit in this repo: several `Done` claims were proven by tests that could not
exercise the failing path.

## 3. Evidence bar

- `High` and `Medium` need a failing test, or a numbered trigger sequence with
  expected versus actual and the deciding `file:line`.
- `Low` and `Test` need the trigger sequence; a test is preferred and is the
  only thing that closes it later.
- Anything you cannot reproduce is labelled `unverified` and cannot count
  toward the tally, the exit, or the register.

An audit session is report-only. It may write failing tests to prove a `High` or
`Medium`. It writes no production code and fixes nothing: fixes belong to a
later session, grouped by scope, with the report as their input.

## 4. Budget

One pass over the declared scope, at most **15 findings**, and stop early once
the last five findings in a row are `Low` or `Test`. Timebox the pass and say so
in the report. Ten honest findings beat forty padded ones, and the tail after
the fifth Low is where padding starts.

## 5. Exit

The audit is closed when all three hold, and not before:

1. Zero open `High` and zero open `Medium` in scope.
2. Every `Low` and `Test` is either fixed or in the accepted-risk register with
   a reason.
3. The report states its coverage: which areas were read, which were reasoned
   from types and tests only, and which were skipped and why.

Areas reasoned from types rather than read are named as such. An audit that
claims whole-app coverage it did not have is worse than a narrow one.

## 6. The report

Path: `docs/audits/YYYY-MM-DD-<scope>.md`. One file per scope.

Header, in this order: scope; base commit; audited HEAD; date; the rubric block
above; budget and timebox actually used; coverage.

Findings table, fixed columns:

| ID | Bucket | Area | Finding | Evidence (file:line) | Reproduction | Expected vs actual | Class | Disposition |

`Disposition` is exactly one of `open`, `fixed`, `accepted`, `unverified`,
`out-of-scope`.

The next pass's baseline is this report's audited HEAD. With no prior report,
the baseline is the milestone's start commit. State it; never infer it.

## 7. Accepted risk

Register: `docs/audits/accepted-risk.md`, append-only.

A row carries the ID, date, bucket, why the behaviour is acceptable, and a
**revisit trigger** — a concrete future event ("when mobile ships", "when a
second admin can edit fares"), never "someday". The agent may propose an entry;
only the user accepts one. An unaccepted entry stays open and keeps blocking the
exit. Entries are re-verified at milestone boundaries only, not per pass.

## 8. The class ledger

Register: `docs/audits/classes.md`.

Every finding that gets closed names its **defect class** and the **check** that
closes the class: a test, a pure helper with a unit test, a lint rule, or a
typed seam that makes the state unrepresentable.

Reporting a class already in the ledger is allowed only with a new trigger the
existing check misses, and the finding that follows is "the check is too narrow"
— not a fresh feature defect. This is the mechanism that stops the same bug
being discovered for the fifth time under a fifth name.

## 9. Refusals

- No module extraction, no new dependencies, no new abstractions.
- No ADR edits and no re-litigating an accepted risk.
- No lint, type or format noise as findings — those have their own gates.
- No production fixes, no scope widening, no "while I was in there".
- "I found nothing in this slice" is a valid, complete result.

## 10. Prior art

`.security-audit/run-1/` is an earlier multi-agent harness (hunters plus a final
verifier, its own `coverage-ledger.json`). It is gitignored, local-only, and
left untouched: its ledger is the ancestor of the class ledger above. Do not
resurrect the swarm. One agent applying this procedure beats twelve prompts
producing twenty-six Lows.
