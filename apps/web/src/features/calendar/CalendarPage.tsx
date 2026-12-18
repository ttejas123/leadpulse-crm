import { useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { dayKey, formatMoney, formatTime } from '@/lib/format';
import type { CalendarData, FollowUp } from '@/lib/types';
import { PageHead } from '@/app/AppShell';
import { usePageTitle } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { Avatar, Button, ErrorState } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { useFollowUpActions } from '../shared/SubjectPanels';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MAX_CHIPS = 3;

/* Calendar dates are handled as 'YYYY-MM-DD' strings with UTC arithmetic, so no timezone can shift a day. */
const toKey = (d: Date) => d.toISOString().slice(0, 10);
const fromKey = (k: string) => new Date(`${k}T00:00:00Z`);
const addDays = (k: string, n: number) => {
  const d = fromKey(k);
  d.setUTCDate(d.getUTCDate() + n);
  return toKey(d);
};
const monthOf = (k: string) => k.slice(0, 7);
const shiftMonth = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number);
  return toKey(new Date(Date.UTC(y, m - 1 + n, 1))).slice(0, 7);
};
const longDate = (k: string) => fromKey(k).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

/** Monday-start grid covering the whole month (5 or 6 weeks). */
function gridFor(month: string) {
  const first = `${month}-01`;
  const weekday = (fromKey(first).getUTCDay() + 6) % 7; // 0 = Monday
  const start = addDays(first, -weekday);
  const last = addDays(`${shiftMonth(month, 1)}-01`, -1);
  const days: string[] = [];
  for (let k = start; k <= last || days.length % 7 !== 0; k = addDays(k, 1)) days.push(k);
  return days;
}

/** The Monday-to-Sunday week containing a day. */
function weekFor(day: string) {
  const start = addDays(day, -((fromKey(day).getUTCDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

const shortDate = (k: string, withYear = false) =>
  fromKey(k).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const MAX_WEEK_CHIPS = 12;

type Item =
  | { kind: 'followup'; key: string; f: FollowUp; overdue: boolean }
  | { kind: 'close'; key: string; c: CalendarData['closings'][number] };

export function CalendarPage() {
  usePageTitle('Calendar');
  const { session, can } = useAuthed();
  const { assignable, byId } = useMembers();
  const tz = session.user.timezone;
  const today = dayKey(new Date(), tz);
  const [params, setParams] = useSearchParams();
  const month = /^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : monthOf(today);
  const ownerId = params.get('owner') ?? '';
  const view: 'month' | 'week' = params.get('view') === 'week' ? 'week' : 'month';
  const [showFollowUps, setShowFollowUps] = useState(true);
  const [showCloses, setShowCloses] = useState(true);
  const [selected, setSelected] = useState<string>(monthOf(today) === month ? today : `${month}-01`);
  const gridRef = useRef<HTMLDivElement>(null);
  const isRep = session.role === 'rep';
  const actions = useFollowUpActions();
  const writable = can('deals.write');

  const days = useMemo(() => (view === 'week' ? weekFor(selected) : gridFor(month)), [view, selected, month]);
  // Fetch a day either side of the grid so follow-ups near midnight land on the right local day.
  const from = `${addDays(days[0], -1)}T00:00:00.000Z`;
  const to = `${addDays(days[days.length - 1], 2)}T00:00:00.000Z`;

  const q = useQuery({
    queryKey: ['follow-ups', 'calendar', { from, to, ownerId }],
    queryFn: () => api.getCalendar({ from, to, ownerId: ownerId || undefined }),
    placeholderData: keepPreviousData,
  });

  const byDay = useMemo(() => {
    const map = new Map<string, Item[]>();
    const push = (k: string, item: Item) => map.set(k, [...(map.get(k) ?? []), item]);
    const now = Date.now();
    if (showFollowUps) {
      for (const f of q.data?.followUps ?? []) {
        const overdue = f.status !== 'completed' && new Date(f.dueAt).getTime() < now;
        push(dayKey(f.dueAt, tz), { kind: 'followup', key: `f:${f.id}`, f, overdue });
      }
    }
    if (showCloses) for (const c of q.data?.closings ?? []) push(c.expectedCloseDate, { kind: 'close', key: `c:${c.id}`, c });
    return map;
  }, [q.data, showFollowUps, showCloses, tz]);

  const go = (m: string, day?: string) => {
    const p = new URLSearchParams(params);
    p.set('month', m);
    setParams(p, { replace: true });
    setSelected(day ?? (m === monthOf(today) ? today : `${m}-01`));
  };

  const moveSelection = (k: string) => {
    if (monthOf(k) !== month) go(monthOf(k), k);
    else setSelected(k);
    requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>(`[data-day="${k}"]`)?.focus());
  };

  const onGridKey = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step) {
      e.preventDefault();
      moveSelection(addDays(selected, step));
    }
  };

  const setView = (v: 'month' | 'week') =>
    setParams((p) => (v === 'week' ? p.set('view', 'week') : p.delete('view'), p), { replace: true });
  const step = (n: number) => {
    if (view === 'week') moveSelection(addDays(selected, 7 * n));
    else go(shiftMonth(month, n));
  };
  const inThisPeriod = view === 'week' ? days.includes(today) : month === monthOf(today);

  const selectedItems = byDay.get(selected) ?? [];
  const monthTitle =
    view === 'week'
      ? `${shortDate(days[0], days[0].slice(0, 4) !== days[6].slice(0, 4))} – ${shortDate(days[6], true)}`
      : fromKey(`${month}-01`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const chipLimit = view === 'week' ? MAX_WEEK_CHIPS : MAX_CHIPS;

  return (
    <>
      <PageHead
        title="Calendar"
        subtitle={isRep ? 'Your follow-ups and expected closes.' : 'Team follow-ups and expected closes.'}
        actions={
          <>
            {!isRep && (
              <select className="select" style={{ width: 180 }} aria-label="Filter by person" value={ownerId} onChange={(e) => setParams((p) => (e.target.value ? p.set('owner', e.target.value) : p.delete('owner'), p), { replace: true })}>
                <option value="">Whole team</option>
                {assignable.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            )}
            <Link to="/app/follow-ups" className="btn">
              <Icon name="list" size={16} /> List view
            </Link>
          </>
        }
      />

      <div className="cal-toolbar">
        <div className="row" style={{ gap: 6 }}>
          <div className="row" role="group" aria-label="Calendar view" style={{ gap: 4, marginRight: 6 }}>
            <Button size="sm" variant={view === 'month' ? 'secondary' : 'ghost'} aria-pressed={view === 'month'} onClick={() => setView('month')}>
              Month
            </Button>
            <Button size="sm" variant={view === 'week' ? 'secondary' : 'ghost'} aria-pressed={view === 'week'} onClick={() => setView('week')}>
              Week
            </Button>
          </div>
          <Button size="sm" variant="ghost" aria-label={`Previous ${view}`} onClick={() => step(-1)}>
            <Icon name="chevron" size={16} style={{ transform: 'rotate(180deg)' }} />
          </Button>
          <Button size="sm" variant="ghost" aria-label={`Next ${view}`} onClick={() => step(1)}>
            <Icon name="chevron" size={16} />
          </Button>
          <h2 className="cal-title" aria-live="polite">
            {monthTitle}
          </h2>
          {(!inThisPeriod || selected !== today) && (
            <Button size="sm" onClick={() => go(monthOf(today), today)}>
              Today
            </Button>
          )}
          {q.isFetching && <span className="spinner" style={{ width: 14, height: 14 }} aria-label="Loading" />}
        </div>
        <div className="row-wrap cal-legend">
          <label className="checkbox" style={{ alignItems: 'center' }}>
            <input type="checkbox" checked={showFollowUps} onChange={(e) => setShowFollowUps(e.target.checked)} />
            <span className="cal-swatch fu" aria-hidden="true" /> Follow-ups
          </label>
          <label className="checkbox" style={{ alignItems: 'center' }}>
            <input type="checkbox" checked={showCloses} onChange={(e) => setShowCloses(e.target.checked)} />
            <span className="cal-swatch close" aria-hidden="true" /> Expected closes
          </label>
          <span className="small muted row" style={{ gap: 6 }}>
            <span className="cal-swatch overdue" aria-hidden="true" /> Overdue
          </span>
        </div>
      </div>

      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="cal-layout">
          <div className={`cal ${view === 'week' ? 'cal-week' : ''}`} ref={gridRef} onKeyDown={onGridKey}>
            {WEEKDAYS.map((d, i) => (
              <div key={d} className="cal-head" aria-hidden="true">
                {d}
                {view === 'week' && <span className="cal-head-date"> {shortDate(days[i])}</span>}
              </div>
            ))}
            {days.map((k) => {
              const items = byDay.get(k) ?? [];
              const fu = items.filter((i) => i.kind === 'followup').length;
              const closes = items.length - fu;
              const label = `${longDate(k)}${k === today ? ', today' : ''}: ${fu} follow-up${fu === 1 ? '' : 's'}, ${closes} expected close${closes === 1 ? '' : 's'}`;
              return (
                <button
                  key={k}
                  type="button"
                  data-day={k}
                  className={`cal-day ${view === 'month' && monthOf(k) !== month ? 'outside' : ''} ${k === today ? 'today' : ''} ${k === selected ? 'selected' : ''}`}
                  aria-label={label}
                  aria-pressed={k === selected}
                  tabIndex={k === selected ? 0 : -1}
                  onClick={() => setSelected(k)}
                >
                  <span className="cal-num">{Number(k.slice(8))}</span>
                  <span className="cal-chips" aria-hidden="true">
                    {items.slice(0, chipLimit).map((i) => (
                      <Chip key={i.key} item={i} tz={tz} />
                    ))}
                    {items.length > chipLimit && <span className="cal-more">+{items.length - chipLimit} more</span>}
                  </span>
                  {items.length > 0 && (
                    <span className="cal-dots" aria-hidden="true">
                      {items.slice(0, 4).map((i) => (
                        <i key={i.key} className={dotClass(i)} />
                      ))}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <aside className="card cal-panel" aria-labelledby="cal-day-h">
            <h2 id="cal-day-h" className="card-title">
              {longDate(selected)}
              {selected === today && <span className="muted"> · Today</span>}
            </h2>
            {q.isLoading ? (
              <p className="small muted">Loading…</p>
            ) : selectedItems.length === 0 ? (
              <p className="small muted" style={{ marginBottom: 0 }}>
                Nothing scheduled. {writable && 'Schedule follow-ups from any lead or deal page.'}
              </p>
            ) : (
              <ul className="cal-list">
                {selectedItems.map((i) =>
                  i.kind === 'followup' ? (
                    <li key={i.key} className={`cal-entry ${i.f.status === 'completed' ? 'done' : i.overdue ? 'overdue' : 'fu'}`}>
                      <div className="row between" style={{ alignItems: 'flex-start' }}>
                        <div style={{ minWidth: 0 }}>
                          <div className="xs muted num">
                            {formatTime(i.f.dueAt, tz)} · {i.f.status === 'completed' ? 'Done' : i.overdue ? 'Overdue' : i.f.status === 'snoozed' ? 'Snoozed' : 'Follow-up'}
                          </div>
                          <div className="cal-entry-title">{i.f.note || 'Follow up'}</div>
                          <Link to={i.f.dealId ? `/app/deals/${i.f.dealId}` : `/app/leads/${i.f.leadId}`} className="small">
                            {i.f.subjectLabel}
                          </Link>
                        </div>
                        {byId(i.f.assigneeId) && (
                          <span title={byId(i.f.assigneeId)!.name}>
                            <Avatar name={byId(i.f.assigneeId)!.name} />
                          </span>
                        )}
                      </div>
                      {writable && i.f.status !== 'completed' && (
                        <div className="row" style={{ gap: 6, marginTop: 8 }}>
                          <Button
                            size="sm"
                            icon="check"
                            loading={actions.isPending && actions.variables?.id === i.f.id && actions.variables.action.type === 'complete'}
                            onClick={() => actions.mutate({ id: i.f.id, action: { type: 'complete' } })}
                          >
                            Complete
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => actions.mutate({ id: i.f.id, action: { type: 'snooze', minutes: 1440 } })}>
                            Snooze 1 day
                          </Button>
                        </div>
                      )}
                    </li>
                  ) : (
                    <li key={i.key} className="cal-entry close">
                      <div className="row between" style={{ alignItems: 'flex-start' }}>
                        <div style={{ minWidth: 0 }}>
                          <div className="xs muted">Expected to close</div>
                          <Link to={`/app/deals/${i.c.id}`} className="cal-entry-title" style={{ display: 'block' }}>
                            {i.c.title}
                          </Link>
                          <span className="small num">{formatMoney(i.c.amountMinor, i.c.currency)}</span>
                        </div>
                        {byId(i.c.ownerId) && (
                          <span title={byId(i.c.ownerId)!.name}>
                            <Avatar name={byId(i.c.ownerId)!.name} />
                          </span>
                        )}
                      </div>
                    </li>
                  ),
                )}
              </ul>
            )}
          </aside>
        </div>
      )}
    </>
  );
}

function dotClass(i: Item) {
  if (i.kind === 'close') return 'close';
  if (i.f.status === 'completed') return 'done';
  return i.overdue ? 'overdue' : 'fu';
}

function Chip({ item, tz }: { item: Item; tz: string }) {
  if (item.kind === 'close') {
    return <span className="cal-chip close">Close · {item.c.title}</span>;
  }
  const f = item.f;
  return (
    <span className={`cal-chip ${dotClass(item)}`}>
      {f.status === 'completed' ? '✓ ' : `${formatTime(f.dueAt, tz)} `}
      {f.note || f.subjectLabel}
    </span>
  );
}
