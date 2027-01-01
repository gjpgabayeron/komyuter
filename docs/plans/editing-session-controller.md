---
status: active
date: 2027-01-01
---

# Editing session controller implementation plan

## Objective

Give the admin one module that owns "which editor is live" across the plotting, detour,
detour-preview and restriction stores — opening and closing transitions, map-click routing,
Esc order, undo/redo routing, save gating and session reset — and give the map renderers one
layer toolkit that owns source/layer creation, data application, stacking order and unmount
cleanup. This follows `docs/ROADMAP.md` "Worth exploring" #5 and the 2027-01-01 audit
(`docs/audits/2027-01-01-editing-session-state-machine-audit.md`, findings ES-1 … ES-8). The
behaviour the admin sees changes only where the audit found it wrong (toolbar undo while a
detour is open, undo hotkeys in Restrictions mode, Esc in the restriction editor, branch
switches leaving the restriction editor open). The work is split in two parts: the map and
polyline rendering foundation first (it is independent), then the session controller.

## Scope and non-scope

- In scope, part 1: `apps/admin/src/lib/mapLayers.ts` and its four consumers
  (`RouteLines.tsx`, `DetourLayer.tsx`, `RestrictionLayer.tsx` for the layer lifecycle only),
  new `apps/admin/src/tests/mapLayers.test.ts`.
- In scope, part 2: new `apps/admin/src/features/routes/workspace/session/` module and its
  tests; migration of `RouteWorkspace.tsx`, `RouteMap.tsx`, `PlotActionBar.tsx`,
  `RouteHeader.tsx` (`BranchSwitcher`), `RouteWorkspaceProvider.tsx` (route-switch effect and
  `showSave`), `apps/admin/src/features/auth/clientState.ts`.
- Non-scope: the stores' own reducers and history semantics (unchanged), `saveCycle/`,
  `useDetourSave` / `useRestrictionSave`, the overview layer's own fade/teardown
  (`RouteOverviewLayer.tsx` keeps it), `RouteLines`' fade-in/fade-out animation (kept, only
  its layer creation/cleanup moves to the toolkit), server code, other pages.

## Approach summary

**Part 1 — layer toolkit.** `mapLayers.ts` keeps `useDrawWhenReady` as the low-level
ready/style-reload primitive and gains a declarative layer group on top of it:
`useLayerGroup(map, group)` takes `{ sources, layers, deps, signature, apply, enabled }`,
creates the GeoJSON sources and line layers it declares, applies data only when the signature
changed, removes its own layers and sources on unmount, and re-asserts the canonical stacking
order after every ensure. `MAP_LAYER_ORDER` is one exported bottom→top list (route lines, then
detour lines, then restriction bands), applied by `applyLayerOrder(map)` which moves only the
layers that exist. `DetourLayer`'s `styledata` `moveLayer` hack and its hand-written cleanup
effect disappear; `RouteLines` keeps its fade state machine but declares its layers through
the group.

**Part 2 — session controller.** `features/routes/workspace/session/` is a plain-TypeScript
module with a thin React hook:

- `snapshot.ts`: `SessionSnapshot` (the live flags of the four stores) + `readSessionSnapshot()`
  and the pure decisions — `activeEditor(s)` (`restriction | detour | plotting | none`),
  `mapClickRoute(s)`, `escapeAction(ctx)` (ordered: child dialog → form field → restriction
  editor → detour stop selection → detour close → search → close route → clear focus),
  `undoTarget(s)` / `redoTarget(s)` (`restriction` → none per `docs/ADMIN.md` §5.4; `detour`;
  `plotting`; blocked while any store saves), `isSessionDirty(s)`, `isSessionSaving(s)`.
- `commands.ts`: the transitions that write stores — `openDetourNew`, `openDetourEdit`
  (leaves the restriction editor through `requestExit` first and clears the plotting
  selection), `closeDetour`, `enterRestrictions`, `exitRestrictions`, `startNewRestriction`,
  `requestSelectRestriction`, `undoEditing`, `redoEditing`, `runEscape`, `closeAllEditors`
  (route switch), `resetEditingSession` (sign-out).
- `hooks.ts`: `useEditingSession()` — subscribes to the minimal primitives of the four stores
  and returns `{ activeEditor, saving, dirty, canUndo, canRedo, undo, redo }`.
- `index.ts`: public interface.

Consumers call the controller instead of reaching into stores: the map click handler asks
`mapClickRoute`, the page asks `runEscape` / `undoEditing` / `redoEditing`, the toolbar reads
`canUndo`/`canRedo` and the mode buttons call the controller commands, the header's branch
switcher calls `openDetourEdit`/`openDetourNew`/`closeDetour`, the provider calls
`closeAllEditors` and `isSessionDirty`, and sign-out calls `resetEditingSession`.

## Phases and tasks

### Phase 1: Map and polyline rendering foundation

Entry criteria: audit recorded (ES-7).

Exit criteria: the layer toolkit exists with a fake-map unit suite; `DetourLayer` no longer
moves layers in a `styledata` listener; every layer group removes its layers/sources on
unmount; stacking order comes from `MAP_LAYER_ORDER`.

- [x] T001 Add `MAP_LAYER_ORDER` and `applyLayerOrder` to `apps/admin/src/lib/mapLayers.ts`
- [x] T002 Add `useLayerGroup` (declarative sources/layers/apply/cleanup) built on `useDrawWhenReady`
- [x] T003 Migrate `RouteLines.tsx` to the layer group, keeping its fade-in/fade-out state machine
- [x] T004 Migrate `DetourLayer.tsx` to the layer group; delete the `moveLayer` hack and the bespoke cleanup effect
- [x] T005 Migrate `RestrictionLayer.tsx` layer lifecycle to the layer group
- [x] T006 Add fake-map unit suite `apps/admin/src/tests/mapLayers.test.ts`

### Phase 2: Editing session controller

Entry criteria: Phase 1 green; audit findings ES-1 … ES-6, ES-8 accepted.

Exit criteria: the controller module exists with pure + store-backed tests; no consumer
re-derives "which editor is live" or routes undo/redo/Esc on its own; ES-1, ES-2, ES-3, ES-5
fixed and pinned by tests.

- [x] T007 Add `session/snapshot.ts` with `SessionSnapshot`, `readSessionSnapshot` and the pure decisions
- [x] T008 Add `session/commands.ts` with the store transitions
- [x] T009 Add `session/hooks.ts` (`useEditingSession`) and `session/index.ts`
- [x] T010 Migrate `RouteWorkspace.tsx`: hotkeys, Esc chain, toolbar undo/redo, save disabled state
- [x] T011 Migrate `PlotActionBar.tsx`: undo/redo readiness from the controller, mode buttons through commands
- [x] T012 Migrate `RouteMap.tsx`: click routing via `mapClickRoute`, `canDrag` via `activeEditor`, preview CTA via `openDetourEdit`
- [x] T013 Migrate `RouteHeader.tsx` `BranchSwitcher` to the controller commands (leaves the restriction editor first)
- [x] T014 Migrate `RouteWorkspaceProvider.tsx`: route switch via `closeAllEditors`, `showSave` via `isSessionDirty`
- [x] T015 Migrate `clientState.ts` to `resetEditingSession`
- [x] T016 Add `apps/admin/src/tests/editing-session.test.ts` (pure routing + store transitions, ES-1 … ES-5, ES-8)
- [x] T017 Add the defect class to `docs/audits/classes.md`; update `docs/ADMIN.md` §5.4 if the Esc order text needs it
- [x] T018 Record progress and verification in this plan; re-audit the findings closed

## Dependencies and blockers

- None external. `RouteOverviewLayer` deliberately stays on `useDrawWhenReady` with its own
  fade/teardown; it is not migrated in this plan.
- `docs/ROADMAP.md` "Worth exploring" #5 is the originating item; `docs/ADMIN.md` §5.2/§5.4 is
  the documented behaviour the controller must match.

## Risks

| Risk                                                                                       | Likelihood | Mitigation                                                                                                                          |
| ------------------------------------------------------------------------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Layer toolkit changes the draw timing of `useDrawWhenReady` and reintroduces the idle loop | Low        | Keep `useDrawWhenReady` untouched underneath; signature gating stays its job; fake-map test asserts apply-once per signature        |
| Unmount cleanup removes layers a sibling group still owns                                  | Low        | Each group declares only the layers/sources it creates; cleanup filters to owned ids                                                |
| `applyLayerOrder` fights the overview fade's paint-only `styledata` churn                  | Low        | Order is re-asserted only after an ensure (layer creation / style reload), never on paint events                                    |
| Controller hooks change render timing in the workspace                                     | Medium     | `useEditingSession` subscribes to primitives only; commands use `getState()`; full admin suite + harness tests run after migration  |
| Migrating `RouteMap` click routing alters vertex picking                                   | Medium     | `mapClickRoute` returns the same precedence; existing `restriction-geometry` / `restrictionRail` tests plus new tests cover picking |
| Branch-switch change alters the dirty detour confirm flow                                  | Low        | The controller keeps `request`/confirm in `RouteHeader`; only the store transitions move                                            |

## Rollout and rollback

No deployment change; admin SPA only. Rollback is reverting the branch's commits (the audit
and plan documents stay as the record). The branch is not merged to `dev` without approval.

## Verification and definition of done

- `corepack pnpm --filter admin test` green, including the new `mapLayers.test.ts` and
  `editing-session.test.ts`.
- `corepack pnpm --filter admin exec tsc --noEmit` exit 0.
- `corepack pnpm lint` and `corepack pnpm format:check` green at root.
- Audit findings ES-1, ES-2, ES-3, ES-5 closed by tests; ES-4, ES-6, ES-7 addressed by the
  module; ES-8 closed by the new suites.

## Progress

- 2027-01-01: branch `feat/editing-session-controller` created from `dev` at `2b580b9`; audit
  report `docs/audits/2027-01-01-editing-session-state-machine-audit.md` written; this plan
  written. Baseline admin suite: 95 files / 884 tests passed; admin `tsc --noEmit` exit 0.
- 2027-01-01: Phase 1 code landed (T001–T005): `MAP_LAYER_ORDER`, `applyLayerOrder` and
  `useLayerGroup` in `lib/mapLayers.ts`; `RouteLines`, `DetourLayer` (moveLayer hack and
  bespoke cleanup removed) and `RestrictionLayer` migrated. Admin `tsc --noEmit` exit 0.
- 2027-01-01: T006 added (`apps/admin/src/tests/mapLayers.test.ts`, 8 tests, fake MapLibre
  map). `useDrawWhenReady` gained a missing-layer check in `tick` so a disabled or externally
  removed layer group re-ensures on the next tick.
- 2027-01-01: Phase 2 landed (T007–T018): `features/routes/workspace/session/`
  (`snapshot.ts`, `commands.ts`, `hooks.ts`, `index.ts`); `restrictionStore.requestExit` takes
  an `after` callback and `detourStore.reset()` added; `RouteWorkspace`, `RouteMap`,
  `PlotActionBar`, `RouteHeader`, `RouteWorkspaceProvider` and `clientState` migrated;
  `apps/admin/src/tests/editing-session.test.ts` (33 tests); `docs/ADMIN.md` §5.4 and
  `docs/audits/classes.md` updated; audit report marked SOUND with the fixes recorded.
- 2027-01-01 verification: `corepack pnpm --filter admin test` 97 files / 925 tests passed
  (exit 0); `corepack pnpm --filter admin exec tsc --noEmit` exit 0; eslint on changed files
  0 errors (1 pre-existing react-refresh warning). Branch not merged to `dev`.
