# ADMIN â€” Komyuter Admin Dashboard: Feature Reference & Rebuild Guide

**Status:** this document is the single source of truth for what the admin dashboard IS, what it DOES, and what it is PLANNED to do. It is a handoff document: a new contributor can rebuild the dashboard from this file alone, and the "Planned / Upcoming" markers keep the roadmap honest.

**Document scope:** the dashboard's route workspace, routes/fares/export surfaces, server API, data model, and design decisions. The companion docs are:

- `docs/ADMIN.md` â€” this file.
- `docs/adr/*` â€” design decisions (see Appendix F).
- `specs/008-admin-route-workspace-refactor/` â€” the active spec (plan, tasks, contracts) behind the current workspace.

## 1. TL;DR

- **Product:** Komyuter's admin dashboard â€” a desktop web app for maintaining the Iloilo PUJ transit dataset (routes, stops, fares) and the map data that feeds the commuter app.
- **Current centerpiece:** a **map-first route workspace** with **four derived states** (empty / overview / focus / edit). Three fixed columns: left route/stops list (256 px), center full-bleed map (one persistent MapLibre GL instance), right properties panel (336 px). Floating plates sit over the map (ADR-0015).
- **Plotting model:** **single-mode "auto" plotting.** The `Select` / `Add` pointer-tool toggles; in Add mode, every stop placed in click order forms a **connection** to the previous stop (chain). The polyline is derived from the connection chain. No "Automatic vs Manual" mode switch â€” the previous design's Automatic/Manual split was superseded by this one chain-based model.
- **Snap:** debounced road-following via a Mapbox Directions proxy; snap auto-commits into undo history (no manual Apply/Revert â€” that is a deliberate re-design, see FR-013).
- **Safety net:** drafts (24 h local storage), undo/redo (5 history kinds), styled confirm dialogs, connection-banner + session-expiry handling, atomic save with conflict recovery.
- **Auth:** one Account per person, invited with a server-generated Temporary Password; email + password over `POST /api/auth/login`; token kept in `localStorage`; `GET /api/admin/me` re-validates on boot; global revocation on logout. A Temporary Password holds the Account on `/change-password` outside the AppShell and the server admits nothing else meanwhile (`403 PASSWORD_CHANGE_REQUIRED`); any Account may change its own password later from the account menu by supplying the current one.
- **Design language:** The Route Sign â€” flat enamel sign-plate grammar, pure white ground, signboard green-blue + signal amber, â‰¤4 px corners, no shadows (see `DESIGN.md`, Appendix E).
- **Not yet built (roadmap):** Overview and Export pages (currently placeholders) and the dataset import UI. No-stop segments, the shared fare calculator, geocoding and the detour/restriction editors are implemented (Â§6). Each remaining item is marked `Planned` in the FR/SC tables and expanded in Â§6.

## 2. Repo layout & how the admin fits

```
komyuter/
â”œâ”€ apps/
â”‚  â”œâ”€ admin/            # THIS document's subject â€” React 18 + Vite 5 + TS dashboard
â”‚  â””â”€ server/           # Fastify v5 admin API (ADR-0004), TDD'd against local compose Postgres
â”œâ”€ packages/
â”‚  â”œâ”€ shared/           # @komyuter/shared â€” types + zod schemas shared by admin & server
â”‚  â”œâ”€ ui/               # @repo/ui â€” shared UI kit (admin largely self-contained today)
â”‚  â”œâ”€ eslint-config/    # @repo/eslint-config (removed; single root flat config â€” do not recreate)
â”‚  â””â”€ typescript-config/# @repo/typescript-config â€” strict shared tsconfig base
â”œâ”€ docs/
â”‚  â”œâ”€ ADMIN.md          # this file
â”‚  â””â”€ adr/              # design decisions (Appendix F)
â”œâ”€ specs/               # per-feature specs; 008 = admin route workspace (current)
â”œâ”€ db/migrations/       # SQL migration chain (the source of truth)
â”œâ”€ DESIGN.md            # visual system â€” wins on visual decisions
â””â”€ PRODUCT.md           # product strategy/voice â€” wins on strategic decisions
```

**Architectural rules that apply to the admin:**

1. **`[lng, lat]` coordinate order everywhere** â€” GeoJSON, PostGIS `ST_MakePoint`, MapLibre. There is **no conversion layer** (ADR-0013 superseded the old Leaflet exception). A swapped pair puts stops in the ocean.
2. **No ETA anywhere** â€” navigation output is distances, fare, transfers, walk distance only (ADR-0009). The mapbox proxy strips `duration`.
3. **Desktop-only** â€” the admin is a desktop app. Workspace width gates: right column hides below 1024 px viewport; the map keeps a â‰¥420 px floor (`WORKSPACE_GEOMETRY.minMapWidth`).
4. **One persistent MapLibre instance** â€” the map never unmounts or re-creates while the app runs (ADR-0013).
5. **Floating plates over a full-bleed map** â€” the left/right columns and the action bar are plates that float over the basemap; there is no solid header above the map (ADR-0015).
6. **Strict TypeScript, single root ESLint flat config** â€” extend `@repo/typescript-config`; never recreate per-package lint configs.
7. **API envelope** `{ success, data | error }` and `error` codes from `apps/server/src/api/errors.ts` â€” every admin call goes through `lib/api.ts`, which unwraps the envelope.
8. **Server is the authority** â€” the admin never computes its own fare or geometry truth that the server would disagree with (except ephemeral UI state like drafts and pending snap).

## 3. Technology stack

| Layer             | Choice                                                                     | Notes                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Framework         | React 18 + Vite 5 + TypeScript (strict)                                    | `apps/admin`, turbo-pipelined at root                                                                                    |
| Router            | react-router v7 (declarative mode)                                         | `app/router.tsx`                                                                                                         |
| Server state      | @tanstack/react-query v5                                                   | `useRoutesQuery`, `useRouteQuery`, `useDirectionQuery`, fare/network queries                                             |
| UI primitives     | @base-ui/react                                                             | Menus, dialogs, dropdowns â€” headless, Route-Sign styled                                                                |
| Styling           | Tailwind CSS + `class-variance-authority` + `clsx`/`tailwind-merge` (`cn`) | tokens in `index.css` (oklch, Appendix E)                                                                                |
| Icons             | lucide-react                                                               |                                                                                                                          |
| Map               | **maplibre-gl + react-map-gl v8** (ADR-0013)                               | one instance; vector styles from **OpenFreeMap** (OSM data, keyless)                                                     |
| Tiles             | `lib/tiles.ts` â€” OpenFreeMap `bright` / `positron` / `liberty` styles    | no Mapbox token for tiles                                                                                                |
| Road snapping     | Mapbox Directions **via server proxy**                                     | `GET /api/admin/mapbox/directions`; duration stripped                                                                    |
| POI search        | Mapbox Geocoding **via server proxy** (`features/routes/geocodeApi.ts`)    | `GET /api/admin/mapbox/geocode`; same-origin, so the CSP needs no exception                                              |
| Forms             | controlled React state + local validation                                  | fare + route/stop editors; no form library                                                                               |
| Reorder           | native HTML5 drag-and-drop                                                 | stop reorder in the edit column; no dnd-kit                                                                              |
| Keyboard          | react-hotkeys-hook                                                         | `mod+z` / `mod+shift+z`, `Esc`, `mod+s`                                                                                  |
| Toasts            | sonner                                                                     |                                                                                                                          |
| Client store      | zustand                                                                    | `editing/sessionStore` (ADR-0039 editing core), `workspace/plotting` (facade over the session), `uiStore` (sidebar mode) |
| HTTP              | axios                                                                      | envelope unwrap, token header, session expiry, connection banner                                                         |
| State persistence | localStorage / sessionStorage                                              | admin session token + route **drafts** (24 h TTL); restriction range draft in sessionStorage                             |
| Tests             | Vitest (node + jsdom)                                                      | `apps/admin/src/tests` (see Â§5.11)                                                                                      |
| Build             | `tsc && vite build`                                                        |                                                                                                                          |

**Server surface (what the dashboard talks to):**

- Fastify v5 + `@fastify/type-provider-zod`, drizzle-orm on Postgres/PostGIS, Better Auth in-process for the admin account (ADR-0035).
- Auth: `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout` (outside the admin guard) â€” the route modules are in `apps/server/src/api/`.
- Admin CRUD: routes (hard delete), directions/stops/detours/restrictions (soft delete via `is_active`), fare configs (soft deactivate + guards), dataset export, mapbox directions proxy, mapbox geocode proxy.
- Envelope + error codes everywhere; origin guard (`ADMIN_ORIGINS`), login throttle (account + source blocks), security-events audit trail.
- Env vars (`apps/server/src/config/env.ts`): `DATABASE_URL`, `BETTER_AUTH_SECRET`, `PORT` (default 3000), `MAPBOX_SECRET_TOKEN` (optional â€” directions proxy falls back to mock), `ALLOW_DEV_CREDENTIAL` (default false), `ADMIN_ORIGINS`. `ADMIN_EMAIL`/`ADMIN_PASSWORD` are **optional** â€” the server neither requires nor reads them (ADR-0022 Â§9); the `bootstrap:owner` script and the integration harness require them via `loadAdminCredentials()`.

**Admin env:** `VITE_API_URL` (axios base; the Vite build injects a CSP for this origin â€” specs/009).

## 4. Data model

Full zod schemas live in `@komyuter/shared` (`schemas/domain.ts`) and the drizzle tables in `apps/server/src/db/schema.ts`. Summary:

### 4.1 Entities

| Entity              | Key fields                                                                                                                                                                                           | Notes                                                                                                                                                                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Route`             | `route_id` (slug), `name`, `short_name`, `color \| null`, `is_active`, `fare_config_id \| null`                                                                                                      | one route = two directions (base + return). **Delete = hard cascade**                                                                                                                                                                               |
| `Direction`         | `direction_id`, `route_id`, `label`, `base_polyline` (LineString), `origin_stop_id \| null`, `destination_stop_id \| null`                                                                           | DB row also carries `direction_kind` (`base`/`return`) to order loading; return is auto-derived (ADR-0011), never hand-drawn                                                                                                                        |
| `Stop`              | `stop_id`, `direction_id`, `stop_order`, `name`, `type` (`terminal` / `major_stop` / `waiting_area`), `location` (Point), `is_guaranteed_service`, `ar_marker_enabled`, `landmark_hint`, `notes`     | soft delete via `is_active`; terminal rows are guarded (409 on delete)                                                                                                                                                                              |
| `Detour`            | `detour_id`, `direction_id`, `label`, `entry` (Point), `exit` (Point), `detour_polyline` (LineString), `additional_distance_meters`, `commuter_instruction`, `driver_instruction`, `notable_stops[]` | ADR-0008 replacement model â€” geometry entry/exit points + notable stops, NOT stop-id nesting. **UI not yet built â€” see Â§5.10, Â§6**                                                                                                            |
| `Restriction`       | `restriction_id`, `direction_id`, `detour_id \| null`, `from_coord_index`, `to_coord_index`, `kind` (`no_loading` / `no_unloading` / `both`), `note`                                                 | a coordinate-index range on its owner polyline: Main (`detour_id = null`) uses the Direction base line, an alternative uses that detour's polyline. Main ranges inherit read-only onto an alternative only when the whole range survives the detour |
| `FareConfiguration` | `fare_config_id`, `label`, `base_fare`, `base_distance_km`, `rate_per_km`, `student_discount_pct`, `senior_discount_pct`, `is_default`                                                               | exactly one default at a time (server-enforced); DB row also has `is_active` (soft deactivate)                                                                                                                                                      |

### 4.2 Validation rules (shared geometry + `apps/server/src/domain/validation.ts`)

- `route_id` is a **lowercase slug** (`^[a-z0-9]+(?:-[a-z0-9]+)*$`); route `name` and `short_name` required.
- Direction: the shared geometry rules (`checkPathGeometry` in `@komyuter/shared`) â€” the polyline must start/end on the first/last stop and pass every stop (point-to-path coverage, not nearest vertex); the server enforces both on direction write and validates the derived return with the same rule; `label` required. Geometry writes are command-only: `PUT` with `base_polyline` requires `stops`, while the legacy no-stop `POST` create remains.
- Distances, tolerances and path-validity rules live once in `packages/shared/src/geometry/` and are consumed by server validation, server derive, admin save validation and dataset import (ADR-0028 Â§8, ADR-0036). The canonical tolerances: endpoint 100 m, detour on-line 30 m, loop-close 150 m, stop coverage 150 m. Rules return structured `GeometryIssue` codes in one shared check order; dataset import refuses invalid geometry as `invalid-geometry`.
- Stops: `name` required; `location` a `[lng, lat]` pair; `type` from the enum (`terminal` / `major_stop` / `waiting_area`); at least 2 stops to save a direction.
- Closed loops are legal (start == end stop).
- Numeric columns (fares, distances) are **string mode** in drizzle â€” handlers `Number()` them.

### 4.3 Client-only state (never persisted server-side)

- **Drafts** â€” in-progress plotted stops for a route, saved to `localStorage` per Account (`komyuter.draft.{account}.{route}.{direction}`, 24 h TTL), together with the Direction Version they were based on.
- **Undo/redo history** â€” in-memory, per editing session.
- **Virtual snap state** â€” pending/auto-committed snap results; never sent as data, only as `GET .../mapbox/directions` requests.
- POI search results, map viewport/perspective, layer toggles â€” zustand UI state.

## 5. What's implemented today

### 5.1 App shell & auth

- **`/login`** â€” `AuthForm` with brand panel. Calls `POST /api/auth/login`; on success stores `access_token` in `localStorage` (`komyuter.admin.token`) and redirects to the saved return path.
- **`RequireAuth`** â€” blocks the four app sections while unauthenticated; on boot calls `GET /api/auth/me` to re-validate the token. A `401` anywhere clears the token, records the intended path (`getReturnPath`/`saveReturnPath`), and redirects with a "Your session expired" flag.
- **`AppShell`** â€” skip-to-content link, `ConnectionBanner` (shows when the API is unreachable), `NavRail` (expanded â†” collapsed â†” hover via `uiStore.sidebarMode`), `Header` (section title + user menu + sign-out â†’ `POST /api/auth/logout`, global revocation).
- **Navigation is derived, never hard-coded** (ADR-0019 Â§9 M2b amendment, ticket #48). Each entry in `lib/sections.ts` declares the Permission it needs and `visibleSections()` filters the rail by asking `lib/capabilities.ts`: Overview, Routes and Fares are open to every Account; Export requires `EXPORT_DATASET`; Accounts requires `ADMIN_MANAGE`. `app/SectionGuard.tsx` applies the same answer to the URL, so a guarded address typed directly renders the ordinary not-found surface â€” not an empty page, and not a "403" plate that would confirm the page exists for someone else. No page repeats the check.
- `app.tsx` composition: `AuthProvider â†’ QueryClientProvider â†’ BrowserRouter â†’ Toaster`.
- Server side of auth: unified denial message, ~250 ms fake delay, account-block after 5 failed attempts, source-IP block, `ALLOW_DEV_CREDENTIAL` dev gate, origin guard, security-events audit.

### 5.2 The Route Workspace â€” core surface (`pages/RouteWorkspace.tsx`)

The workspace is a **four-state machine** derived from (selection, draft):

| State      | When                        | What you see                                                                                                                                           |
| ---------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `empty`    | no route selected, no draft | left column list + **EmptyState veil** over the map (blurred basemap, guidance, **Create new route** + **Import JSON dataset** disabled "Coming soon") |
| `overview` | route selected              | left column = **route list**; map = **RouteOverviewLayer** (all routes' polylines, fade-in, click = act); **no right column**                          |
| `focus`    | route selected, not editing | map = single route polyline; right column = **FocusPlate** (read-only peek: "Edit route" button, "Plot route" button)                                  |
| `edit`     | editing route/stops         | left column = **ordered stops list**; map = editable plotting surface; right column = **route/stop editors**                                           |

- Layout: three fixed columns over a full-bleed map â€” left **256 px**, center transparent, right **336 px**, gutter 0 (12 px plate padding provides spacing), via a five-track grid (`workspace/WorkspaceColumns.tsx`, `WORKSPACE_GEOMETRY` in `workspace/geometry.ts`). **As built** the three plates share **280 px**; the search context plate is the same width.
- **Shell header (M3):** full-width 48 px above the rail, with the K mark, section crumb and route/branch chips separated by `/`. Route chip in focus/edit (skeleton pulse until the detail resolves); branch chip in edit only, labelled `Main` immediately. The detour card is gone from the left column (ADR-0033).
- **Search is an overlay on these four states, not a fifth one.** `searchActive` (store) hides the properties plate and reveals the results in a 320 px **context column** beside the stops list â€” an overlay panel, so neither the map's canvas nor the floating chrome ever reflows â€” or shows no plate at all when a confident hit answers on the map alone (`workspace/plateSlots.ts` decides both slots). `deriveUiState` still returns exactly `empty` / `overview` / `focus` / `edit`, so route-editing semantics are unchanged while a session runs.
- **NarrowWindowGate**: viewport < 1024 px or map width < 420 px renders a centered guidance plate instead of the workspace.
- Data flows through `RouteWorkspaceProvider` (fetch route + directions + stops via react-query, drafts, conflict recovery, and the Save Cycle adapter) and the editing session (`features/routes/workspace/editing/`, ADR-0039): one direction document, one reducer, one history; the restriction, detour and plotting editors all dispatch intents on it and the plotting module is a facade over it. The Save Cycle itself lives in `features/routes/workspace/saveCycle/`: the `SaveCycle` controller owns the seed/base versions and runs the save halves, its plan comes from `diffDocuments(base, working)` (`editing/savePlan.ts`), and `rules.ts` holds the pure validation and metadata-diff rules. The old `plottingStore`, `detourStore`, `detourPreviewStore`, `restrictionStore` and interim `workspace/session/` controller are deleted; the import-boundary test keeps UI off the session mutators.
- **Read-only variant** (ADR-0019 Â§9 M2b amendment, `lib/capabilities.ts`). The same four states, the same three columns and the same map, for an Account whose Effective Permission Set lacks `ROUTES_EDIT`: pan, zoom, the route list, the stop list, selection and the context column all keep working, and every mutating affordance is **omitted rather than disabled** â€” no New Route, no row Edit/Delete, no Active toggle, no stop reorder or insert-a-stop gap, no draggable marker, no Plot route, no add stop, no detour or restriction editing, no save, no undo/redo, and the save/undo/redo shortcuts are inactive (there is no delete shortcut to disable). The centred action bar reduces to a **read-only status plate** naming the Role; the properties column renders Route, Direction and Stop values as plain text (Attribution included) with nothing that can submit; no Draft is written and an existing one is neither restored nor cleared. Place search is independently absent without `MAPBOX_GEOSERVICES`, which is what gates the Mapbox token â€” the basemap itself keeps working. Nothing here is the boundary: every hidden affordance is still refused by the server (`apps/server/tests/unit/workspace-write-refusal.test.ts`).

### 5.3 Route list (overview) & stops (edit) â€” left column

- **Overview variant** (`RouteList.tsx`): search input ("Search routes"), status filter (`SlidersHorizontal` â€” All / Active / Inactive), **New Route** button, then rows. Each row (`RouteRow.tsx`): name, Active/Inactive badge, direction count ("1 direction" / "Not plotted"), row click or pencil to open the editor, and trash (delete â†’ styled `AlertDialog` â€” hard delete warning). Skeleton + retry + empty states included.
- **Edit variant**: back button, route name + short code + Active/Inactive badge + **Active switch**, then the ordered **stops list**: drag to reorder (native HTML5 DnD), "insert after" affordance on hover, closed-loop badge, delete per stop; empty-stops guidance when nothing is plotted.

### 5.4 Plotting model: Select/Add, connections, snap, undo/redo, drafts, save

**Toolbar (`PlotActionBar`).** Four groups, left to right: **editor tools** (`Select` / `Add`), **undo/redo**, **editor mode** (an icon-only, Figma-style `Plot` / `Restrictions` segmented switch), and **map layers**. `Select` (default; click stop = select + fly) vs `Add` (every click places a stop; if a stop is already selected, the new stop is inserted after it). A placed stop gets a "focus" ring until deselected. In Restrictions mode the same two tools become **Select restriction** (pick a saved band) and **Add restriction** (start a new range; drag a Start/End marker to adjust it); undo/redo remain disabled in that mode.

**Connections (`lib/connections.ts`).** In Add mode, every new stop is **connected to the previously placed stop** â€” a `from`/`to` pair. The polyline is derived from the chain of connections (`buildChainPath`). Stop reorder re-links connections; loop closure is allowed (FR-015). The chain model replaced the earlier "Automatic / Manual + Connect" design (FR-022/023/024 â†’ superseded).

**Snap (`editing/snapRunner.ts` + `mapbox` proxy).** After a stop is placed/dragged, the derived polyline is snapped through `GET /api/admin/mapbox/directions` (debounced 300 ms). A successful snap **auto-commits into undo history** (merged with the triggering edit) - no manual Apply/Revert (deliberate re-design of FR-013). The straight-line fallback is **never committed**; it renders dashed with a warning. Statuses: `idle | pending | applied | no_token | upstream_error`; warning copy lives in the session's snap state.

**Undo/redo (`editing/session/`).** Five history kinds: `stop_placed`, `stop_deleted`, `stop_dragged`, `stop_props_changed`, `snap_applied`. Coalescing for drag/props; reorder and connection-link edits are outside history. Hotkeys `mod+z` / `mod+shift+z`; bar buttons. Both route through one decision - the editing session reducer (`features/routes/workspace/editing/`, ADR-0039), which owns the history and transaction rules for the restriction, detour and plotting editors alike. Undo/redo is disabled in Restrictions mode and while any save is in flight; the Esc order leaves the restriction editor through its own discard guard before closing the detour, the search, the route or the focus plate.

**Drafts (`lib/draft.ts`).** Editing state (stops, connections, tool) persists to `localStorage` per Account (`komyuter.draft.{account}.{route}.{direction}`, 24 h TTL, 500 ms debounce), together with the **base** it was loaded from â€” the stops, Route details, polyline and Direction Version. The status slot lists the Account's Drafts; restoring one brings back its editing state and base. A save sends that base: a stale one is refused with `409 VERSION_CONFLICT`, the workspace refetches the Direction and merges base/mine/theirs in the client â€” stops and Route details merge, and the path re-snaps from the resolved stops â€” and opens the resolver. `CONFLICT` stays the structural refusal (two active directions, a referenced terminal) and never opens the resolver. **Load Latest** remains the two-way escape hatch and replaces the Draft with server truth.

Metadata is part of the Draft too: a name/code/colour/active/fare-config change persists even when no stop moved, and an emptied Draft deletes its slot instead of leaving deleted stops to reappear. A refetch only refreshes the visible metadata while the draft still equals its base; once the operator has edited it, the save keeps the old Route Version so another Administrator's change conflicts rather than being silently overwritten. A metadata-only conflict records the server's current version, so the next Save re-bases instead of repeating the same refusal. The pre-create slot (`directionId: null`) is cleared by a successful create and by Load Latest.

**Navigation and restriction drafts.** A dirty in-app navigation is confirmed by the styled dialog; on â€œLeave anywayâ€ the workspace leaves through React Router with the pending destination (never a direct `history.pushState` replay), so the target survives. A dirty restriction range is not a Route Draft, so it is mirrored to `sessionStorage` for this tab and route and restored when the workspace returns; Back/Forward no longer drops it silently.

**Save (`saveCycle/` + `RouteWorkspaceProvider` adapter).** Save is **atomic** â€” `saveDirection` (`POST /api/admin/routes/:routeId/directions`) creates the base direction (label + base polyline + stops + origin/destination stop ids) and derives the return in one transaction; `replaceDirection` (`PUT /api/admin/directions/:directionId`) replaces and re-derives. Guards before save: â‰¥ 2 stops, polyline exists, the shared path rules (`checkPathGeometry`: endpoint and point-to-path stop coverage) and sequence-consistent stop order (`checkPathStopOrder`) â€” pure rules in `saveCycle/rules.ts` (`validateDirectionSave`). Geometry replacement is command-only: `PUT /api/admin/directions/:directionId` requires `stops` with `base_polyline` (metadata patches remain), and the derived return is validated with the same shared rules before persisting. The auto-generated label is "To <last stop>" (FR-012). `saveAll` delegates to the `SaveCycle` controller, which owns the base versions and runs the four halves in order â€” Detour, Restriction, plotted Direction, Route metadata â€” threading the Direction Version from each half to the next under one ownership token, then returns a single outcome envelope (status, reason, what already persisted, next base); the provider's adapter maps it to toasts, store hydration, cache invalidation, draft clearing, `requestFit` and "Saved just now". Navigation is guarded by a one-shot history interceptor (`pushState`/`replaceState`) plus `beforeunload`; a confirmed leave is driven through React Router with the pending destination, and styled `LeaveConfirm` / `LoadLatest` / `NavConfirm` / `NewRoute` dialogs replace `window.confirm` (FR-007/FR-020).

### 5.5 Properties panel â€” right column (`features/routes/properties/`)

- **FocusPlate** (focus state): read-only peek â€” name, code, color chip, active badge, direction count; "Edit route" and "Plot route" buttons. Never enters edit mode.
- **RouteGroup** (edit): route name, short code, color swatch.
- **StopGroup / StopEditor**: name, type select (`terminal` / `major_stop` / `waiting_area`), editable `[lng, lat]` inputs, **Connected from/to** dropdowns (the manual rewire affordance that replaced the old "Connect" action â€” FR-024 superseded; closed loops wrap around), guaranteed-service switch (hidden for `waiting_area`), landmark hint, notes.

### 5.6 Status bar, POI search, action bar, layers, empty state

- **`StatusBar`** (floating plate, bottom-center over the map): save lifecycle ("Saved just now" transient / "Savingâ€¦" / "Unsaved changes") **plus one contextual notice at a time** â€” priority: conflict > the Account's Draft list > draft restored.
- **`PoiSearchBar`** (floating pill, top-center): **Mapbox Search Box via the server proxy** (`features/routes/geocodeApi.ts` â€” one `/forward` call, 350 ms debounce, â‰¥ 3 chars, superseded requests aborted). A query (â‰¥ 3 chars) opens a **transient search session** (`searchActive` in the store â€” deliberately _not_ a fifth workspace state): the properties plate steps aside and the results reveal in the 320 px **context column** beside the stops list (`workspace/plateSlots.ts` decides both plate slots) â€” an overlay panel that slides over the free region's left edge in ~180 ms, instant under `prefers-reduced-motion` and reversed by `Esc`, so the map's canvas never resizes and the search pill never moves. The **results plate** (`search/SearchResultsPanel.tsx`: hit count and an insertion-anchor line, rows carrying category and a distance measured from the anchor â€” or from the map centre when nothing is selected â€” keyboard navigation, five states: loading skeletons, rows, an empty-but-valid â€œNothing in this areaâ€ line, an unavailable line naming the cause, and absent on a confident hit) opens when the answer is ambiguous _or_ explains why it is empty, and **nothing** opens when a confident hit is being shown on the map alone. The input opens no dropdown; the plate is the only list. The **first query of a session** is scoped by cluster rather than by viewport: the anchor is the hit nearest the camera and the answer keeps that neighbourhood within 2 km (`scopeToNearestCluster`), since the opening camera is a city view and a viewport filter would hide the place being typed. Every later query â€” and _Search this area_ â€” is viewport-scoped. **Search follows the camera**: the centre rides along as `proximity`, and hits are filtered locally (`poiScope.ts`, 2Ã— slack) because Mapbox ignores `radius` and `bbox` on `/forward` â€” a hit whose name _is_ the query is exempt, so a stop across town stays findable. A confident answer (one hit, or a top name equal to the query â€” `poiConfidence.ts`) marks the place, flies to it and opens its popup â€” a one-shot search lands ready to add, not waiting for a second click; otherwise every candidate gets a signboard-blue **pin** a step larger than a stop plate and scaled with the camera's zoom (`pinSizeForZoom` in `poiScope.ts`, clamped 28â€“52 px), (`map/PoiCandidatesLayer.tsx`), the map frames them all, and hovering or arrow-keying a row highlights that candidate's pin without moving the camera; the camera moves only when a row or pin is picked. Clicking a pin marks that place **red** (`RouteMap`'s picked marker â€” the same silhouette as a candidate pin from `map/PoiPin.tsx`, one step larger, zoom-scaled, labelled with the POI's own name and falling back to "Place"; its candidate pin is dropped from the layer so two markers never stack â€” keyed on `poiHit`, so closing the card cannot bring the small pin back beside the bigger marker) and opens `map/PoiPopup.tsx` â€” name, formatted address and `[lng, lat]` only: the card sits on a pin, so the decision it serves is "is this the place?", and the hours/phone/website on the wire are deliberately left off it. Red is the _focused_ state: a click outside closes the card and the marker drops back to signboard blue while staying on the map and clickable, so the place can be focused again without re-searching (`poiHit` keeps it apart from `poiSelection`); only the popup's own dismiss removes the marker. Its add control is **split**: the main half adds the place as a **waiting area** in one click, and a caret only as wide as its icon offers terminal / major stop. Adding inserts after the selected stop (else appends), selects the new stop, frames it, and ends the session. There is deliberately **no photo or rating slot**: `/forward` returns neither for Iloilo places â€” measured across malls, a plaza and the city hall â€” and Mapbox-hosted photo URLs would need `img-src` widened or a same-origin proxy, which the CSP contract refuses. **Search this area** sits beside the pill once the camera has moved â‰¥25% of the screen; it re-queries at the new centre and deliberately does not move the map. The session **survives clicking away** from the input: only clearing the query (`Ã—` or `Esc`) ends it, and a map click closes the popup while keeping the picked marker and the results â€” only the popup's own dismiss removes the marker. Camera moves and the popup go through the store to `PoiFocuser`/`PoiPopup` inside `<Map>`, because the pill renders in the workspace chrome where `useMap()` resolves to nothing. Same-origin by construction, so the production CSP needs no exception (issue #16).
- **`PlotActionBar`** (floating, centered): editor tools (`Select stops` / `Add stops`), Undo/Redo, the **Plot / Restrictions** editor-mode switch, and **LayerToggles**:
  - Basemap style radio (**Default** / **Minimalist** / **3D** â†’ OpenFreeMap `bright` / `positron` / `liberty`) + opacity slider;
  - per-stop-type **marker checkboxes** (terminal, major stop, waiting area) + "Stop names" label toggle;
  - **Route visibility** switch.
- **`EmptyState`** veil: blurred basemap, "Plan the route" guidance, **Create new route** (focused), **Import JSON dataset** (disabled â€” "Coming soon" placeholder, FR-019).
- **`RouteMap`** (`features/routes/RouteMap.tsx` + `map/`): one persistent MapLibre instance; hover dimming; `RouteOverviewLayer` (overview; still on `useDrawWhenReady`), route, detour and restriction lines through `MapSceneHost` â†’ `MapRenderController` (`editing/scene/`: declared `LAYER_STACK`, reference-revision redraw, style-epoch re-creation), stop shapes (terminal = square, major stop = circle, waiting area = amber diamond â€” selection is **never color-only**), fit-to-route, perspective controller (3D tilt), selection panner; `z-` stack constants in `map/constants.ts`.

### 5.7 Fares (`pages/Fares.tsx` + `features/fares/`)

- `FareConfigTable` â€” list of fare configs: name, base fare, base distance, rate per km, default badge, active state.
- `FareConfigForm` â€” create/edit with local validation (`validation.ts`: name/base/rate > 0, base distance â‰¥ 0, **exactly one default** enforced â€” `validateDefaultUnset`); currency formatting in `format.ts`. It is the **only** fare-config form: the route picker (`features/routes/FareConfigSelect.tsx`) opens this same dialog on top of "New route" rather than offering a reduced inline form, so discounts, the default toggle and label-uniqueness validation exist everywhere and no field is reachable from one path but not the other (issue #15).
- `DeleteFareConfigDialog` â€” styled confirm; server guards (cannot deactivate/delete a fare config that would leave no default, or one still in use by active routes â€” both DELETE and PUT enforce the in-use check).
- Server: full CRUD in `api/fare-configs.ts`, default enforcement + guards, react-query keys in `features/fares/queries.ts`.
- **Read-only variant** (ADR-0019 Â§9 M2b amendment, ticket #48). Without `FARES_EDIT` the page keeps the same table â€” Label, Status, the fare readings and both Attribution columns â€” and loses every mutating control, omitted rather than disabled: no New fare configuration, no row edit, no reactivation, no deactivation (the dashboard's only removal, never a hard delete), and no default toggle. The form is where reactivation and the default toggle live, so its two entry points are the controls that matter; `fareAccess()` in `lib/capabilities.ts` answers each one. The server still refuses every fare mutation (`apps/admin/src/tests/fare-access.test.ts` holds the matrix).

### 5.8 Export (`pages/Export.tsx`)

- **Placeholder** â€” "Nothing to export yet â€” dataset export arrives in a later milestone."
- **Unavailable without `EXPORT_DATASET`** (ticket #48): the entry is absent from the rail and a typed `/export` renders the not-found surface, because the dataset is the whole network and the Permission is what the server gates it by.
- The **server endpoint is complete** (`GET /api/admin/export/dataset`, assembled in `apps/server/src/domain/export.ts` â€” routes, directions, stops, detours, restrictions, fare configs). Wiring the UI is R7.

### 5.9 Overview (`pages/Overview.tsx`)

- **Placeholder** â€” "Welcome to the network â€” Overview will show every route, direction, and stop across Iloilo. Route plotting arrives in a later milestone." A `NetworkMap`/network stats page is R6. (The read-only per-route overview you see in the workspace is `RouteOverviewLayer`, which is implemented.)

### 5.10 Detours & restrictions â€” implemented

- **Server:** full CRUD for both (`api/detours.ts`, `api/restrictions.ts`); zod schemas in `@komyuter/shared`. **Detour** = entry/exit points + detour polyline + instructions + notable stops (ADR-0008); detour writes apply the shared `checkDetourGeometry` rule (anchors on base, loop start/end, non-degenerate pair) and the admin editor requires an explicit `ready` loop matching the current entry/exit/stop keys before save; **Restriction** = a coordinate-index range of the base polyline with one `kind`: `no_loading`, `no_unloading`, or `both`.
- **Detour UI:** the editor lives in the right properties rail (entry/exit, loop, instructions, notable stops). Alternative routes are listed and managed from the **shell header's branch popover** â€” search, `Main`, edit, activate/deactivate, delete permanently â€” not from a bottom-left card (ADR-0033).
- **Restriction UI:** a dedicated mode toggled from the floating toolbar. The left rail becomes the current owner's restriction list; the right rail becomes the range editor. The toolbar's Select/Add tools switch to **Select restriction** / **Add restriction**: Add starts a new range, Select picks a saved band on the map or in the list, and dragging a Start/End marker moves that endpoint to the nearest owner-polyline vertex. Two map clicks also pick a new range; the admin chooses the kind and note, and the workspace Save commits the draft. Every saved restriction shows its endpoint markers by default; the selected pair is emphasised and draggable in restriction mode. Bands are thinner and coloured by kind (`no_loading` amber, `no_unloading` teal, `both` violet), with distinct **Start** (round play marker) and **End** (flag marker) markers. Stop markers and alternative-route lines stay visible during restriction editing; stops and detours are non-interactive while a range is being adjusted.
- **Ownership & inheritance:** Main restrictions use `detour_id = null`; an alternative's own restrictions use its `detour_id` and index its detour polyline. Main restrictions are shown read-only on an alternative only when their entire range survives the detour (wholly in the preserved prefix or suffix); a range crossing the entry/exit, or lying inside the replaced span, is dropped. Main focus hides alternative lines and their restrictions; alternative focus shows that alternative's own restrictions plus inherited Main ranges, and hides other alternatives.
- **Read-only:** the lists, search and map bands remain; Add, edit, activate, delete and New route are omitted (`ROUTES_EDIT`).

### 5.11 Pure helpers & tests

Pure logic lives in `lib/` and is unit-tested: `capabilities` (including `fareAccess`), `coords`, `connections`, `draft`, `merge` (three-way merge + resolution), `overlap`, `overviewCache`, `overviewFade`, `routeColors`, `sections`, `stopShapes`, `tiles`, `workspaceGeometry`, `workspaceUiState`, `poiSearch`, `sessionExpired`, `requireAuth`, `restore`, `features/routes/conflict/mergeInputs` (workspace merge mapping), fare `format`/`validation`. The editing core (`features/routes/workspace/editing/`) is unit-tested the same way: document model, fingerprint and diff, session reducer, scene contract, render controller, restriction and detour editor adapters, detour validation; the import-boundary test guards the session seam.

**Tests:** Vitest suites in `apps/admin/src/tests` (node + jsdom; `pnpm --filter admin test` reports the current file and test counts), plus the shared suite for the fare calculator and export contract (`pnpm --filter @komyuter/shared test`). Quality gates: `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm --filter admin test`, `pnpm --filter @komyuter/shared test`, plus the server gates (`pnpm --filter server typecheck`, `pnpm --filter server test` â€” the integration suite needs the local compose Postgres + `apps/server/.env`).

## 6. Roadmap â€” planned & upcoming

Milestone grouping, order and exit criteria live in `docs/ROADMAP.md`, which is the milestone authority. The table below stays here because the admin-surface item list and its FR/SC references are not duplicated anywhere else.

**R1, R3, R4 and R5 are implemented** (M3). `R2` was withdrawn; `R6`â€“`R8` remain planned.

| ID     | Item                                                                                                                                                                                                                                                                                                                | Status / dependency                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| **R1** | **Detour & restriction editing UI** â€” âœ… **implemented in M3**: detour editor (entry/exit, loop, instructions, notable stops), dedicated restriction mode (toolbar toggle, left list, range editor, universal Save), distinct detour line style; detour management lives in the header branch popover (ADR-0033) | âœ… implemented                                |
| **R2** | **Detour conditional triggers** â€” â›” **withdrawn**: activation depends on passenger context at navigation time; no trigger fields, preview endpoint, or admin panel                                                                                                                                              | â›” withdrawn                                  |
| **R3** | **No-stop loading/unloading segments** â€” âœ… **implemented in M3** over R1's editor: select a polyline index range and choose `no_loading`, `no_unloading`, or `both` (FR-028)                                                                                                                                    | âœ… implemented                                |
| **R4** | **Mapbox Geocoding proxy** â€” âœ… **shipped ahead of M5** to close #16: `/api/admin/mapbox/geocode` behind the same token/degradation pattern as directions, same debounced pill UX                                                                                                                                | âœ… shipped ahead of M5 (closes #16)           |
| **R5** | **Shared fare calculator** â€” âœ… **implemented in M3**: `fareCalculator` in `@komyuter/shared` with a shared test harness; the admin fare form previews it. The mobile app has no fare code yet, so it consumes the function when it adds fare display (ADR-0001)                                                 | âœ… implemented                                |
| **R6** | **Overview / network page** â€” replace `pages/Overview.tsx` placeholder with a read-only network map (all routes) + stats                                                                                                                                                                                          | new UI; `/routes/overview` data already exists |
| **R7** | **Export UI** â€” wire `pages/Export.tsx` to `GET /api/admin/export/dataset` (download + maybe copy-to-clipboard JSON)                                                                                                                                                                                              | endpoint ready                                 |
| **R8** | **Dataset import** â€” replace the disabled "Import JSON dataset" placeholder in the empty state with a real import flow (validation + dry-run preview)                                                                                                                                                             | later                                          |

**Superseded (no longer planned as specified):**

- **Automatic/Manual plotting modes + Connect action (FR-022/023/024)** â€” replaced by the single-mode chain model: Select/Add tool + consecutive-stop connections + manual rewire via "Connected from/to" (FR-012 FR text updated). This is now the intended design.
- **Mapbox vector tiles / OSM raster** â€” tiles are OpenFreeMap vector styles, keyless (ADR-0013, `lib/tiles.ts`).
- **Apply/Revert buttons on snap preview (old FR-013 shape)** â€” snap auto-commits; the old doc's step-by-step Apply/Revert flow was replaced.

**Out of scope (per ADR-0012/ADR-0009):** vehicle-specific restricted zones, multi-vehicle routing, ETA anywhere.

## 7. Functional requirements (with status)

Status: âœ… implemented Â· ðŸŸ¡ partial Â· ðŸš§ planned Â· â›” superseded. "Planned" items are detailed in Â§6.

| FR     | Requirement                                                                        | Status                                                                                                                                           |
| ------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| FR-001 | Three-part layout: left sidebar, center map, right contextual panel                | âœ… â€” three-column four-state workspace (left 256 / map / right 336), ADR-0015                                                                 |
| FR-002 | Compact left sidebar                                                               | âœ… â€” 256 px fixed Plate column                                                                                                                |
| FR-003 | Sidebar header: search + filter + "New Route"                                      | âœ… â€” Search routes, status filter, New Route                                                                                                  |
| FR-004 | Route rows show name, code, status, fare type                                      | ðŸŸ¡ â€” name + Active/Inactive + direction count; short code in edit header; fare type not shown on rows                                        |
| FR-005 | Row actions via Edit + More menu (Edit route / Edit name / Modify status / Delete) | â›” â€” replaced by inline pencil + trash (delete = styled confirm); status Active switch in edit header; name edited in right-column RouteGroup |
| FR-006 | No header above the map                                                            | âœ…                                                                                                                                              |
| FR-007 | Empty state: blurred map, guidance, Create new route + Import JSON                 | âœ… â€” Import JSON disabled placeholder                                                                                                         |
| FR-008 | Right sidebar hidden when no route is active                                       | âœ… â€” derived state hides it in empty/overview                                                                                                 |
| FR-009 | Contextual properties panel                                                        | âœ… â€” FocusPlate / RouteGroup / StopGroup / StopEditor                                                                                         |
| FR-010 | Floating action bar: Plot route / Add alternative route / Add restriction          | âœ… â€” bar has the tool, undo/redo and layers; alternative routes are managed in the header popover and restrictions in the right rail (R1)     |
| FR-011 | Stops in chronological order                                                       | âœ… â€” chain + reorder + insert-after                                                                                                           |
| FR-012 | Stops connected to the polyline                                                    | âœ… â€” shared `checkPathGeometry` / `checkPathCoverage`; auto label "To <last stop>"                                                            |
| FR-013 | Full-path snap preview with Apply / Revert                                         | âœ… (re-designed) â€” debounced auto-commit snap; straight-line fallback never committed; warning states                                         |
| FR-014 | One base path; return auto-derived                                                 | âœ… â€” ADR-0011, `domain/derive.ts`                                                                                                             |
| FR-015 | Path starts/ends on a stop; closed loops allowed                                   | âœ…                                                                                                                                              |
| FR-016 | Detours nested in a direction, entry/exit points, auto-snapped                     | âœ… â€” detour editor + header branch popover (R1)                                                                                               |
| FR-017 | Distinct stop shapes                                                               | âœ… â€” terminal square / major-stop circle / waiting-area amber diamond; selection never color-only                                             |
| FR-018 | Detour distinct visual style                                                       | âœ… â€” per-detour palette + dashed lines (R1)                                                                                                   |
| FR-019 | Import JSON placeholder in empty state                                             | âœ… â€” disabled "Coming soon" (real import = **R8**)                                                                                            |
| FR-020 | Safety behaviors (drafts, styled confirms, toasts, undo)                           | âœ…                                                                                                                                              |
| FR-021 | Design language: The Route Sign                                                    | âœ… â€” â‰¤4 px corners, no shadows, oklch tokens                                                                                                |
| FR-022 | Plotting-mode toggle (Automatic / Manual)                                          | â›” â€” superseded by single-mode chain model (Select/Add)                                                                                       |
| FR-023 | Automatic mode: instant road-snapped line per click                                | ðŸŸ¡ â€” folded into the chain model + debounced snap                                                                                            |
| FR-024 | Manual mode: place all stops, then "Connect"                                       | â›” â€” rewire via StopEditor "Connected from/to"                                                                                                |
| FR-025 | Undo / redo                                                                        | âœ… â€” 5 history kinds, coalescing, `mod+z`/`mod+shift+z`                                                                                       |
| FR-026 | Layer toggles: Stops / Terminals / Routes                                          | âœ… â€” per-stop-type markers (incl. terminal), route visibility, basemap style/opacity, marker labels (shape differs from the trio spec)        |
| FR-027 | Detour conditional triggers (server)                                               | â›” â€” **R2 withdrawn**; activation is a navigation concern, not an admin model                                                                 |
| FR-028 | No-stop loading/unloading segments                                                 | âœ… â€” **R3**: two-click range editor with `no_loading` / `no_unloading` / `both` in the dedicated restriction mode                             |
| FR-029 | Triggers affect path only; no ETA                                                  | âœ… â€” no trigger model; no ETA anywhere (ADR-0009)                                                                                             |

## 8. Success criteria (with status)

| SC     | Criterion                                                          | Status                                                                      |
| ------ | ------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| SC-001 | Admin finds any route by name or code                              | âœ… â€” search + status filter                                              |
| SC-002 | Route rows show all four facts                                     | ðŸŸ¡ â€” see FR-004                                                         |
| SC-003 | Four row actions (Edit route / Edit name / Modify status / Delete) | ðŸŸ¡ â€” inline pencil/trash + Active switch + RouteGroup name edit         |
| SC-004 | Right panel is contextual                                          | âœ…                                                                         |
| SC-005 | Empty state is understood                                          | âœ…                                                                         |
| SC-006 | Map editor: no header, action bar, all three actions               | âœ… â€” no header inside the map; actions live in the header and right rail |
| SC-007 | Multi-stop route, chronological, start/end on stop, loop OK        | âœ…                                                                         |
| SC-008 | Full-path snap preview with Apply/Revert                           | âœ… â€” auto-commit variant (FR-013)                                        |
| SC-009 | Create a nested detour                                             | âœ… â€” **R1**                                                              |
| SC-010 | Create a no-stop segment                                           | âœ… â€” **R3**                                                              |
| SC-011 | Stop shapes differ by type                                         | âœ…                                                                         |
| SC-012 | Detour visually distinct                                           | âœ… â€” **R1**                                                              |
| SC-013 | Safety-net regression: nothing lost on refresh/crash               | âœ… â€” drafts + undo + conflict recovery                                   |
| SC-014 | Import JSON placeholder present                                    | âœ… â€” **R8** for real import                                              |
| SC-015 | Automatic/Manual switch visible                                    | â›” â€” superseded design                                                   |
| SC-016 | Undo/redo restores any edit                                        | âœ…                                                                         |
| SC-017 | Layer toggles hide/show each layer                                 | âœ…                                                                         |
| SC-018 | Conditional trigger round-trips server                             | â›” â€” **R2 withdrawn**                                                    |
| SC-019 | No ETA anywhere                                                    | âœ… â€” duration stripped at proxy; none displayed                          |

## 9. Map stack (ADR-0013 + today's reality)

- **Renderer:** MapLibre GL via react-map-gl v8. **One persistent instance** for the app lifetime (created once in `MapProvider`).
- **Tiles:** OpenFreeMap vector styles (`bright`, `positron`, `liberty`) â€” OSM data, **no key** (`lib/tiles.ts`). The old "Mapbox vector vs OSM raster" split is obsolete.
- **Directions proxy:** `GET /api/admin/mapbox/directions` (server, `api/mapbox.ts`) â€” takes ordered `[lng, lat]` coordinates, returns `SnappedPath` (`polyline`, `distanceMeters`, `snapped`, `warning`). **Duration is stripped** (ADR-0009). Requires `MAPBOX_SECRET_TOKEN`; without it the server returns a mock path so the UI degrades gracefully (warning banner, straight-line never committed).
- **Geocoding:** Mapbox **Search Box `/forward`**, one call â€” `GET /api/admin/mapbox/geocode?q=&proximity=` returns located candidates (`GeocodeHit`, `[lng, lat]` included), biased with the **camera centre** as `proximity` (validated server-side, falling back to Iloilo City) plus `country=ph`. Never `radius`, never `bbox`: both were measured as ignored on `/forward`, so camera scoping is done client-side (`poiScope.ts`). It answers `warning: "no_token" | "upstream_error" | null` so the pill can say _why_ it is empty, and it is same-origin, so `connect-src` still names no third-party geocoder (issue #16). The classic `/geocoding/v5` endpoint was dropped because it has no POI coverage here â€” a mall search came back as the road it stands on.
- **Coordinate order:** `[lng, lat]` only â€” no conversion layer.

## 11. Known limitations & gotchas

1. **`[lng, lat]` everywhere** â€” a swapped pair puts stops in the ocean; there is no converter (ADR-0013).
2. **No ETA** â€” do not "helpfully" surface `duration`; the proxy strips it (ADR-0009).
3. **Numeric columns are strings** in drizzle â€” `Number()` at the handler layer.
4. **Route delete is a hard cascade**; directions/stops/detours/restrictions/fare-configs are **soft** (except fare-config default/active guards). The delete confirm text must stay honest about this.
5. **One MapLibre instance** â€” never mount a second map; reset viewport/perspective rather than re-creating (ADR-0013).
6. **Workspace width gates** â€” right column hides < 1024 px; map floor 420 px; `NarrowWindowGate` owns the fallback UI.
7. **Snap straight-line fallback is never committed** â€” committing it would silently corrupt geometry; it renders dashed + warning.
8. **Undo does not cover reorder/link edits** â€” documented in `plottingHistory.ts`; keep it that way or extend deliberately.
9. **Concurrent plotting is resolved, not prevented** â€” two Accounts may plot at once; a save based on a stale Direction Version is refused and reconciled by the resolver (stops and Route details merge, the polyline takes one side and re-snaps on request). Nothing is overwritten silently, and nothing is merged geometrically.
10. **Detours and restrictions are implemented** (M2c/M2d) â€” the branch switcher creates/edits alternative routes and the restriction editor owns a range on the main route or a detour; both write through `routesApi` with the aggregate Direction Version, so a stale editor is refused rather than last-write-wins. See Â§5.4 and Â§5.10.
11. **Server auth hardening** â€” login is throttled (5-failure account/source blocks) and origin-guarded (`ADMIN_ORIGINS`); do not bypass for local dev except via `ALLOW_DEV_CREDENTIAL`.
12. **`/routes/overview` is a reserved slug** â€” the overview endpoint coexists with `/routes/:routeId`; keep the guard.
13. **Fare configs: exactly one default** â€” enforced server-side; the form pre-validates `validateDefaultUnset`.
14. **Prettier** â€” this file is formatted by Prettier (`pnpm format:check`); keep tables/pipes Prettier-clean.

## 13. Reference index

| Need                       | Where                                                                           |
| -------------------------- | ------------------------------------------------------------------------------- |
| Workspace spec / tasks     | `specs/008-admin-route-workspace-refactor/`                                     |
| Design decisions           | `docs/adr/` (Appendix F)                                                        |
| Shared types & zod schemas | `packages/shared/src/{types,schemas}/`                                          |
| DB schema (drizzle)        | `apps/server/src/db/schema.ts`                                                  |
| Server routes              | `apps/server/src/api/*.ts`                                                      |
| Validation rules           | `apps/server/src/domain/validation.ts`                                          |
| Export assembler           | `apps/server/src/domain/export.ts`                                              |
| Env vars                   | `apps/server/src/config/env.ts`                                                 |
| Admin API client           | `apps/admin/src/lib/api.ts`                                                     |
| Editing core               | `apps/admin/src/features/routes/workspace/editing/`                             |
| Plotting facade            | `apps/admin/src/features/routes/workspace/plotting/store.ts` (over the session) |
| History                    | `apps/admin/src/lib/plottingHistory.ts`                                         |
| Drafts                     | `apps/admin/src/lib/draft.ts`                                                   |
| Design tokens              | `apps/admin/src/index.css` (Appendix E)                                         |
| Visual system              | `DESIGN.md`, `PRODUCT.md`, `apps/mobile/.impeccable/surfaces/apps-mobile.md`    |

## 14. Getting started

```bash
pnpm install
pnpm --filter server db:up               # local compose Postgres (backend only)
cd apps/server && cp .env.example .env   # DATABASE_URL, BETTER_AUTH_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD, optional MAPBOX_SECRET_TOKEN
pnpm dev                                  # turbo: runs server + admin
```

Open `http://localhost:5173`, sign in with the admin credential. Without `MAPBOX_SECRET_TOKEN`, plotting works but snapping shows the degraded mock-path warning.

Quality gates before commit: `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm --filter admin test`, `pnpm --filter server typecheck`, `pnpm --filter server test` (integration suite needs the local compose Postgres up: `pnpm --filter server db:up`, plus `apps/server/.env`). Tests are written first (TDD: red before implementation); the server's original per-task plan is `specs/001-local-supabase-backend/tasks.md`.

---

## Appendix D â€” Fare rule (ADR-0001)

> **Note:** the shared `fareCalculator` exists (R5, `@komyuter/shared`) and the
> admin fare form previews it. The mobile app has no fare code yet; it consumes
> the function when it adds fare display. The rule below is the single truth.

LTFRB fare formula (defaults â‚±13 / 4 km / â‚±1.80 per km; `student_discount_pct` and `senior_discount_pct` default 20):

```
fare = base_fare + max(0, dist_km - base_distance_km) Ã— rate_per_km
discounted = fare Ã— (1 - discount_rate)
```

- The **displayed** fare is always the exact per-leg total.
- The Dijkstra **internal** cost is base-on-board + marginal â‚±1.80/km â€” deliberately NOT the per-edge LTFRB formula. Do not "fix" it.
- `@komyuter/shared` owns `fareCalculator` + shared types â€” reuse, never reimplement.

## Appendix E â€” Design tokens (`apps/admin/src/index.css`, Route Sign grammar)

- **Corners:** `--radius: 0.25rem` â€” **â‰¤ 4 px**, flat enamel plates (the old "12 px pill-friendly" value is obsolete).
- **Color:** oklch tokens â€” `background` (pure white ground), `foreground`, `primary` (signboard green-blue), `signal` (amber), `destructive`, `border`, `muted`, `card`, `popover`, `sidebar`-family.
- **Type:** Geist Variable (body) + Baloo 2 Variable (display headings) â€” the Route Sign hand-painted lettering feel.
- **Elevation:** no shadows â€” separation via borders, whitespace, and plate fills only.
- **Icons:** lucide-react stroke style, consistent with the sign-plate linework.

## Appendix F â€” ADR index (`docs/adr/`)

| ADR  | Decision                                                                           | Status                                                |
| ---- | ---------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 0001 | Fare-ranking cost = base-on-board + marginal â‚±1.80/km                            | live                                                  |
| 0002 | Per-edge-type normalization, clamped [0,1]; transfer distance 0                    | live (routing)                                        |
| 0003 | Trace validity via max-speed discriminator (10â€“45 km/h)                          | live (routing)                                        |
| 0004 | Backend framework = Fastify v5                                                     | live                                                  |
| 0005 | No Redis â€” local Postgres state                                                  | live                                                  |
| 0006 | Supabase Auth â€” admin-gated CRUD, anonymous commuter                             | **superseded by 0035** (Better Auth)                  |
| 0007 | Admin Leaflet map                                                                  | **superseded by 0013** â€” never ship the Leaflet map |
| 0008 | Detour replacement model (data model)                                              | live                                                  |
| 0009 | No ETA anywhere                                                                    | live                                                  |
| 0010 | Single-region dataset (Iloilo)                                                     | live                                                  |
| 0011 | Auto-derived return direction (reverse of base)                                    | live                                                  |
| 0012 | Detour conditional triggers â€” **withdrawn 2026-11-07**; trigger model removed    | withdrawn                                             |
| 0013 | Admin MapLibre + Mapbox directions proxy; `[lng, lat]`; one instance               | live                                                  |
| 0014 | Admin workspace layers (fixed 256/336 columns, full-bleed map)                     | live                                                  |
| 0015 | Workspace floating plates over the map (five-track grid)                           | live                                                  |
| 0016 | Require `MAPBOX_SECRET_TOKEN`; remove mock/OSM fallbacks                           | **proposed** â€” not yet implemented                  |
| 0017 | Backend navigation runtime â€” keep Node CRUD, extract a native navigation service | decided â€” seam only, no migration                   |
| 0018 | Deployment topology and production data plane                                      | decided â€” implemented (M1); pipeline live (M4)      |
| 0019 | Authorization model â€” Roles as data, Super Admin as ownership                    | decided â€” implemented in milestones M2a and M2b     |
| 0020 | Concurrent-plotting safety â€” version stamp and client-side merge                 | decided â€” implemented in milestone M2c              |
| 0021 | Branching, environments, one database per environment                              | decided â€” live; database now Railway (0035)         |
| 0022 | Railway platform utilization and deploy mechanics                                  | decided â€” implemented and live (M1, M4)             |
| 0023 | Documentation scope â€” why and rules, not how                                     | decided â€” live                                      |
| 0024 | Route workspace context column (supersedes ADR-0015 Â§2's track list)              | decided â€” implemented                               |
| 0025 | Attribution â€” `created_by`/`updated_by` are Account references                   | decided â€” implemented                               |
| 0026 | Service area and coverage â€” two boundaries, server-enforced                      | decided â€” implementation not started                |
| 0027 | Dataset versions, proposals and publish â€” snapshots with a pointer               | decided â€” implementation not started                |
| 0028 | Direction waypoints â€” shaping points, snap modes and manual segments             | decided â€” implementation not started                |
| 0029 | Open routing and geocoding stack â€” remove Mapbox from the critical path          | decided â€” implementation not started                |
| 0030 | Mobile renderer and Geo-AR â€” MapLibre on both surfaces                           | decided â€” implementation not started                |
| 0031 | Stop identity survives a save â€” upsert instead of replace                        | decided â€” implemented in milestone M2c              |
| 0033 | Route header and detour switcher                                                   | accepted â€” implemented 2026-11-03                   |
| 0034 | A lossless dataset export (v1.2)                                                   | decided â€” implemented in milestone M4               |
| 0035 | Railway Postgres + in-app auth (Better Auth), retiring Supabase                    | decided â€” implemented; cutover 2026-12-31           |
| 0036 | Shared geometry rules, tolerances and validation policy                            | decided â€” implemented                               |

## Appendix H â€” Glossary

- **Administrator** â€” the admin Account (Better Auth, ADR-0035) that can edit the dataset; commuters are anonymous.
- **Route Sign** â€” the shared visual grammar of the admin + commuter app: flat enamel sign-plate, white ground, green-blue + amber, â‰¤ 4 px corners, no shadows.
- **Workspace state** â€” `empty` / `overview` / `focus` / `edit`, derived from (selection, draft). A **search session** (`searchActive`) is a transient overlay on top of these, never a fifth state.
- **Connection** â€” a `from`/`to` stop pair; the chain of connections produces the direction polyline.
- **Draft** â€” in-progress plotted stops persisted to `localStorage` per Account (24 h TTL), with the base it was loaded from.
- **Snap** â€” road-following of the chain polyline via the Mapbox directions proxy; auto-committed into history.
- **Detour** â€” a nested alternative path for a direction, defined by entry/exit points + a detour polyline + commuter/driver instructions + notable stops (ADR-0008); edited in the right properties rail and managed from the header branch popover (ADR-0033).
- **Restriction** â€” a **coordinate-index range** of a direction's base polyline with boarding/alighting rules (`reason` + `affects`); `affects = both` = no-stop segment (dedicated restriction mode, R3).
- **Fare configuration** â€” a named LTFRB fare table; exactly one default.
- **Base / Return** â€” the two directions of a route; return is auto-derived from base (ADR-0011).
