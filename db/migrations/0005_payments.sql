-- LeadPulse CRM — payments on won deals. After a deal is won the accounts team collects the money,
-- often in several instalments. Each instalment is due or received, in the deal's currency,
-- in integer minor units.

BEGIN;

-- Members the owner puts on the accounts team can manage payments (owners and managers always can).
ALTER TABLE workspace_members ADD COLUMN accounts_team boolean NOT NULL DEFAULT false;

CREATE TABLE deal_payments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  deal_id       uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  currency      char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  due_date      date NOT NULL,
  status        text NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'received')),
  received_on   date,
  method        text CHECK (method IN ('bank_transfer', 'upi', 'card', 'cash', 'cheque', 'other')),
  reference     text CHECK (length(reference) <= 120),
  note          text CHECK (length(note) <= 300),
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  received_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  -- A received instalment always has its date and method; a due one has neither.
  CONSTRAINT deal_payments_received_fields CHECK (
    (status = 'received' AND received_on IS NOT NULL AND method IS NOT NULL)
    OR (status = 'due' AND received_on IS NULL AND method IS NULL AND received_by IS NULL)
  )
);
CREATE INDEX deal_payments_deal_idx ON deal_payments (deal_id, due_date);
-- Reminders and the Payments page look for due instalments by date.
CREATE INDEX deal_payments_due_idx ON deal_payments (workspace_id, due_date) WHERE status = 'due';

COMMIT;
