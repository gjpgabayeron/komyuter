# Komyuter Admin Backend (Fastify)

Fastify v5 API for the Komyuter admin dashboard. It manages the transit data
model (routes, directions, stops, detours, restrictions, fare configurations)
against Postgres + PostGIS, and exports the complete plotted dataset as a
single JSON file for the Collaboratory validation script.

## Prerequisites

- Node.js 22 LTS, pnpm 12.11.2 (the pin in the root `package.json`), Docker (Docker Desktop running).
- Supabase CLI — legacy only, until PR-C (ADR-0035): needed to run the local
  Supabase Auth stack for server sign-in and the integration suite during
  PR-A/PR-B. The local database no longer comes from Supabase.

## Setup

```sh
# 1. Create your .env from the template.
cp apps/server/.env.example apps/server/.env

# 2. Install workspace dependencies.
pnpm install

# 3. Build the local database from scratch: compose Postgres (port 54322),
#    the full migration chain in supabase/migrations/ via the shared runner,
#    and the seeded dev admin + default fare configuration.
pnpm --filter server db:reset

# 4. Run the server (starts Fastify on http://localhost:3000).
pnpm --filter server dev
```

`db:reset` destroys only the local compose volume (`docker compose down -v`)
then migrates and seeds; it refuses non-loopback `DATABASE_URL`s, so it can
never touch a hosted database. Day-to-day: `db:migrate` applies pending
migrations, `db:seed` re-provisions the dev admin and default fare
configuration idempotently, `db:up`/`db:down` manage the compose service.

The seed provisions the single admin account — as the Super Admin, holding
the Administrator Role — and the default fare configuration (FR-015/FR-016),
created through the Better Auth API locally. The server selects its auth
provider with `AUTH_PROVIDER` (default `supabase`, the deployed behaviour
until the PR-C cutover — ADR-0035): to sign in locally against the seeded
compose identity, set `AUTH_PROVIDER=better-auth` (with a
`BETTER_AUTH_SECRET`) in `.env` before `pnpm --filter server dev`. The
integration suite forces `better-auth` itself and needs no Supabase stack.

## Authenticating as admin

Sign in with the seeded admin credentials (from your `.env`) to obtain an
access token:

```sh
# POST http://localhost:3000/api/auth/login
#   body: { "email": "<ADMIN_EMAIL>", "password": "<ADMIN_PASSWORD>" }
# → { "access_token": "..." }
export TOKEN="..."   # send as: Authorization: Bearer $TOKEN
```

(Locally this needs `AUTH_PROVIDER=better-auth` — see Setup.)

All admin routes live under `/api/admin` and require this Bearer token
(`401` if missing/invalid, `403` if the user is not an admin).

## API surface

| Method & path                                              | Purpose                                              |
| ---------------------------------------------------------- | ---------------------------------------------------- |
| `GET /api/status`                                          | Health + dataset stats (public)                      |
| `GET/POST /api/admin/routes`                               | List / create routes (soft-delete via `DELETE`)      |
| `GET/PUT/DELETE /api/admin/routes/:routeId`                | Read / update / deactivate a route                   |
| `GET/POST /api/admin/fare-configs`                         | List / create fare configurations                    |
| `GET/PUT/DELETE /api/admin/fare-configs/:fareConfigId`     | Read / update / deactivate                           |
| `GET/POST /api/admin/routes/:routeId/directions`           | List / create directions (+ inline stops)            |
| `GET/PUT/DELETE /api/admin/directions/:directionId`        | Read / update / deactivate                           |
| `GET/POST /api/admin/directions/:directionId/stops`        | List / add stops                                     |
| `PUT/DELETE /api/admin/stops/:stopId`                      | Update / deactivate a stop                           |
| `GET/POST /api/admin/directions/:directionId/detours`      | List / add detours                                   |
| `PUT/DELETE /api/admin/detours/:detourId`                  | Update / deactivate a detour                         |
| `GET/POST /api/admin/directions/:directionId/restrictions` | List / add restrictions                              |
| `PUT/DELETE /api/admin/restrictions/:restrictionId`        | Update / deactivate a restriction                    |
| `GET /api/admin/export/dataset`                            | Download the full dataset as `komyuter-dataset.json` |

Responses use the envelope `{ success, data | error }`. Error codes:
`UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409),
`VALIDATION_ERROR` (422), `INTERNAL` (500). Geometry is GeoJSON with
`[longitude, latitude]` order everywhere.

## Quality gates

```sh
pnpm --filter server typecheck   # tsc --noEmit
pnpm --filter server test        # vitest run (unit + integration)
```

The integration suite requires the local Supabase stack to be running and
`apps/server/.env` to be present (the tests build the real app against
`DATABASE_URL`/`SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`). The local database
itself now comes from `db:reset` (compose Postgres); PR-B moves the harness
onto it.

Full validation scenarios live in `specs/001-local-supabase-backend/quickstart.md`.
