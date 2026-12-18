# LeadPulse CRM — Product & Engineering Specification

| Field | Definition |
|---|---|
| Product category | Business & Operations — CRM for small sales teams |
| Version | **2.1** — revised from v2.0; adds resolved decisions, state machines, design system, API contract details and an implementation status matrix |
| Delivery model | Web-based SaaS, responsive desktop/tablet/mobile |
| Audience | Small businesses, agencies and B2B sales teams (2–50 sellers) |
| Stack | React 19 + TypeScript (Vite), NestJS 10 (Node 22), PostgreSQL 15+, Redis/BullMQ (post-pilot), S3-compatible storage |
| Status | **MVP scaffold implemented** in this repository — see §21 for what is built, what is stubbed and what remains |

> **What changed from v2.0.** Every v2.0 requirement is kept. v2.1 resolves the open decisions v2.0 left to the implementer (§0), pins the brand and design system (§13.3), turns state transitions into explicit tables (§16.3), defines the session/CSRF model and workspace resolution (§16.4), adds measurable acceptance tests (§19) and records the build status (§21). Changes are marked **[v2.1]**.

---

## 0. Decisions resolved in v2.1 **[v2.1]**

| # | Question v2.0 left open | Decision | Rationale |
|---|---|---|---|
| D1 | Identity provider | Local email + password (scrypt) with httpOnly cookie sessions. `auth/*` endpoints are owned by the API. An external IdP adapter can replace them later. | No vendor cost or lock-in for the pilot; keeps the auth surface reviewable. |
| D2 | Session model | Opaque 256-bit token in an `httpOnly; SameSite=Lax; Secure` cookie, stored only as SHA-256 in `sessions`. Sliding 14-day expiry, revoked on logout, password reset and member removal. | Server-side revocation is immediate; no JWTs in browser storage. |
| D3 | CSRF | Double-submit token: readable `lp_csrf` cookie echoed in an `X-CSRF-Token` header on every mutating request; compared in constant time. | Required because auth is cookie-based (§8). |
| D4 | Workspace resolution | The active workspace is stored on the server-side session and re-verified against `workspace_members` on **every** request. `/workspace/...` routes use it; `/workspaces/:id/...` aliases are accepted only when `:id` equals the verified workspace. | Satisfies "never trust a client-supplied workspace ID alone". |
| D5 | Rep visibility | Reps see only leads, deals and follow-ups they own. Managers and owners see the workspace. A per-member `can_view_all_deals` flag lets an owner widen a rep's view. Inaccessible records return **404**, not 403. | Avoids exposing contact details to unauthorised reps and avoids disclosing that a record exists. |
| D6 | Viewer role | Dashboard and reports only. No access to individual contact, lead or deal records. | "Read-only viewer: see authorized reports." |
| D7 | Money | `amount_minor BIGINT` + ISO-4217 `currency`. Pilot supports two-decimal currencies (GBP, EUR, USD, CHF, AED, INR, SGD). Zero/three-decimal currencies need per-currency exponent handling before they are enabled. | No floating-point money; totals grouped by currency. |
| D8 | Optimistic concurrency | Integer `version` on `leads` and `deals`. Every mutation sends the version it read; mismatch → `409 CONFLICT`. History has `UNIQUE(deal_id, deal_version)`. | Guarantees "exactly one history row per move" even under races. |
| D9 | Pricing | Not shown. The `/pricing` route is omitted until tiers are approved. | v2.0 §13.2 — no invented prices. |
| D10 | Imports in the pilot | CSV ≤ 5 MB / 5,000 rows posted inline; rows persisted in `import_rows`; processed by an in-process, restart-safe processor (`FOR UPDATE SKIP LOCKED`). The S3 upload adapter and a separate BullMQ worker are required before production. | Ships the full user flow now without new infrastructure. |
| D11 | Reminders | A scheduler inserts one notification per due follow-up **occurrence** using `UNIQUE(user_id, dedupe_key)` with key `follow-up:{id}:{occurrence}`. Snooze and reschedule increment `occurrence`. | "Due reminders send once per scheduled occurrence, even when a worker retries." |
| D12 | Demo | `/demo` and the role-picker run against an in-browser store of fictional data (`VITE_DATA_MODE=demo`) that enforces the same rules as the API. Never connected to production. | Interactive demo with zero risk to real data. |

---

## 1. Product objective

Help small sales teams manage prospects, deals and follow-ups without losing track of ownership or deal history.

**Success looks like:** every open deal has an owner and a next step; no follow-up is silently missed; managers can answer "what's in the pipeline, in which currency, and who owns it?" in under ten seconds.

**MVP boundary:** §3 and §13–20 define the first release. §10 lists later additions. Avoid speculative enterprise features until the pilot validates them.

## 2. Users and authorization

| Role | Can | Cannot |
|---|---|---|
| **Owner** | Everything below, plus workspace settings, team and role management, deletion request | Remove or demote the last owner |
| **Manager** | See all deals/leads, reassign and bulk-assign, configure pipelines, invite reps and viewers, view audit log, reopen closed deals | Change workspace settings, manage roles, invite managers |
| **Rep** | Create and manage own leads, deals, notes and follow-ups; import CSV | See other reps' records; reassign; reopen closed deals |
| **Viewer** | View dashboard and reports | See individual records; mutate anything |

The capability matrix lives in `packages/contracts` (`CAPABILITIES`) and is used by both the UI (display) and the API (enforcement). The UI never grants access by itself. Every request authenticates the principal, confirms active membership and checks the resource/action permission server-side.

## 3. Functional requirements & UI

- **Workspace dashboard:** open pipeline value by currency, deals by stage, won deals, overdue follow-ups and recent activity; filter by owner and period; every metric links to the filtered records.
- **Lead directory:** create/edit, search and filter by owner, source, status and last contact; convert a qualified lead to a deal.
- **Kanban pipeline:** drag deals between configurable ordered stages, or move them with the keyboard; record stage changes, won/lost outcome and loss reason.
- **Deal detail:** amount/currency, expected close date, contact, notes, stage history and follow-ups.
- **CSV import:** upload, map fields, validate, preview errors and duplicates, commit asynchronously, show the result and offer a row-level result file.
- **Reminders:** schedule, snooze, reschedule and complete follow-ups; notify the assignee.

Each screen handles loading, empty, error and success states; uses cursor pagination for growing lists, server-side filtering and confirmation for irreversible actions; provides clear validation messages and responsive, keyboard-accessible controls.

## 4. Core workflows

1. Sign up → verify email → create workspace (name, URL, timezone, currency) → optionally invite team.
2. Configure stages → import prospects → qualify lead → convert to deal → move through stages → record won/lost.
3. **Stage move:** authorize ownership → lock row → check optimistic version → validate transition → update deal + insert one history row + audit in one transaction → enqueue side effects after commit → UI reconciles.
4. **CSV import:** preview mapping and validation before committing; process each row idempotently; record errors; provide a downloadable result.

## 5. Architecture and engineering decisions

Modular monolith: one NestJS deployable with feature controllers, a global auth/tenancy guard and a structured error filter. PostgreSQL is the source of truth with transactional history. Background work starts in-process (imports, reminders) using restart-safe, lock-based claiming, and moves to BullMQ workers before production. A transactional `outbox` table carries business-critical side effects (verification/reset/invite emails).

**Key indexes:** `leads(workspace_id, assigned_user_id, status)`, `deals(workspace_id, stage_id)`, `deals(workspace_id, owner_id, status)`, partial `follow_ups(due_at, status) WHERE status IN ('scheduled','snoozed')`, `audit_events(workspace_id, occurred_at DESC, id DESC)`.

**Service boundaries:** as v2.0 — feature-based React modules with a typed API client; NestJS feature controllers with shared zod contracts; migrations, constraints and indexes are part of every feature; private object storage for files; containerised deploy.

## 6. Database design

Implemented in `db/migrations/0001_init.sql` (rollback: `0001_init.down.sql`). Highlights **[v2.1]**:

- **Tenant-safe foreign keys.** Every tenant table has `UNIQUE(workspace_id, id)` and children reference `(workspace_id, parent_id)`, so a row can never point at another tenant's row even if application code is wrong.
- `contacts.email` is `citext` with a generated `email_normalized` column and a partial unique index per workspace.
- `leads` has CHECKs: a disqualified lead needs a reason; `converted_at` is set if and only if status is `converted`.
- `deals.amount_minor BIGINT CHECK (>= 0)`, `currency CHAR(3)` matching `^[A-Z]{3}$`, `expected_close_date DATE` (business date, no time); lost deals require `loss_reason`; one deal per lead (`UNIQUE(lead_id)`).
- `deal_stage_history UNIQUE(deal_id, deal_version)`.
- `stages UNIQUE(pipeline_id, position) DEFERRABLE INITIALLY DEFERRED` so stages can be reordered in one transaction.
- `follow_ups.occurrence` is the reminder dedupe key; follow-ups can attach to a deal or a lead.
- `notifications UNIQUE(user_id, dedupe_key)`; `outbox UNIQUE(idempotency_key)`; `idempotency_keys` table for retried mutations.
- `sessions` and `one_time_tokens` store only SHA-256 hashes of tokens.

`db/migrations/0002_targets_attachments.sql` (rollback: `.down.sql`) adds:

- `sales_targets`: one row per person per month (`UNIQUE(workspace_id, user_id, month)`); `month` is the first day of the month; `amount_minor > 0`; the currency is fixed when the target is created. Deleting a target is how it is removed; there is no zero target.
- `attachments` and `attachment_contents`: metadata (exactly one of `deal_id` or `lead_id`, file name, allowlisted content type, size ≤ 10 MB, SHA-256) is stored separately from the bytes. For now the bytes sit in Postgres `bytea` and are deleted with the metadata (ON DELETE CASCADE). `storage_key` is reserved for moving them to private object storage (S3) later, without changing the API.

`db/migrations/0003_collaboration_automation.sql` (rollback: `.down.sql`) adds:

- `notes.mentions uuid[]` (at most 20 people). `notes.author_id` may now be null, meaning the note came from the website form.
- `custom_field_defs`: per-workspace fields for leads or deals (text, number, date, select, checkbox), at most 30 per record type, with a unique label per record type (case ignored). The values live in a `custom jsonb` column on `leads` and `deals`; clearing a value removes its key.
- `email_templates`: name, subject and body with `{{contact.firstName}}`-style placeholders.
- `automation_rules`: `trigger` and `action` as validated JSON, `enabled`, `run_count`, `last_run_at`, and `rr_next` (whose turn it is for round-robin).
- `lead_forms`: one per workspace; an unguessable `public_key` (20–64 characters), on/off, the owner who receives new leads, and the title, intro and thank-you text.

`db/migrations/0004_work_reports_quick_notes.sql` (rollback: `.down.sql`) adds:

- `notes.kind` (`note`, `call` or `meeting`, default `note`) and `notes.duration_minutes` (0–600, allowed only on calls and meetings), plus an index on `(workspace_id, author_id, created_at)` for work reports.
- `workspaces.work_report_schedule` (jsonb: frequency `off`/`weekly`/`monthly`, recipients `managers`/`everyone`; default off).
- `work_report_shares`: view-only report links. Each has a unique random `token` (20–64 characters), the period, optional person, whether the activity list is included, a frozen `snapshot` (jsonb), `expires_at` and `revoked_at`.

`db/migrations/0005_payments.sql` (rollback: `.down.sql`, which deletes payment records) adds:

- `workspace_members.accounts_team` (boolean, default false): members who manage payments.
- `deal_payments`: instalments on deals. `amount_minor > 0` in the deal's `currency`, `due_date`, `status` (`due` or `received`), and for received ones `received_on`, `method` (bank transfer, UPI, card, cash, cheque, other), `reference` and `received_by` (a CHECK keeps these filled exactly when received). Indexed by deal and by due date for reminders.

`db/migrations/0006_client_portal.sql` (rollback: `.down.sql`, which deletes client conversations) adds:

- `portal_links`: per client (contact) private links with a unique random `token`, `expires_at`, `revoked_at` and `last_seen_at`.
- `portal_messages`: the client ↔ team conversation. `sender` is `client` or `team`; client messages carry a `topic` and stay open until `resolved_at` is set; team messages carry `author_id`.

`db/migrations/0007_notes_sharing.sql` (rollback: `.down.sql`) adds `notes.shared_at` (when a copy of the note was last sent to the client portal) and an index on `(workspace_id, created_at DESC, id DESC)` for the Notes page.

## 7. API design

All routes are under `/api/v1`, JSON, cookie-authenticated, with the verified workspace scope (§0 D4). Lists use cursor pagination with stable `(created_at, id)` ordering. Errors follow §16.4.

| Method | Route | Notes |
|---|---|---|
| GET | `/leads?q=&owner=&status=&source=&cursor=&limit=` | Rep-scoped; `limit` ≤ 200 |
| POST / PATCH | `/leads`, `/leads/:id` | PATCH requires `version` |
| POST | `/leads/:id/convert` | Qualified only; one deal per lead |
| POST | `/leads/bulk-assign` | Manager+ |
| GET / POST | `/leads/:id/notes`, `/deals/:id/notes` | Plain text, ≤ 10,000 chars |
| GET / POST / PUT | `/pipelines`, `/pipelines/:id` | PUT replaces stages; blocks deleting stages that hold deals |
| GET | `/pipelines/:id/board?owner=` | Stages + visible deals |
| POST / GET / PATCH | `/deals`, `/deals/:id` | PATCH requires `version` |
| POST | `/deals/:id/move` `{stageId, version, lossReason?}` | 409 on stale version |
| GET | `/deals/:id/history` | Newest first |
| GET | `/follow-ups?scope=today\|upcoming\|overdue\|done&dealId=&leadId=` | "Today" uses the workspace timezone |
| POST | `/deals/:id/follow-ups`, `/leads/:id/follow-ups` | Future `dueAt` with offset |
| PATCH | `/follow-ups/:id` `{type: complete\|snooze\|reschedule}` | Snooze/reschedule bump `occurrence` |
| GET | `/reports/dashboard?owner=&periodDays=` | Currency-grouped aggregates |
| POST / POST / GET | `/imports/preview`, `/imports/:id/commit`, `/imports/:id` | Commit is idempotent |

Shared endpoints are listed in §16.4.

## 8. Security, reliability and acceptance criteria

The v2.0 baseline stands. Implemented controls **[v2.1]**: zod validation on every body/query; parameterized SQL only; scrypt password hashing with constant-time compare and dummy work for unknown users; generic auth errors; rate limits on signup, login (per IP and per email), password reset and contact form; Helmet headers; CORS allowlist with credentials; per-endpoint body limits (100 KB default, 6 MB for CSV preview); request IDs on every response and log line; 5xx details logged server-side only; session revocation on password reset and member removal; audit events for every high-impact mutation with redacted metadata.

**Project definition of done** (each has a test in §19):

1. A rep cannot retrieve or move another rep's deal unless policy grants access → 404.
2. Moving a deal records exactly one history row; a stale version returns 409 and writes nothing.
3. Importing invalid/duplicate rows reports row-level outcomes and never overwrites existing contacts.
4. A due reminder produces exactly one notification per occurrence, even when the job runs twice.
5. Totals group by currency.

**Performance target:** p95 < 500 ms for indexed reads at agreed pilot load (to be benchmarked).

## 9. Delivery milestones

| Milestone | Scope | Status |
|---|---|---|
| P1 | Tenancy, roles, contacts, lead CRUD and filters | Built (UI + API) |
| P2 | Pipeline editor, deal board, movement, audit history | Built (UI + API) |
| P3 | CSV preview/import, duplicates, follow-up queue | Built; S3 + BullMQ pending |
| P4 | Dashboard, notification preferences, tests, deployment | Dashboard built; email channel, e2e and deployment pending |

## 10. Post-MVP roadmap

Email/calendar sync, forecasting, lead scoring, sales automation, external CRM integrations, SSO, subscription billing.

## 11. Product and operational metrics

Lead-to-deal conversion, monthly active reps, import success rate, overdue follow-ups per rep, median time in stage. Set baselines during the pilot; instrument with sanitised events.

## 12. Release checklist

- [ ] Isolated-workspace and cross-role authorization tests pass (§19.2)
- [ ] Core workflows and §8 acceptance criteria pass
- [x] Migrations, synthetic seed data and rollback instructions exist
- [x] Local setup README and `.env.example` exist
- [ ] OpenAPI reference generated and published
- [ ] Worker retry/idempotency and alerting verified on staging
- [ ] Retention, privacy, account deletion and backup procedures reviewed
- [ ] Responsive UI, keyboard navigation and error/empty/loading states tested on devices
- [ ] Staging smoke test and production monitoring configured
- [ ] Legal-reviewed Privacy and Terms text replaces the development placeholders

---

# Website and full-stack implementation requirements

## 13. Public website

### 13.1 Conversion flow

Hero with a real pipeline preview (fictional data, labelled), feature sections for lead directory, Kanban, CSV import, follow-ups and reporting; primary CTA "Create your workspace", secondary CTA "Explore the demo". No pricing, user counts, logos, testimonials or security badges until they are real and approved.

### 13.2 Page inventory

| Page | Route | Status |
|---|---|---|
| Home | `/` | Built |
| Features | `/features` | Built |
| Demo | `/demo` | Built — role picker into the in-browser demo workspace |
| Pricing | `/pricing` | **Intentionally omitted** (§0 D9) |
| Contact / Help | `/contact`, `/help` | Built — validated form; searchable help articles |
| Privacy / Terms | `/privacy`, `/terms` | Built with a visible "development placeholder" banner |
| Sign up / Sign in | `/signup`, `/login` | Built |
| Verify / reset | `/verify-email`, `/forgot-password`, `/reset-password` | Built — generic responses, resend cooldown |
| Invitation | `/invite/:token` | Built — role comes from the server, bound to the invited email |
| Onboarding | `/onboarding` | Built — workspace name/URL/timezone/currency, optional invites |
| Errors | `/403`, `/404`, route error boundary | Built — no stack traces |

Navigation: Features, Demo, Help, Contact, Sign in, Get started; mobile menu; footer with legal links. Signed-in visitors to `/login` or `/signup` are sent to `/app`.

**SEO:** unique titles per page, meta description, canonical, Open Graph/Twitter tags, `robots.txt` excluding `/app`, tokenized and onboarding routes, and `sitemap.xml` for public pages. If organic search matters, pre-render the public pages (Vite SSG or a separate Next.js/Astro marketing build) — the SPA is fine for the authenticated app.

### 13.3 Brand and design system **[v2.1]**

**Direction: neutral product UI, light and dark.** Plain, work-focused screens: neutral grey surfaces, one blue accent for actions and selection, a single sans-serif typeface, solid fills (no gradients, glows or textures). Data and status colours carry meaning; decoration does not.

**Themes.** Light (default) and Dark share the same semantic token names, switched with `<html data-theme>`. The user chooses Light / Dark / System from the header switch or *Settings → Preferences → Appearance*; the choice is stored per device (`leadpulse.theme`) and applied before first paint to avoid a flash.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#f6f7f9` | `#0f1115` | Page background |
| `--surface` | `#ffffff` | `#171a20` | Cards, tables, inputs, menus |
| `--sunken` | `#eff1f4` | `#13161b` | Kanban columns, progress tracks |
| `--text` / `--muted` | `#111827` / `#6b7280` | `#e6e8ec` / `#8d95a3` | Primary / secondary text |
| `--line` | `#e5e7eb` | `#262b33` | Borders and dividers |
| `--accent` | `#2557d6` | `#3d6fe0` | Primary buttons, active nav, focus ring, charts |
| Status | success `#15803d`, warning `#b45309`, danger `#c2362b`, info `#0e7490` | lighter equivalents | Badges and alerts (text + tinted background) |
| Type | Inter 400–700 | | Everything; tabular numerals for money and counts |
| Radius | 6 / 8 / 10 / 14 px | | Buttons 8 px (not pills) |
| Motion | 100–300 ms; disabled for reduced-motion | | |

**Accessibility:** visible 2 px accent focus rings; text contrast ≥ 4.5:1 in both themes; status never conveyed by colour alone (badges carry text); `prefers-reduced-motion` respected plus an in-app toggle.

Tokens live in `apps/web/src/styles/tokens.css`; components in `apps/web/src/components/ui.tsx` and `global.css`.

## 14. Authenticated shell and common pages

| Screen | Route | Status |
|---|---|---|
| Workspace shell | `/app` | Built — sidebar, workspace switcher, breadcrumbs, notifications bell, profile menu, mobile drawer, skip link |
| Profile | `/app/settings/profile` | Built — name, timezone, password reset link, current session, sign out |
| Workspace settings | `/app/settings/workspace` | Built — owner-only edit; deletion asks for typed confirmation and re-authentication |
| Team and roles | `/app/settings/members` | Built — invite, change role, revoke, deactivate; last-owner protection |
| Activity | `/app/settings/activity` | Built — actor filter, cursor pagination, redacted summaries |
| Notifications | `/app/notifications` | Built — unread state, mark all read, deep links |
| Preferences | `/app/settings/preferences` | Built — in-app toggle, reduced motion; email/digest shown as unavailable until a sender is verified |
| Subscription | `/app/settings/subscription` | Out of scope (§0 D9) |

## 15. Product screens

| Screen | Route | Roles | Status |
|---|---|---|---|
| Dashboard | `/app/dashboard` | All | Built |
| Companies | `/app/companies`, `/app/companies/:name` | Rep / manager / owner | Built — derived from the company name on contacts (case and spacing ignored), rolled up over visible leads and deals: contacts, leads, open pipeline and won by currency, last contact, owners; detail page lists deals and people. Company names elsewhere link here. Shared rollup `summarizeCompanies()` in contracts. API: `GET /companies?q=`, `GET /companies/:name`. *Later:* a first-class `companies` table (website, industry, merge) |
| Calendar | `/app/calendar` | Rep / manager / owner | Built — Month and Week views (week view shows every item per day with dates in the header); Monday-start grid in the user's timezone showing follow-ups (scheduled, overdue, done) and open deals' expected close dates; day panel with complete/snooze; arrow-key navigation; person filter for leaders; compact dots on phones. API: `GET /calendar?from&to&owner` (≤ 62 days) |
| Sales targets | `/app/targets` | All roles view; owner / manager edit | Built — monthly target per person, set inline; progress counts deals won that month (workspace timezone) in the target's currency, with wins in other currencies listed but never converted; a pace marker shows how far through the month we are; team total; "copy from last month"; reps see only their own row; summary card on the Dashboard. API: `GET /targets?month`, `PUT /targets` (`targets.manage`) |
| Attachments | Lead and deal pages | Anyone who can see the record; upload: rep / manager / owner; delete: uploader or manager / owner | Built — drag and drop or pick; allowlist of PDF, images, Office and text/CSV files; the file's first bytes must match its extension; 10 MB per file, 25 files per record; names cleaned; downloads are always served as attachments with `nosniff` and a sandbox CSP; every upload and delete is audited. API: `GET/POST /{deals\|leads}/:id/attachments`, `GET /attachments/:id/download`, `DELETE /attachments/:id`. The demo keeps files in the browser (IndexedDB) |
| Notes with @mentions | Lead and deal pages | Anyone who can write to the record | Built — type `@` to pick a teammate; only people who can already see the record can be tagged (owner, managers, the record's owner); each tagged person gets a notification linking to the record; mentions are audited. API: `POST /{leads\|deals}/:id/notes` with `mentions` |
| Website form | `/f/:key` (public), settings at `/app/settings/lead-form` | Public; set up by owner / manager | Built — a public enquiry form with a link and iframe embed code; on/off switch, owner who receives leads, own title and text; a new link can be made to stop the old one working. A new email creates a contact and a lead (source "Website form"); a known email adds a note to the existing lead instead. Rate limited per IP and per form, hidden honeypot field, same answer whether or not the email exists. API: `GET/POST /public/forms/:key`, `GET/PUT /lead-form`, `POST /lead-form/rotate-key` |
| Custom fields | `/app/settings/fields`; values on lead and deal pages | Set up by owner / manager; values edited by anyone who can edit the record | Built — text, number, date, dropdown and yes/no fields for leads and deals; reorder, rename, delete; values validated on the server. API: `GET/POST /custom-fields`, `PUT/DELETE /custom-fields/:id`, `POST /custom-fields/:id/move`; `custom` in lead and deal updates |
| Email templates | `/app/settings/templates`; "Email" button on lead and deal pages | Use: rep / manager / owner; edit: the creator or manager / owner | Built — reusable subject and body with placeholders (contact name, company, deal, your name…). The composer fills them in and opens the user's own email app (mailto) or copies the text, and can log the email as a note. LeadPulse does not send email itself yet. API: `GET/POST /email-templates`, `PUT/DELETE /email-templates/:id`, `POST /{leads\|deals}/:id/emails` |
| Automations | `/app/settings/automations` | Owner / manager | Built — "When … then …" rules. Triggers: new lead (optionally by source), website form sent, lead status changed, deal enters a stage, deal won, deal lost. Actions: create a follow-up in N days, notify the owner or managers, share website leads in turn (round-robin). Rules can be paused; each shows how many times it ran. Rules do not run for CSV imports. API: `GET/POST /automations`, `PUT/DELETE /automations/:id` |
| Lead scoring | Leads list (score column, "Hottest first" sort, Hot/Warm/Cold filter) and lead page | Everyone who can see the lead | Built — a 0–100 score worked out each time from status, contact details, source, how recently the lead was contacted, open follow-ups and notes; Hot ≥ 60, Warm ≥ 35, otherwise Cold; the page lists the reasons. Converted and disqualified leads have no score |
| Reports | `/app/reports` | All (reps see own deals) | Built — won revenue per month (chart + table view), win rate, average deal size, average days to close, by-salesperson table, expected-to-close forecast, loss reasons; one currency at a time, 3/6/12-month periods. API: `GET /reports/summary` |
| Work reports | `/app/reports/work` | All roles (reps: only their own; viewers: numbers without the activity list) | Built — what each person did in a period: this/last week, this/last month, or custom dates (up to 366 days, weeks start Monday, workspace timezone). Counts leads added, lead updates, conversions, notes, emails, calls, meetings, follow-ups scheduled/done/overdue, deals created/moved/won/lost, won value per currency, active days, a day-by-day chart (with table view) and a recent-activity list. Team view and one-person view; Excel/CSV export; print / save as PDF. API: `GET /reports/work?from&to&userId` |
| Automatic work reports | Work reports page, "Automatic reports" card | Owner / manager set it; all receive | Built — off, weekly or monthly. When the period ends, owners and managers get an in-app notification linking to the team report; with "everyone", each rep also gets one for their own. Sent once per period (dedupe key), checked hourly. In-app only — no email yet. API: `GET/PUT /reports/work/schedule` |
| View-only report links | `/r/:token` (public) | Owner / manager create; anyone with the link views | Built — "Share" on the Work reports page: copy a team link (needs sign-in) or create a view-only link that works without an account. The link shows a frozen copy of the report taken when it was made, with links into the app removed; the activity list is left out unless ticked. Expires after 7, 30 or 90 days and can be switched off at any time; at most 50 active links. Pages are `noindex` and not cached. API: `GET/POST /reports/work/shares`, `DELETE /reports/work/shares/:id`, public `GET /public/reports/:token` (rate limited; same 404 for unknown, expired and switched-off links) |
| Quick notes | Top bar "Quick note" button, Alt+N, Dashboard card, "Log call" / "Log meeting" in the Notes card on lead and deal pages | Rep / manager / owner | Built — a small panel that stays open while you move around the app, for writing during a call or meeting. Choose Call, Meeting or Note; a timer (or type the minutes); heading chips (Discussed, Next steps, Objections, Decision maker, Budget). The client is picked automatically on a lead or deal page; otherwise search by name (Enter picks the top match) or add a new caller as a lead from the same box. Saving without a client keeps the note and jumps to the client box. The draft is saved in the browser as you type and the page warns before closing with unsaved text. Calls and meetings update the contact's "last contacted" time, show a "Call · 12 min" badge and count in work reports. API: notes accept `kind` (`note`/`call`/`meeting`) and `durationMinutes` (0–600, calls and meetings only) |
| Notes | `/app/notes` (sidebar "Notes"); "All notes →" in the Notes card on lead and deal pages | Rep (notes on own leads and deals) / manager / owner (all) | Built — every note, call and meeting in one list, newest first, 20 at a time with "Load more". Each shows the client, company and deal, a type badge, who wrote it and when, and links to the lead or deal. Search (note text, client, company, deal) and filters: type, written by, "Shared with client". **Share with client** on any note (here and on lead/deal pages) opens an editable copy with a warning to remove anything internal; sending posts it as a team message in the client's portal conversation and marks the note "Shared with client" (the original note never changes and is never shown to the client). If the client has no portal link yet, the message waits and the user is told to create one. Audited as `note.shared`. API: `GET /notes?q=&kind=&authorId=&shared=&cursor=`, `POST /notes/:id/share` |
| Payments | `/app/payments`, "Payments" card on won deals | Owner / manager / accounts team manage; reps view their own won deals | Built — after a deal is won the accounts team collects the money in instalments. Set up a plan (quick split into N parts every week, month or 3 months, then edit dates, amounts and notes), mark each instalment received (date, method, reference); paying less than an instalment keeps the rest due on the same date; "Undo" puts a receipt back to due. Each deal shows collected, still to collect, overdue and next due, with a status (No plan yet, On track, Due soon, Overdue, Paid in full). The Payments page lists every won deal with totals for overdue, due in 7 days and still to collect (per currency) and filters. Notifications: accounts team when a deal is won, 3 days before an instalment is due, and when it is overdue (the deal owner too); the deal owner when money is received and when it is paid in full. Rules: amounts in the deal's currency only; a plan cannot add up to more than the deal value still to collect; a deal with money received cannot be reopened, have its currency changed, or have its amount set below what was received. The owner ticks "Accounts team" for any member on Team & roles (a viewer on the accounts team sees payments but still cannot edit CRM records); when nobody is on it, owners get the reminders. API: `GET/PUT /deals/:id/payments`, `POST /payments/:id/receive`, `POST /payments/:id/undo`, `GET /payments?status=`, `PUT /workspace/members/:userId/accounts-team` |
| Client portal | `/portal/:token` (public); "Client portal" card on lead and deal pages | Anyone who can open the client's lead or deals creates links; the accounts team too for clients with a won deal | Built — a private link per client (no account needed; 30 days, 90 days or 1 year; up to 5 active per client; can be switched off). The client sees live: their account manager (name and email), deals in progress (stage, value, expected date), confirmed work with its payment schedule (paid, upcoming, overdue, remaining), and their conversation with the team, with a box to ask a question (topic: general, payment, work/delivery, other). Never shown: internal notes, activity, follow-ups, lost deals, payment references, other clients. Amounts are shown as entered. Pages are `noindex`, not cached; 10 questions per hour per client. API: `GET /clients/:contactId/portal`, `POST /clients/:contactId/portal/links`, `DELETE /portal-links/:id`, public `GET /public/portal/:token` and `POST /public/portal/:token/messages` |
| Client queries | `/app/queries` | Rep / manager / owner (their clients); accounts team (clients with a won deal) | Built — every question a client sent from their portal, oldest waiting first; tabs Waiting / Answered / All; badge in the sidebar. Who is told: the account manager and owners of the client's deals; for payment questions the accounts team too; if nobody, the owners. Reply from the inbox or the record page (the client sees it in their portal); replying marks their open questions answered, or mark answered without replying, or reopen. No email to the client yet — they see replies when they open the portal. API: `GET /client-queries?status=`, `POST /clients/:contactId/portal/messages`, `PUT /portal-messages/:id/resolved` |
| Global search | Ctrl/⌘ + K, header search box | Rep / manager / owner (viewers: page shortcuts only) | Built — leads, deals and companies the user can open plus page shortcuts; keyboard navigation. API: `GET /search?q=` (owner-scoped, max 6 each) and `GET /companies?q=` (max 5 shown) |
| Export (Excel and CSV) | Leads page, Deals board | Rep / manager / owner | Built — "Export" menu offers Excel (.xlsx) or CSV; exports the current filters/owner, including lead score and custom fields; server visibility rules apply. Excel files have real numbers and dates, a bold frozen header row, and text is never treated as a formula; CSV is formula-injection safe and UTF-8 with BOM for Excel. The .xlsx file is built in the browser with no extra library |
| Display currency | Top bar, next to notifications | Everyone (personal, saved in the browser) | Built — pick a country (India, UK, US, UAE, Singapore, Switzerland, Germany, France, Ireland, Netherlands, Spain, Australia, Canada, Japan) to see every amount converted into its currency and written that country's way (e.g. ₹1,00,000). Converted amounts are marked "≈"; totals in several currencies become one approximate total; the deal page also shows the amount as entered. Display only: deals keep their real currency, and emails, exports, edit forms and target maths use the real amounts. Rates: European Central Bank daily reference rates via frankfurter.dev (cached 12 hours; AED by its dollar peg), with built-in approximate rates if they cannot be loaded. "As entered" (the default) keeps the old behaviour of never adding currencies together |
| Contacts & leads | `/app/leads` | Rep / manager / owner | Built — debounced search, URL filters, cursor "load more", mobile cards, bulk assign for managers |
| Lead detail | `/app/leads/:leadId` | Scoped | Built — edit with version conflict handling, status transitions, disqualify with reason, convert, notes, follow-ups |
| Deals board | `/app/pipelines/:pipelineId` | Rep / manager / owner | Built — drag and drop, keyboard moves, optimistic update with rollback, 409 refresh, won/lost confirmation, list view, owner filter, add deal |
| Deal detail | `/app/deals/:dealId` | Scoped | Built — edit, stage selector, notes, follow-ups, stage history; payments card once the deal is won |
| Follow-ups | `/app/follow-ups` | Rep / manager / owner | Built — overdue/today/upcoming/completed tabs; complete, snooze, reschedule |
| Import wizard | `/app/imports/new` | Rep / manager / owner | Built — upload → map → preview → import → progress → result CSV |
| Pipeline settings | `/app/settings/pipelines` | Manager / owner | Built — rename, reorder, outcomes, add/remove with "stage has deals" protection |

### 15.1 Interaction rules

As v2.0, with these specifics **[v2.1]**:

- Server state uses TanStack Query; the cache is cleared on sign-in, sign-out and workspace switch.
- Shareable filters live in the URL (`/app/leads?owner=…&status=…`, `/app/dashboard?period=30`).
- Optimistic UI is used only for stage moves (reversible). Everything else waits for the server.
- 409 responses show "changed elsewhere" guidance with a reload action; edits are never silently merged.
- Forms show inline field errors from the API's `fields` map, disable submit while saving, and warn before leaving with unsaved changes.
- Keyboard board moves: Tab to a card, Space to pick up, ←/→ to choose a stage, Space to drop, Esc to cancel, Enter to open. Moves are announced through an `aria-live` region.
- CSV result files neutralise spreadsheet formula injection (cells starting with `= + - @` are prefixed).
- Notes are rendered as text nodes (never HTML).

### 15.2 Validation contracts

Shared zod schemas in `packages/contracts` are used by the browser and re-applied by the API: lead (name required, normalised unique email, owner must be an active non-viewer member), deal (contact and open stage required, non-negative integer minor units, ISO currency, optional date-only close), follow-up (future ISO-8601 time with offset, active assignee), signup (12+ char password with a letter and a number), workspace (slug `^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$`), CSV (≤ 5 MB, ≤ 5,000 rows, header row, name column mapped).

## 16. Backend

### 16.1 Modules

`auth` (signup, verify, login, logout, reset, `me`), `access` (guard, capabilities, CSRF, rate limiting, passwords), `workspaces` (create/switch/settings/members/invitations/audit), `modules/crm` (leads, deals, pipelines, follow-ups, reports, notifications), `modules/imports` (preview, commit, processor, reminder scheduler), `audit` (audit, notify, outbox helpers), `health`.

### 16.2 Business rules

As v2.0 §16.2, implemented in the controllers above.

### 16.3 State machines **[v2.1]**

**Lead**

| From \ To | new | contacted | qualified | converted | disqualified |
|---|---|---|---|---|---|
| new | — | ✓ | | | ✓ (reason) |
| contacted | | — | ✓ | | ✓ (reason) |
| qualified | | ✓ | — | via `/convert` only | ✓ (reason) |
| converted | | | | — (terminal) | |
| disqualified | ✓ (reopen) | | | | — |

**Deal** — moves between any stages of its pipeline. Entering a `won` or `lost` stage closes the deal (`closed_at`; `lost` requires a reason). Leaving a closed stage (reopen) requires `deals.reopen` (manager/owner). Every move increments `version` and writes one history row.

**Import** — `uploaded → previewed → queued → processing → completed | partial | failed`. Commit is idempotent. Row states: `valid → imported | skipped | failed`; `duplicate` and `invalid` are never written as contacts.

**Follow-up** — `scheduled ↔ snoozed → completed`; snooze and reschedule increment `occurrence`; completed and cancelled are terminal.

For every transition: authorise → lock (`FOR UPDATE`) → validate state and version → update entity + audit (+ outbox) in one transaction → side effects after commit → clear 409/422 on failure.

### 16.4 Common API contracts

| Method | Endpoint | Contract |
|---|---|---|
| POST | `/auth/signup` | 202 `{verificationRequired:true}` whether or not the email exists |
| POST | `/auth/verify-email` | Single-use, 24 h token |
| POST | `/auth/login` | Sets session cookie; generic 401; unverified → 403; rate limited |
| POST | `/auth/logout` | Revokes the session, clears cookie |
| POST | `/auth/password/forgot`, `/auth/password/reset` | Generic 202; single-use 30 min token; reset revokes all sessions |
| GET / PATCH | `/me` | Allowlisted profile + active workspace + role |
| GET / POST | `/workspaces` | List memberships; create workspace + owner + default pipeline atomically |
| POST | `/workspaces/:id/switch` | Membership verified |
| PATCH | `/workspace` (alias `/workspaces/:id`) | Owner only |
| GET | `/workspace/members` | Members + pending invites |
| POST | `/workspace/invitations` | Owner → manager/rep/viewer; manager → rep/viewer; 7-day token |
| POST | `/invitations/:token/accept` | Signed-in, verified user whose email matches |
| PATCH / DELETE | `/workspace/members/:userId` | Owner only; last-owner protection with row locks; removal revokes sessions |
| GET | `/workspace/audit-events?actor=&cursor=` | Manager+; redacted |
| GET / PATCH / POST | `/notifications`, `/notifications/:id/read`, `/notifications/read-all` | Own only; idempotent |
| POST | `/public/contact` | Public, validated, rate limited |
| GET | `/health/live`, `/health/ready` | Unprefixed; restrict `ready` to the internal network |

**HTTP conventions:** list shape `{"data": [], "pageInfo": {"nextCursor": null}}`; error shape `{"error": {"code", "message", "fields?", "requestId"}}` with codes `VALIDATION_ERROR` (422), `UNAUTHENTICATED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409), `RATE_LIMITED` (429), `UNAVAILABLE` (503), `INTERNAL` (500). Mutations send `Idempotency-Key`; the `idempotency_keys` table is provisioned and middleware replay is a pending task (§21).

## 17. Repository layout

```text
leadpulse-crm/
  apps/
    web/            React + Vite: app/ (router, shell, guards, session), pages/ (marketing, auth, errors),
                    features/ (dashboard, leads, pipeline, followups, imports, settings), components/, lib/, styles/
    api/            NestJS: access/, auth/, workspaces/, modules/crm, modules/imports, audit/, common/, config/,
                    scripts/ (migrate, seed), test/
  packages/
    contracts/      Shared zod schemas, capability matrix, money and CSV helpers
  db/
    migrations/     0001_init.sql, 0002_targets_attachments.sql, 0003_collaboration_automation.sql, 0004_work_reports_quick_notes.sql, 0005_payments.sql, 0006_client_portal.sql, 0007_notes_sharing.sql (each with .down.sql)
    seeds/          0001_demo.sql — synthetic data only
  infra/
    compose.yaml    Local Postgres, Redis, MinIO (bound to 127.0.0.1)
  .env.example
  README.md
  PRD.md            This document
```

## 18. Environment and infrastructure

See `.env.example`. Web receives only public values (`VITE_API_BASE_URL`, `VITE_SITE_URL`, `VITE_DATA_MODE`). The API needs `DATABASE_URL`, `SESSION_SECRET` (≥ 32 chars in production), `CORS_ALLOWED_ORIGINS`, `APP_BASE_URL`. Worker and storage variables are reserved for the BullMQ/S3 phase. CI: typecheck, lint, unit + integration tests, build, dependency and secret scans, migration check on an empty database, e2e smoke. Environments: local → staging → production, independently configured. Never expose Postgres or Redis publicly.

## 19. Acceptance tests **[v2.1 — made measurable]**

### 19.1 Product scenarios

| # | Scenario | Pass condition |
|---|---|---|
| A1 | Create lead → qualify → convert → drag deal to Proposal | Deal exists with `lead_id`; history has 2 rows (create, move); lead is `converted` |
| A2 | Two tabs move the same deal | Second request returns 409; history row count increases by exactly 1; stale tab refreshes |
| A3 | Import sample CSV (7 rows: 3 valid, 2 duplicates, 2 invalid) | 3 imported, 2 skipped, 2 failed; result CSV matches; existing contact unchanged |
| A4 | Reminder job runs twice for the same due follow-up | Exactly one notification for `follow-up:{id}:{occurrence}` |
| A5 | Dashboard with GBP and EUR deals | Two separate totals; no cross-currency sum |
| A6 | Rep requests another rep's deal by ID | 404; board excludes it; move returns 404 |
| A7 | Tenant B user requests tenant A IDs (lead, deal, import, audit) | 404 everywhere; no data in any list |
| A8 | Demote or remove the last owner | 409 |
| A9 | Viewer opens `/app/leads` or calls `GET /leads` | UI → 403 page; API → 403 |

### 19.2 Common coverage

As v2.0 §19 (auth flows, role matrix with direct API calls, validation and oversized input, concurrency, offline/timeout, responsive and keyboard-only, deep links, migrations on empty and seeded DBs, load test).

## 20. Implementation sequence

1. ✅ Project setup, tokens, components, route shells, migrations
2. ✅ Public site + auth + onboarding + membership
3. ✅ Primary vertical slice (lead → deal → move) end-to-end
4. ✅ Remaining MVP screens and endpoints
5. ⏳ Integrations and hardening (S3, BullMQ, email provider, idempotency middleware, OpenAPI)
6. ⏳ Staging, accessibility audit, monitoring, backups, legal review, pilot

## 21. Implementation status **[v2.1]**

| Area | Status | Notes |
|---|---|---|
| Public site, auth UI, onboarding | ✅ Built | Luxury design system applied throughout |
| App shell and all §14/§15 screens | ✅ Built | Loading, empty, error and success states on every screen |
| Demo mode (in-browser, fictional) | ✅ Built | Enforces roles, versions, transitions; shared between tabs |
| Database schema, seed, migrate scripts | ✅ Written | Not yet run in CI against Postgres |
| API: auth, workspaces, leads, deals, pipelines, follow-ups, reports, notifications, imports, health | ✅ Written, typechecks | Needs integration tests against Postgres |
| Unit tests (domain rules) | ✅ 6 passing | `npm test -w apps/api` |
| Integration/security tests (§19 A1–A9) | ⏳ To do | Use a disposable Postgres (Testcontainers or compose) |
| E2E browser tests (Playwright) | ⏳ To do | |
| S3 upload adapter, BullMQ worker, email provider | ⏳ To do | In-process processor and outbox table in place |
| Idempotency-Key replay middleware | ⏳ To do | Table provisioned; client already sends the header |
| OpenAPI generation | ⏳ To do | `@nestjs/swagger` from the zod contracts |
| Legal text, real domain, analytics | ⏳ Business decision | Placeholders are clearly labelled |

**Definition of finished MVP:** unchanged from v2.0 — all routes work with persisted data, every mutation is server-authorised and validated, error and recovery states exist, no mock-only functionality in production, automated acceptance checks pass, staging is documented.
