import { Body, Controller, Delete, Get, Header, HttpCode, Injectable, Logger, Param, ParseUUIDPipe, Post, Put, Query, Req, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import {
  addDayKeys,
  buildWorkReport,
  dayInZone,
  DEFAULT_WORK_SCHEDULE,
  describeRange,
  lastCompletePeriod,
  MAX_WORK_SHARES,
  SHARE_TOKEN_RE,
  snapshotForShare,
  workReportLink,
  workReportQuerySchema,
  workScheduleSchema,
  workShareSchema,
  type SharedWorkReport,
  type WorkInput,
  type WorkSchedule,
  z,
} from '@leadpulse/contracts';
import { DbService, type Db } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { CurrentPrincipal, Public, rateLimit, RequireCap, type AuthedRequest, type WsPrincipal } from '../../access/access';
import { audit } from '../../audit/audit';
import { isUuid } from './shared';

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));
const isoOrNull = (v: unknown) => (v == null ? null : iso(v));
const SHARE_COLS = `id, token, from_day::text AS "from", to_day::text AS "to", user_id AS "userId", person_name AS "personName",
  include_activity AS "includeActivity", created_by AS "createdBy", created_at AS "createdAt", expires_at AS "expiresAt"`;

/**
 * Loads what a work report needs. Rows are fetched with a day of slack either side (timezones);
 * buildWorkReport then keeps only the calendar days asked for, in the workspace timezone.
 */
async function loadWorkInput(db: Db, ws: string, from: string, to: string, userIds?: string[]): Promise<{ input: WorkInput; timezone: string; workspaceName: string }> {
  const w = (await db.query<{ timezone: string; name: string }>(`SELECT timezone, name FROM workspaces WHERE id = $1`, [ws])).rows[0];
  const start = `${addDayKeys(from, -1)}T00:00:00Z`;
  const end = `${addDayKeys(to, 2)}T00:00:00Z`;
  const who = userIds?.length ? userIds : null;
  const args = [ws, start, end, who];
  const [members, events, notes, followUps, deals] = await Promise.all([
    db.query<{ id: string; name: string; role: string; status: string }>(
      `SELECT m.user_id AS id, u.display_name AS name, m.role::text AS role, m.status::text AS status
         FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1`,
      [ws],
    ),
    db.query<{ actorId: string; action: string; at: Date; summary: string | null; link: string | null }>(
      `SELECT actor_id AS "actorId", action, occurred_at AS at, metadata->>'summary' AS summary, metadata->>'link' AS link
         FROM audit_events
        WHERE workspace_id = $1 AND actor_id IS NOT NULL AND occurred_at >= $2::timestamptz AND occurred_at < $3::timestamptz
          AND ($4::uuid[] IS NULL OR actor_id = ANY($4::uuid[]))
        ORDER BY occurred_at DESC LIMIT 50000`,
      args,
    ),
    db.query<{ authorId: string; createdAt: Date; kind: string }>(
      `SELECT author_id AS "authorId", created_at AS "createdAt", kind FROM notes
        WHERE workspace_id = $1 AND author_id IS NOT NULL AND created_at >= $2::timestamptz AND created_at < $3::timestamptz
          AND ($4::uuid[] IS NULL OR author_id = ANY($4::uuid[]))`,
      args,
    ),
    // Only follow-ups that could have been overdue and still open at the end of the period.
    db.query<{ assigneeId: string; dueAt: Date; status: string; completedAt: Date | null }>(
      `SELECT assignee_id AS "assigneeId", due_at AS "dueAt", status::text AS status, completed_at AS "completedAt" FROM follow_ups
        WHERE workspace_id = $1 AND status <> 'cancelled' AND due_at < LEAST(now(), $3::timestamptz)
          AND (status <> 'completed' OR completed_at >= $2::timestamptz)
          AND ($4::uuid[] IS NULL OR assignee_id = ANY($4::uuid[]))`,
      args,
    ),
    db.query<{ ownerId: string; status: string; closedAt: Date; amountMinor: number; currency: string }>(
      `SELECT owner_id AS "ownerId", status::text AS status, closed_at AS "closedAt", amount_minor::float8 AS "amountMinor", currency FROM deals
        WHERE workspace_id = $1 AND status IN ('won','lost') AND closed_at >= $2::timestamptz AND closed_at < $3::timestamptz
          AND ($4::uuid[] IS NULL OR owner_id = ANY($4::uuid[]))`,
      args,
    ),
  ]);
  return {
    timezone: w?.timezone ?? 'UTC',
    workspaceName: w?.name ?? 'Workspace',
    input: {
      members: members.rows,
      events: events.rows.map((e) => ({ ...e, at: iso(e.at) })),
      notes: notes.rows.map((n) => ({ ...n, createdAt: iso(n.createdAt) })),
      followUps: followUps.rows.map((f) => ({ ...f, dueAt: iso(f.dueAt), completedAt: isoOrNull(f.completedAt) })),
      deals: deals.rows.map((d) => ({ ...d, closedAt: iso(d.closedAt) })),
    },
  };
}

/** Work reports, the automatic-report schedule and view-only share links. */
@Controller()
export class WorkReportsController {
  constructor(private db: DbService) {}

  /** Reps get only themselves; viewers get the numbers but not the activity list (it names records). */
  @Get('reports/work')
  @RequireCap('reports.view')
  async report(@CurrentPrincipal() p: WsPrincipal, @Query(new ZodPipe(workReportQuerySchema)) q: z.infer<typeof workReportQuerySchema>) {
    const userIds = p.role === 'rep' ? [p.userId] : q.userId ? (isUuid(q.userId) ? [q.userId] : []) : undefined;
    if (userIds && userIds.length === 0) throw Errors.validation({ userId: 'Choose a team member' });
    const { input, timezone } = await this.db.tx((db) => loadWorkInput(db, p.workspaceId, q.from, q.to, userIds));
    return buildWorkReport(input, { from: q.from, to: q.to, timezone, userIds, includeRecent: p.role !== 'viewer' });
  }

  @Get('reports/work/schedule')
  @RequireCap('reports.view')
  async schedule(@CurrentPrincipal() p: WsPrincipal) {
    const r = await this.db.one<{ s: unknown }>(`SELECT work_report_schedule AS s FROM workspaces WHERE id = $1`, [p.workspaceId]);
    const parsed = workScheduleSchema.safeParse(r?.s);
    return parsed.success ? parsed.data : DEFAULT_WORK_SCHEDULE;
  }

  @Put('reports/work/schedule')
  @RequireCap('workspace.configure')
  async saveSchedule(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(workScheduleSchema)) b: WorkSchedule, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      await db.query(`UPDATE workspaces SET work_report_schedule = $2::jsonb, updated_at = now() WHERE id = $1`, [p.workspaceId, JSON.stringify(b)]);
      await audit(db, {
        workspaceId: p.workspaceId,
        actorId: p.userId,
        action: 'work_report.schedule_updated',
        resourceType: 'workspace',
        resourceId: p.workspaceId,
        summary: b.frequency === 'off' ? 'Turned off automatic work reports' : `Automatic work reports: ${b.frequency}, to ${b.recipients === 'everyone' ? 'everyone' : 'owners and managers'}`,
        requestId: req.requestId,
      });
      return b;
    });
  }

  // ------------------------------------------------------------------ view-only share links
  @Get('reports/work/shares')
  @RequireCap('workspace.configure')
  shares(@CurrentPrincipal() p: WsPrincipal) {
    return this.db.query(`SELECT ${SHARE_COLS} FROM work_report_shares WHERE workspace_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC`, [p.workspaceId]);
  }

  @Post('reports/work/shares')
  @RequireCap('workspace.configure')
  async createShare(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(workShareSchema)) b: z.infer<typeof workShareSchema>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM work_report_shares WHERE workspace_id = $1 AND revoked_at IS NULL AND expires_at > now()`, [p.workspaceId])).rows[0].n;
      if (n >= MAX_WORK_SHARES) throw Errors.validation({ from: `Up to ${MAX_WORK_SHARES} active links. Switch some off first.` });
      let personName: string | null = null;
      if (b.userId) {
        const m = isUuid(b.userId)
          ? (await db.query<{ name: string }>(`SELECT u.display_name AS name FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 AND m.user_id = $2`, [p.workspaceId, b.userId])).rows[0]
          : undefined;
        if (!m) throw Errors.validation({ userId: 'Choose a team member' });
        personName = m.name;
      }
      const userIds = b.userId ? [b.userId] : undefined;
      const { input, timezone, workspaceName } = await loadWorkInput(db, p.workspaceId, b.from, b.to, userIds);
      const now = new Date();
      const report = buildWorkReport(input, { from: b.from, to: b.to, timezone, userIds, now });
      const expiresAt = new Date(now.getTime() + b.expiresInDays * 86_400_000).toISOString();
      const snapshot: SharedWorkReport = {
        workspaceName,
        from: b.from,
        to: b.to,
        ...(personName ? { personName } : {}),
        includeActivity: b.includeActivity,
        createdAt: now.toISOString(),
        expiresAt,
        report: snapshotForShare(report, b.includeActivity),
      };
      const share = (
        await db.query(
          `INSERT INTO work_report_shares (workspace_id, token, from_day, to_day, user_id, person_name, include_activity, snapshot, created_by, created_at, expires_at)
           VALUES ($1, $2, $3::date, $4::date, $5, $6, $7, $8::jsonb, $9, $10, $11) RETURNING ${SHARE_COLS}`,
          [p.workspaceId, randomBytes(18).toString('base64url'), b.from, b.to, b.userId ?? null, personName, b.includeActivity, JSON.stringify(snapshot), p.userId, now.toISOString(), expiresAt],
        )
      ).rows[0];
      await audit(db, {
        workspaceId: p.workspaceId,
        actorId: p.userId,
        action: 'work_report.shared',
        resourceType: 'work_report_share',
        resourceId: share.id,
        summary: `Created a view-only link to the work report for ${describeRange(b.from, b.to)}${personName ? ` (${personName})` : ''}`,
        requestId: req.requestId,
      });
      return share;
    });
  }

  @Delete('reports/work/shares/:id')
  @RequireCap('workspace.configure')
  @HttpCode(204)
  async revokeShare(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) {
    await this.db.tx(async (db) => {
      const r = (
        await db.query<{ from: string; to: string }>(
          `UPDATE work_report_shares SET revoked_at = now() WHERE workspace_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING from_day::text AS "from", to_day::text AS "to"`,
          [p.workspaceId, id],
        )
      ).rows[0];
      if (!r) throw Errors.notFound('Link not found.');
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'work_report.share_revoked', resourceType: 'work_report_share', resourceId: id, summary: `Switched off a work report link for ${describeRange(r.from, r.to)}`, requestId: req.requestId });
    });
  }

  /** Public: anyone with the token. Same 404 for unknown, switched-off and expired links. */
  @Public()
  @Get('public/reports/:token')
  @Header('Cache-Control', 'no-store')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  async shared(@Param('token') token: string, @Req() req: AuthedRequest) {
    rateLimit(`shared-report:${req.ip}`, 60, 60_000);
    if (!SHARE_TOKEN_RE.test(token)) throw Errors.notFound('This link is not available.');
    const r = await this.db.one<{ snapshot: SharedWorkReport }>(
      `SELECT s.snapshot FROM work_report_shares s JOIN workspaces w ON w.id = s.workspace_id AND w.status = 'active'
        WHERE s.token = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
      [token],
    );
    if (!r) throw Errors.notFound('This link is not available.');
    return r.snapshot;
  }
}

/**
 * Automatic work reports: hourly, for each workspace with a schedule, once the last week (or month)
 * has ended in the workspace timezone, owners and managers get a notification linking to the team
 * report and, with "everyone", each rep gets one for their own. The dedupe key makes reruns harmless.
 */
@Injectable()
export class WorkReportScheduler implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private log = new Logger('WorkReports');
  constructor(private db: DbService) {}

  onModuleInit() {
    this.timer = setInterval(() => this.run().catch((e) => this.log.error(e instanceof Error ? e.message : String(e))), 60 * 60_000);
    setTimeout(() => this.run().catch((e) => this.log.error(e instanceof Error ? e.message : String(e))), 30_000).unref?.();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async run() {
    const rows = await this.db.query<{ id: string; timezone: string; s: unknown }>(
      `SELECT id, timezone, work_report_schedule AS s FROM workspaces WHERE status = 'active' AND work_report_schedule->>'frequency' IN ('weekly','monthly')`,
    );
    for (const w of rows) {
      const sched = workScheduleSchema.safeParse(w.s);
      if (!sched.success || sched.data.frequency === 'off') continue;
      const period = lastCompletePeriod(sched.data.frequency, dayInZone(new Date(), w.timezone));
      const word = sched.data.frequency === 'weekly' ? 'Weekly' : 'Monthly';
      const range = describeRange(period.from, period.to);
      await this.db.query(
        `INSERT INTO notifications (workspace_id, user_id, kind, title, link_path, dedupe_key)
         SELECT $1, user_id, 'work_report', $2, $3, $4 FROM workspace_members
          WHERE workspace_id = $1 AND status = 'active' AND role IN ('owner','manager')
         ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
        [w.id, `${word} team work report for ${range} is ready`, workReportLink(period.from, period.to), `work-report:${period.key}:team`],
      );
      if (sched.data.recipients === 'everyone') {
        await this.db.query(
          `INSERT INTO notifications (workspace_id, user_id, kind, title, link_path, dedupe_key)
           SELECT $1, user_id, 'work_report', $2, $3 || '&person=' || user_id::text, $4 || user_id::text FROM workspace_members
            WHERE workspace_id = $1 AND status = 'active' AND role = 'rep'
           ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
          [w.id, `Your ${word.toLowerCase()} work report for ${range} is ready`, workReportLink(period.from, period.to), `work-report:${period.key}:`],
        );
      }
    }
  }
}
