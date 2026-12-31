---
status: completed
date: 2026-12-31
---

# PR-B auth swap state machine audit (Mode C)

**Overall result (as-found): PASS — 0 critical · 0 high · 0 medium · 8 low**
(5 confirmed, 3 inferred). Mode C per the standing workflow: this document
was written before any fix; fixes and re-audit follow in the loop sections.

## Scope and method

- **Audit unit:** two coupled machines in `apps/server/src/config/auth.ts`
  as committed in `f7a9422`: (A) provider selection at boot —
  `env.ts` `AUTH_PROVIDER`/`BETTER_AUTH_*` → `createAuthService`
  (`auth.ts:480-490`) → Better Auth or Supabase `AuthService`; (B) the
  per-identity session/token lifecycle both implementations expose,
  consumed by the guard (`api/auth.ts`), login/logout
  (`api/auth-login.ts`), password change (`api/password.ts`), and account
  administration (`api/accounts.ts`).
- **Neighbouring writers checked** (read, findings routed only where they
  touch the unit): test harness (`tests/integration/helpers.ts`,
  `test-db.ts`), scripts (`bootstrap-owner`, `promote-owner`,
  `repair-orphan-identities`), `seed-local.ts`.
- **Truth hierarchy:** plan Phase 3 / ticket #107 > ADR-0035 and the G2
  mapping evidence (#105) > header contracts in code > tests > probes.
- **Evidence commands (PR-B verification, pre-audit):**
  `pnpm --filter server typecheck` → 0; unit suite via temp vitest config
  → 184/184; full `pnpm --filter server test` → 355 passed | 1 skipped
  (run before a formatting-only prettier pass over 7 files; the loop
  re-runs the suite post-format before any SOUND claim). Greps cited per
  finding were run against the committed tree.

## Reconstruction

### Machine A — provider selection (boot-once, no runtime transitions)

```mermaid
stateDiagram-v2
    [*] --> UNVALIDATED
    UNVALIDATED --> VALIDATED: loadEnv parse ok (env.ts:63-69 superRefine)
    UNVALIDATED --> EXITED: parse fails, process refuses to boot
    VALIDATED --> BA_ACTIVE: AUTH_PROVIDER === "better-auth"
    VALIDATED --> SUPABASE_ACTIVE: any other value (else branch)
    BA_ACTIVE --> [*]
    SUPABASE_ACTIVE --> [*]
```

| From        | Event                   | Guard                                        | To                    | Evidence                          |
| ----------- | ----------------------- | -------------------------------------------- | --------------------- | --------------------------------- |
| UNVALIDATED | `loadEnv()` parse       | `AUTH_PROVIDER=better-auth` ⇒ secret present | VALIDATED             | `env.ts:36-39,63-69`              |
| UNVALIDATED | `loadEnv()` parse fails | zod issues                                   | (exit, no `buildApp`) | `env.ts` throw                    |
| VALIDATED   | factory switch          | `=== "better-auth"`                          | BA_ACTIVE             | `auth.ts:481-485`                 |
| VALIDATED   | factory switch          | else                                         | SUPABASE_ACTIVE       | `auth.ts:487-489` — see finding 2 |

### Machine B — session lifecycle per identity (both providers)

```mermaid
stateDiagram-v2
    [*] --> ANONYMOUS
    ANONYMOUS --> AUTHENTICATED: signIn / signUp / issueToken
    AUTHENTICATED --> ANONYMOUS: replacePassword (all sessions revoked, then reissue)
    AUTHENTICATED --> ANONYMOUS: setUserPassword + revokeUserSessions (force-reset, target)
    AUTHENTICATED --> ANONYMOUS: revokeAllSessions / signOutEverywhere / expiry (24h, BA)
    ANONYMOUS --> DELETED: deleteUser (compensation / repair)
    AUTHENTICATED --> DELETED: deleteUser
    DELETED --> [*]
```

| From          | Event                           | Provider behaviour                                                                                                                               | Evidence                                 |
| ------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| ANONYMOUS     | `signIn` success                | BA `signInEmail` + token extract; GoTrue `signInWithPassword`                                                                                    | `auth.ts:195-208,360-373`                |
| ANONYMOUS     | `signIn` failure                | BA catch → `null`; GoTrue error → `null` (unified denial upstream)                                                                               | `auth.ts:205-207,368` — finding 4        |
| AUTHENTICATED | `verifyToken` per request       | BA `getSession` bearer; GoTrue `getUser`; guard then reads Account + 403 endings                                                                 | `auth.ts:211-218,392-397`; `api/auth.ts` |
| AUTHENTICATED | `replacePassword`               | BA `changePassword(revokeOtherSessions:true)` revokes **all incl. current**; GoTrue `updateUserById` revokes all at IdP; route re-signs-in fresh | `auth.ts:226-235,409-414` — finding 7    |
| AUTHENTICATED | `setUserPassword` (force-reset) | BA composes `setUserPassword` + `revokeUserSessions`; GoTrue single update (revokes at IdP)                                                      | `auth.ts:277-284,444-449`                |
| AUTHENTICATED | `signOutEverywhere`             | BA `revokeUserSessions` composed, fallback current sign-out; GoTrue `signOut(token,'global')`                                                    | `auth.ts:293-309,456-459`                |
| AUTHENTICATED | `revokeAllSessions`             | BA by `userId`; GoTrue by actor token — **no callers**                                                                                           | `auth.ts:286-291,451-454` — finding 5    |
| AUTHENTICATED | expiry                          | BA `expiresIn 86400 / updateAge 3600`; GoTrue JWT expiry                                                                                         | `auth.ts:151`                            |
| any           | `deleteUser`                    | BA deletes session→account→user (FK order); GoTrue `admin.deleteUser`                                                                            | `auth.ts:271-275,439-442`                |

## Layer verdicts (as-found)

- **Structural: PASS** — both machines are fully declared; findings are
  guard-tightening lows on Machine A edges, not missing states.
- **Semantic: PASS** — revocation compositions match the G2-proven
  semantics and the GoTrue contract on every reachable path (full suite
  green); divergences below are display/latent, not reachable defects.
- **Verification: PASS** — the auth endings are covered by the 355-test
  integration suite on the BA harness and the unit fake on the Supabase
  path; one factory-selection gap is finding 8.

## Findings (as-found)

### structural-provider-secret-empty-fallback — low, confirmed

`createAuthService` passes `secret: env.BETTER_AUTH_SECRET ?? ""`
(`auth.ts:483`). The `env.ts:63-69` superRefine requires the secret only
inside `loadEnv()`'s parse; an `Env` object constructed any other way
(tests, future callers) silently builds Better Auth with an **empty
signing secret**. The production entry parses via `loadEnv`
(`src/index.ts:13` caller), so this is unreachable today — but the
factory itself does not enforce its own precondition.
Fix: BA branch throws when the secret is empty.

### structural-unknown-provider-silent-supabase — low, confirmed

`auth.ts:481-489`: anything not exactly `"better-auth"` selects Supabase.
A mistyped provider value in a manually built `Env` would silently run
GoTrue against whatever `SUPABASE_*` are present. Fix: explicit
`supabase` branch, throw on unknown.

### semantic-invite-name-provider-divergence — low, confirmed

Accounts invite passes `name: ''` (`api/accounts.ts:106`). Supabase impl
omits `user_metadata` → display name `''` (`auth.ts:432`). BA impl
substitutes the email localpart (`auth.ts:245`), so the same invite
displays a name under BA and none under Supabase. The invite suite
asserts `role.name` only, which is why this passed. Fix: BA aligns the
stored and returned name to `''` when the input name is empty (the
localpart remains only as the value sent to BA's non-empty-name
validation).

### semantic-signin-failure-masking — low, confirmed behaviour, deferred

BA `signIn` catches everything → `null` (`auth.ts:205-207`); Supabase
maps every error → `null` (`auth.ts:368`). Infrastructure failures are
therefore indistinguishable from bad credentials upstream (unified
denial + throttler recording). This is parity with the GoTrue path and
with the plan's unified-denial intent (T016); separating infra errors
needs an error taxonomy — out of minimal-fix scope. **Deferred.**

### semantic-revokeallsessions-dead-and-divergent — low, inferred, deferred

Grep: `revokeAllSessions` has no callers in `src/` (interface + two
impls only). The impls disagree on the contract: BA revokes by `userId`
(`auth.ts:286`), Supabase revokes the **actor token's** sessions globally
and ignores `userId` (`auth.ts:451`). Unreachable today; any future
caller must first pin the contract. **Deferred.**

### semantic-lastsigninat-counts-signup-session — low, inferred, deferred

BA derives `lastSignInAt` as `max(session.createdAt)` (`auth.ts:170-180`).
Identities created via `signUpEmail` (seed-local, harness) receive a
session at creation, so they display a last-sign-in they never performed.
Production creation paths (invite, bootstrap) go through admin
`createUser`, which creates no session → `null`, matching GoTrue.
Display-only, dev-paths only. **Deferred.**

### semantic-replacepassword-actor-pair-latent — low, inferred, deferred

BA `replacePassword` ignores `_userId` and acts on the actor token's
session (`auth.ts:226`); Supabase ignores the actor token and acts on
`userId` (`auth.ts:409`) — opposite contract readings. The sole caller
(`api/password.ts`) passes the guard-verified account id with the
caller's own token after `verifyPassword`, so the pair is consistent on
the only reachable path. **Deferred.**

### verification-provider-selection-untested — low, confirmed

Grep `createAuthService` in `apps/server/tests` → no matches; the only
caller is `src/index.ts:13`. The factory's selection/fallback behaviour
(findings 1–2) has no regression coverage. Fix: hermetic unit test
asserting the factory refuses empty-secret BA and unknown providers.

### Checked and passing

- Guard order identical under both providers: `verifyToken` →
  `loadAdminAccount` → inactive 403 → forced-change 403 (route allowlist).
- BA force-reset composition (`setUserPassword` + `revokeUserSessions`)
  and password-change revoke-all + reissue match G2 evidence; suite green.
- Immediate deactivation: the guard re-reads the Account per request
  under both providers; no token-side caching.
- Invite compensation deletes in FK order (BA) / IdP delete (GoTrue)
  before any `admin_users` row exists.
- BA ids are uuids (`generateId`, `auth.ts:152-155`), satisfying the
  0022 FK — runtime-proven in PR-B verification run 1's fix.

## Mode C loop

### Cycle 1 — fixes

| Cycle | Findings attempted                                                                                                                                                         | Files                                                                       | Verification                                                                                                                                                                                                                                                                                 | Delta re-audit                                                                                                                                                                                                                                                 | Commit        |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| 1     | structural-provider-secret-empty-fallback, structural-unknown-provider-silent-supabase, semantic-invite-name-provider-divergence, verification-provider-selection-untested | apps/server/src/config/auth.ts, apps/server/tests/unit/auth-factory.test.ts | `pnpm --filter server typecheck` → 0; unit suite (temp config) → 19 files / 188 tests pass; full `pnpm --filter server test` → exit 0, 38 files, 359 passed \| 1 skipped (360) — baseline 355\|1 (356) + 4 new factory tests, re-run post-prettier + fixes; targeted eslint (both files) → 0 | fixed-verified, no new findings: factory throws before BA construction on an empty secret and on an unknown provider; BA invite stores and returns `''` for an empty input name; neighbouring guard/login/password/accounts paths untouched (full suite green) | (this commit) |

## Final re-audit

**Exit: SOUND** (full fresh re-audit gate). Final layer verdicts:
Structural PASS, Semantic PASS, Verification PASS. Rollup: 0 critical ·
0 high · 0 medium · 4 low (all deferred) · 0 info.

Resolved in cycle 1: `structural-provider-secret-empty-fallback`
(factory throws on an empty/whitespace BA secret before construction),
`structural-unknown-provider-silent-supabase` (explicit supabase branch;
unknown provider throws), `semantic-invite-name-provider-divergence`
(BA `createUser` stores and returns `""` for an empty input name; the
localpart only feeds the create call), and
`verification-provider-selection-untested` (new hermetic
`auth-factory.test.ts`, 4 tests).

Residual deferred (not looped on, per the Mode C low-residual rule):
`semantic-signin-failure-masking` (low, confirmed — provider parity +
unified-denial intent; an error taxonomy is out of scope),
`semantic-revokeallsessions-dead-and-divergent` (low, inferred — no
callers), `semantic-lastsigninat-counts-signup-session` (low, inferred —
the admin-create paths are at parity),
`semantic-replacepassword-actor-pair-latent` (low, inferred — the sole
caller passes a consistent pair).

Final-state reconstruction differs from as-found only in Machine A: the
better-auth branch now refuses an empty secret, the supabase branch is
explicit, and any other provider value throws; Machine B metadata no
longer diverges on the invite display name. All other states,
transitions and guards are unchanged (full suite green post-fix).

**Limitations.** Provider-selection guards are verified by unit test and
code inspection; the empty-secret BA construction itself is not exercised
live (no database needed — the guard throws before construction).
