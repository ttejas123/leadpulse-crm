import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from '@leadpulse/contracts';
import { DbService } from '../../common/db.service';
import { ZodPipe } from '../../common/errors';
import { CurrentPrincipal, NoWorkspace, RequireCap, type Principal, type WsPrincipal } from '../../access/access';
import { isUuid, ownerScope } from './shared';

const dashQuery = z.object({ owner: z.string().optional(), periodDays: z.coerce.number().int().min(1).max(730).default(30) });
const summaryQuery = z.object({
  owner: z.string().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  months: z.coerce
    .number()
    .int()
    .refine((n) => n === 3 || n === 6 || n === 12, 'Choose 3, 6 or 12 months')
    .default(6),
});
const searchQuery = z.object({ q: z.string().trim().max(100).default('') });

/** 'YYYY-MM' in UTC; report months are UTC calendar months. */
const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const monthStart = (now: Date, offset: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));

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

  /**
   * Sales reports for one currency at a time (amounts are never summed across currencies).
   * Same scoping as the dashboard: reps see their own deals; others may filter by owner.
   * Mirrors buildReports() in apps/web/src/lib/reports.ts, which the demo uses.
   */
  @Get('reports/summary')
  @RequireCap('reports.view')
  async summary(@CurrentPrincipal() p: WsPrincipal, @Query(new ZodPipe(summaryQuery)) q: z.infer<typeof summaryQuery>) {
    const owner = p.role === 'rep' ? p.userId : q.owner && isUuid(q.owner) ? q.owner : null;
    const now = new Date();
    const periodStart = monthStart(now, -(q.months - 1));
    const today = now.toISOString().slice(0, 10);
    const forecastEnd = monthStart(now, 3).toISOString().slice(0, 10);
    const scope = `workspace_id = $1 AND ($2::uuid IS NULL OR owner_id = $2)`;

    const [currencyRows, ws] = await Promise.all([
      this.db.query<{ currency: string }>(`SELECT DISTINCT currency FROM deals WHERE ${scope} ORDER BY currency`, [p.workspaceId, owner]),
      this.db.one<{ currency: string }>(`SELECT default_currency AS currency FROM workspaces WHERE id = $1`, [p.workspaceId]),
    ]);
    const currencies = currencyRows.map((r) => r.currency);
    const fallback = ws?.currency ?? 'USD';
    const currency = q.currency && currencies.includes(q.currency) ? q.currency : currencies.includes(fallback) ? fallback : (currencies[0] ?? fallback);
    const args = [p.workspaceId, owner, currency, periodStart.toISOString()];
    const closedInPeriod = `${scope} AND currency = $3 AND closed_at >= $4::timestamptz`;

    const [monthlyRows, cycle, owners, reasons, forecastRows, overdue] = await Promise.all([
      this.db.query<{ month: string; wonMinor: string; wonCount: number; lostCount: number }>(
        `SELECT to_char(closed_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
                COALESCE(SUM(amount_minor) FILTER (WHERE status = 'won'), 0)::text AS "wonMinor",
                COUNT(*) FILTER (WHERE status = 'won')::int AS "wonCount",
                COUNT(*) FILTER (WHERE status = 'lost')::int AS "lostCount"
           FROM deals WHERE ${closedInPeriod} AND status <> 'open' GROUP BY 1`,
        args,
      ),
      this.db.one<{ days: number | null }>(
        `SELECT AVG(EXTRACT(EPOCH FROM closed_at - created_at) / 86400)::float AS days FROM deals WHERE ${closedInPeriod} AND status = 'won' AND closed_at >= created_at`,
        args,
      ),
      this.db.query<{ ownerId: string; name: string; wonMinor: string; wonCount: number; openMinor: string; openCount: number }>(
        `SELECT d.owner_id AS "ownerId", u.display_name AS name,
                COALESCE(SUM(d.amount_minor) FILTER (WHERE d.status = 'won'), 0)::text AS "wonMinor",
                COUNT(*) FILTER (WHERE d.status = 'won')::int AS "wonCount",
                COALESCE(SUM(d.amount_minor) FILTER (WHERE d.status = 'open'), 0)::text AS "openMinor",
                COUNT(*) FILTER (WHERE d.status = 'open')::int AS "openCount"
           FROM deals d JOIN users u ON u.id = d.owner_id
          WHERE d.workspace_id = $1 AND ($2::uuid IS NULL OR d.owner_id = $2) AND d.currency = $3
            AND (d.status = 'open' OR (d.status = 'won' AND d.closed_at >= $4::timestamptz))
          GROUP BY d.owner_id, u.display_name`,
        args,
      ),
      this.db.query<{ reason: string; count: number }>(
        `SELECT COALESCE(NULLIF(btrim(loss_reason), ''), 'No reason given') AS reason, COUNT(*)::int AS count
           FROM deals WHERE ${closedInPeriod} AND status = 'lost' GROUP BY 1 ORDER BY 2 DESC, 1`,
        args,
      ),
      this.db.query<{ month: string; amountMinor: string; count: number }>(
        `SELECT to_char(expected_close_date, 'YYYY-MM') AS month, SUM(amount_minor)::text AS "amountMinor", COUNT(*)::int AS count
           FROM deals WHERE ${scope} AND currency = $3 AND status = 'open'
            AND expected_close_date >= $4::date AND expected_close_date < $5::date
          GROUP BY 1`,
        [p.workspaceId, owner, currency, today, forecastEnd],
      ),
      this.db.one<{ amountMinor: string; count: number }>(
        `SELECT COALESCE(SUM(amount_minor), 0)::text AS "amountMinor", COUNT(*)::int AS count
           FROM deals WHERE ${scope} AND currency = $3 AND status = 'open' AND expected_close_date < $4::date`,
        [p.workspaceId, owner, currency, today],
      ),
    ]);

    const byMonth = new Map(monthlyRows.map((r) => [r.month, r]));
    const monthly = Array.from({ length: q.months }, (_, i) => {
      const month = monthKey(monthStart(now, i - q.months + 1));
      const r = byMonth.get(month);
      return { month, wonMinor: Number(r?.wonMinor ?? 0), wonCount: r?.wonCount ?? 0, lostCount: r?.lostCount ?? 0 };
    });
    const wonCount = monthly.reduce((t, m) => t + m.wonCount, 0);
    const lostCount = monthly.reduce((t, m) => t + m.lostCount, 0);
    const wonMinor = monthly.reduce((t, m) => t + m.wonMinor, 0);
    const forecastByMonth = new Map(forecastRows.map((r) => [r.month, r]));

    return {
      currency,
      currencies,
      months: q.months,
      monthly,
      wonCount,
      lostCount,
      wonMinor,
      winRate: wonCount + lostCount ? wonCount / (wonCount + lostCount) : null,
      avgWonMinor: wonCount ? Math.round(wonMinor / wonCount) : null,
      avgDaysToClose: cycle?.days == null ? null : Math.round(cycle.days),
      byOwner: owners
        .map((o) => ({ ...o, wonMinor: Number(o.wonMinor), openMinor: Number(o.openMinor) }))
        .sort((a, b) => b.wonMinor - a.wonMinor || b.openMinor - a.openMinor || a.name.localeCompare(b.name)),
      lossReasons: reasons,
      forecast: [0, 1, 2].map((i) => {
        const month = monthKey(monthStart(now, i));
        const r = forecastByMonth.get(month);
        return { month, amountMinor: Number(r?.amountMinor ?? 0), count: r?.count ?? 0 };
      }),
      overdueClose: { amountMinor: Number(overdue?.amountMinor ?? 0), count: overdue?.count ?? 0 },
      generatedAt: now.toISOString(),
    };
  }

  /** Quick search over leads and deals the caller can open. Viewers get no results (report-only role). */
  @Get('search')
  async search(@CurrentPrincipal() p: WsPrincipal, @Query(new ZodPipe(searchQuery)) q: z.infer<typeof searchQuery>) {
    if (p.role === 'viewer' || q.q.length < 2) return { leads: [], deals: [] };
    const term = `%${q.q.replace(/[%_\\]/g, '\\$&')}%`;
    const [leadScope, leadScopeParams] = ownerScope(p, 'l.assigned_user_id', 3);
    const [dealScope, dealScopeParams] = ownerScope(p, 'd.owner_id', 3);
    const [leads, deals] = await Promise.all([
      this.db.query(
        `SELECT l.id, c.name, c.company, l.status
           FROM leads l JOIN contacts c ON c.id = l.contact_id AND c.workspace_id = l.workspace_id
          WHERE l.workspace_id = $1 ${leadScope}
            AND (c.name ILIKE $2 OR c.company ILIKE $2 OR c.email::text ILIKE $2 OR c.phone ILIKE $2)
          ORDER BY l.created_at DESC LIMIT 6`,
        [p.workspaceId, term, ...leadScopeParams],
      ),
      this.db.query(
        `SELECT d.id, d.title, c.company, d.status, d.amount_minor::float8 AS "amountMinor", d.currency
           FROM deals d JOIN contacts c ON c.id = d.contact_id AND c.workspace_id = d.workspace_id
          WHERE d.workspace_id = $1 ${dealScope}
            AND (d.title ILIKE $2 OR c.company ILIKE $2 OR c.name ILIKE $2)
          ORDER BY d.updated_at DESC LIMIT 6`,
        [p.workspaceId, term, ...dealScopeParams],
      ),
    ]);
    return { leads, deals };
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
