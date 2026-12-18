import { z } from 'zod';

/*
 * Work reports: what each person did in a period, counted from the activity log, notes,
 * follow-ups and closed deals. Shared by the demo store and the API so both give the same numbers.
 * Days are calendar days in the workspace timezone.
 */

export const WORK_PERIODS = ['this_week', 'last_week', 'this_month', 'last_month', 'custom'] as const;
export type WorkPeriod = (typeof WORK_PERIODS)[number];
export const WORK_PERIOD_LABEL: Record<WorkPeriod, string> = {
  this_week: 'This week',
  last_week: 'Last week',
  this_month: 'This month',
  last_month: 'Last month',
  custom: 'Custom dates',
};
export const WORK_REPORT_MAX_DAYS = 366;

const dayRe = /^\d{4}-\d{2}-\d{2}$/;
const toUtc = (k: string) => Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDayKeys = (k: string, n: number) => fromUtc(toUtc(k) + n * 86_400_000);
export const daysBetween = (from: string, to: string) => Math.round((toUtc(to) - toUtc(from)) / 86_400_000) + 1;

/** Calendar day ('YYYY-MM-DD') of an instant in a timezone. */
export function dayInZone(instant: string | Date, tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instant));
  } catch {
    return new Date(instant).toISOString().slice(0, 10);
  }
}

const mondayOf = (k: string) => addDayKeys(k, -((new Date(toUtc(k)).getUTCDay() + 6) % 7));
const monthStartOf = (k: string) => `${k.slice(0, 7)}-01`;
const prevMonthStart = (k: string) => {
  const d = new Date(toUtc(monthStartOf(k)));
  return fromUtc(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
};

/** Date range for a preset. "This" periods run up to today; weeks start on Monday. */
export function periodRange(period: Exclude<WorkPeriod, 'custom'>, today: string): { from: string; to: string } {
  switch (period) {
    case 'this_week':
      return { from: mondayOf(today), to: today };
    case 'last_week': {
      const from = addDayKeys(mondayOf(today), -7);
      return { from, to: addDayKeys(from, 6) };
    }
    case 'this_month':
      return { from: monthStartOf(today), to: today };
    case 'last_month':
      return { from: prevMonthStart(today), to: addDayKeys(monthStartOf(today), -1) };
  }
}

/* ------------------------------------------------------------------ automatic reports */

export const WORK_FREQUENCIES = ['off', 'weekly', 'monthly'] as const;
export type WorkFrequency = (typeof WORK_FREQUENCIES)[number];
export const workScheduleSchema = z.object({
  frequency: z.enum(WORK_FREQUENCIES),
  /** managers: owners and managers get the team report. everyone: also each person gets their own. */
  recipients: z.enum(['managers', 'everyone']),
});
export type WorkSchedule = z.infer<typeof workScheduleSchema>;
export const DEFAULT_WORK_SCHEDULE: WorkSchedule = { frequency: 'off', recipients: 'managers' };

/**
 * The most recent complete period for an automatic report, with a stable key used to make sure
 * each report is announced once: weekly = last Monday–Sunday, monthly = last calendar month.
 */
export function lastCompletePeriod(frequency: Exclude<WorkFrequency, 'off'>, today: string): { from: string; to: string; key: string } {
  const r = periodRange(frequency === 'weekly' ? 'last_week' : 'last_month', today);
  return { ...r, key: `${frequency}:${r.from}` };
}

export function workReportLink(from: string, to: string, userId?: string) {
  const q = new URLSearchParams({ from, to });
  if (userId) q.set('person', userId);
  return `/app/reports/work?${q.toString()}`;
}

export function describeRange(from: string, to: string): string {
  const f = new Date(toUtc(from));
  const t = new Date(toUtc(to));
  const opts = (withYear: boolean): Intl.DateTimeFormatOptions => ({ day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  if (from === to) return t.toLocaleDateString('en-GB', opts(true));
  return `${f.toLocaleDateString('en-GB', opts(f.getUTCFullYear() !== t.getUTCFullYear()))} – ${t.toLocaleDateString('en-GB', opts(true))}`;
}

/* ------------------------------------------------------------------ the report */

export const workReportQuerySchema = z
  .object({
    from: z.string().regex(dayRe, 'Use YYYY-MM-DD'),
    to: z.string().regex(dayRe, 'Use YYYY-MM-DD'),
    userId: z.string().max(64).optional(),
  })
  .refine((q) => !Number.isNaN(toUtc(q.from)) && !Number.isNaN(toUtc(q.to)) && q.from <= q.to, { message: 'The start date must be on or before the end date', path: ['to'] })
  .refine((q) => daysBetween(q.from, q.to) <= WORK_REPORT_MAX_DAYS, { message: `Choose ${WORK_REPORT_MAX_DAYS} days or fewer`, path: ['from'] });

export const WORK_METRICS = [
  { key: 'leadsAdded', label: 'Leads added', group: 'Leads' },
  { key: 'leadUpdates', label: 'Lead status changes', group: 'Leads' },
  { key: 'leadsConverted', label: 'Leads converted', group: 'Leads' },
  { key: 'notes', label: 'Notes written', group: 'Contact' },
  { key: 'emails', label: 'Emails logged', group: 'Contact' },
  { key: 'calls', label: 'Calls logged', group: 'Contact' },
  { key: 'meetings', label: 'Meetings logged', group: 'Contact' },
  { key: 'followUpsScheduled', label: 'Follow-ups scheduled', group: 'Follow-ups' },
  { key: 'followUpsCompleted', label: 'Follow-ups completed', group: 'Follow-ups' },
  { key: 'followUpsOverdue', label: 'Overdue at period end', group: 'Follow-ups' },
  { key: 'dealsCreated', label: 'Deals created', group: 'Deals' },
  { key: 'dealsMoved', label: 'Deals moved', group: 'Deals' },
  { key: 'dealsWon', label: 'Deals won', group: 'Deals' },
  { key: 'dealsLost', label: 'Deals lost', group: 'Deals' },
] as const;
export type WorkMetric = (typeof WORK_METRICS)[number]['key'];
export type WorkMetrics = Record<WorkMetric, number>;

/** Which logged actions feed which count (counted for the person who did them). */
const ACTION_METRIC: Partial<Record<string, WorkMetric>> = {
  'lead.created': 'leadsAdded',
  'lead.status_changed': 'leadUpdates',
  'lead.converted': 'leadsConverted',
  'email.logged': 'emails',
  'follow_up.scheduled': 'followUpsScheduled',
  'follow_up.complete': 'followUpsCompleted',
  'deal.created': 'dealsCreated',
  'deal.moved': 'dealsMoved',
};

export interface WorkEvent {
  actorId: string | null;
  action: string;
  at: string;
  summary?: string | null;
  link?: string | null;
}

export interface WorkInput {
  members: readonly { id: string; name: string; role: string; status: string }[];
  events: readonly WorkEvent[];
  notes: readonly { authorId: string | null; createdAt: string; kind?: string | null }[];
  followUps: readonly { assigneeId: string; dueAt: string; status: string; completedAt?: string | null }[];
  deals: readonly { ownerId: string; status: string; closedAt?: string | null; amountMinor: number; currency: string }[];
}

export interface PersonWork {
  userId: string;
  name: string;
  role: string;
  metrics: WorkMetrics;
  /** Value of deals won, per currency (never added across currencies). */
  wonByCurrency: Record<string, number>;
  /** Everything they did: logged actions plus notes. */
  actions: number;
  activeDays: number;
  daily: { day: string; count: number }[];
  /** Latest things they did, newest first (empty for viewers of the report). */
  recent: { at: string; action: string; summary: string; link?: string }[];
}

export interface WorkReport {
  from: string;
  to: string;
  timezone: string;
  generatedAt: string;
  people: PersonWork[];
  team: { metrics: WorkMetrics; wonByCurrency: Record<string, number>; actions: number };
}

/* ------------------------------------------------------------------ view-only share links */

export const MAX_WORK_SHARES = 50;
export const SHARE_EXPIRY_DAYS = [7, 30, 90] as const;
export const workShareSchema = z
  .object({
    from: z.string().regex(dayRe, 'Use YYYY-MM-DD'),
    to: z.string().regex(dayRe, 'Use YYYY-MM-DD'),
    userId: z.string().max(64).optional(),
    /** Include the list of what people worked on (it names customers and deals). */
    includeActivity: z.boolean().default(false),
    expiresInDays: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30),
  })
  .refine((q) => q.from <= q.to && daysBetween(q.from, q.to) <= WORK_REPORT_MAX_DAYS, { message: 'Choose a valid date range', path: ['to'] });
export type WorkShareInput = z.input<typeof workShareSchema>;

/** A view-only link as its creator sees it. */
export interface WorkShare {
  id: string;
  token: string;
  from: string;
  to: string;
  userId?: string;
  personName?: string;
  includeActivity: boolean;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
}

/** What anyone with the link sees: a frozen copy of the report taken when the link was made. */
export interface SharedWorkReport {
  workspaceName: string;
  from: string;
  to: string;
  personName?: string;
  includeActivity: boolean;
  createdAt: string;
  expiresAt: string;
  report: WorkReport;
}

/**
 * The copy stored for a share link. Links into the app are always removed (outsiders cannot open
 * records); the activity list is kept only when the creator chose to include it.
 */
export function snapshotForShare(report: WorkReport, includeActivity: boolean): WorkReport {
  return {
    ...report,
    people: report.people.map((p) => ({ ...p, recent: includeActivity ? p.recent.map(({ at, action, summary }) => ({ at, action, summary })) : [] })),
  };
}

export const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;
export const shareLink = (origin: string, token: string) => `${origin.replace(/\/$/, '')}/r/${token}`;

const emptyMetrics = (): WorkMetrics => Object.fromEntries(WORK_METRICS.map((m) => [m.key, 0])) as WorkMetrics;

export function buildWorkReport(
  input: WorkInput,
  opts: { from: string; to: string; timezone: string; now?: Date; userIds?: readonly string[]; includeRecent?: boolean; recentLimit?: number },
): WorkReport {
  const { from, to, timezone: tz } = opts;
  const now = opts.now ?? new Date();
  const inRange = (instant?: string | null) => {
    if (!instant) return false;
    const d = dayInZone(instant, tz);
    return d >= from && d <= to;
  };
  const wanted = opts.userIds ? new Set(opts.userIds) : null;
  const include = opts.includeRecent ?? true;
  const limit = opts.recentLimit ?? 40;

  const people = new Map<string, PersonWork & { days: Map<string, number> }>();
  const person = (id: string) => {
    let p = people.get(id);
    if (!p) {
      const m = input.members.find((x) => x.id === id);
      p = { userId: id, name: m?.name ?? 'Former member', role: m?.role ?? 'rep', metrics: emptyMetrics(), wonByCurrency: {}, actions: 0, activeDays: 0, daily: [], recent: [], days: new Map() };
      people.set(id, p);
    }
    return p;
  };
  const allowed = (id: string | null | undefined): id is string => !!id && (!wanted || wanted.has(id));
  const touch = (p: ReturnType<typeof person>, instant: string) => {
    const d = dayInZone(instant, tz);
    p.days.set(d, (p.days.get(d) ?? 0) + 1);
    p.actions += 1;
  };

  // Everyone who can do CRM work appears, even with nothing done (that is useful to see too).
  for (const m of input.members) if (m.status === 'active' && m.role !== 'viewer' && allowed(m.id)) person(m.id);

  const events = [...input.events].filter((e) => allowed(e.actorId) && inRange(e.at)).sort((a, b) => b.at.localeCompare(a.at));
  for (const e of events) {
    const p = person(e.actorId!);
    touch(p, e.at);
    const metric = ACTION_METRIC[e.action];
    if (metric) p.metrics[metric] += 1;
    if (include && p.recent.length < limit) p.recent.push({ at: e.at, action: e.action, summary: e.summary || e.action, ...(e.link ? { link: e.link } : {}) });
  }
  for (const n of input.notes) {
    if (!allowed(n.authorId) || !inRange(n.createdAt)) continue;
    const p = person(n.authorId);
    // Notes taken on a call or in a meeting count as that call or meeting.
    if (n.kind === 'call') p.metrics.calls += 1;
    else if (n.kind === 'meeting') p.metrics.meetings += 1;
    else p.metrics.notes += 1;
    touch(p, n.createdAt);
  }
  // Wins and losses belong to the deal owner, like the Reports page.
  for (const d of input.deals) {
    if (!allowed(d.ownerId) || (d.status !== 'won' && d.status !== 'lost') || !inRange(d.closedAt)) continue;
    const p = person(d.ownerId);
    if (d.status === 'won') {
      p.metrics.dealsWon += 1;
      p.wonByCurrency[d.currency] = (p.wonByCurrency[d.currency] ?? 0) + d.amountMinor;
    } else p.metrics.dealsLost += 1;
  }
  // Follow-ups that were overdue and still open at the end of the period (or now, if sooner).
  for (const f of input.followUps) {
    if (!allowed(f.assigneeId) || f.status === 'cancelled') continue;
    if (new Date(f.dueAt).getTime() >= now.getTime() || dayInZone(f.dueAt, tz) > to) continue;
    const openAtEnd = f.status !== 'completed' || (f.completedAt ? dayInZone(f.completedAt, tz) > to : false);
    if (openAtEnd) person(f.assigneeId).metrics.followUpsOverdue += 1;
  }

  const span = Math.min(daysBetween(from, to), WORK_REPORT_MAX_DAYS);
  const team = { metrics: emptyMetrics(), wonByCurrency: {} as Record<string, number>, actions: 0 };
  const out: PersonWork[] = [];
  for (const p of people.values()) {
    const { days, ...rest } = p;
    rest.daily = Array.from({ length: span }, (_, i) => {
      const day = addDayKeys(from, i);
      return { day, count: days.get(day) ?? 0 };
    });
    rest.activeDays = rest.daily.filter((d) => d.count > 0).length;
    for (const m of WORK_METRICS) team.metrics[m.key] += rest.metrics[m.key];
    for (const [c, v] of Object.entries(rest.wonByCurrency)) team.wonByCurrency[c] = (team.wonByCurrency[c] ?? 0) + v;
    team.actions += rest.actions;
    out.push(rest);
  }
  out.sort((a, b) => b.actions - a.actions || a.name.localeCompare(b.name));
  return { from, to, timezone: tz, generatedAt: now.toISOString(), people: out, team };
}
