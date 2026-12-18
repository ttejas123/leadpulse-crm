import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { formatDateTime, moneyLines, relativeTime, totalsNote } from '@/lib/format';
import { PageHead } from '@/app/AppShell';
import { QuickNoteCard } from '@/features/shared/QuickNote';
import { usePageTitle } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { Avatar, EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { TargetSummaryCard } from '@/features/targets/TargetsPage';

const PERIODS = [
  { v: 7, l: 'Last 7 days' },
  { v: 30, l: 'Last 30 days' },
  { v: 90, l: 'Last 90 days' },
  { v: 365, l: 'Last 12 months' },
];

export function Dashboard() {
  usePageTitle('Dashboard');
  const { session } = useAuthed();
  const { assignable, byId } = useMembers();
  const [params, setParams] = useSearchParams();
  const periodDays = Number(params.get('period') ?? 30);
  const ownerId = params.get('owner') ?? '';
  const isRep = session.role === 'rep';
  const crm = session.role !== 'viewer';

  const q = useQuery({
    queryKey: ['dashboard', { periodDays, ownerId }],
    queryFn: () => api.getDashboard({ periodDays, ownerId: ownerId || undefined }),
  });

  const setParam = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    setParams(p, { replace: true });
  };

  const d = q.data;
  const maxCount = Math.max(1, ...(d?.stageFunnel.map((s) => s.count) ?? [1]));
  const pipelineHref = (view?: 'list') => {
    const p = new URLSearchParams();
    if (ownerId) p.set('owner', ownerId);
    if (view) p.set('view', view);
    const s = p.toString();
    return `/app/pipelines${s ? `?${s}` : ''}`;
  };

  return (
    <>
      <PageHead
        title={`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 18 ? 'afternoon' : 'evening'}, ${session.user.name.split(' ')[0]}`}
        subtitle={isRep ? 'Your pipeline at a glance.' : `${session.workspace.name} at a glance.`}
        actions={
          <>
            {!isRep && (
              <select className="select" style={{ width: 200 }} aria-label="Filter by owner" value={ownerId} onChange={(e) => setParam('owner', e.target.value)}>
                <option value="">Whole team</option>
                {assignable.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            )}
            <select className="select" style={{ width: 180 }} aria-label="Reporting period" value={periodDays} onChange={(e) => setParam('period', e.target.value)}>
              {PERIODS.map((p) => (
                <option key={p.v} value={p.v}>
                  {p.l}
                </option>
              ))}
            </select>
          </>
        }
      />

      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="stack-lg">
          <QuickNoteCard />
          <div className="grid-4">
            <Kpi
              label="Open pipeline"
              to={crm ? pipelineHref() : undefined}
              loading={q.isLoading}
              lines={d ? moneyLines(d.openByCurrency) : []}
              sub={d ? `${d.openCount} open deal${d.openCount === 1 ? '' : 's'} · ${totalsNote()}` : ''}
            />
            <Kpi label="Open deals" to={crm ? pipelineHref() : undefined} loading={q.isLoading} lines={d ? [String(d.openCount)] : []} sub="Across all open stages" />
            <Kpi
              label="Won"
              to={crm ? pipelineHref('list') : undefined}
              loading={q.isLoading}
              lines={d ? moneyLines(d.wonByCurrency) : []}
              sub={d ? `${d.wonCount} deal${d.wonCount === 1 ? '' : 's'} · ${PERIODS.find((p) => p.v === periodDays)?.l.toLowerCase()}` : ''}
            />
            <Kpi
              label="Overdue follow-ups"
              to={crm ? '/app/follow-ups?tab=overdue' : undefined}
              loading={q.isLoading}
              lines={d ? [String(d.overdueFollowUps)] : []}
              tone={d && d.overdueFollowUps > 0 ? 'danger' : undefined}
              sub="Past due and not completed"
            />
          </div>

          <TargetSummaryCard />

          <div className="grid-2" style={{ gridTemplateColumns: '1.3fr 1fr' }}>
            <section className="card" aria-labelledby="funnel-h">
              <div className="row between" style={{ marginBottom: 24 }}>
                <h2 id="funnel-h" className="card-title">
                  Deals by stage
                </h2>
                <span className="xs muted">Count of deals · value {totalsNote()}</span>
              </div>
              {q.isLoading ? (
                <div className="stack">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <Skeleton key={i} height={14} />
                  ))}
                </div>
              ) : d && d.stageFunnel.every((s) => s.count === 0) ? (
                <EmptyState icon="board" title="No deals yet" body="Convert a qualified lead or add a deal to see your funnel." action={crm ? <Link to="/app/leads" className="btn btn-sm">Go to leads</Link> : undefined} />
              ) : (
                <>
                  <div className="stack" role="list">
                    {d?.stageFunnel.map((s) => (
                      <Link
                        key={s.stageId}
                        role="listitem"
                        to={crm ? pipelineHref() : '#'}
                        className="funnel-row"
                        style={{ color: 'inherit' }}
                        aria-label={`${s.label}: ${s.count} deals, ${moneyLines(s.byCurrency).join(', ')}`}
                      >
                        <span>{s.label}</span>
                        <span className="funnel-track">
                          <span className="funnel-bar" style={{ width: `${(s.count / maxCount) * 100}%`, display: 'block' }} />
                        </span>
                        <span className="num" style={{ textAlign: 'right' }}>
                          {s.count}
                        </span>
                      </Link>
                    ))}
                  </div>
                  <details style={{ marginTop: 20 }}>
                    <summary className="xs muted" style={{ cursor: 'pointer' }}>
                      View as table
                    </summary>
                    <table className="table" style={{ marginTop: 12 }}>
                      <thead>
                        <tr>
                          <th scope="col">Stage</th>
                          <th scope="col">Deals</th>
                          <th scope="col">Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d?.stageFunnel.map((s) => (
                          <tr key={s.stageId}>
                            <td>{s.label}</td>
                            <td className="num">{s.count}</td>
                            <td className="num">{moneyLines(s.byCurrency).join(' · ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                </>
              )}
              {d && (
                <p className="xs muted" style={{ marginTop: 16, marginBottom: 0 }}>
                  Updated {formatDateTime(d.generatedAt, session.user.timezone)} · {session.user.timezone}
                </p>
              )}
            </section>

            <section className="card" aria-labelledby="recent-h">
              <h2 id="recent-h" className="card-title" style={{ marginBottom: 24 }}>
                Recent activity
              </h2>
              {q.isLoading ? (
                <div className="stack">
                  {[0, 1, 2, 3].map((i) => (
                    <Skeleton key={i} height={32} />
                  ))}
                </div>
              ) : !d?.recent.length ? (
                <p className="muted small">No activity in this period.</p>
              ) : (
                <ul className="timeline">
                  {d.recent.map((a) => {
                    const actor = byId(a.actorId);
                    return (
                      <li key={a.id}>
                        <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
                          {actor && <Avatar name={actor.name} />}
                          <div className="grow">
                            {a.link && crm ? <Link to={a.link} style={{ color: 'var(--text)' }}>{a.summary}</Link> : <span>{a.summary}</span>}
                            <time dateTime={a.at}>
                              {actor?.name ?? 'Someone'} · {relativeTime(a.at)}
                            </time>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        </div>
      )}
    </>
  );
}

function Kpi({ label, lines, sub, to, loading, tone }: { label: string; lines: string[]; sub: string; to?: string; loading: boolean; tone?: 'danger' }) {
  const body = (
    <>
      <span className="card-title">{label}</span>
      {loading ? (
        <Skeleton height={40} width="70%" />
      ) : (
        <div className="stack-sm" style={{ gap: 2 }}>
          {lines.map((l, i) => (
            <span key={l + i} className="kpi-value" style={{ fontSize: i === 0 ? undefined : '1.5rem', color: tone === 'danger' ? 'var(--danger)' : i === 0 ? 'var(--text)' : 'var(--text-2)' }}>
              {l}
            </span>
          ))}
        </div>
      )}
      <span className="kpi-sub">{loading ? '\u00a0' : sub}</span>
    </>
  );
  return to ? (
    <Link to={to} className="kpi">
      {body}
    </Link>
  ) : (
    <div className="kpi">{body}</div>
  );
}
