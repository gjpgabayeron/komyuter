# ADR-0020: Concurrent-plotting safety — version stamp, three-way merge, polyline never merged (DECIDED)

- **Status**: DECIDED — the direction is agreed and recorded; implementation is milestone **M2c**
- **Date**: 2026-10-08
- **Supersedes/refines**: makes real the conflict machinery built in `specs/008-admin-route-workspace-refactor/`
  (the conflict plate and `LoadLatestDialog`), corrects the claim in `apps/admin/src/features/routes/routeCache.ts`
  that a save-time 409 guards write-write conflicts, and revises the single-slot **Draft** of
  `CONTEXT.md`. Depends on ADR-0019, which is what makes several plotters possible.

## Context

The save path is a blind overwrite, and the interface says otherwise.

- `apps/server/src/api/directions.ts` updates the base direction with
  `.set({ label, base_polyline, direction_kind }).where(eq(direction_id, baseId))` — **no version
  precondition** — then `delete(stops).where(direction_id = baseId)` and re-inserts every stop with a
  freshly generated `uuidId("stop")`. `apps/server/src/api/routes.ts` has the same shape: it selects the
  row only to prove it exists, then updates unconditionally.
- The only 409 responses reachable on that path are **structural guards**, not concurrency checks:
  "Route … already has two active directions" (`directions.ts`), "Stop … is referenced as a direction
  terminal" (`domain/validation.ts`), and "Route … already exists" on create (`routes.ts`).
- The client nevertheless claims a concurrency check. `RouteWorkspaceProvider.tsx` reports
  "_Another Administrator edited this route. Your work is still here — reload to see the latest, or
  adjust and save again._" on any `CONFLICT`, and `LoadLatestDialog` offers to discard local edits in
  favour of the server's version. The message describes a capability the server does not have.
- Drafts are single-slot: "editing a second route overwrites the first draft" (`docs/ADMIN.md` §11).
- Because stop ids are regenerated on every save, anything the client remembers about a stop's identity
  is invalidated by a save (ADR-0031 removes this constraint).

This was tolerable while one person plotted. It stops being tolerable at M2a, when the milestone plan
deliberately enables several people to grow the seed dataset — and that dataset is itself the
deliverable of this phase, so its loss is both silent and unrecoverable.

## Decision

1. **Optimistic concurrency via a version stamp.** The route and direction save path carries the version
   the client read; a save whose base is stale is refused with `409`. Writes become "this exact
   predecessor, or nothing".
2. **The conflict copy must be true.** With a real precondition, the existing message and conflict plate
   describe what the server enforces. If any part of that wording overstates the check, the wording
   changes — the UI never claims a guarantee the server does not provide.
3. **Three-way merge, performed on the client.** Inputs are **base** (the snapshot the draft was loaded
   from), **mine** (the draft) and **theirs** (the server's current state). No server-side history is
   required: a conflict exists precisely because the base is stale, and the client is holding that base.
4. **Stop lists and metadata merge semantically.** Stops and their properties merge as sets and
   sequences; a conflicting **order** is surfaced and resolved by the plotter, never auto-resolved.
   Metadata conflicts resolve field by field.
5. **The polyline is never merged.** On a polyline conflict the plotter takes one side, and the
   workspace re-snaps only on request. Two independently snapped polylines have no meaningful merge —
   there is no geometry algebra that yields "the correct" combined path — and a plausible-looking
   invention silently corrupts route geometry, which is the same failure mode `docs/ADMIN.md` §11
   already warns about for the straight-line fallback.
6. **Drafts become per-user.** Each plotter gets their own draft storage, so two people on two routes
   cannot overwrite each other's work.
7. **A resolution is attributed.** The merged write is recorded against the Account that resolved it
   (using M2b's `updated_by`), so both contributors stay visible in the record.

## Alternatives considered

- **Two-way only** — keep-mine or take-theirs, which the existing plate and `LoadLatestDialog` already
  implement. Rejected: it forces a plotter to choose between losing their work and discarding someone
  else's, when the information needed to keep both is already present.
- **Server-side revision history** (a `direction_revisions` table holding geometry snapshots). This is
  the right shape for rollback, audit and merging across more than two divergent editors, and was
  rejected _for this decision only_: because the version stamp bounds divergence to one step at a time,
  the client's draft is always a valid ancestor, so a revisions table would be a larger surface than the
  conflict requires. Rollback and audit stay open as a separate future decision.
- **Advisory locking** — a lease on a Direction, visible in the UI. Rejected: it prevents collisions
  rather than resolving them, it needs stale-lease handling for a plotter who simply closes a tab, and it
  blocks the case that actually matters here — two people deliberately working on one Direction — rather
  than enabling it.
- **Deferring, and accepting last-write-wins for the seed-data phase.** Rejected: the seed dataset is the
  deliverable, and a lost plotting session leaves no trace.

## Consequences

- **Positive**: the interface stops overstating what it guarantees; a groupmate's session work survives a
  collision; and the polyline stays exact rather than merely plausible.
- **Trade-off**: a resolver surface and a version column are real work, and every mutating save path must
  send its base version. Per-user drafts also mean a single plotter can accumulate several drafts, so the
  single-slot restore banner has to become a list.
- **Risk**: a naive merge of the stop list can produce a plausible but **wrong stop order**. Order
  conflicts must be surfaced, never auto-resolved.
- **Risk**: the version stamp only helps if every mutating endpoint participates. One forgotten path
  silently returns to last-write-wins, so the check belongs in the shared save helper rather than being
  repeated per route.
- **Risk**: the resolver must cope with an entity that no longer exists — deleting a Stop another
  plotter is renaming is a legitimate conflict shape — so it must work on ids, never on positions.

## Conflict preview (post-trial amendment)

The M2c resolver named the conflicting stop and both values but left the map
showing only the plotter's Draft. Trial feedback asked to _see_ the difference,
and to handle a save that carries many edits at once. Both are amendments to the
decision above, not a new model.

1. **The preview is a side-by-side comparison, and is visual only.** Two maps
   inside the resolver — mine left, theirs right, cameras synchronised. Each
   side draws its own version: a Conflicting Stop appears on both maps at its
   own position, a stop the other side deleted is a hollow ghost on the side
   that kept it, and an order conflict carries each side's position. The
   polylines are not drawn because they are not a decision (clause 6). Nothing
   here enters the Draft, the save payload or the merge: Cancel leaves the Draft
   exactly as the plotter left it, and Apply is still the only write.

2. **A decision sits under the side it is about.** The Mine card is under the
   left map, the Theirs card under the right one, so a choice and the geometry
   it applies to are one column. Order and Route details carry no geometry and
   use the same two columns without maps.

3. **The camera serves the decision.** Opening the resolver frames the selected
   change on both maps; selecting another change refits both; panning or
   zooming either map moves the other.

4. **A Save is a batch, and the resolver says so.** The list holds every change,
   not only the conflicting ones, and each row states its state — `Needs
decision`, `Decided · Mine/Theirs`, `Merged`. A summary line states what the
   whole save changed — stops moved, renamed, added, deleted, Route details —
   and a clean merge is applied silently with the same counts. One row per field
   was the M2c shape; it reads as twenty rows for eight stops.

5. **Bulk decisions are per class, never universal.** "Take all mine" / "Take
   all theirs" may cover stop fields and Route details as two separate controls.
   They never touch order or delete/modify: those stay per-decision because the
   decision is about a sequence or an existence, not a value.

6. **The polyline is not a merge input; it is derived.** The resolved stop list
   is the content. When a resolution changes a stop position, the saved path is
   stale and the workspace re-snaps it — a line is never chosen against a moved
   marker. A **pure shape difference** (identical stops, different lines) is the
   remaining geometry decision: one side, then a re-snap on request.
   Content-bearing geometry — Via Points and `manual` segments (ADR-0027),
   Restrictions, and detour projections — is the future exception: it must be
   reviewed, never silently re-derived from anchors.

## Creation, and what one Direction Version governs (M2d amendment)

Audit `docs/audits/2026-12-05-admin-state-machines.md` found two gaps in the
decision above. Both are amendments, not a new model.

1. **Creating is not a save.** A `POST /routes/:routeId/directions` may create a
   Direction pair only when the Route has **no active Direction**. When one
   existed, the old create path adopted it as the "sibling" and rewrote it as
   the derived return — a silent reversal, relabel and stop replacement (W1).
   The API now refuses with `409 DIRECTION_EXISTS`, a preflight migration names
   Routes that already hold two active bases, and a partial unique index
   `(route_id) WHERE is_active AND direction_kind = 'base'` decides the
   two-concurrent-create race. A fully deactivated pair is outside the index, so
   withdrawing a pair and plotting a fresh one stays legal; the old rows remain
   history.

2. **One Direction Version governs the base, its Detours and its Restrictions.**
   The stamp bounds positional content, not only the base row: a Detour is
   placed against a base polyline, and a Restriction range is a pair of indices
   into one. Every positional write among those children compare-and-swaps the
   Direction Version and bumps it in the same transaction; a child response
   carries the new `direction_version`. A child edit drafted against a
   re-plotted base is refused, and resolves the same two-way way as a base
   conflict — conflict plate plus Load Latest, never a geometry merge. There are
   no per-child version columns: the Direction is the unit that owns them.

## Non-goals (explicit)

- No server-side revision history, rollback or time travel. **Superseded by ADR-0027** for the history
  clause: the dataset's history is kept as whole-dataset snapshots, not per-entity revisions. The
  conflict decisions above are unchanged.
- No real-time collaborative editing: no CRDT or operational transform, no live cursors, no presence.
- No geometry merging of any kind, for polylines or for detour loops.
- No change to the snapping proxy, and no change to the `[lng, lat]` rule (ADR-0013).
- No offline write queue: drafts stay client-local and are never sent to the server.
