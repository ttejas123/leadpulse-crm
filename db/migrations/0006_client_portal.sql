-- LeadPulse CRM — client portal. A client opens a private link (no account) to see their account
-- manager, the status of their work and their payment schedule, and to send the team questions.

BEGIN;

-- Private links, one or more per client (contact). Anyone with the token can open the portal until
-- it expires or is switched off.
CREATE TABLE portal_links (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  contact_id    uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  token         text NOT NULL UNIQUE CHECK (length(token) BETWEEN 20 AND 64),
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL CHECK (expires_at > created_at),
  revoked_at    timestamptz,
  last_seen_at  timestamptz
);
CREATE INDEX portal_links_contact_idx ON portal_links (workspace_id, contact_id) WHERE revoked_at IS NULL;

-- The conversation between a client and the team. Client messages are questions that stay open
-- until someone answers them (resolved_at).
CREATE TABLE portal_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  contact_id    uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  sender        text NOT NULL CHECK (sender IN ('client', 'team')),
  author_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  topic         text CHECK (topic IN ('general', 'payment', 'project', 'other')),
  body          text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz,
  resolved_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  -- Client messages have a topic and no author; team messages have an author and are never "open".
  CONSTRAINT portal_messages_sender_fields CHECK (
    (sender = 'client' AND author_id IS NULL AND topic IS NOT NULL)
    OR (sender = 'team' AND topic IS NULL AND resolved_at IS NULL)
  )
);
CREATE INDEX portal_messages_contact_idx ON portal_messages (workspace_id, contact_id, created_at);
CREATE INDEX portal_messages_open_idx ON portal_messages (workspace_id, created_at) WHERE sender = 'client' AND resolved_at IS NULL;

COMMIT;
