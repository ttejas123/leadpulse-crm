-- Rollback for 0006: removes client portal links and the client conversations.
-- Warning: client messages are deleted.

BEGIN;

DROP TABLE IF EXISTS portal_messages;
DROP TABLE IF EXISTS portal_links;

COMMIT;
