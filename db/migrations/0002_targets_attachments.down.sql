-- Rollback for 0002_targets_attachments.sql. Destroys targets and attachments — development/staging only.
BEGIN;
DROP TABLE IF EXISTS attachment_contents, attachments, sales_targets;
COMMIT;
