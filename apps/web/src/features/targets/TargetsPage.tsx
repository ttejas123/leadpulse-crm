import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { dayKey, formatMoney, minorToMajorInput, parseMajorToMinor } from '@/lib/format';
import { errorMessage } from '@/lib/errors';
import type { TargetRow, TargetsData } from '@/lib/types';
import { PageHead } from '@/app/AppShell';
import { usePageTitle } from '@/app/guards';
import { useAuthed } from '@/app/session';
import { Badge, Button, ErrorState, Skeleton, TableSkeleton, useToast } from '@/components/ui';
import { Icon } from '@/components/Icon';

const shiftMonth = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

type Tone = 'success' | 'info' | 'warning' | 'danger' | 'default';

/** Progress status against the share of the month that has passed. */
export function paceStatus(achieved: number, target: number | null, elapsed: number): { label: string; tone: Tone } {
  if (!target) return { label: 'No target', tone: 'default' };
  const pct = achieved / target;
  if (pct >= 1) return { label: 'Target met', tone: 'success' };
  if (elapsed >= 1) return { label: 'Missed', tone: 'danger' };
  if (elapsed <= 0) return { label: 'Not started', tone: 'default' };
  return pct >= elapsed ? { label: 'On pace', tone: 'info' } : { label: 'Behind pace', tone: 'warning' };
}

function ProgressBar({ achieved, target, elapsed, label }: { achieved: number; target: number | null; elapsed: number; label: string }) {
  const pct = target ? achieved / target : 0;
  return (
    <div
      className={`target-bar ${pct >= 1 ? 'met' : ''}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(Math.min(pct, 1) * 100)}
      aria-valuetext={target ? `${Math.round(pct * 100)}% of target` : 'No target set'}
    >
      <span style={{ width: `${Math.min(pct, 1) * 100}%` }} />
      {target != null && elapsed > 0 && elapsed < 1 && <i className="pace" style={{ left: `calc(${elapsed * 100}% - 1px)` }} title="Where you should be by today" />}
    </div>
  );
}

/** Compact "this month" card for the dashboard: your own target for reps, the team's for everyone else. */
export function TargetSummaryCard() {
  const { session } = useAuthed();
  const month = dayKey(new Date(), session.workspace.timezone).slice(0, 7);
  const q = useQuery({ queryKey: ['targets', month], queryFn: () => api.getTargets(month) });
  const d = q.data;
  const mine = session.role === 'rep' ? d?.rows.find((r) => r.userId === session.user.id) : undefined;
  const target = session.role === 'rep' ? (mine?.targetMinor ?? null) : d?.team.members ? d.team.targetMinor : null;
  const achieved = session.role === 'rep' ? (mine?.achievedMinor ?? 0) : (d?.team.achievedMinor ?? 0);
  const currency = mine?.currency ?? d?.currency ?? session.workspace.defaultCurrency;
  const status = d ? paceStatus(achieved, target, d.elapsed) : null;

  return (
    <section className="card" aria-labelledby="dash-target-h">
      <div className="row between" style={{ marginBottom: 12 }}>
        <h2 id="dash-target-h" className="card-title">
          {session.role === 'rep' ? 'Your target' : 'Team target'} · {monthLabel(month)}
        </h2>
        <Link to="/app/targets" className="small">
          View targets
        </Link>
      </div>
      {!d ? (
        <Skeleton height={40} />
      ) : target == null ? (
        <p className="small muted" style={{ margin: 0 }}>
          No target set for this month.{session.role === 'rep' ? ' Ask your manager to set one.' : ''}
        </p>
      ) : (
        <div className="stack-sm">
          <div className="row between" style={{ alignItems: 'baseline' }}>
            <span className="kpi-value" style={{ fontSize: '1.5rem' }}>
              {formatMoney(achieved, currency)}
              <span className="small muted" style={{ fontWeight: 400 }}>
                {' '}
                of {formatMoney(target, currency)}
              </span>
            </span>
            {status && <Badge tone={status.tone}>{status.label}</Badge>}
          </div>
          <ProgressBar achieved={achieved} target={target} elapsed={d.elapsed} label="Progress towards this month's target" />
          <span className="xs muted">
            {Math.round((achieved / target) * 100)}% achieved · {Math.round(d.elapsed * 100)}% of the month gone
          </span>
        </div>
      )}
    </section>
  );
}

export function TargetsPage() {
  usePageTitle('Sales targets');
  const { session, can } = useAuthed();
  const toast = useToast();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const current = dayKey(new Date(), session.workspace.timezone).slice(0, 7);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.get('month') ?? '') ? params.get('month')! : current;
  const manage = can('targets.manage');

  const q = useQuery({ queryKey: ['targets', month], queryFn: () => api.getTargets(month), placeholderData: keepPreviousData });
  const prev = useQuery({ queryKey: ['targets', shiftMonth(month, -1)], queryFn: () => api.getTargets(shiftMonth(month, -1)), enabled: manage });

  const save = useMutation({
    mutationFn: (v: { userId: string; amountMinor: number | null }) => api.setTarget({ ...v, month }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['targets'] }),
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  const copyable = (prev.data?.rows ?? []).filter((p) => p.targetMinor && !q.data?.rows.find((r) => r.userId === p.userId)?.targetMinor);
  const copyFromPrevious = async () => {
    try {
      for (const p of copyable) await api.setTarget({ userId: p.userId, month, amountMinor: p.targetMinor });
      toast(`Copied ${copyable.length} target${copyable.length === 1 ? '' : 's'} from ${monthLabel(shiftMonth(month, -1))}`);
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      qc.invalidateQueries({ queryKey: ['targets'] });
    }
  };

  const go = (m: string) => setParams(m === current ? {} : { month: m }, { replace: true });
  const d = q.data;

  return (
    <>
      <PageHead
        title="Sales targets"
        subtitle={
          manage
            ? 'Set a monthly target for each person. Progress counts deals marked won in that month.'
            : session.role === 'rep'
              ? 'Your monthly target and progress. Progress counts deals you mark won in the month.'
              : 'Monthly targets and progress for the team.'
        }
        actions={
          manage && copyable.length > 0 ? (
            <Button icon="list" onClick={copyFromPrevious}>
              Copy {copyable.length} from {monthLabel(shiftMonth(month, -1)).split(' ')[0]}
            </Button>
          ) : undefined
        }
      />

      <div className="row" style={{ gap: 6, marginBottom: 20 }}>
        <Button size="sm" variant="ghost" aria-label="Previous month" onClick={() => go(shiftMonth(month, -1))}>
          <Icon name="chevron" size={16} style={{ transform: 'rotate(180deg)' }} />
        </Button>
        <Button size="sm" variant="ghost" aria-label="Next month" onClick={() => go(shiftMonth(month, 1))}>
          <Icon name="chevron" size={16} />
        </Button>
        <h2 className="cal-title" aria-live="polite">
          {monthLabel(month)}
        </h2>
        {month !== current && (
          <Button size="sm" onClick={() => go(current)}>
            This month
          </Button>
        )}
        {q.isFetching && <span className="spinner" style={{ width: 14, height: 14 }} aria-label="Loading" />}
      </div>

      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !d ? (
        <TableSkeleton rows={4} />
      ) : (
        <div className="stack-lg">
          <TeamCard d={d} />
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Salesperson</th>
                  <th style={{ textAlign: 'right' }}>Target</th>
                  <th style={{ textAlign: 'right' }}>Won so far</th>
                  <th style={{ minWidth: 200 }}>Progress</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <Row key={r.userId} r={r} d={d} manage={manage} saving={save.isPending && save.variables?.userId === r.userId} onSave={(amountMinor) => save.mutate({ userId: r.userId, amountMinor })} />
                ))}
              </tbody>
            </table>
          </div>
          <p className="xs muted" style={{ margin: 0 }}>
            Progress counts deals marked won during {monthLabel(month)} ({session.workspace.timezone}) in each target&rsquo;s currency. Deals won in other currencies are listed but never converted or added.
            {d.elapsed > 0 && d.elapsed < 1 && ' The dark tick on each bar shows where you would be if sales came in evenly across the month.'}
          </p>
        </div>
      )}
    </>
  );
}

function TeamCard({ d }: { d: TargetsData }) {
  const status = paceStatus(d.team.achievedMinor, d.team.members ? d.team.targetMinor : null, d.elapsed);
  return (
    <section className="card" aria-labelledby="team-target-h">
      <div className="row between" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <h2 id="team-target-h" className="card-title">
          Team · {d.currency}
        </h2>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      {d.team.members === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          No targets set for this month yet.
        </p>
      ) : (
        <div className="stack-sm">
          <div>
            <span className="kpi-value">{formatMoney(d.team.achievedMinor, d.currency)}</span>
            <span className="muted"> of {formatMoney(d.team.targetMinor, d.currency)}</span>
          </div>
          <ProgressBar achieved={d.team.achievedMinor} target={d.team.targetMinor} elapsed={d.elapsed} label="Team progress" />
          <span className="xs muted">
            {Math.round((d.team.achievedMinor / d.team.targetMinor) * 100)}% achieved · {d.team.members} {d.team.members === 1 ? 'person has' : 'people have'} a target
            {d.elapsed > 0 && d.elapsed < 1 ? ` · ${Math.round(d.elapsed * 100)}% of the month gone` : ''}
          </span>
        </div>
      )}
    </section>
  );
}

function Row({ r, d, manage, saving, onSave }: { r: TargetRow; d: TargetsData; manage: boolean; saving: boolean; onSave: (amountMinor: number | null) => void }) {
  const initial = r.targetMinor ? minorToMajorInput(r.targetMinor) : '';
  const [value, setValue] = useState(initial);
  const [error, setError] = useState('');
  useEffect(() => setValue(initial), [initial]);
  const status = paceStatus(r.achievedMinor, r.targetMinor, d.elapsed);

  const commit = () => {
    setError('');
    if (value.trim() === initial) return;
    if (!value.trim()) return onSave(null);
    const minor = parseMajorToMinor(value);
    if (minor == null || minor < 0) return setError('Enter an amount, e.g. 25000');
    onSave(minor || null);
  };

  return (
    <tr>
      <td className="cell-primary">{r.name}</td>
      <td style={{ textAlign: 'right' }}>
        {manage ? (
          <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
            <span className="row" style={{ gap: 6 }}>
              <span className="xs muted">{r.currency}</span>
              <input
                className="input target-input"
                inputMode="decimal"
                placeholder="No target"
                aria-label={`Target for ${r.name}`}
                aria-invalid={!!error}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') {
                    setValue(initial);
                    setError('');
                  }
                }}
                disabled={saving}
              />
            </span>
            {error && <span className="field-error">{error}</span>}
          </span>
        ) : (
          <span className="num">{r.targetMinor ? formatMoney(r.targetMinor, r.currency) : <span className="muted">—</span>}</span>
        )}
      </td>
      <td className="num" style={{ textAlign: 'right' }}>
        {formatMoney(r.achievedMinor, r.currency)}
        <div className="xs muted">
          {r.wonCount} deal{r.wonCount === 1 ? '' : 's'}
          {r.otherCurrencyWins > 0 && ` · +${r.otherCurrencyWins} in other currencies`}
        </div>
      </td>
      <td>
        {r.targetMinor ? (
          <div className="stack-sm" style={{ gap: 4 }}>
            <ProgressBar achieved={r.achievedMinor} target={r.targetMinor} elapsed={d.elapsed} label={`${r.name}'s progress`} />
            <span className="xs muted num">{Math.round((r.achievedMinor / r.targetMinor) * 100)}%</span>
          </div>
        ) : (
          <span className="xs muted">—</span>
        )}
      </td>
      <td>
        <Badge tone={status.tone}>{status.label}</Badge>
      </td>
    </tr>
  );
}
