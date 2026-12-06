# Accepted risk

Append-only. A row states what is accepted, why, and what would make it worth
looking at again. See `.opencode/skills/audit/SKILL.md` §7.

Rules:

- Only the user accepts an entry. The agent proposes; an unaccepted proposal
  stays `open` in its report and keeps blocking that audit's exit.
- A **revisit trigger** is a concrete event — "when mobile ships", "when a second
  Account can edit fares" — never "someday" or "if it becomes a problem".
- Entries are re-verified at milestone boundaries, not on every pass.
- An entry is never deleted. When it is fixed, the row gets a closing date and
  the reason, so the register stays a record of what was consciously tolerated.

| ID  | Date | Bucket | Accepted behaviour | Why acceptable | Revisit trigger | Closes |
| --- | ---- | ------ | ------------------ | -------------- | --------------- | ------ |

No entries yet. The M2d wave closed every `Low` it raised rather than accepting
any, and its one dropped finding (L-20, `applyMerged` and the detail cache) was
dropped as already handled, not as accepted risk.
