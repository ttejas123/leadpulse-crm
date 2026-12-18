-- Rollback for 0007. Messages already sent to client portals are kept.
DROP INDEX IF EXISTS notes_workspace_created_idx;
ALTER TABLE notes DROP COLUMN IF EXISTS shared_at;
