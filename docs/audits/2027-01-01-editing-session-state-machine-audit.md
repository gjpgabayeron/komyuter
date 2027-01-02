---
status: completed
date: 2027-01-01
---

# Editing session state machine audit

> **Overall result: SOUND**
> Findings: 0 open — 3 medium, 3 low and 1 test found, all closed by the
> fixes recorded at the end of this report.
>
> **Superseded (2027-01-02, ADR-0039, plan `editing-session-controller` T117/T119/T121):** the
> interim session controller audited here and every store it routed (`plottingStore`,
> `detourStore`, `detourPreviewStore`, `restrictionStore`) are deleted; the editing core
> (`features/routes/workspace/editing/`) owns the direction document, the session reducer, the
> history and the editor precedence, with the plotting module a facade over it. The findings stay
> closed; the suites (`editing-session-core.test.ts`, `restriction-editor.test.ts`,
> `detour-editor.test.ts`, `mapRenderController.test.ts`, `importBoundary.test.ts`) now pin the
> transitions and the import seam.

```text
High   wrong data, wrong authorization, wrong money formula, or data loss or
       corruption reachable by a normal workflow.
Medium a workflow that gets stuck, silently no-ops, or reports success for
       something that did not happen; recoverable by reloading.
Low    a reasoning defect with a narrow trigger, cosmetic, or a latent hazard.
Test   the suite is green but a real transition is unasserted.
```

## Audit scope and method

- Machine(s) audited: the **editing session** — "which editor is live" across the plotting,
  detour, detour-preview and restriction stores, and every consumer that writes those stores to
  change it (map click routing, Esc order, undo/redo routing, save gating, session reset).
  Implicit state machine: four stores with overlapping live flags, no owner of the transitions
  between them.
- Audit unit: the cross-store transitions only. The internals of each store (plotting history,
  detour loop rebuild, restriction discard prompt, save hooks) are unchanged and stay outside.
- Boundary — included: `apps/admin/src/pages/RouteWorkspace.tsx`,
  `apps/admin/src/features/routes/RouteMap.tsx`,
  `apps/admin/src/features/routes/PlotActionBar.tsx`,
  `apps/admin/src/features/routes/workspace/RouteWorkspaceProvider.tsx` (route-switch effect,
  `showSave`, save gating), `apps/admin/src/app/RouteHeader.tsx` (`BranchSwitcher`),
  `apps/admin/src/features/detours/DetourLayer.tsx`,
  `apps/admin/src/features/restrictions/RestrictionLayer.tsx`,
  `apps/admin/src/features/auth/clientState.ts`,
  `apps/admin/src/lib/mapLayers.ts` and its four consumers (`RouteLines.tsx`,
  `DetourLayer.tsx`, `RestrictionLayer.tsx`, `RouteOverviewLayer.tsx`).
- Boundary — excluded: the four stores' own reducers, `useDetourSave` / `useRestrictionSave`,
  `saveCycle/`, server code, other pages.
- External dependencies: MapLibre map instance and its `styledata` / `load` / `idle` events,
  React Query caches, `dialogOwnsKeyboard`, the workspace bridge.
- Source-of-truth hierarchy used: `docs/ROADMAP.md` (Worth exploring #5), `docs/ADMIN.md`
  §4.3 / §5.2 / §5.4, ADR-0008, ADR-0020, ADR-0035 → tests → code patterns.
- Mode: C — Audit + Document + Fix.
- Evidence commands run: `corepack pnpm --filter admin test` (baseline, 95 files / 884 tests
  passed), `corepack pnpm --filter admin exec tsc --noEmit` (exit 0),
  `corepack pnpm exec eslint <changed files>` (0 errors). `git status --short` at entry: clean
  at `2b580b9` on `dev`.
- Verification baseline (Mode C): admin suite green before any change; the new
  `editing-session.test.ts` and `mapLayers.test.ts` suites added by the fix pass; admin `tsc`
  exit 0; root `format:check` and `lint` green.
- Searched: the included files in full, their tests, the four stores' public actions.
- Not searched: the stores' internals beyond their live flags, server handlers, other pages.

## Reconstructed state machine

### Which editor is live (as found)

```mermaid
stateDiagram-v2
    [*] --> None
    None --> Plotting: routeId set / addStop, select
    Plotting --> Detour: detourStore.openEdit / openNew (BranchSwitcher, preview CTA)
    Detour --> Plotting: detourStore.close (BranchSwitcher, Esc, save)
    Plotting --> Restriction: restrictionStore.enter(detourId)
    Detour --> Restriction: restrictionStore.enter(editDetourId)
    Restriction --> Plotting: restrictionStore.exit (Plot mode button, discard prompt)
    Restriction --> Detour: restrictionStore.exit (Plot mode button)
    Plotting --> None: plotting.openRoute(null) (Esc, leave confirm)
    Detour --> None: detourStore.close then openRoute(null)
    Restriction --> None: restrictionStore.exit then openRoute(null)
    None --> Focus: setFocusedRouteId
    Focus --> None: clear focus (Esc)
    Focus --> Plotting: openRoute
```

There is no state that names the live editor: each consumer re-derives it from a different
subset of the four stores, and the transitions are written directly by the header, the page,
the map, the toolbar and the provider. The transition table below is the machine as the code
implements it today.

| #   | From        | Event                        | Guard / action as found                                                                               | Next state        | Evidence                                          |
| --- | ----------- | ---------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------- |
| 1   | any         | map click                    | saving → ignore; restriction editing → pick vertex; detour open → detour click; else route add/clear  | unchanged         | `RouteMap.tsx:180-215`                            |
| 2   | any         | mod+z / mod+shift+z          | dialog open → ignore; detour open → detour undo; else plotting undo (restriction editing not checked) | unchanged         | `RouteWorkspace.tsx:143-167`                      |
| 3   | any         | toolbar undo/redo            | always plotting undo/redo                                                                             | unchanged         | `RouteWorkspace.tsx:380-386`, `PlotActionBar.tsx` |
| 4   | any         | Esc                          | dialog → field → detour stop selection → detour close → search → close route → clear focus            | unchanged         | `RouteWorkspace.tsx:172-199`                      |
| 5   | detour open | BranchSwitcher main/open/new | touched → confirm; then `close()` / `openEdit` / `openNew`; restriction editor not consulted          | Detour / Plotting | `RouteHeader.tsx:180-240`                         |
| 6   | any         | route switch                 | provider effect closes detour, hides preview, exits restriction                                       | None              | `RouteWorkspaceProvider.tsx:345-400`              |
| 7   | any         | sign-out                     | plotting.reset, detour.close, restriction.reset                                                       | None              | `clientState.ts:1-23`                             |

## Findings

### ES-1 — Toolbar undo/redo targets the hidden route draft while a detour is open (Medium)

- Deciding code: `apps/admin/src/pages/RouteWorkspace.tsx:380-386` passes
  `onUndo={() => usePlottingStore.getState().undo()}` to `PlotActionBar`;
  `apps/admin/src/features/routes/PlotActionBar.tsx:300-320` derives `undoReady` from the
  plotting history only.
- Trigger: 1) open a route, edit a stop (plotting history has an entry); 2) open a detour and
  move its entry point (detour history has an entry); 3) click the toolbar Undo button.
- Expected: the detour edit is undone, as with `mod+z` (finding row 2, which routes to the
  detour store while the detour editor is open).
- Actual: the base route's hidden draft is undone and the detour edit stays; the enabled state
  of both buttons also follows the plotting history, so the button can be enabled while the
  detour has nothing to undo, and disabled while it does.
- Impact: wrong-target undo reachable by the normal workflow; recoverable with redo, so
  Medium.

### ES-2 — Undo/redo hotkeys are live during restriction editing and ignore child saves (Medium)

- Deciding code: `apps/admin/src/pages/RouteWorkspace.tsx:143-167` — the `mod+z` / `mod+shift+z`
  handlers check `dialogOwnsKeyboard`, `hasRoute` and `saving` (plotting only), then call
  `plotting.undo()` when the detour is closed. `restrictionEditing`, `restrictionSaving` and
  `detourSaving` are not consulted.
- Trigger: 1) open a route with one stop edit in history; 2) enter Restrictions mode; 3) press
  `mod+z`.
- Expected: nothing happens. `docs/ADMIN.md` §5.4 states undo/redo remain disabled in
  Restrictions mode, and `PlotActionBar` disables its buttons in that mode.
- Actual: the route's plotting draft is undone behind the restriction panel.
- Also: with a detour save or restriction save in flight, the hotkey still fires and reverts
  the draft the save is about to commit.
- Impact: wrong-target edit, recoverable with redo; Medium.

### ES-3 — Esc in the restriction editor falls through to the leave-confirm path (Medium)

- Deciding code: `apps/admin/src/pages/RouteWorkspace.tsx:172-199` — the Esc chain handles a
  child dialog, a form field, the detour editor, the search overlay, `requestCloseEdit()` and
  the focus state. `restrictionStore.editing` has no branch.
- Trigger: 1) open a route; 2) enter Restrictions mode and change the range; 3) press Esc.
- Expected: the restriction editor leaves through its own guard (`requestExit`), which raises
  the restriction discard prompt when the range is dirty and returns to Plot mode.
- Actual: the leave-route confirmation opens (or the route closes when nothing is dirty),
  discarding the restriction edit through the route switch instead of the restriction store's
  discard prompt.
- Impact: the documented Esc order is wrong for one editor and a dirty restriction draft skips
  its own confirmation; recoverable, so Medium.

### ES-4 — No module owns "which editor is live"; the precedence is re-derived in six places (Low)

- Deciding code: `RouteMap.tsx:180-215` (click precedence), `RouteWorkspace.tsx:100-199`
  (effects, hotkeys, Esc), `PlotActionBar.tsx:230-320` (mode lock, tool labels, undo ready),
  `DetourLayer.tsx:60-90` and `RestrictionLayer.tsx:110-140` (click guards), `RouteMap.tsx`
  `canDrag`, `RouteWorkspaceProvider.tsx` (`showSave`).
- Trigger: add a fifth editor (or change the precedence) and every one of those sites must be
  edited in step; the three findings above are each one site that drifted.
- Impact: structural hazard; Low.

### ES-5 — Branch transitions do not guard or close the restriction editor (Low)

- Deciding code: `apps/admin/src/app/RouteHeader.tsx:180-240` — `BranchSwitcher.execute()`
  closes, opens or creates a detour without consulting `restrictionStore`; the provider's
  route-switch effect (`RouteWorkspaceProvider.tsx:345-400`) is the only place that calls
  `restriction.exit()`.
- Trigger: 1) open a route, enter Restrictions mode on the main branch with a dirty range; 2) use the branch switcher to open or create an alternative route.
- Expected: the branch transition leaves the restriction editor through its discard guard,
  as a route switch does.
- Actual: the detour editor opens while `restrictionStore.editing` stays true, so the
  restriction panel keeps editing against the scope it entered with; the operator is in two
  editors at once and only the later Plot/Restrictions mode toggle resolves it.
- Impact: stuck/confusing editor state, recoverable by reload or by leaving restrictions;
  Low (the restriction save still carries its own `detour_id`, so no wrong write was found).
- Same shape at `RouteMap.tsx` preview Edit CTA, which repeats the open sequence inline.

### ES-6 — Sign-out resets three stores three different ways (Low)

- Deciding code: `apps/admin/src/features/auth/clientState.ts:1-23` — `plotting.reset()`,
  `detourStore.close()`, `restrictionStore.reset()`.
- Trigger: hide a detour, sign out, sign in: `hiddenDetourIds` survives because `close()` keeps
  it (deliberate for route switches), while every other detour field is cleared.
- Expected: one named reset for the session, with the view preference either kept on purpose
  or cleared on purpose.
- Impact: latent; Low.

### ES-7 — Map layer lifecycle is duplicated; only one of four layers cleans up (Low)

- Deciding code: `apps/admin/src/lib/mapLayers.ts:1-181` (`useDrawWhenReady` offs its listeners
  but removes nothing); `DetourLayer.tsx` has its own unmount cleanup effect and a `styledata`
  listener that calls `map.moveLayer('detour-line')` to stay above the route lines;
  `RouteLines.tsx`, `RestrictionLayer.tsx` and `RouteOverviewLayer.tsx` each repeat the
  ensure/signature/apply dance and none of them removes its layers or sources on unmount.
- Trigger: any remount of a layer component on a map that outlives it (for example a workspace
  route switch that unmounts `DetourLayer`) leaves the other layers' sources and layers behind
  with stale data, and the stacking order depends on ensure order rather than on a declared
  order.
- Impact: latent leak and order hazard; Low.

### ES-8 — The cross-store transitions are unasserted (Test)

- No test asserts undo/redo routing while a detour is open (ES-1) or while the restriction
  editor is active (ES-2); none asserts Esc in the restriction editor (ES-3); none asserts a
  branch transition with a dirty restriction editor (ES-5). The suite is green with all four
  behaviours as found.

## Coverage and limitations

- Not verifiable: none blocking. ES-5 was reasoned from the code; the restriction store's
  `detourId` still scopes the eventual write, so it was graded Low rather than High.
- Inferred intent: `docs/ADMIN.md` §5.4 ("undo/redo remain disabled in that mode") is taken as
  the intended rule for ES-2.
- Commands not run: root `corepack pnpm typecheck` (blocked by the pnpm version guard); admin
  `tsc --noEmit` ran instead.
- Audit date: 2027-01-01

## Fixes and verification (Mode C)

Implemented on branch `feat/editing-session-controller` per
`docs/plans/editing-session-controller.md`:

- ES-1 � `PlotActionBar` no longer takes undo/redo callbacks; both the bar
  buttons and the `mod+z` / `mod+shift+z` hotkeys go through
  `features/routes/workspace/session`, whose `undoTarget` reads the live
  editor and whose readiness (`useEditingSession`) follows the same store.
  Pinned by `apps/admin/src/tests/editing-session.test.ts` ("undo/redo routing
  across the stores", "toolbar undo readiness follows the live editor").
- ES-2 � `undoTarget` returns `none` while the restriction editor is active
  or any of the three stores is saving. Pinned by the same suites.
- ES-3 � `escapeAction` places the restriction editor after child-dialog and
  form-field guards and before the detour; `runEscape` calls
  `restrictionStore.requestExit()` (dirty range raises the discard prompt).
  Pinned by "Esc in the restriction editor".
- ES-4 � precedence, map-click routing, Esc order, undo/redo routing, save
  gating and reset live in one module
  (`features/routes/workspace/session/{snapshot,commands,hooks,index}.ts`);
  `RouteWorkspace`, `RouteMap`, `PlotActionBar`, `RouteHeader`,
  `RouteWorkspaceProvider` and `clientState` call it instead of re-deriving.
- ES-5 � `openDetourEdit` / `openDetourNew` leave the restriction editor
  through `leaveRestrictionEditor` (discard prompt when dirty, refused while a
  restriction save is in flight); the header branch switcher and the preview CTA
  both use them. Pinned by "branch transitions guard the restriction editor".
- ES-6 � `detourStore.reset()` clears the view preferences too and
  `resetEditingSession()` is the single sign-out reset (used by
  `clearClientState`). Pinned by "clears the detour view preferences on a
  sign-out reset".
- ES-7 � `lib/mapLayers.ts` gained `MAP_LAYER_ORDER`, `applyLayerOrder`
  and `useLayerGroup`; `RouteLines`, `DetourLayer` and `RestrictionLayer`
  declare their sources/layers through it, the `styledata` `moveLayer` hack
  and DetourLayer's bespoke cleanup are gone, and every group removes its layers
  and sources on unmount. Pinned by `apps/admin/src/tests/mapLayers.test.ts`.
- ES-8 � the new suites (33 + 8 tests) assert the transitions above.

Verification: `corepack pnpm --filter admin test` 97 files / 925 tests passed;
`corepack pnpm --filter admin exec tsc --noEmit` exit 0; eslint on the changed
files 0 errors (1 pre-existing react-refresh warning in the provider).
