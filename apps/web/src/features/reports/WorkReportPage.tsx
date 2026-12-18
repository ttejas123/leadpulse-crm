import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addDayKeys,
  dayInZone,
  daysBetween,
  describeRange,
  periodRange,
  SHARE_EXPIRY_DAYS,
  shareLink,
  workReportLink,
  type WorkShare,
  WORK_METRICS,
  WORK_PERIOD_LABEL,
  WORK_PERIODS,
  WORK_REPORT_MAX_DAYS,
  type PersonWork,
  type WorkPeriod,
  type WorkReport,
  type WorkSchedule,
} from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDateTime, moneyLines } from '@/lib/format';
import { exportWorkReport } from '@/lib/exports';
import { PageHead } from '@/app/AppShell';
import { usePageTitle } from '@/app/guards';
import { ROLE_LABEL, useAuthed, useMembers } from '@/app/session';
import { Avatar, Button, ConfirmDialog, Dialog, EmptyState, ErrorState, Skeleton, useToast } from '@/components/ui';
import { ExportMenu } from '@/components/ExportMenu';
import { Icon } from '@/components/Icon';
import { niceMax } from './ReportsPage';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const GROUPS = ['Leads', 'Contact', 'Follow-ups', 'Deals'] as const;
const TABLE_METRICS = ['leadsAdded', 'leadUpdates', 'notes', 'emails', 'followUpsCompleted', 'followUpsOverdue', 'dealsMoved', 'dealsWon', 'dealsLost'] as const;
const shortLabel: Partial<Record<(typeof WORK_METRICS)[number]['key'], string>> = {
  leadsAdded: 'Leads added',
  leadUpdates: 'Status changes',
  followUpsCompleted: 'Follow-ups done',
  followUpsOverdue: 'Overdue',
  dealsMoved: 'Deals moved',
  dealsWon: 'Won',
  dealsLost: 'Lost',
};
const metricLabel = (k: (typeof WORK_METRICS)[number]['key']) => shortLabel[k] ?? WORK_METRICS.find((m) => m.key === k)!.label;

/**
 * Work reports: what each person did in a week, a month or any date range, counted from the
 * activity log, notes, follow-ups and closed deals. Leaders see the team; reps see their own.
 */
export function WorkReportPage() {
  usePageTitle('Work reports');
  const { session, can } = useAuthed();
  const { assignable } = useMembers();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const tz = session.workspace.timezone;
  const today = dayInZone(new Date(), tz);
  const isRep = session.role === 'rep';
  const leader = !isRep;

  // A link from a notification carries from/to; it is shown as a custom range unless it matches a preset.
  const rawFrom = params.get('from') ?? '';
  const rawTo = params.get('to') ?? '';
  const hasDates = DAY_RE.test(rawFrom) && DAY_RE.test(rawTo);
  const presetParam = params.get('period') as WorkPeriod | null;
  const period: WorkPeriod = presetParam && WORK_PERIODS.includes(presetParam) ? presetParam : hasDates ? matchPreset(rawFrom, rawTo, today) : 'this_week';
  const range = period === 'custom' ? (hasDates ? { from: rawFrom, to: rawTo } : periodRange('this_week', today)) : periodRange(period, today);
  const personId = isRep ? session.user.id : (params.get('person') ?? '');
  const tooLong = range.from > range.to || daysBetween(range.from, range.to) > WORK_REPORT_MAX_DAYS;
  const [shareOpen, setShareOpen] = useState(false);

  const q = useQuery({
    queryKey: ['work-report', range.from, range.to],
    queryFn: () => api.getWorkReport({ from: range.from, to: range.to }),
    enabled: !tooLong,
    placeholderData: keepPreviousData,
  });

  const update = (changes: Record<string, string | null>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParams(p, { replace: true });
  };

  const choosePeriod = (v: WorkPeriod) => {
    if (v === 'custom') update({ period: 'custom', from: range.from, to: range.to });
    else update({ period: v, from: null, to: null });
  };

  const report = q.data;
  const selected = report && personId ? report.people.find((p) => p.userId === personId) : undefined;
  const rangeText = describeRange(range.from, range.to);

  return (
    <>
      <PageHead
        title="Work reports"
        subtitle={isRep ? `What you worked on · ${rangeText}` : `What each person worked on · ${rangeText}`}
        actions={
          <>
            <ExportMenu
              disabled={!report || report.people.length === 0}
              title="Download this report"
              onExport={(format) => {
                if (!report) return;
                const scoped = selected ? { ...report, people: [selected] } : report;
                const n = exportWorkReport(scoped, format);
                toast(`Exported ${n} ${n === 1 ? 'person' : 'people'}`);
              }}
            />
            <Button icon="file" onClick={() => window.print()} disabled={!report} title="Print, or save as PDF from the print dialog">
              Print / PDF
            </Button>
            <Button variant="primary" icon="arrow" onClick={() => setShareOpen(true)} disabled={tooLong}>
              Share
            </Button>
          </>
        }
      />
      <ShareDialog open={shareOpen} onClose={() => setShareOpen(false)} from={range.from} to={range.to} userId={leader ? personId || undefined : undefined} personName={selected?.name} canCreate={can('workspace.configure')} />

      <div className="work-toolbar card no-print">
        <label className="field" style={{ margin: 0 }}>
          <span className="label">Period</span>
          <select className="select" value={period} onChange={(e) => choosePeriod(e.target.value as WorkPeriod)}>
            {WORK_PERIODS.map((p) => (
              <option key={p} value={p}>
                {WORK_PERIOD_LABEL[p]}
              </option>
            ))}
          </select>
        </label>
        {period === 'custom' && (
          <>
            <label className="field" style={{ margin: 0 }}>
              <span className="label">From</span>
              <input className="input" type="date" value={range.from} max={today} onChange={(e) => e.target.value && update({ period: 'custom', from: e.target.value, to: range.to })} />
            </label>
            <label className="field" style={{ margin: 0 }}>
              <span className="label">To</span>
              <input className="input" type="date" value={range.to} min={range.from} max={addDayKeys(today, 0)} onChange={(e) => e.target.value && update({ period: 'custom', from: range.from, to: e.target.value })} />
            </label>
          </>
        )}
        {leader && (
          <label className="field" style={{ margin: 0 }}>
            <span className="label">Person</span>
            <select className="select" value={personId} onChange={(e) => update({ person: e.target.value || null })}>
              <option value="">Whole team</option>
              {assignable.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <span className="xs muted work-tz">Days in {tz}</span>
      </div>

      <div className="print-only work-print-head">
        <strong>{session.workspace.name} · Work report</strong>
        <span>
          {rangeText}
          {selected ? ` · ${selected.name}` : ''}
        </span>
      </div>

      {tooLong ? (
        <div className="alert alert-warning">Choose a start date on or before the end date, and {WORK_REPORT_MAX_DAYS} days or fewer.</div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !report ? (
        <div className="stack-lg">
          <div className="grid-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="kpi">
                <Skeleton height={12} width="50%" />
                <Skeleton height={28} width="60%" />
              </div>
            ))}
          </div>
          <div className="card">
            <Skeleton height={220} />
          </div>
        </div>
      ) : personId ? (
        selected ? (
          <PersonView report={report} p={selected} showBack={leader} onBack={() => update({ person: null })} />
        ) : (
          <EmptyState icon="activity" title="Nothing recorded for this person" body={`No activity was recorded between ${rangeText}.`} />
        )
      ) : (
        <TeamView report={report} onPick={(id) => update({ person: id })} fetching={q.isFetching} />
      )}

      {can('workspace.configure') && <SharedLinksCard />}
      {leader && <ScheduleCard canEdit={can('workspace.configure')} />}
    </>
  );
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Share: a sign-in link for teammates (they see what their role allows), or — for owners and
 * managers — a view-only link anyone can open, holding a frozen copy of the report.
 */
function ShareDialog({ open, onClose, from, to, userId, personName, canCreate }: { open: boolean; onClose: () => void; from: string; to: string; userId?: string; personName?: string; canCreate: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [includeActivity, setIncludeActivity] = useState(false);
  const [expiresInDays, setExpiresInDays] = useState<7 | 30 | 90>(30);
  const [created, setCreated] = useState<WorkShare | null>(null);
  useEffect(() => {
    if (open) setCreated(null);
  }, [open, from, to, userId]);
  const teamLink = `${window.location.origin}${workReportLink(from, to, userId)}`;
  const create = useMutation({
    mutationFn: () => api.createWorkShare({ from, to, userId, includeActivity, expiresInDays }),
    onSuccess: async (s) => {
      setCreated(s);
      qc.invalidateQueries({ queryKey: ['work-shares'] });
      const ok = await copy(shareLink(window.location.origin, s.token));
      toast(ok ? 'View-only link created and copied' : 'View-only link created');
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  const what = `${describeRange(from, to)}${personName ? ` · ${personName}` : ' · whole team'}`;

  return (
    <Dialog open={open} onClose={onClose} title="Share this report" footer={<Button onClick={onClose}>Done</Button>}>
      <p className="small muted" style={{ marginTop: 0 }}>{what}</p>

      <section className="share-option">
        <h3 className="card-title">Link for your team</h3>
        <p className="small muted">Teammates sign in and see only what their role allows. Reps see their own work.</p>
        <div className="share-link">
          <input className="input mono" readOnly value={teamLink} aria-label="Link for your team" onFocus={(e) => e.currentTarget.select()} />
          <Button onClick={async () => toast((await copy(teamLink)) ? 'Link copied' : 'Select the link and copy it')}>Copy</Button>
        </div>
      </section>

      <section className="share-option">
        <h3 className="card-title">View-only link</h3>
        {!canCreate ? (
          <p className="small muted" style={{ marginBottom: 0 }}>Owners and managers can create links that work without signing in.</p>
        ) : created ? (
          <>
            <p className="small muted">Anyone with this link can see this report until {formatDateTime(created.expiresAt)} without signing in. It shows the numbers as they are now and does not update.</p>
            <div className="share-link">
              <input className="input mono" readOnly value={shareLink(window.location.origin, created.token)} aria-label="View-only link" onFocus={(e) => e.currentTarget.select()} />
              <Button onClick={async () => toast((await copy(shareLink(window.location.origin, created.token))) ? 'Link copied' : 'Select the link and copy it')}>Copy</Button>
            </div>
            <p className="xs muted" style={{ marginBottom: 0 }}>You can switch it off at any time under &ldquo;Shared links&rdquo; on this page.</p>
          </>
        ) : (
          <>
            <p className="small muted">For someone without a LeadPulse login, like a director or client. Anyone with the link can open it, so share it carefully.</p>
            <label className="checkbox" style={{ alignItems: 'flex-start' }}>
              <input type="checkbox" checked={includeActivity} onChange={(e) => setIncludeActivity(e.target.checked)} />
              <span>
                Include the list of what people worked on
                <span className="xs muted" style={{ display: 'block' }}>
                  It names customers and deals. Leave off to share only the numbers.
                </span>
              </span>
            </label>
            <div className="row-wrap" style={{ gap: 12, alignItems: 'flex-end', marginTop: 12 }}>
              <label className="field" style={{ margin: 0 }}>
                <span className="label">Link stops working after</span>
                <select className="select" value={expiresInDays} onChange={(e) => setExpiresInDays(Number(e.target.value) as 7 | 30 | 90)}>
                  {SHARE_EXPIRY_DAYS.map((d) => (
                    <option key={d} value={d}>
                      {d} days
                    </option>
                  ))}
                </select>
              </label>
              <Button variant="primary" loading={create.isPending} onClick={() => create.mutate()}>
                Create view-only link
              </Button>
            </div>
          </>
        )}
      </section>
    </Dialog>
  );
}

/** Owners and managers: active view-only links, with copy and switch off. */
function SharedLinksCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['work-shares'], queryFn: () => api.listWorkShares() });
  const [confirm, setConfirm] = useState<WorkShare | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeWorkShare(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['work-shares'] });
      toast('Link switched off. It no longer opens.');
      setConfirm(null);
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  if (!q.data?.length) return null;
  return (
    <section className="card no-print" aria-labelledby="work-shares-h" style={{ marginTop: 24 }}>
      <h2 id="work-shares-h" className="card-title">
        Shared links
      </h2>
      <p className="small muted" style={{ margin: '6px 0 12px' }}>
        View-only links that work without signing in. Each shows the report as it was when the link was made.
      </p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Report</th>
              <th>Activity list</th>
              <th>Created</th>
              <th>Stops working</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {q.data.map((s) => (
              <tr key={s.id}>
                <td>
                  {describeRange(s.from, s.to)}
                  <span className="xs muted" style={{ display: 'block' }}>
                    {s.personName ?? 'Whole team'}
                  </span>
                </td>
                <td>{s.includeActivity ? 'Included' : 'Numbers only'}</td>
                <td className="num">{formatDateTime(s.createdAt)}</td>
                <td className="num">{formatDateTime(s.expiresAt)}</td>
                <td>
                  <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                    <Button size="sm" onClick={async () => toast((await copy(shareLink(window.location.origin, s.token))) ? 'Link copied' : 'Could not copy')}>
                      Copy link
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirm(s)}>
                      Switch off
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        onConfirm={() => confirm && revoke.mutate(confirm.id)}
        title="Switch off this link?"
        body="Anyone who has the link will no longer be able to open the report. This cannot be undone; you can create a new link later."
        confirmLabel="Switch off"
        tone="danger"
        loading={revoke.isPending}
      />
    </section>
  );
}

function matchPreset(from: string, to: string, today: string): WorkPeriod {
  for (const p of WORK_PERIODS) {
    if (p === 'custom') continue;
    const r = periodRange(p, today);
    if (r.from === from && r.to === to) return p;
  }
  return 'custom';
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="kpi">
      <span className="card-title">{label}</span>
      <span className="kpi-value">{value}</span>
      {sub && <span className="kpi-sub">{sub}</span>}
    </div>
  );
}

export function TeamView({ report, onPick, fetching }: { report: WorkReport; onPick: (id: string) => void; fetching: boolean }) {
  const t = report.team;
  if (report.people.length === 0) return <EmptyState icon="activity" title="No one to report on" body="Work reports list the reps, managers and owners in this workspace." />;
  return (
    <div className="stack-lg" style={{ opacity: fetching ? 0.6 : 1, transition: 'opacity 120ms' }}>
      <div className="grid-4">
        <Tile label="Total actions" value={String(t.actions)} sub={`By ${report.people.filter((p) => p.actions > 0).length} of ${report.people.length} people`} />
        <Tile label="Notes & emails" value={String(t.metrics.notes + t.metrics.emails)} sub={`${t.metrics.notes} notes · ${t.metrics.emails} emails`} />
        <Tile label="Follow-ups completed" value={String(t.metrics.followUpsCompleted)} sub={`${t.metrics.followUpsOverdue} overdue at period end`} />
        <Tile label="Deals won" value={String(t.metrics.dealsWon)} sub={moneyLines(t.wonByCurrency).join(' · ')} />
      </div>

      <section className="card" aria-labelledby="team-work-h" style={{ padding: 0 }}>
        <div className="row between" style={{ padding: '18px 20px 10px' }}>
          <h2 id="team-work-h" className="card-title">
            By person
          </h2>
          <span className="xs muted no-print">Select a name to see what they did</span>
        </div>
        <div className="table-wrap">
          <table className="table work-table">
            <thead>
              <tr>
                <th>Person</th>
                <th className="num-h">Actions</th>
                <th className="num-h">Active days</th>
                {TABLE_METRICS.map((k) => (
                  <th key={k} className="num-h">
                    {metricLabel(k)}
                  </th>
                ))}
                <th className="num-h">Won value</th>
              </tr>
            </thead>
            <tbody>
              {report.people.map((p) => (
                <tr key={p.userId}>
                  <td>
                    <button type="button" className="link-button row" style={{ gap: 8 }} onClick={() => onPick(p.userId)}>
                      <Avatar name={p.name} />
                      <span style={{ textAlign: 'left' }}>
                        <span style={{ display: 'block', fontWeight: 550 }}>{p.name}</span>
                        <span className="xs muted">{ROLE_LABEL[p.role as keyof typeof ROLE_LABEL] ?? p.role}</span>
                      </span>
                    </button>
                  </td>
                  <td className="num">{p.actions}</td>
                  <td className="num">{p.activeDays}</td>
                  {TABLE_METRICS.map((k) => (
                    <td key={k} className={`num ${k === 'followUpsOverdue' && p.metrics[k] > 0 ? 'work-warn' : ''} ${p.metrics[k] === 0 ? 'muted' : ''}`}>
                      {p.metrics[k]}
                    </td>
                  ))}
                  <td className="num">{Object.keys(p.wonByCurrency).length ? moneyLines(p.wonByCurrency).join(' · ') : <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Team</th>
                <td className="num">{t.actions}</td>
                <td />
                {TABLE_METRICS.map((k) => (
                  <td key={k} className="num">
                    {t.metrics[k]}
                  </td>
                ))}
                <td className="num">{Object.keys(t.wonByCurrency).length ? moneyLines(t.wonByCurrency).join(' · ') : '—'}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>
      <p className="xs muted" style={{ margin: 0 }}>
        Actions count everything a person did in LeadPulse (changes, emails, follow-ups, notes and more). Wins and losses count deals they own that closed in the period. &ldquo;Overdue&rdquo; is follow-ups past due and still open at the end of the period.
      </p>
    </div>
  );
}

export function PersonView({ report, p, showBack, onBack, backLabel = 'Whole team' }: { report: WorkReport; p: PersonWork; showBack: boolean; onBack: () => void; backLabel?: string }) {
  return (
    <div className="stack-lg">
      <div className="row between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div className="row" style={{ gap: 12 }}>
          <Avatar name={p.name} large />
          <div>
            <h2 style={{ margin: 0, fontSize: '1.25rem' }}>{p.name}</h2>
            <span className="small muted">
              {ROLE_LABEL[p.role as keyof typeof ROLE_LABEL] ?? p.role} · {p.actions} action{p.actions === 1 ? '' : 's'} on {p.activeDays} day{p.activeDays === 1 ? '' : 's'}
            </span>
          </div>
        </div>
        {showBack && (
          <Button size="sm" variant="ghost" className="no-print" onClick={onBack}>
            <Icon name="chevron" size={14} style={{ transform: 'rotate(180deg)' }} /> {backLabel}
          </Button>
        )}
      </div>

      <div className="work-groups">
        {GROUPS.map((g) => (
          <section key={g} className="card work-group" aria-label={g}>
            <h3 className="card-title">{g}</h3>
            <dl>
              {WORK_METRICS.filter((m) => m.group === g).map((m) => (
                <div key={m.key} className={m.key === 'followUpsOverdue' && p.metrics[m.key] > 0 ? 'work-warn' : ''}>
                  <dt>{m.label}</dt>
                  <dd className="num">{p.metrics[m.key]}</dd>
                </div>
              ))}
              {g === 'Deals' && (
                <div>
                  <dt>Won value</dt>
                  <dd className="num">{Object.keys(p.wonByCurrency).length ? moneyLines(p.wonByCurrency).join(' · ') : '—'}</dd>
                </div>
              )}
            </dl>
          </section>
        ))}
      </div>

      <DailyChart daily={p.daily} />

      <section className="card" aria-labelledby="work-recent-h">
        <h2 id="work-recent-h" className="card-title" style={{ marginBottom: 12 }}>
          What {p.name.split(' ')[0]} worked on
        </h2>
        {p.recent.length === 0 ? (
          <p className="small muted" style={{ margin: 0 }}>
            {p.actions > 0 ? 'Only notes were written in this period, or the activity list is hidden for your role.' : `Nothing recorded between ${describeRange(report.from, report.to)}.`}
          </p>
        ) : (
          <ul className="work-recent">
            {p.recent.map((e, i) => (
              <li key={`${e.at}-${i}`}>
                <span className="xs muted num">{formatDateTime(e.at, report.timezone)}</span>
                {e.link ? (
                  <Link to={e.link} className="small">
                    {e.summary}
                  </Link>
                ) : (
                  <span className="small">{e.summary}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {p.recent.length >= 40 && <p className="xs muted" style={{ margin: '12px 0 0' }}>Showing the latest 40 actions.</p>}
      </section>
    </div>
  );
}

/** Activity per day (per week or month for longer ranges): single-series columns with tooltips and a table view. */
function DailyChart({ daily }: { daily: PersonWork['daily'] }) {
  const [asTable, setAsTable] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const buckets = useMemo(() => bucket(daily), [daily]);
  const max = niceMax(Math.max(1, ...buckets.map((b) => b.count)));
  const ticks = [1, 0.5, 0].map((f) => f * max);
  const every = Math.max(1, Math.ceil(buckets.length / 10));
  const unit = buckets.length && buckets[0].kind !== 'day' ? (buckets[0].kind === 'week' ? 'per week' : 'per month') : 'per day';

  return (
    <section className="card" aria-labelledby="work-daily-h">
      <div className="row between" style={{ marginBottom: 16 }}>
        <div>
          <h2 id="work-daily-h" className="card-title">
            Activity over time
          </h2>
          <span className="xs muted">Actions {unit}</span>
        </div>
        <button className="btn btn-sm no-print" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
          {asTable ? 'Show chart' : 'Show table'}
        </button>
      </div>
      {asTable ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{unit === 'per day' ? 'Day' : unit === 'per week' ? 'Week of' : 'Month'}</th>
                <th className="num-h">Actions</th>
              </tr>
            </thead>
            <tbody>
              {buckets.map((b) => (
                <tr key={b.key}>
                  <td>{b.long}</td>
                  <td className="num">{b.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="chart work-chart">
          <div className="chart-axis" aria-hidden="true">
            {ticks.map((t) => (
              <span key={t}>{Math.round(t)}</span>
            ))}
          </div>
          <div className="chart-plot">
            <div className="chart-grid" aria-hidden="true">
              {ticks.map((t) => (
                <i key={t} />
              ))}
            </div>
            <div className="chart-bars" onMouseLeave={() => setActive(null)}>
              {buckets.map((b, i) => {
                const pct = (b.count / max) * 100;
                return (
                  <button
                    key={b.key}
                    type="button"
                    className={`chart-col ${active === i ? 'active' : ''}`}
                    aria-label={`${b.long}: ${b.count} action${b.count === 1 ? '' : 's'}`}
                    onMouseEnter={() => setActive(i)}
                    onFocus={() => setActive(i)}
                    onBlur={() => setActive(null)}
                  >
                    <span className="chart-bar" style={{ height: `${pct}%` }} />
                    {active === i && (
                      <span className="chart-tip" role="presentation" style={{ bottom: `calc(${pct}% + 8px)` }}>
                        <strong>{b.long}</strong>
                        <span>
                          {b.count} action{b.count === 1 ? '' : 's'}
                        </span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="chart-x" aria-hidden="true">
              {buckets.map((b, i) => (
                <span key={b.key}>{i % every === 0 ? b.short : ''}</span>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

type Bucket = { key: string; kind: 'day' | 'week' | 'month'; short: string; long: string; count: number };
const utc = (k: string) => new Date(`${k}T00:00:00Z`);
const fmt = (k: string, o: Intl.DateTimeFormatOptions) => utc(k).toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });

/** Days for up to 5 weeks, weeks (Monday start) up to ~6 months, months beyond that. */
function bucket(daily: PersonWork['daily']): Bucket[] {
  if (daily.length <= 35)
    return daily.map((d) => ({ key: d.day, kind: 'day', short: fmt(d.day, { day: 'numeric', month: 'short' }), long: fmt(d.day, { weekday: 'short', day: 'numeric', month: 'short' }), count: d.count }));
  const byWeek = daily.length <= 190;
  const map = new Map<string, Bucket>();
  for (const d of daily) {
    const key = byWeek ? addDayKeys(d.day, -((utc(d.day).getUTCDay() + 6) % 7)) : `${d.day.slice(0, 7)}-01`;
    const b =
      map.get(key) ??
      (byWeek
        ? { key, kind: 'week' as const, short: fmt(key, { day: 'numeric', month: 'short' }), long: `Week of ${fmt(key, { day: 'numeric', month: 'short', year: 'numeric' })}`, count: 0 }
        : { key, kind: 'month' as const, short: fmt(key, { month: 'short' }), long: fmt(key, { month: 'long', year: 'numeric' }), count: 0 });
    b.count += d.count;
    map.set(key, b);
  }
  return [...map.values()];
}

/** Owners and managers: when automatic reports are announced, and to whom. */
function ScheduleCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['work-schedule'], queryFn: () => api.getWorkSchedule() });
  const [form, setForm] = useState<WorkSchedule | null>(null);
  useEffect(() => {
    if (q.data) setForm(q.data);
  }, [q.data]);
  const save = useMutation({
    mutationFn: (s: WorkSchedule) => api.saveWorkSchedule(s),
    onSuccess: (s) => {
      qc.setQueryData(['work-schedule'], s);
      qc.invalidateQueries({ queryKey: ['notifications'] });
      toast(s.frequency === 'off' ? 'Automatic reports turned off' : 'Automatic reports saved');
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  if (!form) return null;
  const dirty = JSON.stringify(form) !== JSON.stringify(q.data);

  return (
    <section className="card no-print" aria-labelledby="work-schedule-h" style={{ marginTop: 24, maxWidth: 720 }}>
      <h2 id="work-schedule-h" className="card-title">
        Automatic reports
      </h2>
      <p className="small muted" style={{ margin: '6px 0 16px' }}>
        When a week or month ends, LeadPulse prepares the report and sends a notification with a link to it.
      </p>
      <div className="row-wrap" style={{ gap: 16, alignItems: 'flex-end' }}>
        <label className="field" style={{ margin: 0, minWidth: 220 }}>
          <span className="label">How often</span>
          <select className="select" value={form.frequency} disabled={!canEdit} onChange={(e) => setForm({ ...form, frequency: e.target.value as WorkSchedule['frequency'] })}>
            <option value="off">Off</option>
            <option value="weekly">Every week (on Monday, for last week)</option>
            <option value="monthly">Every month (on the 1st, for last month)</option>
          </select>
        </label>
        <fieldset className="field" style={{ margin: 0, border: 0, padding: 0 }} disabled={!canEdit || form.frequency === 'off'}>
          <legend className="label">Who gets it</legend>
          <label className="checkbox" style={{ alignItems: 'center' }}>
            <input type="radio" name="work-recipients" checked={form.recipients === 'managers'} onChange={() => setForm({ ...form, recipients: 'managers' })} />
            Owners and managers (team report)
          </label>
          <label className="checkbox" style={{ alignItems: 'center' }}>
            <input type="radio" name="work-recipients" checked={form.recipients === 'everyone'} onChange={() => setForm({ ...form, recipients: 'everyone' })} />
            Also each rep (their own report)
          </label>
        </fieldset>
        {canEdit && (
          <Button variant="primary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(form)}>
            Save
          </Button>
        )}
      </div>
      {!canEdit && <p className="xs muted" style={{ margin: '12px 0 0' }}>Only owners and managers can change this.</p>}
    </section>
  );
}
