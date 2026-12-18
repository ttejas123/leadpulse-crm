-- Rollback for 0004: removes share links, the report schedule and call/meeting details on notes.
-- Notes themselves are kept (calls and meetings become plain notes).

BEGIN;

DROP TABLE IF EXISTS work_report_shares;
ALTER TABLE workspaces DROP COLUMN IF EXISTS work_report_schedule;
DROP INDEX IF EXISTS notes_author_idx;
ALTER TABLE notes DROP CONSTRAINT IF EXISTS notes_duration_only_for_calls;
ALTER TABLE notes DROP COLUMN IF EXISTS duration_minutes;
ALTER TABLE notes DROP COLUMN IF EXISTS kind;

COMMIT;
