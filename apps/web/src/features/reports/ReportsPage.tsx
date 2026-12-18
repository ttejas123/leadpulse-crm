import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Icon } from '@/components/Icon';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { formatMoney, formatMoneyCompact } from '@/lib/format';
import type { ReportsData } from '@/lib/types';
import { PageHead } from '@/app/AppShell';
import { usePageTitle } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui';

const PERIODS = [
  { v: 3, l: 'Last 3 months' },
  { v: 6, l: 'Last 6 months' },
  { v: 12, l: 'Last 12 months' },
];

/** Short axis labels, e.g. £12K. Full values appear in tooltips and the table view. */
const compactMoney = formatMoneyCompact;

const monthLabel = (key: string, withYear = false) =>
  new Date(`${key}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: withYear ? 'numeric' : undefined, timeZone: 'UTC' });

/** A "nice" axis maximum (1, 2, 2.5 or 5 × 10^n) at or above the data maximum. */
export function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 2.5, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}

export function ReportsPage() {
  usePageTitle('Reports');
  const { session } = useAuthed();
  const { assignable } = useMembers();
  const [params, setParams] = useSearchParams();
  const months = Number(params.get('months') ?? 6);
  const ownerId = params.get('owner') ?? '';
  const currency = params.get('currency') ?? '';
  const isRep = session.role === 'rep';

  const q = useQuery({
    queryKey: ['reports', { months, ownerId, currency }],
    queryFn: () => api.getReports({ months, ownerId: ownerId || undefined, currency: currency || undefined }),
    placeholderData: keepPreviousData,
  });

  const setParam = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    setParams(p, { replace: true });
  };

  const d = q.data;
  const money = (minor: number) => formatMoney(minor, d?.currency ?? session.workspace.defaultCurrency);

  return (
    <>
      <PageHead
        title="Reports"
        subtitle={isRep ? 'How your deals are going.' : `How ${session.workspace.name} is selling.`}
        actions={
          <>
            <Link to="/app/reports/work" className="btn">
              <Icon name="activity" size={16} /> Work reports
            </Link>
            {!isRep && (
              <select className="select" style={{ width: 180 }} aria-label="Filter by owner" value={ownerId} onChange={(e) => setParam('owner', e.target.value)}>
                <option value="">Whole team</option>
                {assignable.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            )}
            {d && d.currencies.length > 1 && (
              <select className="select" style={{ width: 110 }} aria-label="Currency" value={d.currency} onChange={(e) => setParam('currency', e.target.value)}>
                {d.currencies.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            )}
            <select className="select" style={{ width: 170 }} aria-label="Reporting period" value={months} onChange={(e) => setParam('months', e.target.value)}>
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
      ) : !d ? (
        <div className="stack-lg">
          <div className="grid-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="kpi">
                <Skeleton height={12} width="50%" />
                <Skeleton height={28} width="70%" />
              </div>
            ))}
          </div>
          <div className="card">
            <Skeleton height={240} />
          </div>
        </div>
      ) : d.currencies.length === 0 ? (
        <EmptyState icon="dashboard" title="No deals to report on yet" body="Reports appear once deals are created. Convert a qualified lead or add a deal on the board." />
      ) : (
        <div className="stack-lg" style={{ opacity: q.isFetching ? 0.6 : 1, transition: 'opacity 120ms' }}>
          {d.currencies.length > 1 && (
            <p className="xs muted" style={{ margin: 0 }}>
              Showing deals in <strong>{d.currency}</strong> only. Amounts in different currencies are never added together; switch currency above.
            </p>
          )}

          <div className="grid-4">
            <Stat label="Won" value={money(d.wonMinor)} sub={`${d.wonCount} deal${d.wonCount === 1 ? '' : 's'} closed won`} />
            <Stat
              label="Win rate"
              value={d.winRate == null ? '—' : `${Math.round(d.winRate * 100)}%`}
              sub={d.winRate == null ? 'No deals closed in this period' : `${d.wonCount} won · ${d.lostCount} lost`}
            />
            <Stat label="Average deal size" value={d.avgWonMinor == null ? '—' : money(d.avgWonMinor)} sub="Across won deals" />
            <Stat label="Average time to close" value={d.avgDaysToClose == null ? '—' : `${d.avgDaysToClose} days`} sub="From deal created to won" />
          </div>

          <MonthlyChart d={d} />

          <div className="grid-2">
            <OwnerTable d={d} />
            <section className="card" aria-labelledby="forecast-h">
              <div className="row between" style={{ marginBottom: 16 }}>
                <h2 id="forecast-h" className="card-title">
                  Expected to close
                </h2>
                <span className="xs muted">Open deals by expected close date</span>
              </div>
              <BarList
                rows={d.forecast.map((f) => ({ label: monthLabel(f.month, true), value: f.amountMinor, display: money(f.amountMinor), note: `${f.count} deal${f.count === 1 ? '' : 's'}` }))}
              />
              {d.overdueClose.count > 0 && (
                <div className="alert alert-warning" style={{ marginTop: 16 }}>
                  {d.overdueClose.count} open deal{d.overdueClose.count === 1 ? ' is' : 's are'} past the expected close date ({money(d.overdueClose.amountMinor)}). Update the dates or close them out.
                </div>
              )}
            </section>
          </div>

          <section className="card" aria-labelledby="loss-h" style={{ maxWidth: 720 }}>
            <div className="row between" style={{ marginBottom: 16 }}>
              <h2 id="loss-h" className="card-title">
                Why deals were lost
              </h2>
              <span className="xs muted">{PERIODS.find((p) => p.v === months)?.l}</span>
            </div>
            {d.lossReasons.length === 0 ? (
              <p className="small muted" style={{ margin: 0 }}>
                No deals were lost in this period.
              </p>
            ) : (
              <BarList rows={d.lossReasons.map((r) => ({ label: r.reason, value: r.count, display: String(r.count), note: r.count === 1 ? 'deal' : 'deals' }))} />
            )}
          </section>
        </div>
      )}
    </>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="kpi">
      <span className="card-title">{label}</span>
      <span className="kpi-value">{value}</span>
      <span className="kpi-sub">{sub}</span>
    </div>
  );
}

/** Won revenue per month: single-series column chart with hover/focus tooltips and a table view. */
function MonthlyChart({ d }: { d: ReportsData }) {
  const [asTable, setAsTable] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const max = niceMax(Math.max(...d.monthly.map((m) => m.wonMinor)));
  const ticks = [1, 0.75, 0.5, 0.25, 0].map((f) => f * max);
  const money = (minor: number) => formatMoney(minor, d.currency);

  return (
    <section className="card" aria-labelledby="monthly-h">
      <div className="row between" style={{ marginBottom: 20 }}>
        <div>
          <h2 id="monthly-h" className="card-title">
            Revenue won per month
          </h2>
          <span className="xs muted">Deals marked won, by month closed · {d.currency}</span>
        </div>
        <button className="btn btn-sm" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
          {asTable ? 'Show chart' : 'Show table'}
        </button>
      </div>

      {asTable ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Month</th>
                <th style={{ textAlign: 'right' }}>Won</th>
                <th style={{ textAlign: 'right' }}>Deals won</th>
                <th style={{ textAlign: 'right' }}>Deals lost</th>
              </tr>
            </thead>
            <tbody>
              {d.monthly.map((m) => (
                <tr key={m.month}>
                  <td>{monthLabel(m.month, true)}</td>
                  <td className="num" style={{ textAlign: 'right' }}>
                    {money(m.wonMinor)}
                  </td>
                  <td className="num" style={{ textAlign: 'right' }}>
                    {m.wonCount}
                  </td>
                  <td className="num" style={{ textAlign: 'right' }}>
                    {m.lostCount}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="chart">
          <div className="chart-axis" aria-hidden="true">
            {ticks.map((t) => (
              <span key={t}>{compactMoney(t, d.currency)}</span>
            ))}
          </div>
          <div className="chart-plot">
            <div className="chart-grid" aria-hidden="true">
              {ticks.map((t) => (
                <i key={t} />
              ))}
            </div>
            <div className="chart-bars" onMouseLeave={() => setActive(null)}>
              {d.monthly.map((m, i) => {
                const pct = (m.wonMinor / max) * 100;
                return (
                  <button
                    key={m.month}
                    type="button"
                    className={`chart-col ${active === i ? 'active' : ''}`}
                    aria-label={`${monthLabel(m.month, true)}: ${money(m.wonMinor)} won from ${m.wonCount} deal${m.wonCount === 1 ? '' : 's'}`}
                    onMouseEnter={() => setActive(i)}
                    onFocus={() => setActive(i)}
                    onBlur={() => setActive(null)}
                  >
                    <span className="chart-bar" style={{ height: `${pct}%` }} />
                    {active === i && (
                      <span className="chart-tip" role="presentation" style={{ bottom: `calc(${Math.max(pct, 0)}% + 8px)` }}>
                        <strong>{monthLabel(m.month, true)}</strong>
                        <span>{money(m.wonMinor)} won</span>
                        <span className="muted">
                          {m.wonCount} won · {m.lostCount} lost
                        </span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="chart-x" aria-hidden="true">
              {d.monthly.map((m, i) => (
                <span key={m.month}>{monthLabel(m.month, i === 0 || m.month.endsWith('-01'))}</span>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function OwnerTable({ d }: { d: ReportsData }) {
  const max = Math.max(1, ...d.byOwner.map((o) => o.wonMinor));
  const money = (minor: number) => formatMoney(minor, d.currency);
  return (
    <section className="card" aria-labelledby="owners-h">
      <div className="row between" style={{ marginBottom: 16 }}>
        <h2 id="owners-h" className="card-title">
          By salesperson
        </h2>
        <span className="xs muted">Won in period · open now</span>
      </div>
      {d.byOwner.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          Nothing won or open in {d.currency} yet.
        </p>
      ) : (
        <table className="table" style={{ margin: '0 -16px', width: 'calc(100% + 32px)' }}>
          <thead>
            <tr>
              <th>Name</th>
              <th>Won</th>
              <th style={{ textAlign: 'right' }}>Open pipeline</th>
            </tr>
          </thead>
          <tbody>
            {d.byOwner.map((o) => (
              <tr key={o.ownerId}>
                <td className="cell-primary">{o.name}</td>
                <td style={{ minWidth: 160 }}>
                  <div className="num small">
                    {money(o.wonMinor)} <span className="muted">· {o.wonCount}</span>
                  </div>
                  <div className="meter" aria-hidden="true">
                    <span style={{ width: `${(o.wonMinor / max) * 100}%` }} />
                  </div>
                </td>
                <td className="num" style={{ textAlign: 'right' }}>
                  {money(o.openMinor)} <span className="muted">· {o.openCount}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** Horizontal bars with the label above and the value beside each bar. */
function BarList({ rows }: { rows: { label: string; value: number; display: string; note?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="bar-list">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="row between small">
            <span>{r.label}</span>
            <span className="num">
              <strong>{r.display}</strong>
              {r.note && <span className="muted"> · {r.note}</span>}
            </span>
          </div>
          <div className="meter" aria-hidden="true">
            <span style={{ width: `${(r.value / max) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
