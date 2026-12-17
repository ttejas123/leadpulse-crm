import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from '@leadpulse/contracts';
import { DbService } from '../../common/db.service';
import { ZodPipe } from '../../common/errors';
import { CurrentPrincipal, NoWorkspace, RequireCap, type Principal, type WsPrincipal } from '../../access/access';
import { isUuid } from './shared';

const dashQuery = z.object({ owner: z.string().optional(), periodDays: z.coerce.number().int().min(1).max(730).default(30) });

@Controller()
export class ReportsController {
  constructor(private db: DbService) {}

  /** Currency-aware aggregates: totals are grouped by currency, never summed across currencies. */
  @Get('reports/dashboard')
  @RequireCap('reports.view')
  async dashboard(@CurrentPrincipal() p: WsPrincipal, @Query(new ZodPipe(dashQuery)) q: z.infer<typeof dashQuery>) {
    const ownerFilter = p.role === 'rep' ? p.userId : q.owner && isUuid(q.owner) ? q.owner : null;
    const base = [p.workspaceId, ownerFilter];
    const byCurrency = (rows: { currency: string; total: string }[]) => Object.fromEntries(rows.map((r) => [r.currency, Number(r.total)]));

    const [open, openCount, won, wonCount, overdue, funnel, recent] = await Promise.all([
      this.db.query<{ currency: string; total: string }>(
        `SELECT currency, SUM(amount_minor)::text AS total FROM deals WHERE workspace_id = $1 AND status = 'open' AND ($2::uuid IS NULL OR owner_id = $2) GROUP BY currency`,
        base,
      ),
      this.db.one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM deals WHERE workspace_id = $1 AND status = 'open' AND ($2::uuid IS NULL OR owner_id = $2)`, base),
      this.db.query<{ currency: string; total: string }>(
        `SELECT currency, SUM(amount_minor)::text AS total FROM deals WHERE workspace_id = $1 AND status = 'won' AND ($2::uuid IS NULL OR owner_id = $2)
            AND closed_at >= now() - make_interval(days => $3) GROUP BY currency`,
        [...base, q.periodDays],
      ),
      this.db.one<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM deals WHERE workspace_id = $1 AND status = 'won' AND ($2::uuid IS NULL OR owner_id = $2) AND closed_at >= now() - make_interval(days => $3)`,
        [...base, q.periodDays],
      ),
      this.db.one<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM follow_ups WHERE workspace_id = $1 AND status IN ('scheduled','snoozed') AND due_at < now() AND ($2::uuid IS NULL OR assignee_id = $2)`,
        base,
      ),
      this.db.query<{ stageId: string; label: string; count: number; currency: string | null; total: string | null }>(
        `SELECT s.id AS "stageId", s.label, s.position, COUNT(d.id) OVER (PARTITION BY s.id)::int AS count, d.currency, SUM(d.amount_minor) OVER (PARTITION BY s.id, d.currency)::text AS total
           FROM stages s
           JOIN pipelines pl ON pl.id = s.pipeline_id AND pl.is_default
           LEFT JOIN deals d ON d.stage_id = s.id AND ($2::uuid IS NULL OR d.owner_id = $2)
          WHERE s.workspace_id = $1 ORDER BY s.position`,
        base,
      ),
      this.db.query(
        `SELECT id, actor_id AS "actorId", action, resource_type AS "resourceType", resource_id AS "resourceId",
                metadata->>'summary' AS summary, metadata->>'link' AS link, occurred_at AS at
           FROM audit_events
          WHERE workspace_id = $1 AND occurred_at >= now() - make_interval(days => $3)
            AND ($2::uuid IS NULL OR actor_id = $2)
          ORDER BY occurred_at DESC LIMIT 8`,
        [...base, q.periodDays],
      ),
    ]);

    const stages = new Map<string, { stageId: string; label: string; count: number; byCurrency: Record<string, number> }>();
    for (const r of funnel) {
      const s = stages.get(r.stageId) ?? { stageId: r.stageId, label: r.label, count: r.count, byCurrency: {} };
      if (r.currency && r.total) s.byCurrency[r.currency] = Number(r.total);
      stages.set(r.stageId, s);
    }

    return {
      openByCurrency: byCurrency(open),
      openCount: openCount?.n ?? 0,
      wonByCurrency: byCurrency(won),
      wonCount: wonCount?.n ?? 0,
      overdueFollowUps: overdue?.n ?? 0,
      stageFunnel: [...stages.values()],
      recent,
      generatedAt: new Date().toISOString(),
    };
  }

  // ------------------------------------------------------------------ notifications (own only)
  @Get('notifications')
  @NoWorkspace()
  notifications(@CurrentPrincipal() p: Principal) {
    return this.db.query(
      `SELECT id, title, link_path AS link, read_at AS "readAt", created_at AS "createdAt"
         FROM notifications WHERE user_id = $1 AND ($2::uuid IS NULL OR workspace_id = $2) ORDER BY created_at DESC LIMIT 100`,
      [p.userId, p.workspaceId],
    );
  }

  @Patch('notifications/:id/read')
  @NoWorkspace()
  @HttpCode(204)
  async read(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.query(`UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2`, [id, p.userId]);
  }

  @Post('notifications/read-all')
  @NoWorkspace()
  @HttpCode(204)
  async readAll(@CurrentPrincipal() p: Principal) {
    await this.db.query(`UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`, [p.userId]);
  }
}
