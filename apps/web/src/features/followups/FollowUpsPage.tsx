import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, type FollowUpScope } from '@/lib/api';
import { formatDateTime, fromLocalInput, relativeTime, toLocalInput } from '@/lib/format';
import type { FollowUp } from '@/lib/types';
import { PageHead } from '@/app/AppShell';
import { usePageTitle } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { Avatar, Badge, Button, Dialog, EmptyState, ErrorState, Input, TableSkeleton, Tabs } from '@/components/ui';
import { followUpTone, useFollowUpActions } from '../shared/SubjectPanels';

const TABS: { id: FollowUpScope; label: string }[] = [
  { id: 'overdue', label: 'Overdue' },
  { id: 'today', label: 'Today' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'done', label: 'Completed' },
];

export function FollowUpsPage() {
  usePageTitle('Follow-ups');
  const { session, can } = useAuthed();
  const { byId } = useMembers();
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.id === params.get('tab'))?.id ?? 'today') as FollowUpScope;
  const counts = {
    overdue: useQuery({ queryKey: ['follow-ups', 'overdue'], queryFn: () => api.listFollowUps({ scope: 'overdue' }) }),
    today: useQuery({ queryKey: ['follow-ups', 'today'], queryFn: () => api.listFollowUps({ scope: 'today' }) }),
    upcoming: useQuery({ queryKey: ['follow-ups', 'upcoming'], queryFn: () => api.listFollowUps({ scope: 'upcoming' }) }),
    done: useQuery({ queryKey: ['follow-ups', 'done'], queryFn: () => api.listFollowUps({ scope: 'done' }) }),
  };
  const q = counts[tab];
  const actions = useFollowUpActions();
  const [reschedule, setReschedule] = useState<FollowUp | null>(null);
  const [when, setWhen] = useState('');
  const [whenErr, setWhenErr] = useState('');
  const writable = can('deals.write');

  return (
    <>
      <PageHead title="Follow-ups" subtitle={session.role === 'rep' ? 'Your reminders, in order of urgency.' : 'Team reminders, in order of urgency.'} />
      <Tabs
        label="Follow-up queues"
        value={tab}
        onChange={(t) => setParams({ tab: t }, { replace: true })}
        tabs={TABS.map((t) => ({ ...t, count: counts[t.id].data?.length }))}
      />
      <div style={{ marginTop: 24 }} role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>
        {q.isLoading ? (
          <TableSkeleton rows={4} />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data?.length ? (
          <EmptyState
            icon={tab === 'overdue' ? 'check' : 'clock'}
            title={tab === 'overdue' ? 'Nothing overdue' : tab === 'done' ? 'Nothing completed yet' : 'All clear'}
            body={tab === 'overdue' ? 'Every follow-up is on time. Splendid.' : 'Schedule follow-ups from any deal or lead page.'}
            action={tab !== 'done' ? <Link to="/app/pipelines" className="btn btn-sm">Open the board</Link> : undefined}
          />
        ) : (
          <div className="stack-sm">
            {q.data.map((f) => {
              const assignee = byId(f.assigneeId);
              const link = f.dealId ? `/app/deals/${f.dealId}` : `/app/leads/${f.leadId}`;
              return (
                <article key={f.id} className="card row-wrap" style={{ padding: '16px 20px', gap: 16 }}>
                  <div className="grow" style={{ minWidth: 220 }}>
                    <div style={{ fontWeight: 600, textDecoration: f.status === 'completed' ? 'line-through' : undefined }}>{f.note || 'Follow up'}</div>
                    <Link to={link} className="small">
                      {f.subjectLabel}
                    </Link>
                  </div>
                  <div className="row" style={{ gap: 8, minWidth: 150 }}>
                    {assignee && <Avatar name={assignee.name} />}
                    <span className="small">{assignee?.name ?? '—'}</span>
                  </div>
                  <div style={{ minWidth: 150 }}>
                    <div className="small num">{formatDateTime(f.dueAt, session.user.timezone)}</div>
                    <Badge tone={followUpTone(f)}>{f.status === 'completed' ? `Done ${relativeTime(f.completedAt)}` : f.status === 'snoozed' ? `Snoozed · ${relativeTime(f.dueAt)}` : relativeTime(f.dueAt)}</Badge>
                  </div>
                  {writable && f.status !== 'completed' && (
                    <div className="row" style={{ gap: 6 }}>
                      <Button size="sm" variant="primary" icon="check" loading={actions.isPending && actions.variables?.id === f.id && actions.variables.action.type === 'complete'} onClick={() => actions.mutate({ id: f.id, action: { type: 'complete' } })}>
                        Complete
                      </Button>
                      <select
                        className="select"
                        style={{ width: 120, minHeight: 32, fontSize: 12 }}
                        aria-label={`Snooze ${f.note ?? 'follow-up'}`}
                        value=""
                        onChange={(e) => e.target.value && actions.mutate({ id: f.id, action: { type: 'snooze', minutes: Number(e.target.value) } })}
                      >
                        <option value="">Snooze…</option>
                        <option value="60">1 hour</option>
                        <option value="240">4 hours</option>
                        <option value="1440">1 day</option>
                        <option value="10080">1 week</option>
                      </select>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setReschedule(f);
                          setWhen(toLocalInput(new Date(Math.max(Date.now() + 3_600_000, new Date(f.dueAt).getTime())).toISOString()));
                          setWhenErr('');
                        }}
                      >
                        Reschedule
                      </Button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      <Dialog
        open={!!reschedule}
        onClose={() => setReschedule(null)}
        title="Reschedule follow-up"
        footer={
          <>
            <Button variant="ghost" onClick={() => setReschedule(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={actions.isPending}
              onClick={() => {
                if (!when || new Date(when) <= new Date()) return setWhenErr('Choose a time in the future');
                actions.mutate({ id: reschedule!.id, action: { type: 'reschedule', dueAt: fromLocalInput(when) } }, { onSuccess: () => setReschedule(null) });
              }}
            >
              Reschedule
            </Button>
          </>
        }
      >
        <p className="muted small" style={{ margin: 0 }}>
          {reschedule?.note} · {reschedule?.subjectLabel}
        </p>
        <Input label="New due time" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} error={whenErr} hint={`Workspace timezone: ${session.workspace.timezone}`} />
      </Dialog>
    </>
  );
}
