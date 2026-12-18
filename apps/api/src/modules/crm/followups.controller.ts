import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { followUpSchema, z } from '@leadpulse/contracts';
import { DbService } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { CurrentPrincipal, RequireCap, seesAll, type AuthedRequest, type WsPrincipal } from '../../access/access';
import { audit } from '../../audit/audit';
import { assertCrm, isUuid } from './shared';

const scopeQuery = z.object({
  scope: z.enum(['today', 'upcoming', 'overdue', 'done']).default('today'),
  dealId: z.string().optional(),
  leadId: z.string().optional(),
});
const calendarQuery = z.object({
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
  owner: z.string().optional(),
});
const actionBody =z.discriminatedUnion('type', [
  z.object({ type: z.literal('complete') }),
  z.object({ type: z.literal('snooze'), minutes: z.number().int().min(5).max(60 * 24 * 30) }),
  z.object({ type: z.literal('reschedule'), dueAt: z.string().datetime({ offset: true }) }),
]);

const FU_SELECT = `
  SELECT f.id, f.deal_id AS "dealId", f.lead_id AS "leadId",
         COALESCE(d.title, c.name || COALESCE(' · ' || c.company, '')) AS "subjectLabel",
         f.assignee_id AS "assigneeId", f.due_at AS "dueAt", f.status, f.note, f.occurrence, f.completed_at AS "completedAt"
    FROM follow_ups f
    LEFT JOIN deals d ON d.id = f.deal_id
    LEFT JOIN leads l ON l.id = f.lead_id
    LEFT JOIN contacts c ON c.id = l.contact_id`;

@Controller()
export class FollowUpsController {
  constructor(private db: DbService) {}

  /** The subject must exist in this workspace and be visible to the principal, else 404. */
  private async assertSubject(p: WsPrincipal, isDeal: boolean, id: string) {
    const row = await this.db.one<{ owner: string }>(
      isDeal
        ? `SELECT owner_id AS owner FROM deals WHERE workspace_id = $1 AND id = $2`
        : `SELECT assigned_user_id AS owner FROM leads WHERE workspace_id = $1 AND id = $2`,
      [p.workspaceId, id],
    );
    if (!row || (!seesAll(p) && row.owner !== p.userId)) throw Errors.notFound();
  }

  /** "Today" is computed in the workspace timezone, not the server's. */
  @Get('follow-ups')
  async list(@CurrentPrincipal() p: WsPrincipal, @Query(new ZodPipe(scopeQuery)) q: z.infer<typeof scopeQuery>) {
    assertCrm(p);
    const params: unknown[] = [p.workspaceId];
    let where = 'WHERE f.workspace_id = $1';
    if (!seesAll(p)) {
      params.push(p.userId);
      where += ` AND f.assignee_id = $${params.length}`;
    }
    if (q.dealId && isUuid(q.dealId)) {
      params.push(q.dealId);
      where += ` AND f.deal_id = $${params.length}`;
    } else if (q.leadId && isUuid(q.leadId)) {
      params.push(q.leadId);
      where += ` AND f.lead_id = $${params.length}`;
    } else {
      const tz = `(SELECT timezone FROM workspaces WHERE id = $1)`;
      const endOfDay = `((date_trunc('day', now() AT TIME ZONE ${tz}) + interval '1 day') AT TIME ZONE ${tz})`;
      where += {
        overdue: ` AND f.status IN ('scheduled','snoozed') AND f.due_at < now()`,
        today: ` AND f.status IN ('scheduled','snoozed') AND f.due_at >= now() AND f.due_at < ${endOfDay}`,
        upcoming: ` AND f.status IN ('scheduled','snoozed') AND f.due_at >= ${endOfDay}`,
        done: ` AND f.status = 'completed'`,
      }[q.scope];
    }
    return this.db.query(`${FU_SELECT} ${where} ORDER BY f.due_at ${q.scope === 'done' ? 'DESC' : 'ASC'} LIMIT 500`, params);
  }

  /** Calendar window: follow-ups due in [from, to) plus open deals expected to close in that span (≤ 62 days). */
  @Get('calendar')
  async calendar(@CurrentPrincipal() p: WsPrincipal, @Query(new ZodPipe(calendarQuery)) q: z.infer<typeof calendarQuery>) {
    assertCrm(p);
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (to <= from) throw Errors.validation({ to: 'Choose a valid date range' });
    if (to.getTime() - from.getTime() > 62 * 86_400_000) throw Errors.validation({ to: 'The calendar range is limited to 62 days' });
    // Reps: their own items only. Leaders may narrow to one person.
    const who = seesAll(p) ? (q.owner && isUuid(q.owner) ? q.owner : null) : p.userId;
    const [followUps, closings] = await Promise.all([
      this.db.query(
        `${FU_SELECT} WHERE f.workspace_id = $1 AND f.status IN ('scheduled','snoozed','completed')
            AND f.due_at >= $2 AND f.due_at < $3 AND ($4::uuid IS NULL OR f.assignee_id = $4)
          ORDER BY f.due_at LIMIT 1000`,
        [p.workspaceId, from.toISOString(), to.toISOString(), who],
      ),
      this.db.query(
        `SELECT d.id, d.title, c.company, to_char(d.expected_close_date, 'YYYY-MM-DD') AS "expectedCloseDate",
                d.amount_minor::float8 AS "amountMinor", d.currency, d.owner_id AS "ownerId"
           FROM deals d JOIN contacts c ON c.id = d.contact_id AND c.workspace_id = d.workspace_id
          WHERE d.workspace_id = $1 AND d.status = 'open'
            AND d.expected_close_date BETWEEN $2::date AND $3::date AND ($4::uuid IS NULL OR d.owner_id = $4)
          ORDER BY d.expected_close_date, d.title LIMIT 500`,
        [p.workspaceId, q.from.slice(0, 10), q.to.slice(0, 10), who],
      ),
    ]);
    return { followUps, closings };
  }

  @Post(['deals/:id/follow-ups', 'leads/:id/follow-ups'])
  @RequireCap('deals.write')
  async create(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(followUpSchema)) b: z.infer<typeof followUpSchema>, @Req() req: AuthedRequest) {
    const isDeal = req.path.includes('/deals/');
    await this.assertSubject(p, isDeal, id);
    if (new Date(b.dueAt) <= new Date()) throw Errors.validation({ dueAt: 'Choose a time in the future' });
    if (p.role === 'rep' && b.assigneeId !== p.userId) throw Errors.forbidden('Reps can only schedule follow-ups for themselves.');
    return this.db.tx(async (db) => {
      const m = await db.query(`SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND status = 'active' AND role <> 'viewer'`, [p.workspaceId, b.assigneeId]);
      if (!m.rows.length) throw Errors.validation({ assigneeId: 'Choose an active rep or manager' });
      const r = await db.query<{ id: string }>(
        `INSERT INTO follow_ups (workspace_id, deal_id, lead_id, assignee_id, note, due_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [p.workspaceId, isDeal ? id : null, isDeal ? null : id, b.assigneeId, b.note ?? null, b.dueAt],
      );
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'follow_up.scheduled', resourceType: 'follow_up', resourceId: r.rows[0].id, summary: 'Scheduled a follow-up', requestId: req.requestId });
      return (await db.query(`${FU_SELECT} WHERE f.id = $1`, [r.rows[0].id])).rows[0];
    });
  }

  /** Snooze/reschedule bump `occurrence`, so the reminder worker sends once per new occurrence. */
  @Patch('follow-ups/:id')
  @RequireCap('deals.write')
  @HttpCode(200)
  async update(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(actionBody)) b: z.infer<typeof actionBody>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const r = await db.query<{ status: string; assignee_id: string; due_at: Date }>(`SELECT status, assignee_id, due_at FROM follow_ups WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, [p.workspaceId, id]);
      const f = r.rows[0];
      if (!f || (!seesAll(p) && f.assignee_id !== p.userId)) throw Errors.notFound();
      if (f.status === 'completed' || f.status === 'cancelled') throw Errors.conflict('This follow-up is already closed.');
      if (b.type === 'complete') {
        await db.query(`UPDATE follow_ups SET status = 'completed', completed_at = now(), updated_at = now() WHERE id = $1`, [id]);
      } else if (b.type === 'snooze') {
        await db.query(
          `UPDATE follow_ups SET status = 'snoozed', due_at = GREATEST(now(), due_at) + make_interval(mins => $2), occurrence = occurrence + 1, updated_at = now() WHERE id = $1`,
          [id, b.minutes],
        );
      } else {
        if (new Date(b.dueAt) <= new Date()) throw Errors.validation({ dueAt: 'Choose a time in the future' });
        await db.query(`UPDATE follow_ups SET status = 'scheduled', due_at = $2, occurrence = occurrence + 1, updated_at = now() WHERE id = $1`, [id, b.dueAt]);
      }
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: `follow_up.${b.type}`, resourceType: 'follow_up', resourceId: id, summary: `Follow-up ${b.type}`, requestId: req.requestId });
      return (await db.query(`${FU_SELECT} WHERE f.id = $1`, [id])).rows[0];
    });
  }
}
