-- LeadPulse CRM — @mentions, custom fields, email templates, automation rules, website lead form.
-- Lead scores are computed on read (they depend on how long ago a lead was contacted), so nothing is stored for them.

BEGIN;

-- ---------------------------------------------------------------- notes: @mentions and website-form notes
ALTER TABLE notes ADD COLUMN mentions uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE notes ADD CONSTRAINT notes_mentions_max CHECK (cardinality(mentions) <= 20);
-- NULL author = written by the website form (no person).
ALTER TABLE notes ALTER COLUMN author_id DROP NOT NULL;

-- ---------------------------------------------------------------- custom fields
CREATE TABLE custom_field_defs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity       text NOT NULL CHECK (entity IN ('lead', 'deal')),
  label        text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  type         text NOT NULL CHECK (type IN ('text', 'number', 'date', 'select', 'checkbox')),
  options      jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(options) = 'array'),
  position     integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE UNIQUE INDEX custom_field_label_unique ON custom_field_defs (workspace_id, entity, lower(label));

-- Values keyed by field id. Validated by the API against custom_field_defs on every write.
ALTER TABLE leads ADD COLUMN custom jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object');
ALTER TABLE deals ADD COLUMN custom jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object');

-- ---------------------------------------------------------------- email templates
CREATE TABLE email_templates (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  subject      text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  body         text NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_templates_ws_idx ON email_templates (workspace_id, name);

-- ---------------------------------------------------------------- automation rules
CREATE TABLE automation_rules (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  enabled      boolean NOT NULL DEFAULT true,
  trigger      jsonb NOT NULL,            -- validated by ruleTriggerSchema
  action       jsonb NOT NULL,            -- validated by ruleActionSchema
  run_count    integer NOT NULL DEFAULT 0,
  last_run_at  timestamptz,
  rr_next      integer NOT NULL DEFAULT 0, -- round-robin pointer
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX automation_rules_enabled_idx ON automation_rules (workspace_id, (trigger->>'type')) WHERE enabled;

-- ---------------------------------------------------------------- website lead form (one per workspace)
CREATE TABLE lead_forms (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  public_key   text NOT NULL UNIQUE CHECK (length(public_key) BETWEEN 20 AND 64),
  enabled      boolean NOT NULL DEFAULT false,
  owner_id     uuid NOT NULL,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  intro        text NOT NULL DEFAULT '' CHECK (length(intro) <= 300),
  thank_you    text NOT NULL CHECK (length(thank_you) BETWEEN 1 AND 300),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, owner_id) REFERENCES workspace_members (workspace_id, user_id)
);

COMMIT;
