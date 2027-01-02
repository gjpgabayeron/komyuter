---
status: active
date: 2027-01-01
---

# Editing session controller implementation plan

## Objective

Give the admin one module that owns "which editor is live" across the plotting, detour,
detour-preview and restriction stores â€” opening and closing transitions, map-click routing,
Esc order, undo/redo routing, save gating and session reset â€” and give the map renderers one
layer toolkit that owns source/layer creation, data application, stacking order and unmount
cleanup. This follows `docs/ROADMAP.md` "Worth exploring" #5 and the 2027-01-01 audit
(`docs/audits/2027-01-01-editing-session-state-machine-audit.md`, findings ES-1 â€¦ ES-8). The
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

**Part 1 â€” layer toolkit.** `mapLayers.ts` keeps `useDrawWhenReady` as the low-level
ready/style-reload primitive and gains a declarative layer group on top of it:
`useLayerGroup(map, group)` takes `{ sources, layers, deps, signature, apply, enabled }`,
creates the GeoJSON sources and line layers it declares, applies data only when the signature
changed, removes its own layers and sources on unmount, and re-asserts the canonical stacking
order after every ensure. `MAP_LAYER_ORDER` is one exported bottomâ†’top list (route lines, then
detour lines, then restriction bands), applied by `applyLayerOrder(map)` which moves only the
layers that exist. `DetourLayer`'s `styledata` `moveLayer` hack and its hand-written cleanup
effect disappear; `RouteLines` keeps its fade state machine but declares its layers through
the group.

**Part 2 â€” session controller.** `features/routes/workspace/session/` is a plain-TypeScript
module with a thin React hook:

- `snapshot.ts`: `SessionSnapshot` (the live flags of the four stores) + `readSessionSnapshot()`
  and the pure decisions â€” `activeEditor(s)` (`restriction | detour | plotting | none`),
  `mapClickRoute(s)`, `escapeAction(ctx)` (ordered: child dialog â†’ form field â†’ restriction
  editor â†’ detour stop selection â†’ detour close â†’ search â†’ close route â†’ clear focus),
  `undoTarget(s)` / `redoTarget(s)` (`restriction` â†’ none per `docs/ADMIN.md` Â§5.4; `detour`;
  `plotting`; blocked while any store saves), `isSessionDirty(s)`, `isSessionSaving(s)`.
- `commands.ts`: the transitions that write stores â€” `openDetourNew`, `openDetourEdit`
  (leaves the restriction editor through `requestExit` first and clears the plotting
  selection), `closeDetour`, `enterRestrictions`, `exitRestrictions`, `startNewRestriction`,
  `requestSelectRestriction`, `undoEditing`, `redoEditing`, `runEscape`, `closeAllEditors`
  (route switch), `resetEditingSession` (sign-out).
- `hooks.ts`: `useEditingSession()` â€” subscribes to the minimal primitives of the four stores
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

Entry criteria: Phase 1 green; audit findings ES-1 â€¦ ES-6, ES-8 accepted.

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
- [x] T016 Add `apps/admin/src/tests/editing-session.test.ts` (pure routing + store transitions, ES-1 â€¦ ES-5, ES-8)
- [x] T017 Add the defect class to `docs/audits/classes.md`; update `docs/ADMIN.md` Â§5.4 if the Esc order text needs it
- [x] T018 Record progress and verification in this plan; re-audit the findings closed

## Dependencies and blockers

- None external. `RouteOverviewLayer` deliberately stays on `useDrawWhenReady` with its own
  fade/teardown; it is not migrated in this plan.
- `docs/ROADMAP.md` "Worth exploring" #5 is the originating item; `docs/ADMIN.md` Â§5.2/Â§5.4 is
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
- 2027-01-01: Phase 1 code landed (T001â€“T005): `MAP_LAYER_ORDER`, `applyLayerOrder` and
  `useLayerGroup` in `lib/mapLayers.ts`; `RouteLines`, `DetourLayer` (moveLayer hack and
  bespoke cleanup removed) and `RestrictionLayer` migrated. Admin `tsc --noEmit` exit 0.
- 2027-01-01: T006 added (`apps/admin/src/tests/mapLayers.test.ts`, 8 tests, fake MapLibre
  map). `useDrawWhenReady` gained a missing-layer check in `tick` so a disabled or externally
  removed layer group re-ensures on the next tick.
- 2027-01-01: Phase 2 landed (T007â€“T018): `features/routes/workspace/session/`
  (`snapshot.ts`, `commands.ts`, `hooks.ts`, `index.ts`); `restrictionStore.requestExit` takes
  an `after` callback and `detourStore.reset()` added; `RouteWorkspace`, `RouteMap`,
  `PlotActionBar`, `RouteHeader`, `RouteWorkspaceProvider` and `clientState` migrated;
  `apps/admin/src/tests/editing-session.test.ts` (33 tests); `docs/ADMIN.md` Â§5.4 and
  `docs/audits/classes.md` updated; audit report marked SOUND with the fixes recorded.
- 2027-01-01 verification: `corepack pnpm --filter admin test` 97 files / 925 tests passed
  (exit 0); `corepack pnpm --filter admin exec tsc --noEmit` exit 0; eslint on changed files
  0 errors (1 pre-existing react-refresh warning). Branch not merged to `dev`.

---

# From-scratch redesign (strangler) â€” appended 2027-01-01

The two parts above are the **interim** delivery: they closed the audit findings and gave the
map renderers one layer lifecycle, but the four stores still own editing state, two histories
remain, and the map is still drawn by React components. This section is the redesign that
replaces them one feature at a time. The decision is recorded in
`docs/adr/0039-editing-session-and-document-model.md`.

## Objective

Give the admin one editing session over one direction document, written only by a pure
reducer, with one history, derived dirty, effects that carry session ownership, a save that is
the difference between base and working, and a map drawn by one non-React render controller
from committed and preview sources. Keep the wire contract, the shared geometry rules, the
save order and the admin's visible behaviour; migrate one feature at a time and delete the old
store only at parity.

## Scope and non-scope

- In scope: the new core under `apps/admin/src/features/routes/workspace/editing/`
  (`document/`, `session/`, `scene/`), its tests, the migration of the restriction, detour and
  plotting editors onto it, the map render controller and layer stack, and the deletion of the
  old stores, session controller and layer components at the end of each phase.
- Non-scope: wire contract changes, shared geometry rules, save order (detour â†’ restriction â†’
  direction â†’ metadata), overview fade and the conflict comparison dialog, live
  collaboration, an offline outbox, and symbol-layer stops (current dataset is 6 routes / 12
  directions / 194 stops; HTML markers stay).

## Approach summary

Strangler: phases 0â€“1 change nothing visible (pure modules and a render controller running
alongside the existing layer components behind a per-source flag); phases 2â€“4 move one editor
at a time (restriction â†’ detour â†’ plotting) onto the session reducer with the old store alive
until parity tests pass, then delete it; phase 5 removes the old controller and adds an
import-boundary check. The patch (`diffDocuments`) is the save seam; a batch `PATCH` endpoint
is allowed by backend policy but comes after phase 4 and is optional.

## Phases and tasks

### Phase 0: Pure foundations (no visible change)

Entry criteria: ADR-0039 accepted.

Exit criteria: `editing/document`, `editing/session` and `editing/scene` exist as pure modules
with node tests; nothing in the UI imports them yet; the existing 97-file suite is unchanged
and green.

- [x] T101 Document model types â€” `editing/document/types.ts` (`Polyline`, `EntityId`,
      `StopLink`, `Detour`, `DetourStop`, `Restriction`, `RouteMeta`, `DirectionDocument`,
      `DocumentPatch`)
- [x] T102 `polylineIndex(polyline)` â€” cumulative metres and bbox, memoized by object identity
      â€” `editing/document/polylineIndex.ts`
- [x] T103 `documentFingerprint(document)` â€” canonical, version-independent content hash â€”
      `editing/document/fingerprint.ts`
- [x] T104 `diffDocuments(base, working)` â€” creates/updates/deletes per entity kind plus
      direction and meta changes â€” `editing/document/diff.ts`
- [x] T105 `EditingSession` state types and `reduce(state, intent)` for the restrictions
      editor (open/close, begin/cancel/commit transaction, range/kind/note/active, undo/redo,
      Escape, save result with epoch) â€” `editing/session/{types,reduce}.ts`
- [x] T106 Effect shape, epoch stamping and stale-result check â€” `editing/session/effects.ts`
- [x] T107 Layer stack declaration (`kind` committed/preview, source, priority) and
      `Scene`/`SceneInput`/`buildScene` types â€” `editing/scene/{layerStack,scene}.ts`
- [x] T108 Node tests for the document model â€” `apps/admin/src/tests/editing-document.test.ts`
- [x] T109 Node tests for the reducer, effects and scene â€” `apps/admin/src/tests/editing-session-core.test.ts`
- [x] T110 Verify admin suite and `tsc`; record progress here

### Phase 1: Rendering foundation

Entry criteria: Phase 0 green.

Exit criteria: `MapRenderController` draws from `buildScene`; an adapter feeds it from the
current stores; route lines, restriction bands and detour lines are drawn by the controller
with parity on the fake map; the old layer components are deleted. The temporary scene adapter
stays until Phase 4 replaces its inputs with the editing session (it bridges the old stores).

- [x] T111 `MapRenderController` (scene diff, one rAF flush, style-epoch manager) â€”
      `editing/scene/controller.ts`
- [x] T112 Scene adapter from the current stores + parity tests against `mapLayers.test.ts`
- [x] T113 Migrate route lines â†’ restriction bands â†’ detour lines; remove `RouteLines`,
      `DetourLayer` layer lifecycle, `RestrictionLayer` layer lifecycle and the old `useLayerGroup`
      path for them

### Phase 2: Session for the restriction editor

Entry criteria: Phase 1 green; restriction parity tests written.

Exit criteria: the restriction editor reads session selectors and dispatches intents; discard
prompt is a UI over transaction rollback; `restrictionStore` is deleted; undo inside
restrictions works.

- [x] T114 Restriction editor adapter (store â†” session intents) and parity tests
- [x] T115 Migrate `RestrictionLayer` markers/click, `RestrictionPanel`, `RestrictionList`,
      `RouteWorkspace` mode toggle; delete `restrictionStore` and `useRestrictionDraftPersistence`
      as a separate store

### Phase 3: Session for the detour editor

Entry criteria: Phase 2 green.

Exit criteria: detour editing is a transaction on the same document and history; loop rebuild
and snapping are effects with epoch ownership; draft persistence uses session serialization;
`detourStore` and `detourPreviewStore` are deleted.

- [x] T116 Detour transaction intents (anchors, waypoints, label/instructions, swap, delete)
      and loop/snap effects
- [x] T117 Migrate `DetourLayer`, `RouteMap` detour markers, `DetourGroup`, `RouteHeader`
      branch switcher, `useDetourSave`; delete the two detour stores

### Phase 4: Session for plotting and route editing

Entry criteria: Phase 3 green.

Exit criteria: stops, polyline, snap and route meta are intents on the session; snap preview
is a preview source; SaveCycle consumes `diffDocuments(base, working)`; `plottingStore` is
deleted; drafts persist `{ documentId, baseVersion, baseFingerprint, working, selection }`.

- [x] T118 Plotting intents (stops, chain, polyline, meta, snap) + drag pipeline
- [x] T119 Migrate `RouteMap`, `PropertiesPanel`, `PlotActionBar`, `RouteWorkspaceProvider`
      save adapter to the patch; delete `plottingStore` and the old `session/` controller
- [ ] T120 Optional: batch `PATCH` direction endpoint behind the patch seam (shared contract,
      server handler, ADR-0020 amendment, integration tests)

### Phase 5: Cleanup and guardrails

Entry criteria: Phases 2â€“4 green.

Exit criteria: old stores, controller and layer components are gone; harness tests drive the
reducer and the render controller; an import-boundary check forbids UI code from importing
store mutators; docs updated.

- [x] T121 Delete the remaining old modules and `MAP_LAYER_ORDER`; import-boundary check
- [x] T122 Update `docs/ADMIN.md`, `docs/audits/classes.md`; close the audit findings as
      superseded

## Dependencies and blockers

- ADR-0039 records the decision; this plan tracks the work.
- No external blocker. Local Postgres is not running in the dev environment (`.env`
  `DATABASE_URL` points at `localhost:54322`); scale is taken from the seeded production
  baseline (6 routes / 12 directions / 194 stops) and the thesis ceiling (25 routes), so
  symbol-layer stops are deferred.
- Backend changes are permitted, which is what makes T120 possible later.

## Risks

| Risk                                                             | Likelihood | Mitigation                                                                                                                              |
| ---------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Two implementations diverge during migration                     | Medium     | Each phase exits only when the old module is deleted and parity tests pass; the adapter is temporary and deleted with the old component |
| Reducer discipline erodes (direct store writes)                  | Medium     | Phase 5 import-boundary check; during migration the new modules are imported only by the adapter                                        |
| Fingerprint rejects a valid draft after a harmless server change | Low        | Fingerprint covers content only, not `version`; base version stays a separate draft field                                               |
| History memory grows with document size                          | Low        | Immutable documents with structural sharing; cap 50; coalesce drag/text entries                                                         |
| Render controller breaks style reload or fades                   | Medium     | Style-epoch manager owns re-creation; fades stay paint-only; fake-map parity tests before deleting old components                       |
| Undo semantics change (survives save) confuse operators          | Low        | Matches standard explicit-save editors and today's in-memory-per-session behaviour; documented in `docs/ADMIN.md`                       |

## Rollout and rollback

No deployment change; admin SPA only, behind the existing wire contract. Rollback is reverting
the phase's commits; each phase leaves the admin on either the old or the new path, never a
mix. The branch is not merged to `dev` without approval.

## Verification and definition of done

- Every phase: `corepack pnpm --filter admin test` green, `corepack pnpm --filter admin exec
tsc --noEmit` exit 0, root `lint` and `format:check` green, progress recorded here.
- Phase 0: pure node tests cover `polylineIndex`, `documentFingerprint`, `diffDocuments`,
  the restriction reducer (transactions, undo/redo, Escape, epoch), effects and the scene
  types; the existing suite still reports 97 files / 925 tests.
- Migration phases: parity tests per migrated feature and the old module deleted in the same
  phase.
- Done when `docs/ROADMAP.md` "Worth exploring" #5 is satisfied by the session model and the
  old stores no longer exist.

## Progress

- 2027-01-01: ADR-0039 written; this section appended. Phase 0 started.
- 2027-01-01: Phase 0 landed (T101â€“T110) â€” `apps/admin/src/features/routes/workspace/editing/`
  with `document/` (types, `polylineIndex`, `documentFingerprint`, `diffDocuments`),
  `session/` (state types, `reduce` for the restriction editor, selectors, effects with
  epoch stamping) and `scene/` (`LAYER_STACK`, `buildScene` contract). Two node suites added:
  `editing-document.test.ts` (11 tests) and `editing-session-core.test.ts` (21 tests). Admin
  suite: 99 files / 957 tests passed (exit 0); admin `tsc --noEmit` exit 0; eslint on the new
  files 0 errors; prettier clean. Nothing in the UI imports the new modules yet; the four
  stores, wire contract and save order are untouched.
- 2027-01-01: Phase 1 landed (T111â€“T113) â€” `editing/scene/` gained `layerSpecs.ts` (the
  declared stack with its MapLibre specs), `controller.ts` (`MapRenderController`: declared
  sources/layers, style-epoch re-creation, reference-revision dirty check, one flush per
  frame, draft-line fade-in/crossfade-out outside the ensure cycle, dispose cleanup, injectable
  scheduler/fades) and `adapter.ts` (`buildRouteScene`, the temporary bridge from the current
  store/query fields). `MapSceneHost` hosts the controller inside `RouteMap`; `RouteLines.tsx`
  and `DetourLayer.tsx` are deleted (the detour-line click handler moved into the host), and
  `RestrictionLayer` keeps only its endpoint markers and click target. Two node suites added:
  `mapRenderController.test.ts` (9 tests, fake map) and `routeSceneAdapter.test.ts` (9 tests).
  Known quirk preserved: the old `DetourLayer` was mounted only while the editor was open, so
  its saved-detour branch never rendered; the adapter emits only the live draft loop exactly
  as before and Phase 3 owns the fix. Admin suite: 101 files / 975 tests passed (exit 0);
  `tsc --noEmit` exit 0; eslint 0 errors; prettier clean.

- 2027-01-01: Phase 2 landed (T114-T115) - the restriction editor now runs on the editing
  session: `editing/session` gained `lastError`, `pendingRange` and the
  `PickRestrictionVertex` / `BeginRestrictionRerange` / `MoveRestrictionEndpoint` /
  `SetRestrictionError` / `SyncRestriction` / `MarkRestrictionSaved` intents; new
  `editing/sessionStore.ts` (zustand over `reduce`), `editing/restrictionEditor.ts`
  (view selector + commands, discard prompt as UI over transaction rollback) and
  `editing/document/fromWire.ts` (route detail to document). `restrictionStore.ts` and its
  test deleted; `restrictionDraft.ts`, `useRestrictionDraftPersistence.ts`,
  `useRestrictionSave.ts`, `RestrictionPanel`, `RestrictionList`, `RestrictionLayer`,
  `RouteMap`, `MapSceneHost`, `PlotActionBar`, `RouteWorkspace`,
  `RouteWorkspaceProvider`, the interim session controller and `clientState` migrated. New
  `tests/restriction-editor.test.ts` (21 parity tests) and the restriction tests rewritten
  onto the adapter. Admin suite: 101 files / 980 tests passed (exit 0); tsc exit 0; eslint 0
  errors (1 pre-existing react-refresh warning); prettier clean.

- 2027-01-01: Phase 3 T116 landed - detour editing on the editing session core: `session/types.ts`
  gained `DetourAnchor`, `DetourLoopState`, `DetourDraft`, `DetourRefusal`,
  `DetourStopPatch`, `PreviewState.detourDraft`, preview-carrying `HistoryEntry` and the
  detour intents; `reduce.ts` gained the detour transaction handlers (begin new/existing, map
  click anchors/waypoints, swap, anchor drag, stop add/move/remove, text fields, active,
  loop-built with epoch + key match, commit, cancel, delete), preview-aware history and
  `buildDetourLoop` effects; `selectors.ts` gained `detourDraftKey`, `previewKey` and
  `emptyPreview`; new `editing/detourLoop.ts` (effect runner, injectable snapper, epoch
  stamping) and `editing/detourEditor.ts` (view + commands). New `tests/detour-editor.test.ts`
  (12 tests). Admin suite: 102 files / 992 tests passed (exit 0); tsc exit 0; eslint 0 errors;
  prettier clean. T117 (UI migration and deletion of `detourStore` / `detourPreviewStore`)
  not started.

- 2027-01-01: Phase 3 T117 in progress - added `editing/detourValidation.ts` (`validateDetourDraft` with the old `validateSave` messages and payload) and `tests/detour-validation.test.ts` (6 tests); admin suite green. The UI migration (DetourGroup, DetourStopGroup, useDetourSave, RouteMap detour markers, RouteHeader branch switcher, provider, draft persistence) and the deletion of `detourStore` / `detourPreviewStore` are next.
- 2027-01-01: Phase 3 T117 landed - the detour editor runs on the editing session:
  `session/types.ts` gained `MarkDetourSaved`, `RestoreDetourDraft`, `DetourKeepAsNew`,
  `SetSessionError` and a `preview` field on `SerializedSession`; `reduce.ts` gained the
  detour save/restore/keep-as-new handlers and `stepHistory` restores the transaction's
  start preview (undo inside a detour transaction no longer closes the editor);
  `selectors.ts` gained `detourDraftContentKey` (dirty is authored content only, parity
  with the old `isPristine`) and `detourEditor.ts` gained `useDetourUiStore` (saving,
  deleted, draft offer, hidden lines, snap readout, per-editor identity), the save/close
  commands and a store-level effect runner (registered by `detourLoop.ts`) so undo, redo
  and cancel rebuild a pending loop. `features/detours/detourDraft.ts` persists
  `serializeSession` (working copy + base fingerprint + preview) and restores by
  re-projecting the anchors onto the live polyline; `features/detours/detourPreview.ts`
  replaces the preview store; `useDetourSave` validates through `validateDetourDraft`,
  builds the edit patch from the baseline document detour and commits the saved detour
  into the session (`MarkDetourSaved`); `DetourGroup`, `DetourStopGroup`, `RouteMap`,
  `MapSceneHost` (saved detour lines now render through the adapter — the Phase 1 quirk is
  fixed), `PlotActionBar`, `PropertiesPanel`, `RouteList`, `RouteHeader`, `RestrictionLayer`,
  `RouteWorkspace`, `RouteWorkspaceProvider` and `workspace/session/{snapshot,hooks,commands}`
  read the session. `detourStore.ts`, `detourPreviewStore.ts` and `target.ts` are deleted.
  Tests: `detour-store.test.ts` replaced by `detour-session.test.ts` (11 tests);
  `detour-describe`, `detourSaveOwnership`, `detourDraftClear`, `attribution-detour`,
  `geometry-parity`, `detourPreview`, `editing-session`, `navigationGuards`, `versioning`,
  `auth-hardening`, `workspaceHarness` and `routeSceneAdapter` rewritten onto the session.
  Admin suite: 103 files / 971 tests passed (exit 0); `tsc --noEmit` exit 0; eslint 0
  errors (1 pre-existing react-refresh warning); prettier clean. T118 next.
- 2027-01-01: Phase 4 T118 in progress - the plotting intents landed on the editing
  session: `session/types.ts` gained `StopPatch`, `AddStop`, `InsertStopAfter`,
  `UpdateStop`, `MoveStop`, `ReorderStop`, `RemoveStop`, `SetPolyline`, `SetRouteMeta`
  and `SetSnapState`; `reduce.ts` implements them as history entries (text and drag
  coalesced per field, the old `reorderStop` insert-before semantics, snap status
  transient); `editing/plottingEditor.ts` exposes the view and commands;
  `tests/editing-plotting.test.ts` (6 tests). Still on `plottingStore`: the UI and the
  drag pipeline (T119). Admin suite: 104 files / 977 tests passed; tsc 0; eslint 0
  errors; prettier clean.
- 2027-01-02: Phase 4 T119 in progress - the save plan now comes from the documents:
  `editing/savePlan.ts` (`buildSavePlan`, `buildDirectionWrite`, `metaPatch`,
  `directionLabel`) replaces `validateDirectionSave` / `routeMetaPatch` inside
  `SaveCycle.save()`, keeping the refusal codes, the detour → restriction → direction →
  meta order and the metadata adopt branch; `SaveCycleDeps` gained `documents()`, and
  `saveCycle/documents.ts` (`documentsFromStore`) is the temporary bridge that reads the
  direction/stops/meta halves from the plotting store (with `baseMeta` as the metadata
  baseline) and the detour/restriction halves from the session. `tests/editing-save-plan.test.ts`
  (7 tests) covers the plan, the refusals and the bridge; `save-cycle.test.ts` and
  `detourSaveOwnership.test.tsx` harnesses supply `documents`. Admin suite: 105 files /
  985 tests passed; tsc 0; eslint 0 errors; prettier clean. Still on `plottingStore`: the
  plotting UI and drag pipeline, the session draft persistence and the deletion of
  `plottingStore` + the interim `session/` controller.
- 2027-01-02: Phase 4 T119 - the plotting draft now persists the session serialization:
  `DraftPayload.session` carries `SerializedSession` (schema version 3, legacy slots read
  back with `null`), the provider writes it with each autosave and `applyDraft` restores
  it through the new `RestoreSessionDraft` intent (adopted only on a matching document id
  and base fingerprint, refused over an open transaction, undoable back to the server
  document). `tests/editing-session-draft.test.ts` (5 tests) covers the reducer; the
  `draft.test.ts` round-trip covers the slot. Admin suite: 106 files / 991 tests passed;

- 2027-01-02: Phase 4 T118 - the stop chain is part of the document model:
  `document/types.ts` gained `connections: StopConnection[]`;
  `editing/document/chain.ts` wraps the keyed graph helpers (`chainConnections`,
  `chainPath`, `chainStopIds`, `chainStops`, `rewireChain`, `linkStops`,
  `unlinkStop`); fingerprint, diff, `fromWire`, the save plan and
  `saveCycle/documents.ts` read and write the chain (the saved stop order is the
  chain's main path); `tests/editing-chain.test.ts` (6 tests).
- 2027-01-02: Phase 4 T118 - road-snap and plotting chain intents: `PlaceStop`
  (mid-route flank insertion, loop-close heuristic, custom-chain append),
  `SetStopLinks`, `ReplaceStops`, `CaptureBaseline`, `RequestSnap`/`SnapResult`
  (generation + epoch ownership, merge into the owning edit, straight-line
  fallback never commits), `UpdateStop` location + drag coalescing, chain-aware
  `RemoveStop`/`ReorderStop`; `session.snap` carries polyline/distance/warning/
  generation/stopIds and `session.pathStopIds` the path association;
  `editing/snapRunner.ts` debounces the network call and registers as a session
  effect runner (`sessionStore` now holds a runner set);
  `tests/editing-plotting-session.test.ts` (16 tests). Admin suite: 108 files /
  1013 tests passed; tsc 0; eslint 0 errors; prettier clean. T119 next.
- 2027-01-02: Phase 4 T119 - the plotting UI runs on the session: `plotting/store.ts`
  is a facade over `editing/sessionStore` (`lib/plottingStore.ts` deleted; the interim
  `workspace/session/` controller replaced by `workspace/plotting/{types,routing,index}`);
  `RouteMap`, `PropertiesPanel`, `PlotActionBar` and `RouteWorkspaceProvider` translate
  every action into session intents, the save plan diffs the session documents and the
  adopted direction (RA-34) adopts the server document into the session. Admin suite:
  108 files / 1013 tests passed; tsc 0; eslint 0 errors; prettier clean. Phase 5 (T121)
  next.
- 2027-01-02: Phase 5 T121 - `MAP_LAYER_ORDER`, `applyLayerOrder`'s default order and
  `useLayerGroup` are deleted from `lib/mapLayers.ts`; `applyLayerOrder` now lives in
  `editing/scene/layerStack.ts` and takes the controller's declared order (the overview and
  conflict layers keep the low-level draw primitives, per the plan's non-scope).
  `tests/scene-layer-order.test.ts` replaces the old `mapLayers.test.ts` ordering/group
  cases. `sessionStore` exposes `restoreSessionDraft` and `adoptServerDocument` commands and
  `restrictionEditor` exposes the edit/range commands so the provider and the restriction
  draft no longer import `dispatchSession`; `tests/importBoundary.test.ts` fails on any UI
  import of the session mutators, the session store/reducer or a legacy store module.
- 2027-01-02: Phase 5 T122 - `docs/ADMIN.md` describes the editing session, the plotting
  facade and the snap/history seams; `docs/audits/classes.md` updates the map-layer row to
  the render controller and adds the import-boundary row; the editing-session and
  plotting-store audits are closed as superseded by ADR-0039. Admin suite: 109 files / 1009 tests passed; tsc 0; eslint 0 errors; prettier clean. T120 remains optional.

## Handoff prompt (paste to the next agent)

```text
Continue the editing-session migration on branch feat/editing-session-controller (do not merge to dev without approval).

Read first, in this order:
1. AGENTS.md — the "Editing is mid-migration (strangler)" bullet.
2. docs/adr/0039-editing-session-and-document-model.md — the decision.
3. docs/plans/editing-session-controller.md — the plan, the task list (T101–T122) and the progress log; the "From-scratch redesign (strangler)" section is the phase map.

Current state: Phase 0–2 are done; Phase 3 T116 is done and T117 is partly done (detourValidation.ts + tests only). The editing core is apps/admin/src/features/routes/workspace/editing/: document/ (DirectionDocument, fingerprint, diff, fromWire, polylineIndex), session/ (types, reduce, selectors, effects), sessionStore.ts, restrictionEditor.ts, detourEditor.ts, detourLoop.ts, detourValidation.ts, scene/ (layerStack, layerSpecs, scene, controller, adapter). restrictionStore.ts is deleted. detourStore.ts and detourPreviewStore.ts still exist and the detour UI still runs on them; plotting still runs on plottingStore.ts and the interim features/routes/workspace/session/ controller routes the remaining stores.

Your task: finish T117 — migrate the detour UI and persistence onto detourEditor / detourLoop / validateDetourDraft (DetourGroup, DetourStopGroup, RouteMap detour markers and click routing, RouteHeader branch switcher, useDetourSave, RouteWorkspaceProvider, MapSceneHost, PlotActionBar, RouteWorkspace, PropertiesPanel, RouteList, RestrictionLayer's detour reads, workspace/session/{snapshot,hooks,commands}), move detour draft persistence to session serialization, delete detourStore.ts and detourPreviewStore.ts, and rewrite the detour test files (detour-store, detourDraftClear, detourSaveOwnership, detourPreview, detour-describe, attribution-detour, geometry-parity, versioning, navigationGuards, workspaceHarness, auth-hardening, editing-session). Then Phase 4 (plotting on the session; the save plan from diffDocuments(base, working); drafts persist SerializedSession), then Phase 5 (delete the interim controller and the old stores, add the import-boundary check, close the audit findings as superseded). T120 (optional batch PATCH endpoint) is allowed — backend changes are permitted.

Gates for every step: corepack pnpm --filter admin exec tsc --noEmit exit 0; corepack pnpm --filter admin test green (103 files / 998 tests at the handoff); corepack pnpm exec eslint <changed files> 0 errors; corepack pnpm format:check clean; update the plan checkboxes and Progress log; commit conventional messages on the branch; do not merge to dev without approval.

Watch out for: parity with the old store semantics preserved in reduce.ts and detourValidation.ts (5 km corridor, order/degenerate refusals, coalesced text edits, loop keys + epoch ownership); the saved-detour line branch that never rendered (Phase 1 quirk noted in the plan); resetRestrictionEditor(clearSaving) parity; MapRenderController + adapter.ts are the only map layer path for route/detour/restriction lines (RouteOverviewLayer and ConflictCompare still use useDrawWhenReady).
```
