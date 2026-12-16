# Nexus Inventory

IT asset management: a register of laptops and other units, a signed-in page where employees request one, and the workflow to approve, assign, return, repair and scrap units. Every change is kept in an append-only audit log, employees get email about their requests, and offboarding collects every unit before someone leaves.

It runs as three containers on any machine with Docker: the web app (nginx), the API (Node.js) and PostgreSQL. Nothing depends on Supabase or any other hosted service.

## Quick start

```bash
cp .env.example .env              # then set long random POSTGRES_PASSWORD and APP_DB_PASSWORD
docker compose up -d --build --wait
docker compose run --rm api node dist/cli/seed-root.js \
  --email you@company.com --name "Your Name" --employee-id E001
```

The seed command asks for a password (or set `ROOT_PASSWORD`). Open http://localhost:8080 and sign in.

To start from real-looking starter data instead (on an empty stack, in place of seed-root): `docker compose run --rm -e SEED_PASSWORD api node dist/cli/seed-starter.js`. It adds a Root, an Admin and six employees, all in the employee directory (so the Root and the Admin can also sign in as employees), and 10 to 15 units in each category, with loans, a return, repairs and write-offs. Everyone shares `SEED_PASSWORD` (or a generated one, printed once).

To add the one Super Admin (the platform owner), run `docker compose run --rm api node dist/cli/seed-super-admin.js --email owner@company.com --name "Owner" --employee-id E000` (password from `SUPER_ADMIN_PASSWORD`, a prompt, or generated).

`COOKIE_SECURE=true` (the default) means sign-in cookies are only sent over HTTPS. Put the app behind an HTTPS reverse proxy in production. To try it over plain `http://localhost`, set `COOKIE_SECURE=false` in `.env`.

The database is not published to the host. Migrations run in the `migrate` service before the API starts, as the database owner, under an advisory lock. The API itself then signs in as `nexus_app`, a login that can read and write the app's tables but can't change or delete the audit log, add rows to it directly, or switch its guards off (see Security). The migrate service sets that login's password from `APP_DB_PASSWORD` each time it runs.

## Roles

| Who | Can do |
| --- | --- |
| Anyone (no sign-in) | The home page, with **Sign in** and **Staff sign in**. With `REQUIRE_EMPLOYEE_SIGN_IN=false` the API also takes anonymous requests and tracking by request ID **and** employee ID; the web app no longer offers them. |
| Employee (password) | Sign in on the Employee tab with their work email and the password a Root set (they can change it). Admins and Roots in the directory use their staff password there. See their own requests with their progress, send new ones, edit a pending one and cancel one before a unit is handed over. An older emailed sign-in link still works once. |
| Admin | See inventory, requests, loans, the employee directory and offboarding checklists. Approve or reject requests (also in bulk), assign units, accept returns (one at a time or in bulk), send units for repair and finish repairs. Propose edits to a unit. |
| Root | Everything an Admin can, plus: add, import and scrap units (also in bulk), link accessories to units, review proposed edits, manage the employee directory, run offboarding, read the audit log and the email list, and manage users and roles. |
| Super Admin | The platform owner: one account, made only by the `seed-super-admin` command. Everything a Root can. Roots and Admins cannot see, change, suspend or remove it, and its actions and its account changes are left out of the users list, audit log, email list and unit timelines they see. The entries are kept and shown to the Super Admin. Staff send their own requests from My requests, as employees, when they are in the directory. |

With `REQUIRE_EMPLOYEE_SIGN_IN=true` anonymous requests and tracking are closed, and every request comes from a signed-in employee. The Employees page shows each person's role (Employee, Admin, Root) and lets a Root set or reset an employee's password. Requests from a signed-in employee are marked **Verified** in the queue.

## Features added for day-to-day work

- **Audit log** (Root, "Audit Log"): every insert, update and delete on units, requests, edits, accounts, employees and offboardings is written by database triggers into `audit_events`, with who did it (admin, employee, the public form or the system), when and what changed. The table is append-only: updates and deletes on it are refused by the database, and the API's own database login has no right to change it at all. Each unit's profile shows its own timeline from the same log.
- **Employee directory** (Root edits, Admin reads): add people one by one or import a CSV (`Employee ID, Name, Email, Department`). Marking someone as left signs them out.
- **Offboarding**: start it for a person and their pending and approved requests close, and nothing new can be requested, approved or handed to them (checked in the database). The checklist lists every unit and accessory still out; take each return or mark it lost (the unit is scrapped with the reason). It completes only when nothing is out, and the person is then marked as left.
- **Accessories**: link a charger, dock, mouse and so on to a laptop, PC, iMac or phone. They go out and come back with it, a linked accessory can't be handed out on its own, and scrapping a unit unlinks its accessories.
- **Bulk actions**: tick up to 100 rows to approve requests, accept returns (optionally into repair) or scrap units. Each row succeeds or fails on its own and the result says which; bulk scrap skips units that are out on loan.
- **Email**: employees get an email when their request is approved, rejected, handed over or returned, and a reminder before a loan is due (`REMINDER_DAYS_BEFORE`). Email goes through an outbox table, so nothing is lost if the mail server is down: it is retried with backoff, and a Root can see every email and send a failed one again. Sign-in and password links are wiped from the table once sent.
- **Password reset by email** for admins: "Forgot password?" on the sign-in page sends a link that works once, for 30 minutes. Setting a new password signs out every session.

New accounts sign up and wait for a Root to approve them. A suspended user is signed out at once. These are defaults chosen for this rebuild; the PR lists them so they can be changed.

## Architecture

A modular monolith: one API process, split into modules that own their tables and talk to each other only through each module's `index.ts`.

```
apps/api       Fastify API
  src/modules/
    identity   users, roles, sign-in, sessions          (users, sessions)
    assets     the unit register and shelf status        (assets, asset_counts, asset_count_deltas)
    requests   public form, tracking, approve/reject     (asset_requests)
    custody    assign, return, replace, scrap: moves that touch a request and a unit together
    revisions  proposed edits and their review           (asset_revisions)
    imports    CSV import
    reporting  dashboard, lists, history, exports (read-only)
    events     live updates (Postgres LISTEN/NOTIFY → server-sent events)
    audit      the audit log, read-only                   (audit_events, written by triggers)
    notifications  outgoing email through an outbox         (email_outbox)
    employees  directory, emailed sign-in links, the employee's own requests  (employees, employee_sessions, employee_sign_in_tokens)
    offboarding  checklists and the request gate          (offboardings)
    bulk       many approvals, returns or scraps in one call, each in its own transaction
  migrations/  numbered SQL files, applied in order and recorded
apps/web       React app; talks only to /api
packages/shared  types, validation schemas, CSV parser shared by both
load/          k6 load and stress tests, bulk seed data, data-rule checks
```

**Why this stack.** The data is relational and the hard rules are relational: one open loan per unit, unique serials and service tags, request IDs that never clash, assign and return that update two tables at once. PostgreSQL enforces those with constraints and row locks, so the rules hold even when two people click at the same moment. A single Node.js API keeps one language across the app and the server, and shares the validation code with the web app. Fastify is fast and has schema-first routing. Kysely gives typed SQL without hiding the queries, which matters for the locks and indexes. Sessions are opaque random tokens stored hashed in Postgres, so a suspension or role change takes effect on the next request. Live updates use Postgres `LISTEN/NOTIFY` and server-sent events, so no extra broker is needed.

**Concurrency.** Each custody move runs in one transaction. Rows are locked in a fixed order (requests, then units, each by ID) so two moves on the same rows wait for each other instead of deadlocking. A deadlock or serialization failure is retried; if it still fails the API answers 409, never 500. Public request limits are checked and applied under per-employee and per-email locks.

**Counts at scale.** Lists show exact totals up to 10,000 matches and "10,000+" beyond that, so a broad search never counts a million rows. Unit counts for the dashboard and the brand filters are kept by database triggers in `asset_counts`: each write statement appends its net change to `asset_count_deltas` (no shared counter row, so writers never wait on each other), and the API folds those into the totals every 5 seconds. A read adds both tables, so it is exact whether or not a fold has run. The API also keeps the last result in memory until a unit changes; changes from other processes arrive through `LISTEN/NOTIFY`, and while that listener is down nothing is served from memory.

## Security

- **Passwords**: at least 12 characters, not one of the 10,000 most common passwords, and not containing the person's name, email or employee ID (OWASP ASVS 2.1). Stored with Argon2id (OWASP parameters). Changing a password signs out every other session.
- **Sign-in limits**: 10 attempts per IP address per 15 minutes, and separately 10 failed attempts per account per 15 minutes, whatever the address, so a spread-out guessing attack on one account is stopped. A successful sign-in clears the account's count. Unknown emails are limited the same way, so the answers don't reveal which accounts exist.
- **Rate limits are kept in PostgreSQL** (`rate_limit_hits`), so they survive an API restart and hold across any number of API processes. Expired entries are swept hourly.
- **Sign-up** answers the same for a new email and one that already has an account, and stores nothing for the duplicate, so it can't be used to find out who has an account. The trade-off: someone who signs up twice is not told why they can't sign in; a Root can see pending and existing accounts.
- **Sessions**: random 256-bit tokens, stored only as SHA-256 hashes. The cookie is `HttpOnly`, `SameSite=Strict`, and with `COOKIE_SECURE=true` it is named `__Host-nexus_session`, which browsers only accept over HTTPS from this exact host. Sessions slide for 12 hours of use and end after 7 days at most; each account keeps its 10 newest sessions, so an 11th sign-in signs out the oldest one (scripts should reuse one session). Suspending a user ends their sessions at once, and a role change applies from their next request.
- **CSRF**: every state-changing request must carry `X-Requested-With`, which browsers can't add cross-site without a CORS preflight the API refuses.
- **Logs**: sign-ins, refused sign-ins (with the reason and IP), password changes, role changes, approvals, suspensions and removals are logged as `auth.*` events, without emails or passwords.
- **Emailed links** (employee sign-in, password reset): 256-bit random tokens stored only as hashes, usable once, valid for 15 and 30 minutes. Asking for one answers the same whether or not the email is known. The links are never written to the logs.
- **Audit log integrity**: the API runs as `nexus_app`, which can only read the log; the triggers that write it run with the owner's rights. Every event is also sealed (within about 5 seconds) into a SHA-256 hash chain (`audit_chain`), where each link covers the event and the link before it. `docker compose run --rm api node dist/cli/audit-verify.js` checks the whole chain and prints the latest link, for example `2041337:9f3c…`. Keep that line somewhere the database's admins can't change (a ticket, an email to yourself) and pass it back later (`audit-verify.js 2041337:9f3c…`) to check nothing was cut off the end.
  What this does and doesn't stop: the app, and anyone who takes over the app, can't edit the log. Someone with the database owner's or a superuser's password still can: they can switch the triggers off, edit or delete events and even rebuild the chain from that point. A changed, removed or slipped-in event is reported by `audit-verify`; a rebuilt chain or a cut-off end is caught only by comparing with a latest link saved outside the database. An edit made in the few seconds before an event is sealed is not caught. Keep the owner password for the migrate service and backups only.
- Not included yet: a second sign-in step (TOTP) for Root accounts. HSTS belongs on the HTTPS proxy in front of the app.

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

## Email

By default (`MAIL_TRANSPORT=log`) nothing is sent: each email is written to the API log without its links. To send real email, set in `.env`:

```bash
MAIL_TRANSPORT=smtp
SMTP_URL=smtps://user:password@smtp.example.com:465
MAIL_FROM="Nexus IT <it@example.com>"
APP_BASE_URL=https://assets.example.com     # links in emails point here
```

`NOTIFY_EMPLOYEES=false` turns off the request emails; sign-in and reset links still go out.

Email is sent from an outbox table, a few at a time (`MAIL_CONCURRENCY`, default 5, which is also how many SMTP connections each API container keeps open). While there is a backlog it keeps sending in batches of 50 for up to 4 seconds at a time. Sign-in and reset links go before status emails.

SMTP can't promise an email goes out exactly once: if the API stops after the mail server took an email but before it saved that, the email is sent again when its claim runs out (after 2 minutes). Both copies then carry the same `Message-ID` (built from the outbox row), so mail servers and inboxes that drop repeats drop the second, and anyone else can see it is the same message.

## Backups

```bash
scripts/backup.sh                                   # writes backups/nexus-<time>.dump, checks it, keeps the newest 14
scripts/restore.sh backups/nexus-<time>.dump --yes  # replaces the database
```

The backup runs while the app is in use. Run it daily from cron, for example `15 2 * * * cd /opt/nexus && scripts/backup.sh >> backups/backup.log 2>&1`, and copy the files to another machine. The restore first saves the current database to `backups/before-restore-*.dump`, stops the API, restores into a new database and swaps it in only if that worked, runs the migrate service to give the API's login its rights again, then starts the API.

## Development

Needs Node.js 22 and a local PostgreSQL 16.

```bash
npm ci
export DATABASE_URL=postgres://nexus:nexus@localhost:5432/nexus
npm run db:migrate
npm run db:seed-root -- --email you@company.com --name "You" --employee-id E001
# Optional: the one Super Admin (platform owner). Password from SUPER_ADMIN_PASSWORD, a prompt, or generated.
npm run db:seed-super-admin -- --email owner@company.com --name "Owner" --employee-id E000
npm run dev:api        # http://localhost:3000
npm run dev:web        # http://localhost:5173, proxies /api to the API
```

### Checks and tests

```bash
npm run check          # typecheck, lint, unit + integration tests, npm audit
npm run test:coverage
```

API tests run against a real PostgreSQL: each test file creates and drops its own database. Set `TEST_DATABASE_URL` to a superuser connection (default `postgres://nexus:nexus@localhost:5432/postgres`).

Browser tests (Playwright) run against a running stack. Set `RATE_LIMIT_ENABLED=false` and `COOKIE_SECURE=false` in `.env` first, start the stack with the mail catcher the email tests read from, and seed the Root:

```bash
docker compose -f docker-compose.yml -f docker-compose.e2e.yml up -d --build --wait
```

Then:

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

Stress test at scale, on a throwaway stack only (the seed empties units and requests). Set `RATE_LIMIT_ENABLED=false`, then load 20 Root and 100 Admin accounts, 100,000 units and 1,000,000 requests (see the top of `load/seed-bulk.sql` for the command), and run:

```bash
docker run --rm --network host -v "$PWD/load:/load" \
  -e BASE_URL=http://localhost:8080 -e PROFILE=steady -e USERS=500 -e DURATION=3m \
  grafana/k6 run /load/stress.js
docker compose exec -T db psql -U nexus -d nexus < load/invariants.sql   # every line should end in 0
```

`PROFILE=breakpoint` ramps the request rate until it breaks, `PROFILE=soak` holds a load for a long run, and `CHAOS=1` tolerates the 502/503 answers expected while you restart the database or the API during the run. Every run fires the same change from several sessions at once and fails if two of them win. `invariants.sql` checks 30 data rules, such as one open loan per unit and unit counts matching a full recount.

The newer features (bulk actions, employee sign-in links, offboarding, accessories and the audit log) have their own scenario. It needs Mailpit for the sign-in emails and fails on any 5xx answer or on two sessions both winning the same change:

```bash
docker run --rm --network host -v "$PWD/load:/load" \
  -e BASE_URL=http://localhost:8080 -e MAILPIT_URL=http://localhost:8025 -e USERS=200 -e DURATION=3m \
  grafana/k6 run /load/features.js
```

Bulk actions run up to `BULK_CONCURRENCY` items at once (default 4, never more than half of `DB_POOL_MAX`), each in its own transaction, and answer item by item in the order sent.

The migrations that add indexes (0004, 0005) briefly block writes to the requests table while they build: about 20 seconds with a million requests. Run them in a quiet moment.

CI (`.github/workflows/ci.yml`) runs all of the above on every push and pull request, apart from the stress test.
