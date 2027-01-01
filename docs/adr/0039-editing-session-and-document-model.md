# ADR-0039: One editing session over one direction document (DECIDED)

- **Status**: DECIDED — implementation in progress (Phase 0 landed; phases are tracked in
  `docs/plans/editing-session-controller.md`)
- **Date**: 2027-01-01
- **Related**: `docs/ROADMAP.md` "Worth exploring" #5, `docs/audits/2027-01-01-editing-session-state-machine-audit.md`,
  `docs/adr/0020-concurrent-plotting-safety.md`, `docs/adr/0036-shared-geometry-rules.md`,
  `docs/adr/0037-one-wire-contract.md`, `docs/adr/0038-operation-contracts.md`

## Context

Editing state grew feature by feature into four independent stores (plotting, detour, detour
preview, restriction), each with its own flags, draft and history. "Which editor is live" was
re-derived by every consumer, undo/redo had two histories to route between, dirty was a set of
flags, and map layers were React components each running their own MapLibre lifecycle. The
2027-01-01 audit recorded the drift this produced (ES-1…ES-8); the session controller branch
that closed it is a routing layer over the same four stores, not an owner of state.

The next work is maintenance editing of plotted routes — a jeepney route can change and the
plotter must update the existing polyline, stops, detours and restrictions immediately — plus
possibly new geometry and new entity kinds. That work multiplies every place that knows about
editors, so the boundaries need to be decided once.

## Decision

1. **One editing session per open direction.** The session holds the working copy of the
   direction document, the base snapshot it started from, one history, the armed tool, the
   focused entity, the selection, preview state, snap state and save state. It is written only
   by a pure reducer (`reduce(state, intent) → { state, effects }`). "Which editor is live" is
   derived from the armed tool, the focused entity and the open transaction — no consumer
   computes a precedence chain.
2. **One direction document is the editing unit.** `DirectionDocument` holds the route meta,
   the base polyline, the ordered stop chain, the detours and the restrictions as immutable
   value objects with stable entity ids (`server` or `local`). Derived geometry (polyline
   index, detour loop, restriction range geometry) is memoized outside the values by object
   identity, so a change is a reference change.
3. **Sub-editors are transactions, not sibling stores.** Entering detour or restriction
   editing opens a transaction on the same working document and the same history. Cancel rolls
   back to the transaction start (the discard prompt is UI over that rollback); save commits.
   There is no second history, so there is no undo/redo routing.
4. **Dirty is derived, never flagged.** `documentFingerprint(working) !== base.fingerprint`
   is the single answer for draft persistence, leave guards and save enablement. History
   survives a save within the session (undo past the saved state makes the document dirty
   again) and is lost on close/reload, which is standard explicit-save editor behaviour.
5. **Effects are data, and the runner stamps ownership.** The reducer returns effects
   (`persistDraft`, `save`, `snap`, `fit`, `confirmDiscardTransaction`); one runner executes
   them and stamps the session epoch on every request. A result whose epoch is not the current
   epoch is dropped in the reducer rather than by per-hook ownership checks.
6. **A save is the difference between base and working.** `diffDocuments(base, working)`
   produces a `DocumentPatch` (creates, updates, deletes per entity kind, plus direction and
   meta changes). The existing ordered save plan (detour → restriction → direction → metadata,
   version threading, ADR-0020) executes that patch; a new child entity is a new plan step,
   not a new hook. Because backend changes are allowed, a batch patch endpoint may later
   replace the per-entity calls without changing the patch.
7. **The map is drawn by one render controller, not by React layer components.** A pure
   `buildScene(input)` produces committed and preview sources keyed by source id, each with a
   revision array of the contributing object references; dirty detection is reference
   comparison, not a JSON signature. Previews (connecting line, snap candidate, draft loop,
   dragged ghost, conflict candidate) live in their own sources and never enter the document
   or history. Layer order is declared in one stack with a committed/preview kind and a
   priority; a style-epoch manager recreates the stack after a style reload.
8. **View state is separate from editing state.** Basemap style, opacity, layer visibility,
   hover, camera and fade flags live in a view store and are never in history, drafts or
   saves.
9. **Drafts are the offline story.** A draft is the working copy plus the base fingerprint
   it started from and is restored only when the loaded document matches that fingerprint;
   saving always needs the server and fails visibly. There is no offline outbox and no
   live collaboration; concurrent editing stays a version-checked precaution.
10. **Extension points are registries, not new stores.** An entity descriptor (id kind,
    geometry, scene contribution, validation, diff adapter, save-plan step), a tool definition
    (pointer/key handler returning intents), one drag pipeline (preview → one commit → one
    history entry) and an effect-handler registry cover new create/add/modify work.

## Alternatives considered

- **Keep the four stores and the session controller.** Rejected as the destination: the
  controller fixes the drift of today's consumers but leaves two histories, flag-based dirty,
  per-component map lifecycles and state that any module can write. Kept as the interim
  behaviour while the new core is built alongside it (strangler), because it closed the three
  Medium audit findings and its layer toolkit and fake-map harness are reused.
- **Big-bang rewrite of the editing features.** Rejected: the blast radius covers plotting,
  detours, restrictions, drafts, the save adapter and the workspace UI; a strangler migration
  with one feature at a time and a hard parity exit per phase keeps the admin usable
  throughout.
- **A single global store for document, session and view state.** Rejected: the committed
  document is server state (query cache), the session is per-workspace editing state, and the
  view is operator preference; separating them is what keeps view toggles out of history and
  drafts.
- **History entries as command/inverse pairs.** Rejected for now: snapshots of immutable
  documents with structural sharing are simpler and make transactions, fingerprints and
  serialization trivial. A command log would only pay off for a collaborative model, which is
  out of scope.
- **Live collaboration (CRDT/OT) or offline sync queue.** Rejected: one operator per route is
  the workflow and saves require server validation; the patch seam keeps the door open.
- **Drawing static stops as map symbol layers now.** Deferred: the seeded dataset is 6 routes
  / 12 directions / 194 stops (thesis ceiling 25 routes), so HTML markers are adequate; the
  scene model leaves room for symbol layers later.

## Consequences

- Editing code has one writer (the session reducer) and one document shape; adding an editor
  or a gesture means adding intents and a descriptor, not another store.
- The admin carries both implementations until each feature is migrated: phases 0–1 change
  nothing visible, phases 2–4 move one editor at a time and delete its store at parity.
- Undo/redo behaves the same for every editor and survives save; restrictions gain undo.
- Dirty, drafts, leave guards and save gating ask one function (`documentFingerprint`).
- Map updates are one flush per frame per dirty source; drags never re-parse committed
  geometry.
- Phase 0 modules are pure and tested without a database or jsdom; the old stores, wire
  contract, shared geometry rules and save order are untouched by them.

## Non-goals

- Changing the wire contract, the shared geometry rules or the save order.
- Live collaboration, CRDT/OT, an offline outbox, or a batch patch endpoint (allowed later).
- Migrating `apps/mobile`, the overview fade, or the conflict comparison dialog.
- A new design system or any visual change.
