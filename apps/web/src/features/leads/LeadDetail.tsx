import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LEAD_TRANSITIONS, updateLeadSchema, zodFieldErrors } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { CURRENCIES, formatDate, LEAD_SOURCES, parseMajorToMinor, relativeTime } from '@/lib/format';
import type { Lead, LeadStatus } from '@/lib/types';
import { PageHead } from '@/app/AppShell';
import { useDirtyGuard, usePageTitle } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { Avatar, Badge, Button, Dialog, EmptyState, ErrorState, Input, Select, Skeleton, Textarea, useToast } from '@/components/ui';
import { CompanyLink } from '@/components/CompanyLink';
import { FollowUpsPanel, NotesPanel, OwnerChip } from '../shared/SubjectPanels';
import { AttachmentsPanel } from '../shared/AttachmentsPanel';
import { ClientPortalPanel } from '../portal/ClientPortalPanel';
import { CustomFieldsPanel } from '../shared/CustomFieldsPanel';
import { EmailButton } from '../shared/EmailComposer';
import { STATUS_TONE } from './LeadsPage';
import { ScoreCard } from './LeadScore';

export function LeadDetail() {
  const { leadId = '' } = useParams();
  const { can } = useAuthed();
  const q = useQuery({ queryKey: ['lead', leadId], queryFn: () => api.getLead(leadId), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  usePageTitle(q.data?.name ?? 'Lead');

  if (q.isLoading)
    return (
      <div className="stack">
        <Skeleton height={44} width={320} />
        <Skeleton height={240} />
      </div>
    );
  if (q.isError) {
    if (q.error instanceof ApiError && q.error.status === 404)
      return <EmptyState icon="search" title="Lead not found" body="It may have been removed, or it isn’t assigned to you." action={<Link to="/app/leads" className="btn">Back to leads</Link>} />;
    return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  }
  const lead = q.data!;
  const canWrite = can('leads.write') && lead.status !== 'converted';

  return (
    <>
      <PageHead
        title={lead.name}
        subtitle={[lead.company, lead.source && `Source: ${lead.source}`].filter(Boolean).join(' · ')}
        actions={<LeadActions lead={lead} />}
      />
      <div className="grid-2" style={{ gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)', alignItems: 'start' }}>
        <div className="stack">
          <LeadProfile lead={lead} canWrite={can('leads.write')} />
          <LeadCustomFields lead={lead} />
          <NotesPanel subject={{ type: 'lead', id: lead.id }} canWrite={can('leads.write')} ownerId={lead.ownerId} label={`${lead.name}${lead.company ? ' · ' + lead.company : ''}`} clientName={lead.name} />
        </div>
        <div className="stack">
          <ScoreCard score={lead.score} />
          <section className="card">
            <h2 className="card-title" style={{ marginBottom: 16 }}>
              Status
            </h2>
            <div className="row-wrap" style={{ marginBottom: 12 }}>
              <Badge tone={STATUS_TONE[lead.status]}>{lead.status}</Badge>
              {lead.disqualifyReason && <span className="small muted">Reason: {lead.disqualifyReason}</span>}
            </div>
            {lead.convertedDealId ? (
              <div className="alert alert-success">
                Converted to a deal. <Link to={`/app/deals/${lead.convertedDealId}`}>Open the deal →</Link>
              </div>
            ) : (
              canWrite && <StatusControl lead={lead} />
            )}
          </section>
          <FollowUpsPanel subject={{ type: 'lead', id: lead.id }} canWrite={can('leads.write')} />
          <ClientPortalPanel contactId={lead.contactId} />
          <AttachmentsPanel subject={{ type: 'lead', id: lead.id }} canWrite={can('deals.write')} />
        </div>
      </div>
    </>
  );
}

function LeadCustomFields({ lead }: { lead: Lead }) {
  const { can } = useAuthed();
  const qc = useQueryClient();
  const toast = useToast();
  return (
    <CustomFieldsPanel
      entity="lead"
      values={lead.custom}
      canWrite={can('leads.write')}
      onSave={async (custom) => {
        try {
          const l = await api.updateLead(lead.id, { custom, version: lead.version });
          qc.setQueryData(['lead', lead.id], l);
          qc.invalidateQueries({ queryKey: ['leads'] });
          toast('Details saved');
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) qc.invalidateQueries({ queryKey: ['lead', lead.id] });
          throw e;
        }
      }}
    />
  );
}

function LeadActions({ lead }: { lead: Lead }) {
  const { can } = useAuthed();
  const [convert, setConvert] = useState(false);
  const email = <EmailButton ctx={{ subject: { type: 'lead', id: lead.id }, to: lead.email, contactName: lead.name, company: lead.company }} disabled={!lead.email} />;
  if (lead.convertedDealId)
    return (
      <>
        {can('leads.write') && email}
        <Link to={`/app/deals/${lead.convertedDealId}`} className="btn">
          View deal
        </Link>
      </>
    );
  return (
    <>
      {can('leads.write') && email}
      {can('deals.write') && (
        <Button
          variant="primary"
          disabled={lead.status !== 'qualified'}
          title={lead.status !== 'qualified' ? 'Qualify the lead before converting it' : undefined}
          onClick={() => setConvert(true)}
        >
          Convert to deal
        </Button>
      )}
      <ConvertDialog lead={lead} open={convert} onClose={() => setConvert(false)} />
    </>
  );
}

function LeadProfile({ lead, canWrite }: { lead: Lead; canWrite: boolean }) {
  const { can } = useAuthed();
  const { assignable } = useMembers();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const initial = { name: lead.name, email: lead.email ?? '', phone: lead.phone ?? '', company: lead.company ?? '', source: lead.source ?? '', ownerId: lead.ownerId, nextAction: lead.nextAction ?? '' };
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState(false);
  const dirty = editing && JSON.stringify(form) !== JSON.stringify(initial);
  useDirtyGuard(dirty);

  useEffect(() => {
    if (!editing) setForm(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead, editing]);

  const save = useMutation({
    mutationFn: () => api.updateLead(lead.id, { ...form, version: lead.version }),
    onSuccess: (l) => {
      qc.setQueryData(['lead', lead.id], l);
      qc.invalidateQueries({ queryKey: ['leads'] });
      setEditing(false);
      setConflict(false);
      toast('Lead saved');
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      else if (e instanceof ApiError && e.fields) setErrors(e.fields);
      else toast(errorMessage(e), 'error');
    },
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = updateLeadSchema.safeParse({ ...form, version: lead.version });
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    setErrors({});
    save.mutate();
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  if (!editing)
    return (
      <section className="card">
        <div className="row between" style={{ marginBottom: 20 }}>
          <div className="row">
            <Avatar name={lead.name} large />
            <div>
              <div className="display" style={{ fontSize: 26 }}>
                {lead.name}
              </div>
              <div className="small muted">{lead.company ? <CompanyLink name={lead.company} /> : 'No company'}</div>
            </div>
          </div>
          {canWrite && (
            <Button size="sm" onClick={() => setEditing(true)}>
              Edit
            </Button>
          )}
        </div>
        <dl className="dl">
          <dt>Email</dt>
          <dd>{lead.email ? <a href={`mailto:${lead.email}`}>{lead.email}</a> : '—'}</dd>
          <dt>Phone</dt>
          <dd>{lead.phone ? <a href={`tel:${lead.phone.replace(/\s/g, '')}`}>{lead.phone}</a> : '—'}</dd>
          <dt>Owner</dt>
          <dd>
            <OwnerChip id={lead.ownerId} />
          </dd>
          <dt>Source</dt>
          <dd>{lead.source ?? '—'}</dd>
          <dt>Last contact</dt>
          <dd>{relativeTime(lead.lastContactAt)}</dd>
          <dt>Next action</dt>
          <dd>{lead.nextAction ?? '—'}</dd>
          <dt>Created</dt>
          <dd>{formatDate(lead.createdAt)}</dd>
        </dl>
      </section>
    );

  return (
    <section className="card card-gold">
      <form className="stack" onSubmit={submit} noValidate>
        <h2 className="card-title">Edit contact</h2>
        {conflict && (
          <div className="alert alert-warning">
            Someone else changed this lead. Your edits were not saved.{' '}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                qc.invalidateQueries({ queryKey: ['lead', lead.id] });
                setConflict(false);
                setEditing(false);
              }}
            >
              Reload latest
            </button>
          </div>
        )}
        <Input label="Contact name" required value={form.name} onChange={set('name')} error={errors.name} />
        <Input label="Email" type="email" value={form.email} onChange={set('email')} error={errors.email} />
        <div className="grid-2" style={{ gap: 16 }}>
          <Input label="Phone" value={form.phone} onChange={set('phone')} />
          <Input label="Company" value={form.company} onChange={set('company')} />
        </div>
        <div className="grid-2" style={{ gap: 16 }}>
          <Select label="Source" value={form.source} onChange={set('source')}>
            <option value="">—</option>
            {LEAD_SOURCES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
          <Select label="Owner" value={form.ownerId} onChange={set('ownerId')} error={errors.ownerId} disabled={!can('leads.assign')} hint={!can('leads.assign') ? 'Only managers can reassign.' : undefined}>
            {assignable.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </div>
        <Input label="Next action" value={form.nextAction} onChange={set('nextAction')} />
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

function StatusControl({ lead }: { lead: Lead }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [target, setTarget] = useState<LeadStatus | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const options = LEAD_TRANSITIONS[lead.status];

  const change = useMutation({
    mutationFn: (status: LeadStatus) => api.updateLead(lead.id, { status, version: lead.version, disqualifyReason: status === 'disqualified' ? reason : undefined }),
    onSuccess: (l) => {
      qc.setQueryData(['lead', lead.id], l);
      qc.invalidateQueries({ queryKey: ['leads'] });
      toast(`Status changed to ${l.status}`);
      setTarget(null);
      setReason('');
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) {
        toast('This lead changed elsewhere — reloaded the latest version.', 'error');
        qc.invalidateQueries({ queryKey: ['lead', lead.id] });
        setTarget(null);
      } else setError(e instanceof ApiError && e.fields ? Object.values(e.fields)[0] : errorMessage(e));
    },
  });

  if (!options.length) return null;
  return (
    <>
      <div className="row-wrap">
        <span className="xs muted">Move to:</span>
        {options.map((s) => (
          <Button key={s} size="sm" variant={s === 'disqualified' ? 'danger' : 'secondary'} loading={change.isPending && change.variables === s} onClick={() => (s === 'disqualified' ? setTarget(s) : change.mutate(s))}>
            {s[0].toUpperCase() + s.slice(1)}
          </Button>
        ))}
      </div>
      <Dialog
        open={target === 'disqualified'}
        onClose={() => setTarget(null)}
        title="Disqualify lead"
        footer={
          <>
            <Button variant="ghost" onClick={() => setTarget(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={change.isPending} onClick={() => (reason.trim() ? change.mutate('disqualified') : setError('Give a reason for disqualifying'))}>
              Disqualify
            </Button>
          </>
        }
      >
        <p className="muted" style={{ margin: 0 }}>
          The lead stays in your directory and can be reopened later.
        </p>
        <Textarea label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} error={error} maxLength={500} />
      </Dialog>
    </>
  );
}

function ConvertDialog({ lead, open, onClose }: { lead: Lead; open: boolean; onClose: () => void }) {
  const { session } = useAuthed();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const pipelines = useQuery({ queryKey: ['pipelines'], queryFn: () => api.listPipelines(), enabled: open });
  const [form, setForm] = useState({ title: `${lead.company ?? lead.name} — new deal`, amount: '', currency: session.workspace.defaultCurrency, pipelineId: '', stageId: '', expectedCloseDate: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const pipeline = pipelines.data?.find((p) => p.id === form.pipelineId) ?? pipelines.data?.[0];
  const openStages = pipeline?.stages.filter((s) => s.outcome === 'open') ?? [];

  const convert = useMutation({
    mutationFn: (amountMinor: number) =>
      api.convertLead(lead.id, {
        title: form.title.trim(),
        amountMinor,
        currency: form.currency,
        pipelineId: pipeline!.id,
        stageId: form.stageId || openStages[0]!.id,
        expectedCloseDate: form.expectedCloseDate || undefined,
      }),
    onSuccess: (deal) => {
      qc.invalidateQueries();
      toast('Lead converted — deal created');
      nav(`/app/deals/${deal.id}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.fields) setErrors(e.fields);
      toast(errorMessage(e), 'error');
    },
  });

  function submit() {
    const errs: Record<string, string> = {};
    if (!form.title.trim()) errs.title = 'Title is required';
    const minor = parseMajorToMinor(form.amount || '0');
    if (minor === null) errs.amountMinor = 'Enter a positive amount with up to 2 decimals';
    if (!pipeline || !openStages.length) errs.stageId = 'No open stage available';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    convert.mutate(minor!);
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Convert to deal"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={convert.isPending} onClick={submit}>
            Create deal
          </Button>
        </>
      }
    >
      <p className="muted small" style={{ margin: 0 }}>
        Creates one deal for {lead.name}, owned by the lead’s owner. A lead can only be converted once.
      </p>
      <Input label="Deal title" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} error={errors.title} />
      <div className="grid-2" style={{ gridTemplateColumns: '2fr 1fr', gap: 16 }}>
        <Input label="Amount" inputMode="decimal" placeholder="0.00" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} error={errors.amountMinor} />
        <Select label="Currency" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
          {CURRENCIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </Select>
      </div>
      <div className="grid-2" style={{ gap: 16 }}>
        <Select label="Stage" value={form.stageId || openStages[0]?.id || ''} onChange={(e) => setForm({ ...form, stageId: e.target.value })} error={errors.stageId}>
          {openStages.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </Select>
        <Input label="Expected close" type="date" value={form.expectedCloseDate} onChange={(e) => setForm({ ...form, expectedCloseDate: e.target.value })} />
      </div>
    </Dialog>
  );
}
