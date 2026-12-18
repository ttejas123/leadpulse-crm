-- LeadPulse CRM — work reports (automatic schedule, view-only share links) and quick notes
-- (notes taken during a call or a meeting, with an optional duration).

BEGIN;

-- ---------------------------------------------------------------- quick notes: calls and meetings
ALTER TABLE notes ADD COLUMN kind text NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'call', 'meeting'));
ALTER TABLE notes ADD COLUMN duration_minutes integer CHECK (duration_minutes BETWEEN 0 AND 600);
ALTER TABLE notes ADD CONSTRAINT notes_duration_only_for_calls CHECK (duration_minutes IS NULL OR kind IN ('call', 'meeting'));
-- Work reports count notes per author per day.
CREATE INDEX notes_author_idx ON notes (workspace_id, author_id, created_at);

-- ---------------------------------------------------------------- automatic work reports
-- Validated by workScheduleSchema: {"frequency": "off"|"weekly"|"monthly", "recipients": "managers"|"everyone"}
ALTER TABLE workspaces ADD COLUMN work_report_schedule jsonb NOT NULL DEFAULT '{"frequency":"off","recipients":"managers"}'::jsonb;

-- ---------------------------------------------------------------- view-only share links
-- Each link stores a frozen copy of the report taken when it was made (snapshot), with links
-- into the app removed. Anyone with the token can read it until it expires or is switched off.
CREATE TABLE work_report_shares (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  token            text NOT NULL UNIQUE CHECK (length(token) BETWEEN 20 AND 64),
  from_day         date NOT NULL,
  to_day           date NOT NULL CHECK (to_day >= from_day AND to_day - from_day < 366),
  user_id          uuid REFERENCES users(id) ON DELETE SET NULL,
  person_name      text CHECK (length(person_name) <= 120),
  include_activity boolean NOT NULL DEFAULT false,
  snapshot         jsonb NOT NULL,
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL CHECK (expires_at > created_at),
  revoked_at       timestamptz
);
CREATE INDEX work_report_shares_ws_idx ON work_report_shares (workspace_id, created_at DESC) WHERE revoked_at IS NULL;

COMMIT;
