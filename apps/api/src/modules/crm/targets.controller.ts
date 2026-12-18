import { Body, Controller, Get, HttpCode, Put, Query, Req } from '@nestjs/common';
import { MONTH_RE, setTargetSchema, z } from '@leadpulse/contracts';
import { DbService } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { CurrentPrincipal, RequireCap, type AuthedRequest, type WsPrincipal } from '../../access/access';
import { audit } from '../../audit/audit';

const monthQuery = z.object({ month: z.string().regex(MONTH_RE, 'Use the format YYYY-MM') });

/** Share of `month` elapsed on `today` (YYYY-MM-DD, workspace timezone). Mirrors apps/web/src/lib/targets.ts. */
function monthElapsed(month: string, today: string) {
  const current = today.slice(0, 7);
  if (month < current) return 1;
  if (month > current) return 0;
  const [y, m] = month.split('-').map(Number);
  return Number(today.slice(8, 10)) / new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * Monthly sales targets. Progress = won deals closed in the month (workspace timezone) in the
 * target's currency; other-currency wins are counted separately and never converted or added.
 */
@Controller('targets')
export class TargetsController {
  constructor(private db: DbService) {}

  @Get()
  @RequireCap('reports.view')
  async list(@CurrentPrincipal() p: WsPrincipal, @Query(new ZodPipe(monthQuery)) q: z.infer<typeof monthQuery>) {
    const month = `${q.month}-01`;
    const [ws, rows] = await Promise.all([
      this.db.one<{ currency: string; today: string }>(
        `SELECT default_currency AS currency, to_char(now() AT TIME ZONE timezone, 'YYYY-MM-DD') AS today FROM workspaces WHERE id = $1`,
        [p.workspaceId],
      ),
      this.db.query<{ userId: string; name: string; targetMinor: string | null; currency: string; achievedMinor: string; wonCount: number; otherCurrencyWins: number }>(
        `WITH ws AS (SELECT timezone, default_currency FROM workspaces WHERE id = $1),
         people AS (
           SELECT m.user_id, u.display_name FROM workspace_members m JOIN users u ON u.id = m.user_id
            WHERE m.workspace_id = $1 AND m.status = 'active' AND m.role <> 'viewer'
           UNION
           SELECT t.user_id, u.display_name FROM sales_targets t JOIN users u ON u.id = t.user_id
            WHERE t.workspace_id = $1 AND t.month = $2::date
         )
         SELECT p.user_id AS "userId", p.display_name AS name, t.amount_minor::text AS "targetMinor",
                COALESCE(t.currency, ws.default_currency) AS currency,
                COALESCE(SUM(d.amount_minor) FILTER (WHERE d.currency = COALESCE(t.currency, ws.default_currency)), 0)::text AS "achievedMinor",
                COUNT(d.id) FILTER (WHERE d.currency = COALESCE(t.currency, ws.default_currency))::int AS "wonCount",
                COUNT(d.id) FILTER (WHERE d.currency <> COALESCE(t.currency, ws.default_currency))::int AS "otherCurrencyWins"
           FROM people p CROSS JOIN ws
           LEFT JOIN sales_targets t ON t.workspace_id = $1 AND t.user_id = p.user_id AND t.month = $2::date
           LEFT JOIN deals d ON d.workspace_id = $1 AND d.owner_id = p.user_id AND d.status = 'won'
                AND (d.closed_at AT TIME ZONE ws.timezone) >= $2::date
                AND (d.closed_at AT TIME ZONE ws.timezone) < ($2::date + interval '1 month')
          GROUP BY p.user_id, p.display_name, t.amount_minor, t.currency, ws.default_currency
          ORDER BY p.display_name`,
        [p.workspaceId, month],
      ),
    ]);
    const currency = ws?.currency ?? 'USD';
    const all = rows.map((r) => ({
      ...r,
      targetMinor: r.targetMinor == null ? null : Number(r.targetMinor),
      achievedMinor: Number(r.achievedMinor),
    }));
    const inTeamCurrency = all.filter((r) => r.currency === currency);
    return {
      month: q.month,
      currency,
      elapsed: monthElapsed(q.month, ws?.today ?? new Date().toISOString().slice(0, 10)),
      // Reps see their own row; team totals are shared with everyone who can view reports.
      rows: p.role === 'rep' ? all.filter((r) => r.userId === p.userId) : all,
      team: {
        targetMinor: inTeamCurrency.reduce((s, r) => s + (r.targetMinor ?? 0), 0),
        achievedMinor: inTeamCurrency.reduce((s, r) => s + r.achievedMinor, 0),
        members: inTeamCurrency.filter((r) => r.targetMinor != null).length,
      },
    };
  }

  /** Upsert (or remove, when amount is null/0) one member's target for one month. */
  @Put()
  @RequireCap('targets.manage')
  @HttpCode(204)
  async set(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(setTargetSchema)) b: z.infer<typeof setTargetSchema>, @Req() req: AuthedRequest) {
    await this.db.tx(async (db) => {
      const m = await db.query<{ name: string }>(
        `SELECT u.display_name AS name FROM workspace_members m JOIN users u ON u.id = m.user_id
          WHERE m.workspace_id = $1 AND m.user_id = $2 AND m.status = 'active' AND m.role <> 'viewer'`,
        [p.workspaceId, b.userId],
      );
      if (!m.rows[0]) throw Errors.validation({ userId: 'Targets can be set for active reps, managers and owners' });
      const month = `${b.month}-01`;
      if (!b.amountMinor) {
        await db.query(`DELETE FROM sales_targets WHERE workspace_id = $1 AND user_id = $2 AND month = $3::date`, [p.workspaceId, b.userId, month]);
      } else {
        await db.query(
          `INSERT INTO sales_targets (workspace_id, user_id, month, amount_minor, currency, updated_by)
           VALUES ($1, $2, $3::date, $4, (SELECT default_currency FROM workspaces WHERE id = $1), $5)
           ON CONFLICT (workspace_id, user_id, month)
           DO UPDATE SET amount_minor = EXCLUDED.amount_minor, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [p.workspaceId, b.userId, month, b.amountMinor, p.userId],
        );
      }
      await audit(db, {
        workspaceId: p.workspaceId,
        actorId: p.userId,
        action: 'target.set',
        resourceType: 'member',
        resourceId: b.userId,
        summary: b.amountMinor ? `Set ${m.rows[0].name}'s target for ${b.month}` : `Removed ${m.rows[0].name}'s target for ${b.month}`,
        requestId: req.requestId,
      });
    });
  }
}
