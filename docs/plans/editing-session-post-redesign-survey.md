---
status: active
date: 2027-01-02
---

# Editing session post-redesign survey

## Objective

Record what now exists around the editing session core after ADR-0039 phases 0–5
(`docs/plans/editing-session-controller.md`, T101–T122), where the seams and dual paths still
are, and which follow-ups are worth scheduling. The core itself is settled: one session over
one direction document, epoch-stamped effects, a diff-derived save plan, one render
controller. This survey looks **around** that core at the admin editing stack that consumes
it.

## Scope and method

- Audited scope: the admin editing stack only — `apps/admin/src/features/routes/workspace/**`,
  `features/detours/**`, `features/restrictions/**`, the admin routes API/query hooks they
  call, and the admin tests that pin them.
- Excluded: `apps/server` handlers and migrations, `packages/shared` internals beyond the
  wire/geometry functions the admin imports, the mobile app, deploy/IaC and CI configuration.
- Facts below were read from the code on branch `feat/editing-session-controller` at commit
  `dd99bc8` (2027-01-02). File sizes are line counts at that commit.
- Mode: fact inventory + observed gaps + candidate follow-ups. Not an audit report and not a
  decision record; a decision that changes an ADR still needs its own ADR update.

## The core as it stands

| Module                              | Lines | Role                                                                                                              |
| ----------------------------------- | ----: | ----------------------------------------------------------------------------------------------------------------- |
| `editing/document/types.ts`         |   190 | DirectionDocument, Detour, Restriction, StopLink, EntityId, patch types                                           |
| `editing/document/fingerprint.ts`   |   172 | Content fingerprint (excludes `id`/`version`, includes meta, polyline, stops, connections, detours, restrictions) |
| `editing/document/diff.ts`          |   163 | `diffDocuments(base, working)` → DocumentPatch                                                                    |
| `editing/document/fromWire.ts`      |   195 | Wire → document mapping (`documentFromRouteDetail`, detour/restriction fromWire)                                  |
| `editing/document/chain.ts`         |   248 | Chain path / chain connections / chain stops                                                                      |
| `editing/document/polylineIndex.ts` |    49 | Polyline projection/index helpers                                                                                 |
| `editing/session/types.ts`          |   585 | SessionState, EditingSession, intents, preview, transaction, SerializedSession                                    |
| `editing/session/reduce.ts`         |  3046 | The single reducer; all edits, history, transaction, preview, save state, draft restore                           |
| `editing/session/selectors.ts`      |   228 | Derived reads (`openSession`, `isDirty`, `focusedRestriction`, editor dirtiness, etc.)                            |
| `editing/session/effects.ts`        |    51 | Effect stamping, epoch ownership, `serializeSession`                                                              |
| `editing/sessionStore.ts`           |   109 | Zustand session store, effect-runner registry, seed/restore helpers                                               |
| `editing/plottingEditor.ts`         |    90 | Plotting view + stop/polyline/meta intents                                                                        |
| `editing/detourEditor.ts`           |   342 | Detour view/commands, UI store, editor identity                                                                   |
| `editing/detourLoop.ts`             |    81 | Effect runner for `buildDetourLoop` (snap + epoch/key guard)                                                      |
| `editing/detourValidation.ts`       |   199 | Draft validation (5 km corridor, order/degenerate refusals, loop readiness)                                       |
| `editing/restrictionEditor.ts`      |   436 | Restriction view/commands, UI store, discard prompt                                                               |
| `editing/snapRunner.ts`             |   150 | Effect runner for road snap (300 ms debounce, epoch/generation guard)                                             |
| `editing/savePlan.ts`               |   202 | `buildSavePlan(base, working, pathStopIds)`, `buildDirectionWrite`, metadata patch                                |
| `editing/scene/*`                   |   990 | Scene contract, layer stack/specs, `MapRenderController`, adapter                                                 |

Everything in `editing/` is pure or store-backed; the two network seams are effect runners
(`snapRunner`, `detourLoop`) and the save hooks.

## Surrounding systems (what sits on the core)

### 1. Plotting facade — `plotting/store.ts` (1385 lines)

- `usePlottingStore` is a **compatibility facade** over the session store plus a small view
  store (`usePlottingViewStore`). `compose()` projects the session's working document into the
  old `PlottingState` shape (`stops`, `connections`, `polyline`, `routeMeta`, `snap`,
  `selection`, `history`, `savedBaseline`, `draftDirty`, `pathStopIds`).
- It batches view + session changes (`batch()`), subscribes to both stores, and keeps
  `setState` compatible by splitting view keys from override keys.
- It owns route-open/close (`openRoute`), overview seeding (`seedFromOverview`), draft restore
  (`restoreDraft(payload, preserveBase?)`), history/undo/redo facades, and `reset`.
- Many UI components still read through this facade (about 50 files: map controllers, property
  panels, route list/header, search, POI, conflict merge, tests).
- **Boundary fact:** the session store is the only writer of the direction document;
  `importBoundary.test.ts` forbids UI code from importing `dispatchSession` /
  `resetSessionStore` or the session store/reducer directly, and forbids the deleted legacy
  modules and deleted layer toolkit.

### 2. Editor adapters and UI state

- **Restriction editor** (`editing/restrictionEditor.ts` + `features/restrictions/**`):
  session preview drives the draft; `useRestrictionUiStore` keeps `active`, `scopeDetourId`,
  `saving`, `discardPrompt`, `pendingAction`.
- **Detour editor** (`editing/detourEditor.ts` + `features/detours/**`): transaction + preview
  detour draft drive the view; `useDetourUiStore` keeps `saving`, `deleted`, `draftOffer`,
  `hiddenDetourIds`, `snapDistanceMeters`, `editorId`.
- **Save hooks:** `features/detours/useDetourSave.ts` (296 lines) and
  `features/restrictions/useRestrictionSave.ts` (150 lines) validate the live draft, call the
  existing create/update endpoints, and apply the saved row through `markDetourSaved` /
  `markRestrictionSaved`.
- **Draft persistence hooks:**
  - `features/detours/useDetourDraftPersistence.ts` + `detourDraft.ts` (168 lines): per-Account,
    per-Direction detour slot; payload is the full `SerializedSession`; restore reprojects
    anchors onto the live polyline (5 km corridor) and reopens a transaction.
  - `features/restrictions/useRestrictionDraftPersistence.ts` + `restrictionDraft.ts` (158
    lines): sessionStorage slot keyed by route + direction; also seeds the session from the
    loaded route detail and re-seeds on cache updates.
- **Main draft persistence:** `RouteWorkspaceProvider` writes `DraftPayload` (schema version
  3, 24 h TTL, ~500 ms debounce) to `localStorage` under
  `komyuter.draft.{userId}.{routeId}.{directionId}`; the payload carries both the legacy
  plotting shape and `session?: SerializedSession`.

### 3. Save Cycle — `workspace/saveCycle/**` (883 lines)

- `SaveCycle` (`cycle.ts`, 540 lines) owns the base versions, seed key and metadata version.
  `save()` builds a plan from `diffDocuments(base, working)` and runs the halves in order:
  detour → restriction → direction → metadata.
- Outcome envelope: `{ status: saved|adopted|refused|conflict|superseded|deleted, reason?,
applied, next? }`. `applied` records what already persisted on any ending.
- `documents.ts` (125 lines) still has a fallback `documentsFromStore` for when no session is
  open; the provider's `documents()` uses the session's base/working/pathStopIds when one is.
- Direction persistence is still the full `PUT /directions/:id` replace
  (`replaceDirection` / `saveDirection`); metadata uses a partial patch
  (`updateRoute`). The computed `DocumentPatch` currently selects which halves run, not a
  partial wire write (see T120).
- Conflict handling still lives in the provider: `beginResolution`, merge helpers, resolver
  state, `loadLatest`; the cycle calls `resolveConflict()` as a port.
- Child halves call the save hooks; after a child `ok` the cycle re-diffs the document pair and
  refuses `child-save-failed` if that entity class is still pending (audit fix 2027-01-02).

### 4. Provider glue — `RouteWorkspaceProvider.tsx` (1663 lines)

The provider is the integration layer and the largest remaining concentration of logic:

- Route/detail loading and seeding (`seedSessionDocument`, `useRouteDetailSeed`, metadata
  baseline sync).
- Draft lifecycle: debounced writer, draft offers/restore/discard, cross-route restore epoch
  guard, `applyDraft` (restores legacy payload + session half + cycle base).
- Navigation guards: dirty state (session + detour draft), route-switch confirmation, URL
  mirroring, back/forward, `beforeunload`, in-app navigation interception.
- Save orchestration: `saveDeps` wiring cycle to mutations/hooks, `saveAll`, outcome mapping
  (`applySaveOutcome`), `applySavedDirection`, metadata effect, conflict resolution UI state.
- Workspace context value for `RouteWorkspace`, columns, header, action bar, panels.
- It subscribes to `usePlottingStore` and updates the cycle's base from `state.savedBaseline`
  on every store change (now consistent with the session base version after the audit fix,
  but still a coupling point).

### 5. Routing / precedence layer — `plotting/routing.ts` (395 lines)

- `SessionSnapshot` collects live flags from the plotting facade, detour editor/UI, and
  restriction editor/UI.
- Pure decisions: `activeEditor`, `mapClickRoute`, `escapeAction`, `undoTarget` /
  `redoTarget`, `isSessionDirty`, `isSessionSaving`; commands route clicks, Esc, undo/redo,
  open/close editors, reset.
- Consumed by `RouteWorkspace`, `RouteMap`, `PlotActionBar`, `RouteHeader`, `PropertiesPanel`,
  `RouteList`, `MapSceneHost`, tests.
- This is where "which editor is live" is still assembled from stores rather than read from
  session state directly (the session derives it from `armedTool` / `focused` / `transaction`,
  while routing reads the adapter views and UI stores).

### 6. Map scene

- `MapRenderController` (`editing/scene/controller.ts`, 300 lines) owns the declared layer
  stack, creates/recreates sources after style reloads, applies data only on revision change,
  and runs the draft fade animation. `adapter.ts` (298 lines) maps the session/scene state to
  scene features; `layerStack.ts` / `layerSpecs.ts` declare committed and preview sources.
- Route, detour and restriction lines draw through this controller via `MapSceneHost`.
- **Still separate:** `RouteOverviewLayer.tsx` and `conflict/ConflictCompare.tsx` still call
  `useDrawWhenReady` directly (the overview layer keeps its own fade/teardown, as recorded in
  the plan).

### 7. Wire/API and query layer

- `features/routes/routesApi.ts`: route CRUD, direction create/replace, snap preview, detour
  list/create/update/delete, restriction list/create/update/deactivate.
- `features/routes/useRouteQueries.ts`: React Query hooks for those endpoints
  (`useSaveDirectionMutation`, `useReplaceDirectionMutation`, `useCreateDetourMutation`,
  `useUpdateDetourMutation`, `useDeleteDetourMutation`, `useCreateRestrictionMutation`,
  `useUpdateRestrictionMutation`, `useDeactivateRestrictionMutation`, etc.).
- `useDetourSave` / `useRestrictionSave` call these mutations directly; the Save Cycle receives
  `persistDirection` / `persistMetadata` as ports.

### 8. Persistence families

Three client storage families coexist:

| Family            | Key                                                                                       | Storage                         | Payload                                                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Main draft        | `komyuter.draft.{userId}.{routeId}.{directionId}` + index `komyuter.draft-index.{userId}` | localStorage                    | Legacy `DraftPayload` (schema v3, stops/polyline/connections/history/meta/base) + optional `session: SerializedSession`; 24 h TTL |
| Detour draft      | `komyuter.detour-draft.*` (per user/direction, and per saved detour)                      | localStorage via `lib/draft.ts` | `SerializedSession`                                                                                                               |
| Restriction draft | `komyuter.restriction-draft.{routeId}.{directionId}`                                      | sessionStorage                  | Small `SavedRestrictionDraft` (indices, kind, note, target ids)                                                                   |

`SerializedSession` currently carries document id, base version/fingerprint, working document,
selection, preview, pathStopIds — **not** transaction, armedTool or focus, so a restored preview
does not by itself reopen its editor; the detour/restriction draft slots do that separately.

## Runtime flows

```mermaid
flowchart LR
  UI[UI components] -->|intents via adapters| AD[detourEditor / restrictionEditor / plottingEditor]
  UI -->|reads| FACADE[usePlottingStore facade]
  AD --> SESSION[sessionStore / reduce]
  SESSION -->|effects| RUNNERS[snapRunner / detourLoop]
  SESSION --> FACADE
  FACADE --> UI
  FACADE --> SCENE[MapRenderController adapter]
  SCENE --> MAP[MapLibre layers]
```

```mermaid
flowchart TD
  SAVE[Save button / Ctrl+S] --> PROVIDER[saveAll]
  PROVIDER --> CYCLE[SaveCycle.save]
  CYCLE -->|buildSavePlan diffDocuments| PLAN[plan: detour, restriction, direction, meta]
  PLAN --> DETOUR[useDetourSave]
  PLAN --> RESTR[useRestrictionSave]
  PLAN --> DIR[replaceDirection / saveDirection]
  PLAN --> META[updateRoute patch]
  DETOUR -->|markDetourSaved + version| SESSION
  RESTR -->|markRestrictionSaved + version| SESSION
  DIR -->|applySavedDirection| PROVIDER
  META -->|applyMetadataEffect| PROVIDER
  PROVIDER -->|applySaveOutcome| UI
```

## Invariants currently enforced

- **Single writer:** only the session reducer mutates the direction document; UI imports are
  checked by `importBoundary.test.ts`.
- **Epoch ownership:** async effects/results carry the session epoch; stale loop/snap/save
  results are dropped. Restriction saves also capture document id + epoch (audit fix).
- **Base identity:** a draft is adopted only when its `baseFingerprint` matches the live base;
  child saves carry the new direction version into both session and cycle base.
- **Save planning from state:** `buildSavePlan` diffs base → working; save halves are chosen by
  the plan, not by editor dirty flags.
- **Scene path:** route/detour/restriction lines render through `MapRenderController` and its
  adapter; the layer stack order is declared once.
- **Validation before write:** detour drafts validate corridor/order/degenerate/loop readiness;
  direction writes validate geometry and path/stop order through shared geometry rules.

## Gaps and dual paths observed

1. **Committed child changes without an open dirty editor cannot be saved.** `SaveCycle`
   detects `plan.hasDetourChanges` / `hasRestrictionChanges`, but the child hooks return `ok`
   when their editor is absent/clean; the cycle now refuses `child-save-failed` instead of
   silently marking clean. This is safe but a dead end for a committed detour/restriction or
   `DeleteDetour` left in the working document. The Phase 3/4 per-entity bridge
   (`markDetourSaved` / `markRestrictionSaved`) is still load-bearing.

2. **A second, unreachable save/draft/Escape machine lives in the reducer.** `SaveState`,
   `SaveRequested`/`SaveResult`, `persistDraft`/`clearDraft`/`save` effects,
   `Escape`/`confirmDiscardTransaction`/`escapeUnhandled` have no production runner (only
   `snapRunner` and `detourLoop` register runners). The live paths are `SaveCycle`, the
   provider draft writer, and `plotting/routing.ts`. Tests exercise the reducer machine
   directly, which makes two sources of truth.

3. **Draft persistence is split across three shapes and three slots.** Main draft carries a
   legacy plotting payload plus an optional session half; detour drafts are full session
   serializations; restriction drafts are a bespoke small record. `RestoreLegacyDraft` still
   reconstructs a lossy document before `RestoreSessionDraft` overwrites it (the
   `preserveBase` fix only protects the matching-base case). `SerializedSession` lacks
   transaction/UI state, so preview restore depends on the separate draft slots to reopen
   editors.

4. **The save plan is diff-derived but the wire write is still full replace.** Direction saves
   send the complete direction (`PUT /directions/:id`); detours/restrictions use their own
   endpoints per entity. Metadata uses a partial patch. The optional T120 batch `PATCH`
   endpoint is the missing half if payload size or field-level conflict granularity matters.

5. **"Which editor is live" is still assembled in two places.** The session derives it from
   `armedTool`/`focused`/`transaction`; `plotting/routing.ts` rebuilds `SessionSnapshot` from
   the plotting facade, detour editor/UI store and restriction editor/UI store, and drives
   map clicks, Esc, undo/redo and reset. The two have not diverged in tests, but they are
   parallel derivations.

6. **`RouteWorkspaceProvider` is a 1663-line integration hub.** Draft lifecycle, navigation
   guards, URL sync, conflict resolution, save outcome mapping, metadata sync and context
   wiring all live in one component. Its cycle-base subscription (`cycle.update` from
   `state.savedBaseline` on every store change) is the seam that produced the stale-version
   bug fixed in the audit and remains easy to regress.

7. **Two map pipelines remain.** `MapRenderController` serves route/detour/restriction lines;
   `RouteOverviewLayer` and `ConflictCompare` still use `useDrawWhenReady` directly. This is
   recorded as intentional in the plan, but it is still two render paths to reason about.

8. **`reduce.ts` is a 3046-line gravity well.** It is sectioned by domain, but every new
   intent lands in one file; review and ownership are getting expensive.

9. **Documentation drift.** `AGENTS.md` ("Editing is mid-migration (strangler)") still lists
   `detourStore`, `detourPreviewStore`, `plottingStore` and the interim
   `workspace/session/` as live; `docs/ROADMAP.md` candidate 5 still says plotting and detour
   UI remain. On this branch phases 0–5 are implemented (T120 remains optional) and the plan
   checkboxes are ticked.

10. **Integration coverage is thin at the provider seam.** The hermetic suite is strong on
    reducers/adapters/save-cycle rules (109 files / 1017 tests), but the provider paths
    `applyDraft` → `restoreDraft` → `restoreSessionDraft`, detour-only save, and
    `child-save-failed` are not covered end-to-end at the provider level.

## Candidate follow-ups

These are candidates, not commitments. They overlap with existing ROADMAP architecture-review
items #6 (child-write protocol) and #9 (storage seam), and with optional T120.

| Candidate                                            | Value                                                                | Cost / risk                                                              | Notes                                                                                                                                                                       |
| ---------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Make child saves diff-driven                      | Removes the committed-change dead end and the per-entity mark bridge | Medium                                                                   | Child halves persist from `plan.detours` / `plan.restrictions` rather than the open editor view; then the `child-save-failed` guard becomes a safety net, not a normal path |
| B. Delete the dead reducer save/draft/Escape machine | One save/draft machine; smaller reducer                              | Low                                                                      | Remove `SaveState`, `SaveRequested`/`SaveResult`, unused effects and intents, plus their direct tests; keep what is live                                                    |
| C. Unify draft persistence on one session payload    | One shape, one restore path, safer reload                            | Medium                                                                   | Collapse legacy `DraftPayload` (or keep a read-only migration); decide whether `SerializedSession` carries transaction/UI state so preview restore reopens editors          |
| D. Decompose the provider                            | Smaller integration surface, easier tests                            | Medium                                                                   | Extract draft lifecycle, navigation guard, save adapter and conflict resolution modules behind the existing ports                                                           |
| E. Session-owned routing precedence                  | Removes parallel derivation                                          | Medium                                                                   | Derive `SessionSnapshot`/routing decisions from session state (or move them into the session/selectors layer) and delete the duplicate flags                                |
| F. One scene path for overview/conflict              | One render contract                                                  | Low–Medium                                                               | Either adopt `MapRenderController` or document the overview/conflict path as a separate contract with its own tests                                                         |
| G. Split `reduce.ts` by domain                       | Reviewable reducer                                                   | Low–Medium                                                               | Stops / detours / restrictions / preview / draft / history modules with shared helpers                                                                                      |
| H. Provider-level integration tests                  | Protects the seams most likely to regress                            | Low                                                                      | Add jsdom tests for restore-through-provider, detour-only save, child-save-failed                                                                                           |
| I. Refresh migration docs                            | Removes stale guidance                                               | Low                                                                      | Update `AGENTS.md` editing bullet and ROADMAP candidate 5 wording                                                                                                           |
| J. T120 batch `PATCH` endpoint                       | Smaller writes, field-level conflicts                                | Medium–High (server + contract + ADR-0020 amendment + integration tests) | Defer until scale or collaboration needs it; client patch seam already exists                                                                                               |

Suggested order if this is scheduled: **A → B → C → H**, then E/D/G, with F and J
opportunistic. A and B remove the sharpest edges without changing wire contracts; C makes
reload semantics single-path; H locks those in.

## Open questions

- Should committed detour/restriction edits be persisted immediately at commit, or stay
  document-only until the universal Save (which needs candidate A to work)?
- Does preview restore need to reopen the detour/restriction editor automatically, or is the
  explicit draft offer in `DetourGroup` / restriction restore hook the intended UX?
- Is the overview/conflict map path intentionally separate (performance/teardown reasons) or
  should it converge on `MapRenderController`?
- Is field-level conflict resolution (T120) needed before ADR-0027 dataset publish, or is
  direction-level conflict acceptable until then?
- Should `docs/plans/editing-session-controller.md` be frozen as `completed` once the
  optional T120 is either scheduled or explicitly deferred?
