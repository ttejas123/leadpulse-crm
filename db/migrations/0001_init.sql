-- LeadPulse CRM — initial schema (PostgreSQL 15+)
-- Every tenant-owned table carries workspace_id and uses composite foreign keys
-- (workspace_id, id) so a row can never reference another tenant's row.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive email

-- ---------------------------------------------------------------- enums
CREATE TYPE member_role      AS ENUM ('owner', 'manager', 'rep', 'viewer');
CREATE TYPE member_status    AS ENUM ('active', 'invited', 'deactivated');
CREATE TYPE lead_status      AS ENUM ('new', 'contacted', 'qualified', 'converted', 'disqualified');
CREATE TYPE stage_outcome    AS ENUM ('open', 'won', 'lost');
CREATE TYPE deal_status      AS ENUM ('open', 'won', 'lost');
CREATE TYPE follow_up_status AS ENUM ('scheduled', 'snoozed', 'completed', 'cancelled');
CREATE TYPE import_status    AS ENUM ('uploaded', 'previewed', 'queued', 'processing', 'completed', 'partial', 'failed');
CREATE TYPE import_row_status AS ENUM ('pending', 'valid', 'duplicate', 'invalid', 'imported', 'skipped', 'failed');

-- ---------------------------------------------------------------- identity & tenancy
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          citext NOT NULL UNIQUE,
  display_name   text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  password_hash  text,                       -- null when an external identity provider is used
  auth_subject   text UNIQUE,                -- external IdP subject, when used
  email_verified_at timestamptz,
  timezone       text NOT NULL DEFAULT 'UTC',
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash         text NOT NULL UNIQUE,   -- sha256 of the opaque cookie token; the token itself is never stored
  active_workspace_id uuid,                  -- re-verified against workspace_members on every request
  last_seen_at       timestamptz NOT NULL DEFAULT now(),
  user_agent         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  revoked_at         timestamptz
);
CREATE INDEX sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE one_time_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose     text NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workspaces (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$'),
  timezone    text NOT NULL DEFAULT 'UTC',
  default_currency char(3) NOT NULL DEFAULT 'USD' CHECK (default_currency ~ '^[A-Z]{3}$'),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending_deletion', 'deleted')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workspace_members (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         member_role NOT NULL,
  status       member_status NOT NULL DEFAULT 'active',
  -- managers see their team; reps see their own records unless policy widens it
  can_view_all_deals boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user_idx ON workspace_members (user_id) WHERE status = 'active';

CREATE TABLE invitations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email         citext NOT NULL,
  role          member_role NOT NULL CHECK (role <> 'owner'),
  token_hash    text NOT NULL UNIQUE,
  invited_by    uuid NOT NULL REFERENCES users(id),
  expires_at    timestamptz NOT NULL,
  accepted_at   timestamptz,
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX invitations_open_unique ON invitations (workspace_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- ---------------------------------------------------------------- CRM core
CREATE TABLE contacts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  email            citext,
  email_normalized citext GENERATED ALWAYS AS (lower(btrim(email))) STORED,
  phone            text,
  company          text,
  source           text,
  assigned_user_id uuid,
  last_contacted_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, assigned_user_id) REFERENCES workspace_members (workspace_id, user_id)
);
CREATE UNIQUE INDEX contacts_email_unique ON contacts (workspace_id, email_normalized)
  WHERE email_normalized IS NOT NULL;

CREATE TABLE leads (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  contact_id        uuid NOT NULL,
  status            lead_status NOT NULL DEFAULT 'new',
  disqualify_reason text,
  assigned_user_id  uuid,
  next_action       text,
  version           integer NOT NULL DEFAULT 1,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  converted_at      timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, assigned_user_id) REFERENCES workspace_members (workspace_id, user_id),
  CHECK (status <> 'disqualified' OR disqualify_reason IS NOT NULL),
  CHECK ((status = 'converted') = (converted_at IS NOT NULL))
);
CREATE INDEX leads_owner_status_idx ON leads (workspace_id, assigned_user_id, status);
CREATE INDEX leads_status_idx ON leads (workspace_id, status, created_at DESC, id DESC);

CREATE TABLE notes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  subject_type  text NOT NULL CHECK (subject_type IN ('lead', 'deal')),
  subject_id    uuid NOT NULL,
  author_id     uuid NOT NULL REFERENCES users(id),
  body          text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000), -- plain text; sanitize on render
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notes_subject_idx ON notes (workspace_id, subject_type, subject_id, created_at DESC);

CREATE TABLE pipelines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  is_default   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE UNIQUE INDEX pipelines_one_default ON pipelines (workspace_id) WHERE is_default;

CREATE TABLE stages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  pipeline_id  uuid NOT NULL,
  label        text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  position     integer NOT NULL CHECK (position >= 0),
  outcome      stage_outcome NOT NULL DEFAULT 'open',
  UNIQUE (workspace_id, id),
  UNIQUE (pipeline_id, position) DEFERRABLE INITIALLY DEFERRED,  -- allows reorder in one tx
  FOREIGN KEY (workspace_id, pipeline_id) REFERENCES pipelines (workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE deals (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  pipeline_id         uuid NOT NULL,
  stage_id            uuid NOT NULL,
  contact_id          uuid NOT NULL,
  lead_id             uuid,
  owner_id            uuid NOT NULL,
  title               text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  amount_minor        bigint NOT NULL DEFAULT 0 CHECK (amount_minor >= 0),  -- integer minor units, never float
  currency            char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  expected_close_date date,                                                -- business date, no time
  status              deal_status NOT NULL DEFAULT 'open',
  loss_reason         text,
  closed_at           timestamptz,
  version             integer NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, pipeline_id) REFERENCES pipelines (workspace_id, id),
  FOREIGN KEY (workspace_id, stage_id)    REFERENCES stages (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id)  REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, lead_id)     REFERENCES leads (workspace_id, id),
  FOREIGN KEY (workspace_id, owner_id)    REFERENCES workspace_members (workspace_id, user_id),
  CHECK (status <> 'lost' OR loss_reason IS NOT NULL)
);
-- one deal per converted lead
CREATE UNIQUE INDEX deals_lead_unique ON deals (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX deals_stage_idx ON deals (workspace_id, stage_id);
CREATE INDEX deals_owner_status_idx ON deals (workspace_id, owner_id, status);

CREATE TABLE deal_stage_history (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL,
  deal_id        uuid NOT NULL,
  from_stage_id  uuid,
  to_stage_id    uuid NOT NULL,
  actor_id       uuid NOT NULL REFERENCES users(id),
  deal_version   integer NOT NULL,           -- version produced by this move
  changed_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, deal_id) REFERENCES deals (workspace_id, id) ON DELETE CASCADE,
  UNIQUE (deal_id, deal_version)             -- guarantees exactly one history row per move
);
CREATE INDEX deal_history_deal_idx ON deal_stage_history (workspace_id, deal_id, changed_at DESC);

CREATE TABLE follow_ups (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL,
  deal_id       uuid,
  lead_id       uuid,
  assignee_id   uuid NOT NULL,
  note          text CHECK (length(note) <= 2000),
  due_at        timestamptz NOT NULL,
  status        follow_up_status NOT NULL DEFAULT 'scheduled',
  occurrence    integer NOT NULL DEFAULT 1,   -- bumps on snooze/reschedule; dedupe key for notifications
  completed_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, deal_id)     REFERENCES deals (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, lead_id)     REFERENCES leads (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, assignee_id) REFERENCES workspace_members (workspace_id, user_id),
  CHECK (deal_id IS NOT NULL OR lead_id IS NOT NULL)
);
CREATE INDEX follow_ups_due_idx ON follow_ups (due_at, status) WHERE status IN ('scheduled', 'snoozed');
CREATE INDEX follow_ups_assignee_idx ON follow_ups (workspace_id, assignee_id, status, due_at);

-- ---------------------------------------------------------------- imports
CREATE TABLE import_jobs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by      uuid NOT NULL REFERENCES users(id),
  object_key      text NOT NULL,              -- private object storage key, bound to workspace prefix
  original_name   text NOT NULL,
  column_mapping  jsonb,
  duplicate_strategy text NOT NULL DEFAULT 'skip' CHECK (duplicate_strategy IN ('skip', 'create_lead_for_existing')),
  status          import_status NOT NULL DEFAULT 'uploaded',
  row_count       integer NOT NULL DEFAULT 0,
  processed_count integer NOT NULL DEFAULT 0,
  error_count     integer NOT NULL DEFAULT 0,
  result_object_key text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

CREATE TABLE import_rows (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_job_id uuid NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
  row_number    integer NOT NULL,
  raw           jsonb NOT NULL,
  status        import_row_status NOT NULL DEFAULT 'pending',
  error         text,
  contact_id    uuid,
  lead_id       uuid,
  UNIQUE (import_job_id, row_number)          -- idempotent per-row processing
);

-- ---------------------------------------------------------------- notifications, audit, outbox
CREATE TABLE notifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          text NOT NULL,
  title         text NOT NULL,
  link_path     text,                          -- app-relative path only
  dedupe_key    text NOT NULL,
  read_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, dedupe_key)                 -- "send once per scheduled occurrence"
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC) WHERE read_at IS NULL;

CREATE TABLE notification_preferences (
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  in_app       boolean NOT NULL DEFAULT true,
  email        boolean NOT NULL DEFAULT false,
  daily_digest boolean NOT NULL DEFAULT false,
  PRIMARY KEY (user_id, workspace_id)
);

CREATE TABLE audit_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_id      uuid REFERENCES users(id),
  action        text NOT NULL,                 -- e.g. deal.moved, member.role_changed
  resource_type text NOT NULL,
  resource_id   uuid,
  request_id    text,
  metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,   -- redacted; never secrets or full PII
  occurred_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_ws_idx ON audit_events (workspace_id, occurred_at DESC, id DESC);

CREATE TABLE outbox (
  id            bigserial PRIMARY KEY,
  workspace_id  uuid,                         -- null for account-level events (signup, reset)
  topic         text NOT NULL,
  payload       jsonb NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz,
  attempts      integer NOT NULL DEFAULT 0,
  last_error    text
);
CREATE INDEX outbox_pending_idx ON outbox (created_at) WHERE dispatched_at IS NULL;

CREATE TABLE idempotency_keys (
  workspace_id  uuid NOT NULL,
  user_id       uuid NOT NULL,
  key           text NOT NULL,
  request_hash  text NOT NULL,
  response_status integer,
  response_body jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id, key)
);

COMMIT;
