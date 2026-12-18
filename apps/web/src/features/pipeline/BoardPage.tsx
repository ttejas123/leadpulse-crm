import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createDealSchema, totalsByCurrency, zodFieldErrors } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { CURRENCIES, formatDate, formatMoney, moneyLines, parseMajorToMinor } from '@/lib/format';
import type { Deal, Pipeline, Stage } from '@/lib/types';
import { exportDeals } from '@/lib/exports';
import { ExportMenu } from '@/components/ExportMenu';
import { PageHead } from '@/app/AppShell';
import { usePageTitle } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { Avatar, Badge, Button, ConfirmDialog, Drawer, EmptyState, ErrorState, Input, Kbd, Select, Skeleton, Textarea, useToast } from '@/components/ui';
import { Icon } from '@/components/Icon';

type Board = { pipeline: Pipeline; deals: Deal[] };

/** `/app/pipelines` → the workspace's first (default) pipeline, keeping any query string. */
export function PipelineIndex() {
  const q = useQuery({ queryKey: ['pipelines'], queryFn: () => api.listPipelines() });
  const [params] = useSearchParams();
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (q.data && !q.data.length) return <EmptyState icon="board" title="No pipelines yet" body="Ask a manager to create one in Settings → Pipelines." />;
  if (!q.data) return <Skeleton height={320} />;
  const qs = params.toString();
  return <Navigate to={`/app/pipelines/${q.data[0].id}${qs ? `?${qs}` : ''}`} replace />;
}
type PendingMove = { deal: Deal; to: Stage };

export function BoardPage() {
  const { pipelineId = '' } = useParams();
  const { session, can } = useAuthed();
  const { assignable, byId, members } = useMembers();
  const [params, setParams] = useSearchParams();
  const ownerId = params.get('owner') ?? '';
  const [exporting, setExporting] = useState(false);
  const view = params.get('view') === 'list' ? 'list' : 'board';
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const key = ['board', pipelineId, ownerId];
  const board = useQuery({ queryKey: key, queryFn: () => api.getBoard(pipelineId, { ownerId: ownerId || undefined }) });
  const pipelines = useQuery({ queryKey: ['pipelines'], queryFn: () => api.listPipelines() });
  usePageTitle(board.data?.pipeline.name ?? 'Deals board');

  const [dragId, setDragId] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ dealId: string; stageIdx: number } | null>(null);
  const [pending, setPending] = useState<PendingMove | null>(null);
  const [lossReason, setLossReason] = useState('');
  const [lossError, setLossError] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [announce, setAnnounce] = useState('');
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const stages = useMemo(() => board.data?.pipeline.stages ?? [], [board.data]);

  const move = useMutation({
    mutationFn: ({ deal, to, reason }: { deal: Deal; to: Stage; reason?: string }) => api.moveDeal(deal.id, { stageId: to.id, version: deal.version, lossReason: reason }),
    onMutate: async ({ deal, to }) => {
      setSavingId(deal.id);
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Board>(key);
      // Optimistic move — reversible, rolled back on failure.
      qc.setQueryData<Board>(key, (b) => b && { ...b, deals: b.deals.map((d) => (d.id === deal.id ? { ...d, stageId: to.id } : d)) });
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      if (e instanceof ApiError && e.status === 409) {
        toast('This deal was changed elsewhere, so your move was not applied. The board has been refreshed.', 'error');
      } else toast(errorMessage(e), 'error');
      qc.invalidateQueries({ queryKey: key });
    },
    onSuccess: (deal, { to }) => {
      qc.setQueryData<Board>(key, (b) => b && { ...b, deals: b.deals.map((d) => (d.id === deal.id ? deal : d)) });
      setAnnounce(`${deal.title} moved to ${to.label}`);
      toast(to.outcome === 'won' ? `Won — ${deal.title}` : to.outcome === 'lost' ? `Marked lost — ${deal.title}` : `Moved to ${to.label}`);
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['deal', deal.id] });
      qc.invalidateQueries({ queryKey: ['deal-history', deal.id] });
    },
    onSettled: () => setSavingId(null),
  });

  function requestMove(deal: Deal, to: Stage) {
    if (deal.stageId === to.id) return;
    const from = stages.find((s) => s.id === deal.stageId);
    if (from && from.outcome !== 'open' && !can('deals.reopen')) {
      toast('Only managers can reopen a closed deal.', 'error');
      return;
    }
    if (to.outcome !== 'open') {
      setLossReason('');
      setLossError('');
      setPending({ deal, to });
      return;
    }
    move.mutate({ deal, to });
  }

  function confirmPending() {
    if (!pending) return;
    if (pending.to.outcome === 'lost' && !lossReason.trim()) return setLossError('A loss reason is required');
    move.mutate({ deal: pending.deal, to: pending.to, reason: pending.to.outcome === 'lost' ? lossReason.trim() : undefined });
    setPending(null);
  }

  // Keyboard move: Space picks up / drops, ←/→ chooses a stage, Esc cancels.
  function onCardKey(e: React.KeyboardEvent, deal: Deal) {
    const idx = stages.findIndex((s) => s.id === deal.stageId);
    if (e.key === 'Enter' && !picked) {
      nav(`/app/deals/${deal.id}`);
      return;
    }
    if (e.key === ' ') {
      e.preventDefault();
      if (!can('deals.write')) return;
      if (!picked) {
        setPicked({ dealId: deal.id, stageIdx: idx });
        setAnnounce(`Picked up ${deal.title}. Use left and right arrows to choose a stage, Space to drop, Escape to cancel.`);
      } else {
        const to = stages[picked.stageIdx];
        setPicked(null);
        if (to && to.id !== deal.stageId) requestMove(deal, to);
        else setAnnounce('Move cancelled.');
      }
      return;
    }
    if (picked && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      const next = Math.max(0, Math.min(stages.length - 1, picked.stageIdx + (e.key === 'ArrowRight' ? 1 : -1)));
      setPicked({ ...picked, stageIdx: next });
      setAnnounce(`Over ${stages[next].label}`);
    }
    if (e.key === 'Escape' && picked) {
      setPicked(null);
      setAnnounce('Move cancelled.');
    }
  }

  useEffect(() => {
    if (!savingId) return;
    const el = cardRefs.current[savingId];
    if (el && document.activeElement !== el && !pending) el.focus({ preventScroll: true });
  }, [board.data, savingId, pending]);

  const setParam = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    setParams(p, { replace: true });
  };

  if (board.isError) {
    if (board.error instanceof ApiError && board.error.status === 404)
      return <EmptyState icon="board" title="Pipeline not found" body="It may have been deleted." action={<Link className="btn" to="/app/dashboard">Back to dashboard</Link>} />;
    return <ErrorState error={board.error} onRetry={() => board.refetch()} />;
  }

  const deals = board.data?.deals ?? [];

  return (
    <>
      <PageHead
        title={board.data?.pipeline.name ?? 'Deals board'}
        subtitle={session.role === 'rep' ? 'Your deals. Drag a card, or focus it and press Space to move it with the arrow keys.' : 'Team pipeline. Drag a card, or focus it and press Space to move it.'}
        actions={
          <>
            {(pipelines.data?.length ?? 0) > 1 && (
              <select className="select" style={{ width: 180 }} aria-label="Pipeline" value={pipelineId} onChange={(e) => nav(`/app/pipelines/${e.target.value}`)}>
                {pipelines.data!.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
            {session.role !== 'rep' && (
              <select className="select" style={{ width: 170 }} aria-label="Owner" value={ownerId} onChange={(e) => setParam('owner', e.target.value)}>
                <option value="">All owners</option>
                {assignable.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            )}
            <div className="row" role="group" aria-label="View" style={{ gap: 4 }}>
              <Button size="sm" variant={view === 'board' ? 'secondary' : 'ghost'} aria-pressed={view === 'board'} icon="board" onClick={() => setParam('view', '')}>
                Board
              </Button>
              <Button size="sm" variant={view === 'list' ? 'secondary' : 'ghost'} aria-pressed={view === 'list'} icon="list" onClick={() => setParam('view', 'list')}>
                List
              </Button>
            </div>
            <ExportMenu
              loading={exporting}
              disabled={!board.data || board.data.deals.length === 0}
              title="Download these deals"
              onExport={async (format) => {
                setExporting(true);
                try {
                  const n = await exportDeals(pipelineId, ownerId || undefined, members, format);
                  toast(`Exported ${n} deal${n === 1 ? '' : 's'}`);
                } catch (e) {
                  toast(errorMessage(e), 'error');
                } finally {
                  setExporting(false);
                }
              }}
            />
            {can('deals.write') && (
              <Button variant="primary" icon="plus" onClick={() => setAddOpen(true)}>
                Add deal
              </Button>
            )}
          </>
        }
      />

      <div className="sr-only" aria-live="assertive">
        {announce}
      </div>

      {board.isLoading ? (
        <div className="board">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="column">
              <Skeleton height={36} />
              <Skeleton height={110} />
              <Skeleton height={110} />
            </div>
          ))}
        </div>
      ) : view === 'list' ? (
        <DealList deals={deals} stages={stages} />
      ) : (
        <>
          {deals.length === 0 && (
            <div className="alert alert-gold" style={{ marginBottom: 16 }}>
              No deals yet. Convert a qualified lead or use “Add deal”.
            </div>
          )}
          <div className="board" role="list" aria-label="Pipeline stages">
            {stages.map((stage, sIdx) => {
              const inStage = deals.filter((d) => d.stageId === stage.id);
              const totals = moneyLines(totalsByCurrency(inStage));
              const isTarget = overStage === stage.id || (picked && picked.stageIdx === sIdx);
              return (
                <section
                  key={stage.id}
                  role="listitem"
                  aria-label={`${stage.label}, ${inStage.length} deals`}
                  className={`column ${isTarget ? 'drop-target' : ''}`}
                  onDragOver={(e) => {
                    if (!dragId) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    setOverStage(stage.id);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) setOverStage(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const deal = deals.find((d) => d.id === e.dataTransfer.getData('text/deal-id'));
                    setOverStage(null);
                    setDragId(null);
                    if (deal) requestMove(deal, stage);
                  }}
                >
                  <div className="column-head">
                    <h2>
                      {stage.label} <span className="count">{inStage.length}</span>
                      {stage.outcome !== 'open' && <Badge tone={stage.outcome === 'won' ? 'success' : 'danger'} plain>{stage.outcome}</Badge>}
                    </h2>
                    <span className="xs muted num">{totals.join(' · ')}</span>
                  </div>
                  {inStage.map((deal) => (
                    <div
                      key={deal.id}
                      ref={(el) => {
                        cardRefs.current[deal.id] = el;
                      }}
                      className={`deal-card ${dragId === deal.id ? 'dragging' : ''} ${picked?.dealId === deal.id ? 'picked' : ''} ${savingId === deal.id ? 'saving' : ''}`}
                      tabIndex={0}
                      role="button"
                      aria-roledescription="draggable deal"
                      aria-label={`${deal.title}, ${formatMoney(deal.amountMinor, deal.currency)}, owner ${byId(deal.ownerId)?.name ?? 'unknown'}${deal.expectedCloseDate ? `, closes ${formatDate(deal.expectedCloseDate)}` : ''}. Press Enter to open, Space to move.`}
                      draggable={can('deals.write') && savingId !== deal.id}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/deal-id', deal.id);
                        e.dataTransfer.effectAllowed = 'move';
                        setDragId(deal.id);
                      }}
                      onDragEnd={() => {
                        setDragId(null);
                        setOverStage(null);
                      }}
                      onKeyDown={(e) => onCardKey(e, deal)}
                      onClick={() => !picked && nav(`/app/deals/${deal.id}`)}
                      onBlur={() => picked?.dealId === deal.id && setPicked(null)}
                    >
                      <span className="title">{deal.title}</span>
                      <span className="xs muted">{deal.company ?? deal.contactName}</span>
                      <span className="amount">{formatMoney(deal.amountMinor, deal.currency)}</span>
                      <span className="meta">
                        <span className="row" style={{ gap: 6 }}>
                          {byId(deal.ownerId) && <Avatar name={byId(deal.ownerId)!.name} />}
                        </span>
                        <span>
                          {deal.status === 'won' ? (
                            <span style={{ color: 'var(--success)' }}>● Won</span>
                          ) : deal.status === 'lost' ? (
                            <span style={{ color: 'var(--danger)' }}>● Lost</span>
                          ) : (
                            <span className="row" style={{ gap: 4 }}>
                              <Icon name="clock" size={12} />
                              {formatDate(deal.expectedCloseDate)}
                            </span>
                          )}
                        </span>
                      </span>
                    </div>
                  ))}
                  {inStage.length === 0 && (
                    <div className="xs muted" style={{ textAlign: 'center', padding: '24px 8px', border: '1px dashed var(--line)', borderRadius: 10 }}>
                      Drop deals here
                    </div>
                  )}
                </section>
              );
            })}
          </div>
          <p className="xs muted" style={{ marginTop: 8 }}>
            Keyboard: <Kbd>Tab</Kbd> to a card · <Kbd>Space</Kbd> pick up · <Kbd>←</Kbd> <Kbd>→</Kbd> choose stage · <Kbd>Space</Kbd> drop · <Kbd>Esc</Kbd> cancel · <Kbd>Enter</Kbd> open
          </p>
        </>
      )}

      <ConfirmDialog
        open={!!pending}
        onClose={() => setPending(null)}
        title={pending?.to.outcome === 'won' ? 'Mark deal as won?' : 'Mark deal as lost?'}
        confirmLabel={pending?.to.outcome === 'won' ? 'Mark won' : 'Mark lost'}
        tone={pending?.to.outcome === 'lost' ? 'danger' : 'primary'}
        onConfirm={confirmPending}
        body={
          pending && (
            <>
              <strong style={{ color: 'var(--text)' }}>{pending.deal.title}</strong> · {formatMoney(pending.deal.amountMinor, pending.deal.currency)}
              <br />
              Closing a deal records the outcome in its history. Reopening later requires a manager.
            </>
          )
        }
      >
        {pending?.to.outcome === 'lost' && <Textarea label="Loss reason" required value={lossReason} onChange={(e) => setLossReason(e.target.value)} error={lossError} maxLength={500} />}
      </ConfirmDialog>

      {board.data && <AddDealDrawer open={addOpen} onClose={() => setAddOpen(false)} pipeline={board.data.pipeline} />}
    </>
  );
}

function DealList({ deals, stages }: { deals: Deal[]; stages: Stage[] }) {
  const { byId } = useMembers();
  if (!deals.length) return <EmptyState icon="board" title="No deals" body="Nothing matches this view yet." />;
  const stageLabel = (id: string) => stages.find((s) => s.id === id)?.label ?? '—';
  const sorted = [...deals].sort((a, b) => stages.findIndex((s) => s.id === a.stageId) - stages.findIndex((s) => s.id === b.stageId));
  return (
    <div className="table-wrap">
      <table className="table">
        <caption className="sr-only">Deals</caption>
        <thead>
          <tr>
            <th scope="col">Deal</th>
            <th scope="col">Company</th>
            <th scope="col">Stage</th>
            <th scope="col" style={{ textAlign: 'right' }}>
              Amount
            </th>
            <th scope="col">Owner</th>
            <th scope="col">Expected close</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((d) => (
            <tr key={d.id}>
              <td>
                <Link className="cell-primary" to={`/app/deals/${d.id}`}>
                  {d.title}
                </Link>
              </td>
              <td>{d.company ?? d.contactName}</td>
              <td>
                <Badge tone={d.status === 'won' ? 'success' : d.status === 'lost' ? 'danger' : 'default'}>{stageLabel(d.stageId)}</Badge>
              </td>
              <td className="num" style={{ textAlign: 'right' }}>
                {formatMoney(d.amountMinor, d.currency)}
              </td>
              <td>{byId(d.ownerId)?.name ?? '—'}</td>
              <td className="muted">{formatDate(d.expectedCloseDate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AddDealDrawer({ open, onClose, pipeline }: { open: boolean; onClose: () => void; pipeline: Pipeline }) {
  const { session, can } = useAuthed();
  const { assignable } = useMembers();
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const openStages = pipeline.stages.filter((s) => s.outcome === 'open');
  const contacts = useQuery({ queryKey: ['leads', 'all-for-picker'], queryFn: () => api.listLeads({ limit: 200 }), enabled: open });
  const blank = { title: '', contactId: '', stageId: openStages[0]?.id ?? '', ownerId: session.user.id, amount: '', currency: session.workspace.defaultCurrency, expectedCloseDate: '' };
  const [form, setForm] = useState(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (open) {
      setForm(blank);
      setErrors({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const create = useMutation({
    mutationFn: (input: Parameters<typeof api.createDeal>[0]) => api.createDeal(input),
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ['board'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast('Deal created');
      onClose();
      nav(`/app/deals/${d.id}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.fields) setErrors(e.fields);
      else toast(errorMessage(e), 'error');
    },
  });

  function submit(e?: FormEvent) {
    e?.preventDefault();
    const amountMinor = parseMajorToMinor(form.amount || '0');
    if (amountMinor === null) return setErrors({ amountMinor: 'Enter a positive amount with up to 2 decimals' });
    const parsed = createDealSchema.safeParse({
      title: form.title,
      contactId: form.contactId,
      pipelineId: pipeline.id,
      stageId: form.stageId,
      ownerId: form.ownerId,
      amountMinor,
      currency: form.currency,
      expectedCloseDate: form.expectedCloseDate || undefined,
    });
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    setErrors({});
    create.mutate(parsed.data);
  }

  const leads = contacts.data?.data.filter((l) => l.status !== 'disqualified') ?? [];

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Add deal"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={create.isPending} onClick={() => submit()}>
            Create deal
          </Button>
        </>
      }
    >
      <form className="stack" onSubmit={submit} noValidate>
        <Input label="Title" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} error={errors.title} autoFocus />
        <Select label="Contact" required value={form.contactId} onChange={(e) => setForm({ ...form, contactId: e.target.value })} error={errors.contactId} hint={contacts.isLoading ? 'Loading contacts…' : undefined}>
          <option value="">Choose a contact…</option>
          {leads.map((l) => (
            <option key={l.contactId} value={l.contactId}>
              {l.name}
              {l.company ? ` · ${l.company}` : ''}
            </option>
          ))}
        </Select>
        <div className="grid-2" style={{ gridTemplateColumns: '2fr 1fr', gap: 16 }}>
          <Input label="Amount" inputMode="decimal" placeholder="0.00" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} error={errors.amountMinor} />
          <Select label="Currency" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} error={errors.currency}>
            {CURRENCIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
        </div>
        <div className="grid-2" style={{ gap: 16 }}>
          <Select label="Stage" required value={form.stageId} onChange={(e) => setForm({ ...form, stageId: e.target.value })} error={errors.stageId}>
            {openStages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </Select>
          <Input label="Expected close" type="date" value={form.expectedCloseDate} onChange={(e) => setForm({ ...form, expectedCloseDate: e.target.value })} error={errors.expectedCloseDate} />
        </div>
        <Select label="Owner" value={form.ownerId} onChange={(e) => setForm({ ...form, ownerId: e.target.value })} disabled={!can('leads.assign')} error={errors.ownerId}>
          {(can('leads.assign') ? assignable : assignable.filter((m) => m.id === session.user.id)).map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
        <button type="submit" hidden />
      </form>
    </Drawer>
  );
}
