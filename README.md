# Nexus Inventory

IT asset management: a register of laptops and other units, a public form where employees request one, and the workflow to approve, assign, return, repair and scrap units. Every change is kept in history.

It runs as three containers on any machine with Docker: the web app (nginx), the API (Node.js) and PostgreSQL. Nothing depends on Supabase or any other hosted service.

## Quick start

```bash
cp .env.example .env              # then set a long random POSTGRES_PASSWORD
docker compose up -d --build --wait
docker compose run --rm api node dist/cli/seed-root.js \
  --email you@company.com --name "Your Name" --employee-id E001
```

The seed command asks for a password (or set `ROOT_PASSWORD`). Open http://localhost:8080 and sign in.

`COOKIE_SECURE=true` (the default) means sign-in cookies are only sent over HTTPS. Put the app behind an HTTPS reverse proxy in production. To try it over plain `http://localhost`, set `COOKIE_SECURE=false` in `.env`.

The database is not published to the host. Migrations run when the API starts, under an advisory lock, so several API containers can start together.

## Roles

| Who | Can do |
| --- | --- |
| Anyone (no sign-in) | Submit a request. Track it with the request ID **and** their employee ID. |
| Admin | See inventory, requests and loans. Assign units, accept returns, send units for repair and finish repairs. Propose edits to a unit. |
| Root | Everything an Admin can, plus: approve or reject requests, add, import and scrap units, review proposed edits, and manage users and roles. |

New accounts sign up and wait for a Root to approve them. A suspended user is signed out at once. These are defaults chosen for this rebuild; the PR lists them so they can be changed.

## Architecture

A modular monolith: one API process, split into modules that own their tables and talk to each other only through each module's `index.ts`.

```
apps/api       Fastify API
  src/modules/
    identity   users, roles, sign-in, sessions          (users, sessions)
    assets     the unit register and shelf status        (assets)
    requests   public form, tracking, approve/reject     (asset_requests)
    custody    assign, return, replace, scrap: moves that touch a request and a unit together
    revisions  proposed edits and their review           (asset_revisions)
    imports    CSV import
    reporting  dashboard, lists, history, exports (read-only)
    events     live updates (Postgres LISTEN/NOTIFY → server-sent events)
  migrations/  numbered SQL files, applied in order and recorded
apps/web       React app; talks only to /api
packages/shared  types, validation schemas, CSV parser shared by both
load/k6.js     load test
```

**Why this stack.** The data is relational and the hard rules are relational: one open loan per unit, unique serials and service tags, request IDs that never clash, assign and return that update two tables at once. PostgreSQL enforces those with constraints and row locks, so the rules hold even when two people click at the same moment. A single Node.js API keeps one language across the app and the server, and shares the validation code with the web app. Fastify is fast and has schema-first routing. Kysely gives typed SQL without hiding the queries, which matters for the locks and indexes. Sessions are opaque random tokens stored hashed in Postgres, so a suspension or role change takes effect on the next request. Live updates use Postgres `LISTEN/NOTIFY` and server-sent events, so no extra broker is needed.

**Concurrency.** Each custody move runs in one transaction. Rows are locked in a fixed order (requests, then units, each by ID) so two moves on the same rows wait for each other instead of deadlocking. A deadlock or serialization failure is retried; if it still fails the API answers 409, never 500. Public request limits are checked and applied under per-employee and per-email locks.

## Moving data from Supabase (one time)

The import only reads from Supabase. Run it once against an empty new database.

```bash
# dry run: checks everything and prints a report, saves nothing
docker compose run --rm -e SOURCE_DATABASE_URL='postgres://postgres:PASSWORD@db.PROJECT.supabase.co:5432/postgres' \
  api node dist/cli/import-supabase.js
# then save it
docker compose run --rm -e SOURCE_DATABASE_URL='...' api node dist/cli/import-supabase.js --apply
```

Users keep their Supabase passwords; they are upgraded to Argon2id at the next sign-in. An account without a Supabase password gets a locked password; set one with:

```bash
docker compose run --rm api node dist/cli/reset-password.js --email someone@company.com
```

## Backups

```bash
docker compose exec db pg_dump -U nexus -Fc nexus > nexus-$(date +%F).dump
docker compose exec -T db pg_restore -U nexus -d nexus --clean < nexus-YYYY-MM-DD.dump
```

## Development

Needs Node.js 22 and a local PostgreSQL 16.

```bash
npm ci
export DATABASE_URL=postgres://nexus:nexus@localhost:5432/nexus
npm run db:migrate
npm run db:seed-root -- --email you@company.com --name "You" --employee-id E001
npm run dev:api        # http://localhost:3000
npm run dev:web        # http://localhost:5173, proxies /api to the API
```

### Checks and tests

```bash
npm run check          # typecheck, lint, unit + integration tests, npm audit
npm run test:coverage
```

API tests run against a real PostgreSQL: each test file creates and drops its own database. Set `TEST_DATABASE_URL` to a superuser connection (default `postgres://nexus:nexus@localhost:5432/postgres`).

Browser tests (Playwright) run against a running stack. Set `RATE_LIMIT_ENABLED=false` and `COOKIE_SECURE=false` in `.env` first, start the stack and seed the Root, then:

```bash
E2E_BASE_URL=http://localhost:8080 ROOT_EMAIL=... ROOT_PASSWORD=... npm run e2e
```

Load test (k6), against the same stack:

```bash
docker run --rm --network host -v "$PWD/load:/load" \
  -e BASE_URL=http://localhost:8080 -e ROOT_EMAIL=... -e ROOT_PASSWORD=... \
  grafana/k6 run /load/k6.js
```

It imports 5,000 units, then runs lists, search, the dashboard, public tracking and the full request-to-return flow in parallel, with many users racing for the same units. It fails if p95 latency or the error rate goes over its limits, or if the number of assigned units and open loans disagree at the end.

CI (`.github/workflows/ci.yml`) runs all of the above on every push and pull request.
