-- LeadPulse CRM — the Notes page and sharing a note with the client.
-- A shared note is copied into the client's portal conversation (portal_messages); the note
-- itself stays internal and only remembers when it was last shared.

ALTER TABLE notes ADD COLUMN shared_at timestamptz;
-- The Notes page lists a workspace's notes newest first.
CREATE INDEX notes_workspace_created_idx ON notes (workspace_id, created_at DESC, id DESC);
