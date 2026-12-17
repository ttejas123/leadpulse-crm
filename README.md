# LeadPulse CRM

A calm, precise CRM for small sales teams: lead directory, Kanban deal pipeline, follow-up reminders, CSV import and team reporting — with clear ownership and full deal history.

- **Web** — React 19 + TypeScript + Vite, TanStack Query, React Router. Neutral design system with light and dark themes (switch in the header).
- **API** — NestJS 10 modular monolith, PostgreSQL, cookie sessions with CSRF protection.
- **Contracts** — shared zod schemas and the role/capability matrix used by both sides.

The full product and engineering specification is in [PRD.md](PRD.md) (v2.1, including build status in §21).

## Quick start — demo mode (no database needed)

```bash
npm install
npm run dev:web
```

Open http://localhost:5173 and choose **Demo** (or **Sign in → explore the demo**). To sign in with a password instead, use `owner@example.com`, `manager@example.com`, `rep1@example.com`, `rep2@example.com` or `viewer@example.com` (or `avery@northwind.example.com` etc.) with the password `LeadPulse-demo-2026`. Pick a role — owner, manager, rep or viewer — to see how permissions change the product. Demo data is fictional and lives only in your browser (`localStorage`); use **Reset demo data** in the banner to start over.

Things worth trying:

- Drag a deal on the board, or focus a card and press **Space**, **← / →**, **Space**.
- Open the board in two tabs and move the same deal — the second move is rejected with a conflict.
- Import the sample CSV (Import → "Use the sample file") to see valid, duplicate and invalid rows.
- Switch to the **rep** role — other reps' records disappear, and opening one by URL gives "not found".

## Full stack — API + PostgreSQL

Requirements: Node 22+, Docker (for local Postgres/Redis/MinIO).

```bash
cp .env.example .env              # then set SESSION_SECRET to a long random value
npm run db:up                     # Postgres, Redis, MinIO on 127.0.0.1
npm run db:migrate                # applies db/migrations
npm run db:seed                   # synthetic users and data
npm run dev:api                   # http://localhost:3000/api/v1
```

Point the web app at the API by setting in `.env` (or `apps/web/.env.local`):

```
VITE_DATA_MODE=api
VITE_API_BASE_URL=http://localhost:3000/api/v1
```

Then `npm run dev:web`. Seeded accounts (password `LeadPulse-demo-2026`): `owner@example.com`, `manager@example.com`, `rep1@example.com`, `rep2@example.com`, `viewer@example.com`, and `other@example.org` in a separate, isolated workspace for tenancy tests.

> Load the API's environment variables before running `migrate`, `seed` or `dev:api` (for example with `node --env-file=.env` or your shell). They need at least `DATABASE_URL` and `SESSION_SECRET`.

**Rollback (development only):** run `db/migrations/0001_init.down.sql` against the database, then delete its row from `schema_migrations`.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev:web` | Vite dev server on :5173 |
| `npm run dev:api` | API with reload on :3000 |
| `npm run build` | Builds contracts, web and API |
| `npm run typecheck` | Typechecks every workspace |
| `npm test -w apps/api` | Domain-rule unit tests |
| `npm run db:up` / `db:down` | Start/stop local dependencies |
| `npm run db:migrate` / `db:seed` | Apply migrations / load synthetic data |

## Project layout

```text
apps/web        React app — marketing site, auth, workspace shell and product screens
apps/api        NestJS API — auth, tenancy guard, CRM modules, imports, reminders
packages/contracts  Shared validation schemas, capability matrix, money + CSV helpers
db/             SQL migrations and synthetic seeds
infra/          docker compose for local dependencies
```

## Security notes

- Sessions are opaque tokens in httpOnly cookies; only their SHA-256 hashes are stored.
- Every mutating request needs the `X-CSRF-Token` header matching the `lp_csrf` cookie (the web client does this).
- Every request re-verifies workspace membership server-side; inaccessible records return 404.
- Never put real customer data in seeds, fixtures or the demo.

## Status

See [PRD.md §21](PRD.md#21-implementation-status-v21). In short: all screens and API endpoints are written and typecheck; the API still needs integration tests against PostgreSQL, and S3 upload, a BullMQ worker, an email provider and OpenAPI generation are the next steps before production.
# leadpulse-crm
