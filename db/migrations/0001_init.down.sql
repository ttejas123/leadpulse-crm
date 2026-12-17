-- Rollback for 0001_init.sql. Destroys all data — development/staging only.
BEGIN;
DROP TABLE IF EXISTS idempotency_keys, outbox, audit_events, notification_preferences, notifications,
  import_rows, import_jobs, follow_ups, deal_stage_history, deals, stages, pipelines, notes,
  leads, contacts, invitations, workspace_members, workspaces, one_time_tokens, sessions, users CASCADE;
DROP TYPE IF EXISTS import_row_status, import_status, follow_up_status, deal_status, stage_outcome,
  lead_status, member_status, member_role;
COMMIT;
