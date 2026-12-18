-- Rollback for 0005: removes payment records and the accounts-team flag.
-- Warning: recorded payments are deleted. Export them first if you need them.

BEGIN;

DROP TABLE IF EXISTS deal_payments;
ALTER TABLE workspace_members DROP COLUMN IF EXISTS accounts_team;

COMMIT;
