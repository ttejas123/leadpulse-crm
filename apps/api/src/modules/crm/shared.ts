import { Errors } from '../../common/errors';
import { seesAll, type WsPrincipal } from '../../access/access';

/** Viewers are report-only: they never read individual CRM records. */
export function assertCrm(p: WsPrincipal) {
  if (p.role === 'viewer') throw Errors.forbidden('Viewers can see reports only.');
}

/** SQL fragment + param for owner scoping. Returns [sql, params] to append. */
export function ownerScope(p: WsPrincipal, column: string, nextIndex: number): [string, unknown[]] {
  if (seesAll(p)) return ['', []];
  return [` AND ${column} = $${nextIndex}`, [p.userId]];
}

export function encodeCursor(at: Date | string, id: string) {
  return Buffer.from(`${new Date(at).toISOString()}|${id}`).toString('base64url');
}

export function decodeCursor(cursor?: string): [string | null, string | null] {
  if (!cursor) return [null, null];
  try {
    const [ts, id] = Buffer.from(cursor, 'base64url').toString().split('|');
    if (!ts || !/^[0-9a-f-]{36}$/.test(id ?? '') || Number.isNaN(Date.parse(ts))) throw new Error();
    return [ts, id];
  } catch {
    throw Errors.validation({ cursor: 'Invalid cursor' });
  }
}

export const isUuid = (v?: string) => !!v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export const LEAD_SELECT = `
  SELECT l.id, l.contact_id AS "contactId", c.name, c.email, c.phone, c.company, c.source,
         l.assigned_user_id AS "ownerId", l.status, l.disqualify_reason AS "disqualifyReason",
         l.next_action AS "nextAction", c.last_contacted_at AS "lastContactAt",
         d.id AS "convertedDealId", l.created_at AS "createdAt", l.version, l.custom,
         (SELECT count(*)::int FROM notes n WHERE n.workspace_id = l.workspace_id AND n.subject_type = 'lead' AND n.subject_id = l.id) AS "noteCount",
         (SELECT count(*)::int FROM follow_ups f WHERE f.workspace_id = l.workspace_id AND f.lead_id = l.id AND f.status IN ('scheduled','snoozed')) AS "openFollowUps"
    FROM leads l
    JOIN contacts c ON c.id = l.contact_id AND c.workspace_id = l.workspace_id
    LEFT JOIN deals d ON d.lead_id = l.id`;

export const DEAL_SELECT = `
  SELECT d.id, d.title, d.contact_id AS "contactId", c.name AS "contactName", c.company, d.lead_id AS "leadId",
         d.pipeline_id AS "pipelineId", d.stage_id AS "stageId", d.owner_id AS "ownerId",
         d.amount_minor::int AS "amountMinor", d.currency, to_char(d.expected_close_date, 'YYYY-MM-DD') AS "expectedCloseDate",
         d.status, d.loss_reason AS "lossReason", d.version, d.created_at AS "createdAt", d.updated_at AS "updatedAt", d.closed_at AS "closedAt", d.custom
    FROM deals d
    JOIN contacts c ON c.id = d.contact_id AND c.workspace_id = d.workspace_id`;
