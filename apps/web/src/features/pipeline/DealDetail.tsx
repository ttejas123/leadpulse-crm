import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { CURRENCIES, formatDate, formatDateTime, formatMoney, formatMoneyAsEntered, minorToMajorInput, originalAmount, parseMajorToMinor, relativeTime } from '@/lib/format';
import type { Deal, Stage } from '@/lib/types';
import { PageHead } from '@/app/AppShell';
import { useDirtyGuard, usePageTitle } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { Badge, Button, ConfirmDialog, EmptyState, ErrorState, Input, Select, Skeleton, Textarea, useToast } from '@/components/ui';
import { CompanyLink } from '@/components/CompanyLink';
import { FollowUpsPanel, NotesPanel, OwnerChip } from '../shared/SubjectPanels';
import { AttachmentsPanel } from '../shared/AttachmentsPanel';
import { CustomFieldsPanel } from '../shared/CustomFieldsPanel';
import { EmailButton } from '../shared/EmailComposer';
import { PaymentsPanel } from '../payments/PaymentsPage';
import { ClientPortalPanel } from '../portal/ClientPortalPanel';

export function DealDetail() {
  const { dealId = '' } = useParams();
  const { can } = useAuthed();
  const deal = useQuery({ queryKey: ['deal', dealId], queryFn: () => api.getDeal(dealId), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  const pipelines = useQuery({ queryKey: ['pipelines'], queryFn: () => api.listPipelines() });
  usePageTitle(deal.data?.title ?? 'Deal');

  if (deal.isLoading)
    return (
      <div className="stack">
        <Skeleton height={44} width={420} />
        <Skeleton height={260} />
      </div>
    );
  if (deal.isError) {
    if (deal.error instanceof ApiError && deal.error.status === 404)
      return <EmptyState icon="search" title="Deal not found" body="It may have been removed, or you don’t have access to it." action={<Link to="/app/pipelines" className="btn">Back to board</Link>} />;
    return <ErrorState error={deal.error} onRetry={() => deal.refetch()} />;
  }

  const d = deal.data!;
  const pipeline = pipelines.data?.find((p) => p.id === d.pipelineId);
  const stage = pipeline?.stages.find((s) => s.id === d.stageId);

  return (
    <>
      <PageHead
        title={d.title}
        subtitle={`${d.contactName}${d.company ? ' · ' + d.company : ''}`}
        actions={
          <>
            {can('deals.write') && <DealEmailButton deal={d} />}
            <Badge tone={d.status === 'won' ? 'success' : d.status === 'lost' ? 'danger' : 'gold'}>{stage?.label ?? d.status}</Badge>
            <Link to={`/app/pipelines/${d.pipelineId}`} className="btn">
              View board
            </Link>
          </>
        }
      />
      <div className="grid-2" style={{ gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)', alignItems: 'start' }}>
        <div className="stack">
          <DealEditor deal={d} canWrite={can('deals.write')} />
          {pipeline && <StageControl deal={d} stages={pipeline.stages} />}
          <DealCustomFields deal={d} />
          <NotesPanel subject={{ type: 'deal', id: d.id }} canWrite={can('deals.write')} ownerId={d.ownerId} label={d.title} clientName={d.contactName} />
        </div>
        <div className="stack">
          {d.status === 'won' && <PaymentsPanel dealId={d.id} dealTitle={d.title} />}
          <FollowUpsPanel subject={{ type: 'deal', id: d.id }} canWrite={can('deals.write')} />
          <ClientPortalPanel contactId={d.contactId} />
          <AttachmentsPanel subject={{ type: 'deal', id: d.id }} canWrite={can('deals.write')} />
          <History deal={d} stages={pipeline?.stages ?? []} />
        </div>
      </div>
    </>
  );
}

function DealEmailButton({ deal }: { deal: Deal }) {
  // The contact's email lives on the lead the deal came from, when there is one.
  const lead = useQuery({ queryKey: ['lead', deal.leadId], queryFn: () => api.getLead(deal.leadId!), enabled: !!deal.leadId, retry: false });
  return (
    <EmailButton
      ctx={{
        subject: { type: 'deal', id: deal.id },
        to: lead.data?.email,
        contactName: deal.contactName,
        company: deal.company,
        dealTitle: deal.title,
        // Emails always quote the real amount, never a display conversion.
        dealAmount: formatMoneyAsEntered(deal.amountMinor, deal.currency),
      }}
    />
  );
}

function DealCustomFields({ deal }: { deal: Deal }) {
  const { can } = useAuthed();
  const qc = useQueryClient();
  const toast = useToast();
  return (
    <CustomFieldsPanel
      entity="deal"
      values={deal.custom}
      canWrite={can('deals.write')}
      onSave={async (custom) => {
        try {
          const d = await api.updateDeal(deal.id, { custom, version: deal.version });
          qc.setQueryData(['deal', deal.id], d);
          qc.invalidateQueries({ queryKey: ['board'] });
          toast('Details saved');
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) qc.invalidateQueries({ queryKey: ['deal', deal.id] });
          throw e;
        }
      }}
    />
  );
}

function DealEditor({ deal, canWrite }: { deal: Deal; canWrite: boolean }) {
  const { can } = useAuthed();
  const { assignable } = useMembers();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const initial = { title: deal.title, amount: minorToMajorInput(deal.amountMinor), currency: deal.currency, expectedCloseDate: deal.expectedCloseDate ?? '', ownerId: deal.ownerId };
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState(false);
  const dirty = editing && JSON.stringify(form) !== JSON.stringify(initial);
  useDirtyGuard(dirty);

  useEffect(() => {
    if (!editing) setForm(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal, editing]);

  const save = useMutation({
    mutationFn: (amountMinor: number) =>
      api.updateDeal(deal.id, { title: form.title, amountMinor, currency: form.currency, expectedCloseDate: form.expectedCloseDate || null, ownerId: form.ownerId, version: deal.version }),
    onSuccess: (d) => {
      qc.setQueryData(['deal', deal.id], d);
      qc.invalidateQueries({ queryKey: ['board'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      setEditing(false);
      toast('Deal saved');
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      else if (e instanceof ApiError && e.fields) setErrors(e.fields);
      else toast(errorMessage(e), 'error');
    },
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!form.title.trim()) errs.title = 'Title is required';
    const minor = parseMajorToMinor(form.amount || '0');
    if (minor === null) errs.amountMinor = 'Enter a positive amount with up to 2 decimals';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    save.mutate(minor!);
  }

  if (!editing)
    return (
      <section className="card">
        <div className="row between" style={{ marginBottom: 20 }}>
          <div>
            <div className="card-title">Value</div>
            <div className="kpi-value" style={{ color: 'var(--accent-text)', marginTop: 8 }}>
              {formatMoney(deal.amountMinor, deal.currency)}
            </div>
            {originalAmount(deal.amountMinor, deal.currency) && (
              <div className="xs muted" style={{ marginTop: 4 }}>
                {originalAmount(deal.amountMinor, deal.currency)} as entered
              </div>
            )}
          </div>
          {canWrite && (
            <Button size="sm" onClick={() => setEditing(true)}>
              Edit
            </Button>
          )}
        </div>
        <dl className="dl">
          <dt>Contact</dt>
          <dd>
            {deal.leadId ? <Link to={`/app/leads/${deal.leadId}`}>{deal.contactName}</Link> : deal.contactName}
            {deal.company && (
              <span className="muted">
                {' · '}
                <CompanyLink name={deal.company} />
              </span>
            )}
          </dd>
          <dt>Owner</dt>
          <dd>
            <OwnerChip id={deal.ownerId} />
          </dd>
          <dt>Expected close</dt>
          <dd>{formatDate(deal.expectedCloseDate)}</dd>
          <dt>Currency</dt>
          <dd>{deal.currency}</dd>
          {deal.lossReason && (
            <>
              <dt>Loss reason</dt>
              <dd>{deal.lossReason}</dd>
            </>
          )}
          <dt>Last updated</dt>
          <dd>{relativeTime(deal.updatedAt)}</dd>
        </dl>
      </section>
    );

  return (
    <section className="card card-gold">
      <form className="stack" onSubmit={submit} noValidate>
        <h2 className="card-title">Edit deal</h2>
        {conflict && (
          <div className="alert alert-warning">
            This deal was changed elsewhere. Your edits were not saved.{' '}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                qc.invalidateQueries({ queryKey: ['deal', deal.id] });
                setConflict(false);
                setEditing(false);
              }}
            >
              Reload latest
            </button>
          </div>
        )}
        <Input label="Title" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} error={errors.title} />
        <div className="grid-2" style={{ gridTemplateColumns: '2fr 1fr', gap: 16 }}>
          <Input label="Amount" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} error={errors.amountMinor} />
          <Select label="Currency" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
            {[...new Set([deal.currency, ...CURRENCIES])].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
        </div>
        <div className="grid-2" style={{ gap: 16 }}>
          <Input label="Expected close" type="date" value={form.expectedCloseDate} onChange={(e) => setForm({ ...form, expectedCloseDate: e.target.value })} />
          <Select label="Owner" value={form.ownerId} onChange={(e) => setForm({ ...form, ownerId: e.target.value })} disabled={!can('leads.assign')}>
            {assignable.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!dirty}>
            Save changes
          </Button>
        </div>
      </form>
    </section>
  );
}

function StageControl({ deal, stages }: { deal: Deal; stages: Stage[] }) {
  const { can } = useAuthed();
  const qc = useQueryClient();
  const toast = useToast();
  const [target, setTarget] = useState<Stage | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const current = stages.find((s) => s.id === deal.stageId);
  const closed = current?.outcome !== 'open';
  const canMove = can('deals.write') && (!closed || can('deals.reopen'));

  const move = useMutation({
    mutationFn: (to: Stage) => api.moveDeal(deal.id, { stageId: to.id, version: deal.version, lossReason: to.outcome === 'lost' ? reason.trim() : undefined }),
    onSuccess: (d, to) => {
      qc.setQueryData(['deal', deal.id], d);
      qc.invalidateQueries({ queryKey: ['deal-history', deal.id] });
      qc.invalidateQueries({ queryKey: ['board'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast(`Moved to ${to.label}`);
      setTarget(null);
      setReason('');
    },
    onError: (e) => {
      setTarget(null);
      if (e instanceof ApiError && e.status === 409) toast('This deal changed elsewhere. Reloaded the latest version — please try again.', 'error');
      else toast(errorMessage(e), 'error');
      qc.invalidateQueries({ queryKey: ['deal', deal.id] });
    },
  });

  function choose(stageId: string) {
    const to = stages.find((s) => s.id === stageId);
    if (!to || to.id === deal.stageId) return;
    if (to.outcome !== 'open') {
      setTarget(to);
      setError('');
      setReason('');
    } else move.mutate(to);
  }

  return (
    <section className="card">
      <h2 className="card-title" style={{ marginBottom: 16 }}>
        Stage
      </h2>
      <div className="row-wrap" role="radiogroup" aria-label="Deal stage">
        {stages.map((s) => (
          <button
            key={s.id}
            role="radio"
            aria-checked={s.id === deal.stageId}
            className={`btn btn-sm ${s.id === deal.stageId ? 'btn-primary' : ''}`}
            disabled={!canMove || move.isPending}
            onClick={() => choose(s.id)}
          >
            {s.label}
          </button>
        ))}
      </div>
      {closed && !can('deals.reopen') && (
        <p className="xs muted" style={{ marginBottom: 0 }}>
          This deal is closed. Ask a manager to reopen it.
        </p>
      )}
      <ConfirmDialog
        open={!!target}
        onClose={() => setTarget(null)}
        title={target?.outcome === 'won' ? 'Mark deal as won?' : 'Mark deal as lost?'}
        confirmLabel={target?.outcome === 'won' ? 'Mark won' : 'Mark lost'}
        tone={target?.outcome === 'lost' ? 'danger' : 'primary'}
        loading={move.isPending}
        onConfirm={() => {
          if (target?.outcome === 'lost' && !reason.trim()) return setError('A loss reason is required');
          if (target) move.mutate(target);
        }}
        body={<>This records the outcome in the deal’s history. Reopening later requires a manager.</>}
      >
        {target?.outcome === 'lost' && <Textarea label="Loss reason" required value={reason} onChange={(e) => setReason(e.target.value)} error={error} maxLength={500} />}
      </ConfirmDialog>
    </section>
  );
}

function History({ deal, stages }: { deal: Deal; stages: Stage[] }) {
  const { session } = useAuthed();
  const { byId } = useMembers();
  const q = useQuery({ queryKey: ['deal-history', deal.id, deal.version], queryFn: () => api.getDealHistory(deal.id) });
  const label = (id?: string) => stages.find((s) => s.id === id)?.label ?? '—';
  return (
    <section className="card">
      <h2 className="card-title" style={{ marginBottom: 16 }}>
        Stage history
      </h2>
      {q.isLoading ? (
        <Skeleton height={60} />
      ) : q.isError ? (
        <p className="field-error">{errorMessage(q.error)}</p>
      ) : (
        <ul className="timeline">
          {q.data!.map((h) => (
            <li key={h.id}>
              <div>{h.fromStageId ? <>{label(h.fromStageId)} → <strong>{label(h.toStageId)}</strong></> : <>Created in <strong>{label(h.toStageId)}</strong></>}</div>
              <time dateTime={h.changedAt}>
                {byId(h.actorId)?.name ?? 'Former member'} · {formatDateTime(h.changedAt, session.user.timezone)} · v{h.dealVersion}
              </time>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
