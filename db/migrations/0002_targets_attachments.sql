-- 0002: monthly sales targets and file attachments on leads/deals.
BEGIN;

-- ---------------------------------------------------------------- sales targets
-- One target per member per calendar month, in a single currency (the workspace default when set).
-- Progress is computed from won deals in that currency closed in that month; it is never stored.
CREATE TABLE sales_targets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL,
  month         date NOT NULL CHECK (extract(day FROM month) = 1),   -- first day of the month
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  currency      char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  updated_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id, month),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_members (workspace_id, user_id)
);
CREATE INDEX sales_targets_month_idx ON sales_targets (workspace_id, month);

-- ---------------------------------------------------------------- attachments
-- Metadata and content are split so listing never reads file bytes.
-- Content lives in Postgres (bytea, ≤ 10 MB per file) for this release; the storage_key column
-- is reserved for moving content to S3-compatible storage without changing the API.
CREATE TABLE attachments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL,
  deal_id       uuid,
  lead_id       uuid,
  file_name     text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  content_type  text NOT NULL,                      -- derived from the extension allowlist, never from the client
  size_bytes    integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  sha256        char(64) NOT NULL,
  storage_key   text,                               -- NULL = content in attachment_contents
  uploaded_by   uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, deal_id) REFERENCES deals (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, lead_id) REFERENCES leads (workspace_id, id) ON DELETE CASCADE,
  CHECK ((deal_id IS NOT NULL) <> (lead_id IS NOT NULL))   -- exactly one subject
);
CREATE INDEX attachments_deal_idx ON attachments (workspace_id, deal_id, created_at DESC) WHERE deal_id IS NOT NULL;
CREATE INDEX attachments_lead_idx ON attachments (workspace_id, lead_id, created_at DESC) WHERE lead_id IS NOT NULL;

CREATE TABLE attachment_contents (
  attachment_id uuid PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
  content       bytea NOT NULL
);

COMMIT;
