BEGIN;
DROP TABLE IF EXISTS lead_forms;
DROP TABLE IF EXISTS automation_rules;
DROP TABLE IF EXISTS email_templates;
ALTER TABLE deals DROP COLUMN IF EXISTS custom;
ALTER TABLE leads DROP COLUMN IF EXISTS custom;
DROP TABLE IF EXISTS custom_field_defs;
-- Website-form notes have no author; remove them before restoring NOT NULL.
DELETE FROM notes WHERE author_id IS NULL;
ALTER TABLE notes ALTER COLUMN author_id SET NOT NULL;
ALTER TABLE notes DROP CONSTRAINT IF EXISTS notes_mentions_max;
ALTER TABLE notes DROP COLUMN IF EXISTS mentions;
COMMIT;
