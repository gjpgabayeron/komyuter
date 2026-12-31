# M2d execution plan — admin state-machine hardening

| Field     | Value                                                                                                     |
| --------- | --------------------------------------------------------------------------------------------------------- |
| Plan date | 2026-12-05                                                                                                |
| Milestone | M2d — admin state-machine hardening (`docs/ROADMAP.md`)                                                   |
| Tracker   | `docs/audits/2026-12-05-admin-state-machines.md` — 59 findings, 1 Critical / 21 High / 25 Medium / 12 Low |
| Baseline  | `fc1a5a1` (`fix/admin-state-machine`)                                                                     |
| Status    | In progress — execution plan                                                                              |

> **Provenance.** This is the execution plan for closing the tracker, not a second findings document. The
> tracker owns what is wrong and each finding's acceptance criterion; this file owns work packages,
> order, migrations and tests. Where they disagree, the tracker and the code win.

## 1. Definition of done

M2d is complete when:

1. Every tracker ID is `Done` with a test/PR reference, or `Won't fix` with a written rationale.
2. Each P0 fix has a red-first reproduction: provider-level for W2/W4, server integration for W1/A2/A3.
3. CI runs the server integration suite and the workspace provider harness.
4. The migrations are applied to staging and `pnpm check:data-plane` passes there.
5. ADR-0020 and ADR-0019 carry their amendments; `CONTEXT.md` carries the three terms; `docs/ADMIN.md`
   no longer contradicts the code.
6. The tracker counts are updated and the narrative blocks are reduced to the register plus closure notes.

## 2. Delivery model

- One branch series, `m2d/*`, stacked on `fix/admin-state-machine` and rebased between packages.
- One work package per PR. A PR does not mix tranches or unrelated findings.
- The PR body names the closed IDs, the red-first test, and any migration or ADR impact.
- A package merges only when `format:check`, `lint`, `typecheck`, the admin, shared and deploy suites,
  and the new CI jobs are green.
- Estimates are S/M/L with dependency order; no dates.

## 3. Work packages

### Tranche 0 — foundations

| WP   | Size | Depends | Scope                                                                                                         |
| ---- | ---- | ------- | ------------------------------------------------------------------------------------------------------------- |
| WP0a | S    | —       | M2d section in `docs/ROADMAP.md`, this plan, tracker link, M2b/M2c closure annotations                        |
| WP0b | S    | —       | jsdom + `@testing-library/react` dev deps, provider test support module, one smoke test                       |
| WP0c | S/M  | —       | `server-integration` CI job (Supabase CLI), path filters, docs update removing the local-only obligation line |

### Tranche P0 — data integrity and privilege

| WP  | IDs              | Size | Depends | Summary                                                                                                                                                                                                                |
| --- | ---------------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP1 | W1               | M    | WP0c    | Creation is not a save. Preflight + repair duplicate active bases, partial unique index on the active base, API refuses creation when any active direction exists, client cannot edit before the Detail seed resolves. |
| WP2 | W2, W7, W10, W11 | M    | WP0b    | Hard freeze while saving (map, drag, props, undo, tools, detour/restriction input), 20 s abort with unknown-outcome copy, no re-entrancy, truthful failure attribution, no false "Saved just now".                     |
| WP3 | W3               | S    | —       | One `toDraftStop` mapper preserves `is_guaranteed_service`, `landmark_hint`, `notes` and attribution into the store and the baseline.                                                                                  |
| WP4 | W4               | M    | WP2     | Save epoch keyed by route/direction; post-await application only when unchanged; metadata sent with captured ids/version.                                                                                              |
| WP5 | A2               | S    | —       | Server refuses `newPassword === currentPassword` after re-authentication; the flag stays set.                                                                                                                          |
| WP6 | A3               | S    | —       | Promotion refuses an inactive target; trigger refuses an inactive Super Admin on insert/update.                                                                                                                        |

### Tranche P1 — concurrency and state correctness

| WP   | IDs                                 | Size | Depends       | Summary                                                                                                                                                                                                                                                                                                              |
| ---- | ----------------------------------- | ---- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP7  | W5, W6, W8, W9, W12, D1, D2, R4, R5 | L    | WP1, WP2, WP4 | One Direction Version governs base, detours and restrictions. Every positional write CASes and bumps it; children return `direction_version`; `saveAll` threads it between steps; base is frozen at seed/restore; merge continues the batch; undo cannot cross a merge; restriction warnings persist and invalidate. |
| WP8  | N1, N2, N3, N4, N5, D5              | M    | WP2, WP4      | Draft key ownership and flush; route switches close detour/restriction editors; New Route and foreign-draft restore are guarded; one leave confirmation produces one navigation; URL mirrors the open route with a guarded `popstate`; edit origin restores focus.                                                   |
| WP9  | S1–S8                               | M    | —             | Token-snapshot 401 handling; session epoch; unreachable backoff + online + sign out; failed sign-in clears stale identity; logout clears caches and stores; `/me` refreshes on focus/403; one `endReason`; request-failure surface.                                                                                  |
| WP10 | A1, A4, A5, A6, A7, A8              | M    | WP5, WP6      | Pending dialogs cannot discard the temp password; conditional account updates; flag-first reset with compensation; `mustChangePassword` + `last_signed_in_at` state projection; inactive mutation set is reactivation-only; least-privilege invite default and orphan repair.                                        |
| WP11 | D3, D4, D6, D7                      | M    | WP7           | Detour draft includes stops and flushes; `touched` derives from history; 404 closes the editor with save-as-new; client validates placement and labels.                                                                                                                                                              |
| WP12 | R1, R2, R3, R6                      | M    | WP7           | Picking only in `picking`; same-vertex refusal; explicit New range/Re-range; dirty-exit confirmation; dead save path removed; inherited rows are actionable or explicitly read-only.                                                                                                                                 |
| WP13 | F1–F4                               | M    | —             | One fare-dialog mode; inline errors; pending-safe cancel; inactive configs hidden and refused for new assignments; explicit "no fare config"; `active_route_count` invalidation, capability gate, real disabled.                                                                                                     |

### Tranche P2 — UX hardening and documentation

| WP   | IDs   | Size | Depends | Summary                                                                                                                                                                                                                                   |
| ---- | ----- | ---- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP14 | P1–P5 | M    | —       | POI mutation requires `ROUTES_EDIT`; abort always clears loading and only the latest area request commits; search/session/selection matrix; one camera controller with priority; overview cache invalidation and FocusPlate subscription. |
| WP15 | X1–X4 | S    | —       | Error plates with retry; one error surface per failure; app-shell error boundary; correct `docs/ADMIN.md` §11 and §5.4.                                                                                                                   |

## 4. Migration plan

Final numbers are assigned when the first PR opens; 0018–0021 are placeholders.

| Migration                                   | Purpose                                                                                                            | Phase              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------ |
| `0018_direction_base_preflight.sql`         | Raise if a route has more than one active base direction; output the route ids for repair                          | Expand / preflight |
| `0018b_repair_duplicate_bases.sql` (if any) | Deactivate all but the earliest active base per route, leaving rows as history                                     | Backfill, staging  |
| `0019_direction_one_active_base.sql`        | `CREATE UNIQUE INDEX directions_one_active_base ON directions(route_id) WHERE is_active AND direction_kind='base'` | Enforce            |
| `0020_super_admin_must_be_active.sql`       | Replace the owner trigger function so an inactive Super Admin raises on insert/update                              | Enforce (additive) |
| `0021_admin_users_last_signed_in_at.sql`    | Nullable column + backfill from `auth.users.last_sign_in_at`                                                       | Expand only        |

No contract migrations: nothing is dropped. Aggregate versioning adds no column.

## 5. CI

- New `server-integration` job only. It runs the full server suite with `supabase start -x studio,imgproxy`
  and the exported URL/keys/`DATABASE_URL`.
- Path filter: `apps/server/**`, `supabase/**`, `packages/shared/**`, `deploy/**`; 20-minute timeout.
- The existing admin job picks up the provider tests without config changes (per-file jsdom docblock).
- `AGENTS.md` and the CI description stop calling the server suite a local-only obligation.

## 6. Test strategy

| Layer        | Tool                      | Must prove                                                                                                   |
| ------------ | ------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Pure helpers | node Vitest               | `canSaveNow`, `draftOwner`, `resolveSaveOutcome`, detour/restriction transitions, fare form, camera priority |
| Provider     | jsdom + RTL (new)         | W2 freeze, W4 epoch, N3 single navigation, draft key ownership, batch version threading                      |
| Server       | Vitest + local Supabase   | W1 create matrix, A2/A3/A4/A5/A7, D/R version conflicts, fare assignment guards                              |
| Deploy       | node test suites          | migrations apply; guarded pre-deploy still runs                                                              |
| Manual       | staging smoke, additional | never the acceptance criterion                                                                               |

Red-first: the reproducing test is the first commit of the PR; the fix follows.

## 7. Documents

| Document          | Change                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `docs/adr/0020-…` | Amendment: creation is not a save; one active base; Direction Version governs base + detours + restrictions; two-way conflicts |
| `docs/adr/0019-…` | Amendment: owner must be active; same-password refused; reset flag-first; inactive mutation set                                |
| `CONTEXT.md`      | Terms: Save cycle, Draft ownership, Direction Version                                                                          |
| `docs/ROADMAP.md` | M2d section, closure evidence, M2b/M2c annotations                                                                             |
| `docs/ADMIN.md`   | §11 item 10; §5.4 Load Latest; §5.2 URL behaviour                                                                              |
| `AGENTS.md`       | server tests in CI; provider harness; M2d pointer                                                                              |

## 8. Tracker mechanics

- IDs stay stable; each PR updates only the rows it closes.
- `Done` requires a test reference and the red-first commit; `Won't fix` requires a rationale.
- Summary counts are recomputed from the register (headings = rows).
- At close, narrative blocks compress to the register plus a closure appendix.

## 9. Order and dependencies

```
WP0a ─┬─ WP1 ────────────────┐
WP0c ─┘                      ├─ WP7 ─┬─ WP11
WP0b ── WP2 ── WP4 ── WP8 ───┘       ├─ WP12
        WP3                          └─ WP13
        WP5 ── WP6 ── WP10
        WP9
        WP14
        WP15
```

Merge order: WP0a → WP0c → WP1 → WP5 → WP6 → WP3 → WP0b → WP2 → WP4 → WP7 → WP8 → WP9 → WP10 → WP11 →
WP12 → WP13 → WP14 → WP15.

## 10. Risks

| Risk                                           | Mitigation                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------------ |
| Aggregate versioning raises conflict frequency | Conflicts are intended; copy names the blocked write; single-editor test |
| Save freeze feels unresponsive                 | Visible state, 20 s ceiling, unknown-outcome copy                        |
| Unique index fails on legacy duplicate bases   | Preflight + reviewed repair on staging                                   |
| Provider harness flakiness                     | Fixed store factory, fake timers, no network, small suite                |
| Supabase CI job slow/flaky                     | Path filters, `-x studio,imgproxy`, timeout; fallback measured first     |
| Batch bumps its own version                    | Explicit version threading + four-step batch test                        |
| A6 backfill mislabels existing accounts        | Backfill from `auth.users.last_sign_in_at`; null means Invited; tests    |
| Scope creep                                    | One WP per PR; unrelated fixes become new findings                       |
| N4 routing regressions                         | URL mirror + popstate tests; one documented behaviour                    |

## 11. Coverage matrix

| WP   | IDs                                 | Count  |
| ---- | ----------------------------------- | ------ |
| WP1  | W1                                  | 1      |
| WP2  | W2, W7, W10, W11                    | 4      |
| WP3  | W3                                  | 1      |
| WP4  | W4                                  | 1      |
| WP5  | A2                                  | 1      |
| WP6  | A3                                  | 1      |
| WP7  | W5, W6, W8, W9, W12, D1, D2, R4, R5 | 9      |
| WP8  | N1, N2, N3, N4, N5, D5              | 6      |
| WP9  | S1–S8                               | 8      |
| WP10 | A1, A4, A5, A6, A7, A8              | 6      |
| WP11 | D3, D4, D6, D7                      | 4      |
| WP12 | R1, R2, R3, R6                      | 4      |
| WP13 | F1–F4                               | 4      |
| WP14 | P1–P5                               | 5      |
| WP15 | X1–X4                               | 4      |
|      | **Total**                           | **59** |

## 12. Assumptions

1. The inactive account permits reactivation only; reset and role change refuse with `ACCOUNT_INACTIVE`.
2. Invite defaults to the least-privilege assignable Role (fewest Permissions, tie by catalogue order).
3. A 20-second timeout is an unknown outcome, not a failure; reload before editing.
4. Migration numbers 0018–0021 are placeholders.
5. The URL mirrors the open route with `replace`; Back is guarded when dirty.
