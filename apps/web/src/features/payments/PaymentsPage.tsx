import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  MAX_INSTALLMENTS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  PAYMENT_STATE_LABEL,
  addDays,
  canManagePayments,
  planProblem,
  scheduleDates,
  splitEvenly,
  type Installment,
  type PaymentListFilter,
  type PaymentMethod,
  type PaymentRow,
  type PaymentState,
  type PaymentSummary,
  type PlanInterval,
} from '@leadpulse/contracts';
import { api, type DealPayments } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { dayKey, formatDate, formatMoney, minorToMajorInput, moneyLines, parseMajorToMinor, totalsNote } from '@/lib/format';
import { PageHead } from '@/app/AppShell';
import { usePageTitle } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, ErrorState, Input, Select, Skeleton, Tabs, useToast } from '@/components/ui';
import { Icon } from '@/components/Icon';

const STATE_TONE: Record<PaymentState, 'success' | 'danger' | 'warning' | 'info' | 'default'> = {
  paid: 'success',
  overdue: 'danger',
  due_soon: 'warning',
  on_track: 'info',
  not_planned: 'default',
};

const fieldError = (e: unknown) => (e instanceof ApiError && e.fields ? Object.values(e.fields)[0] : errorMessage(e));

function useToday() {
  const { session } = useAuthed();
  return dayKey(new Date(), session.workspace.timezone);
}

/** Can this person open payments at all? (Accounts team, managers, owners; reps for their own deals.) */
export function useCanSeePayments() {
  const { session } = useAuthed();
  return canManagePayments({ role: session.role, accountsTeam: session.accountsTeam }) || session.role === 'rep';
}

// ============================================================================ deal panel

/** Payments on one deal: progress, instalments, record a receipt, change the plan. */
export function PaymentsPanel({ dealId, dealTitle, compact }: { dealId: string; dealTitle: string; compact?: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const today = useToday();
  const { byId } = useMembers();
  const key = ['payments', dealId];
  const q = useQuery({ queryKey: key, queryFn: () => api.getDealPayments(dealId) });
  const [planOpen, setPlanOpen] = useState(false);
  const [receiving, setReceiving] = useState<Installment | null>(null);
  const [undoing, setUndoing] = useState<Installment | null>(null);

  const refresh = (data: DealPayments) => {
    qc.setQueryData(key, data);
    qc.invalidateQueries({ queryKey: ['payments-list'] });
    qc.invalidateQueries({ queryKey: ['notifications'] });
  };

  const undo = useMutation({
    mutationFn: (i: Installment) => api.undoPayment(i.id),
    onSuccess: (data) => {
      refresh(data);
      setUndoing(null);
      toast('Marked as not received');
    },
    onError: (e) => {
      setUndoing(null);
      toast(errorMessage(e), 'error');
    },
  });

  const head = (
    <div className="row between" style={{ marginBottom: 12 }}>
      <h2 id={`pay-${dealId}`} className="card-title">
        Payments
      </h2>
      {q.data?.canManage && q.data.dealStatus === 'won' && q.data.summary.outstandingMinor > 0 && (
        <Button size="sm" icon={q.data.installments.some((i) => i.status === 'due') ? 'pen' : 'plus'} onClick={() => setPlanOpen(true)}>
          {q.data.installments.some((i) => i.status === 'due') ? 'Change plan' : 'Set up plan'}
        </Button>
      )}
    </div>
  );

  const body = (() => {
    if (q.isLoading) return <Skeleton height={120} />;
    if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
    const { installments, summary, canManage, dealStatus } = q.data!;
    return (
      <>
        <PaymentProgress summary={summary} />
        {dealStatus !== 'won' && installments.length === 0 ? (
          <p className="muted sm">Payments can be set up once the deal is won.</p>
        ) : installments.length === 0 ? (
          <div className="pay-empty">
            <p className="sm" style={{ margin: 0 }}>
              No payment plan yet. {canManage ? 'Split the amount into instalments the client will pay.' : 'The accounts team will set up how the client pays.'}
            </p>
            {canManage && dealStatus === 'won' && (
              <Button size="sm" variant="primary" icon="plus" onClick={() => setPlanOpen(true)}>
                Set up plan
              </Button>
            )}
          </div>
        ) : (
          <ol className="pay-list">
            {installments.map((i, n) => {
              const overdue = i.status === 'due' && i.dueDate < today;
              return (
                <li key={i.id} className={`pay-item ${i.status === 'received' ? 'is-paid' : ''} ${overdue ? 'is-overdue' : ''}`}>
                  <span className="pay-dot" aria-hidden="true">
                    {i.status === 'received' ? <Icon name="check" size={12} /> : n + 1}
                  </span>
                  <div className="pay-main">
                    <div className="row between" style={{ gap: 8 }}>
                      <strong className="num">{formatMoney(i.amountMinor, i.currency)}</strong>
                      {i.status === 'received' ? (
                        <Badge tone="success">Received {formatDate(i.receivedOn)}</Badge>
                      ) : overdue ? (
                        <Badge tone="danger">Overdue · was due {formatDate(i.dueDate)}</Badge>
                      ) : (
                        <Badge tone={i.dueDate === today ? 'warning' : 'default'}>{i.dueDate === today ? 'Due today' : `Due ${formatDate(i.dueDate)}`}</Badge>
                      )}
                    </div>
                    <span className="xs muted">
                      {i.status === 'received'
                        ? [i.method && PAYMENT_METHOD_LABEL[i.method], i.reference && `Ref ${i.reference}`, i.receivedBy && `by ${byId(i.receivedBy)?.name ?? 'someone'}`].filter(Boolean).join(' · ')
                        : i.note || `Instalment ${n + 1} of ${installments.length}`}
                      {i.status === 'received' && i.note ? ` · ${i.note}` : ''}
                    </span>
                  </div>
                  {canManage && (
                    <div className="pay-actions">
                      {i.status === 'due' ? (
                        <Button size="sm" variant={overdue ? 'primary' : 'secondary'} onClick={() => setReceiving(i)}>
                          Mark received
                        </Button>
                      ) : (
                        <button type="button" className="link-button xs" onClick={() => setUndoing(i)}>
                          Undo
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        {summary.unplannedMinor > 0 && installments.length > 0 && summary.state !== 'paid' && (
          <p className="xs muted" style={{ marginTop: 8 }}>
            {formatMoney(summary.unplannedMinor, summary.currency)} of the deal value is not in any instalment yet.
          </p>
        )}
        {planOpen && <PlanDialog dealId={dealId} dealTitle={dealTitle} data={q.data!} onClose={() => setPlanOpen(false)} onSaved={refresh} />}
        {receiving && <ReceiveDialog installment={receiving} onClose={() => setReceiving(null)} onSaved={refresh} />}
        <ConfirmDialog
          open={!!undoing}
          title="Mark as not received?"
          body={undoing ? `${formatMoney(undoing.amountMinor, undoing.currency)} goes back to due. Use this if it was recorded by mistake.` : ''}
          confirmLabel="Mark not received"
          tone="danger"
          loading={undo.isPending}
          onConfirm={() => undoing && undo.mutate(undoing)}
          onClose={() => setUndoing(null)}
        />
      </>
    );
  })();

  if (compact) return <div className="stack-sm">{body}</div>;
  return (
    <section className="card" aria-labelledby={`pay-${dealId}`}>
      {head}
      {body}
    </section>
  );
}

function PaymentProgress({ summary: s }: { summary: PaymentSummary }) {
  return (
    <div className="pay-progress">
      <div className="row between" style={{ alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <span>
          <strong className="num">{formatMoney(s.receivedMinor, s.currency)}</strong> <span className="muted sm">received of {formatMoney(s.amountMinor, s.currency)}</span>
        </span>
        <Badge tone={STATE_TONE[s.state]}>{PAYMENT_STATE_LABEL[s.state]}</Badge>
      </div>
      <div className="progress" role="progressbar" aria-label="Collected" aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.percentReceived}>
        <div style={{ width: `${s.percentReceived}%`, background: s.state === 'paid' ? 'var(--success)' : undefined }} />
      </div>
      <div className="row xs muted" style={{ gap: 12, flexWrap: 'wrap' }}>
        <span>{s.percentReceived}% collected</span>
        {s.outstandingMinor > 0 && <span>To collect: {formatMoney(s.outstandingMinor, s.currency)}</span>}
        {s.overdueMinor > 0 && <span style={{ color: 'var(--danger)' }}>Overdue: {formatMoney(s.overdueMinor, s.currency)}</span>}
        {s.nextDue && <span>Next: {formatDate(s.nextDue.dueDate)}</span>}
      </div>
    </div>
  );
}

// ============================================================================ plan editor

interface Row {
  key: number;
  amount: string;
  dueDate: string;
  note: string;
}
let rowKey = 0;

function PlanDialog({ dealId, dealTitle, data, onClose, onSaved }: { dealId: string; dealTitle: string; data: DealPayments; onClose: () => void; onSaved: (d: DealPayments) => void }) {
  const toast = useToast();
  const today = useToday();
  const { summary } = data;
  const currency = summary.currency;
  const left = summary.amountMinor - summary.receivedMinor;
  const existing = data.installments.filter((i) => i.status === 'due');
  const [rows, setRows] = useState<Row[]>(() =>
    existing.length
      ? existing.map((i) => ({ key: ++rowKey, amount: minorToMajorInput(i.amountMinor), dueDate: i.dueDate, note: i.note ?? '' }))
      : [],
  );
  const [parts, setParts] = useState('3');
  const [first, setFirst] = useState(addDays(today, 7));
  const [every, setEvery] = useState<PlanInterval>('month');
  const [error, setError] = useState('');

  const fill = () => {
    const n = Math.max(1, Math.min(MAX_INSTALLMENTS, Number(parts) || 1));
    const amounts = splitEvenly(left, n);
    const dates = scheduleDates(first || today, amounts.length, every);
    setRows(amounts.map((a, i) => ({ key: ++rowKey, amount: minorToMajorInput(a), dueDate: dates[i], note: n > 1 && i === 0 ? 'Advance' : '' })));
    setError('');
  };

  const parsed = rows.map((r) => ({ ...r, minor: parseMajorToMinor(r.amount) }));
  const total = parsed.reduce((a, r) => a + (r.minor ?? 0), 0);
  const diff = left - total;

  const save = useMutation({
    mutationFn: () => {
      const bad = parsed.find((r) => !r.minor || r.minor <= 0);
      if (bad) throw new Error('Enter an amount for every instalment.');
      if (parsed.some((r) => !/^\d{4}-\d{2}-\d{2}$/.test(r.dueDate))) throw new Error('Pick a due date for every instalment.');
      const plan = parsed.map((r) => ({ amountMinor: r.minor!, dueDate: r.dueDate, note: r.note.trim() || undefined }));
      const problem = planProblem(summary.amountMinor, summary.receivedMinor, plan);
      if (problem) throw new Error(problem);
      return api.saveDealPaymentPlan(dealId, { installments: plan });
    },
    onSuccess: (d) => {
      onSaved(d);
      toast(rows.length ? `Payment plan saved for ${dealTitle}` : 'Planned instalments removed');
      onClose();
    },
    onError: (e) => setError(e instanceof ApiError ? fieldError(e) : e instanceof Error ? e.message : errorMessage(e)),
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title={existing.length ? 'Change payment plan' : 'Set up payment plan'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()} disabled={!rows.length && !existing.length}>
            Save plan
          </Button>
        </>
      }
    >
      <div className="plan-editor stack">
        <p className="sm muted" style={{ margin: 0 }}>
          {formatMoney(left, currency)} left to collect{summary.receivedMinor > 0 ? ` (${formatMoney(summary.receivedMinor, currency)} already received is kept)` : ''}.
        </p>
        <fieldset className="plan-quick">
          <legend className="label">Quick split</legend>
          <div className="plan-quick-row">
            <Input label="Parts" type="number" min={1} max={MAX_INSTALLMENTS} value={parts} onChange={(e) => setParts(e.target.value)} />
            <Input label="First due" type="date" value={first} onChange={(e) => setFirst(e.target.value)} />
            <Select label="Every" value={every} onChange={(e) => setEvery(e.target.value as PlanInterval)}>
              <option value="week">Week</option>
              <option value="month">Month</option>
              <option value="quarter">3 months</option>
            </Select>
            <Button onClick={fill} icon="sparkle">
              Fill
            </Button>
          </div>
        </fieldset>

        {rows.length > 0 && (
          <div className="plan-rows" role="table" aria-label="Instalments">
            <div className="plan-row plan-row-head" role="row">
              <span role="columnheader">#</span>
              <span role="columnheader">Due date</span>
              <span role="columnheader">Amount ({currency})</span>
              <span role="columnheader">Note</span>
              <span role="columnheader">
                <span className="sr-only">Remove</span>
              </span>
            </div>
            {parsed.map((r, i) => (
              <div className="plan-row" role="row" key={r.key}>
                <span className="xs muted num" role="cell">
                  {i + 1}
                </span>
                <input
                  className="input"
                  type="date"
                  aria-label={`Instalment ${i + 1} due date`}
                  value={r.dueDate}
                  onChange={(e) => setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, dueDate: e.target.value } : x)))}
                />
                <input
                  className="input num"
                  inputMode="decimal"
                  aria-label={`Instalment ${i + 1} amount`}
                  aria-invalid={r.minor === null || undefined}
                  value={r.amount}
                  onChange={(e) => setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, amount: e.target.value } : x)))}
                />
                <input
                  className="input"
                  aria-label={`Instalment ${i + 1} note`}
                  placeholder="e.g. On delivery"
                  maxLength={300}
                  value={r.note}
                  onChange={(e) => setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, note: e.target.value } : x)))}
                />
                <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Remove instalment ${i + 1}`} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                  <Icon name="close" size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <Button
            size="sm"
            variant="ghost"
            icon="plus"
            disabled={rows.length >= MAX_INSTALLMENTS}
            onClick={() => setRows((rs) => [...rs, { key: ++rowKey, amount: diff > 0 ? minorToMajorInput(diff) : '', dueDate: rs.length ? addDays(rs[rs.length - 1].dueDate, 30) : first, note: '' }])}
          >
            Add instalment
          </Button>
          {rows.length > 0 && (
            <span className="sm num" style={diff < 0 ? { color: 'var(--danger)' } : undefined}>
              Total {formatMoney(total, currency)} ·{' '}
              {diff === 0 ? 'matches what is left' : diff > 0 ? `${formatMoney(diff, currency)} not planned yet` : `${formatMoney(-diff, currency)} too much`}
            </span>
          )}
        </div>
        {!rows.length && existing.length > 0 && <p className="xs muted">Saving with no rows removes the planned instalments (received payments stay).</p>}
        {error && (
          <span className="field-error" role="alert">
            {error}
          </span>
        )}
      </div>
    </Dialog>
  );
}

// ============================================================================ receive

function ReceiveDialog({ installment: i, onClose, onSaved }: { installment: Installment; onClose: () => void; onSaved: (d: DealPayments) => void }) {
  const toast = useToast();
  const today = useToday();
  const [receivedOn, setReceivedOn] = useState(today);
  const [amount, setAmount] = useState(minorToMajorInput(i.amountMinor));
  const [method, setMethod] = useState<PaymentMethod>('bank_transfer');
  const [reference, setReference] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const minor = parseMajorToMinor(amount);
  const part = minor !== null && minor > 0 && minor < i.amountMinor;

  const save = useMutation({
    mutationFn: () => {
      if (minor === null || minor <= 0) throw new ApiError(422, 'VALIDATION_ERROR', 'Check the amount', { amountMinor: 'Enter the amount received' });
      return api.receivePayment(i.id, { receivedOn, method, reference: reference.trim() || undefined, amountMinor: minor });
    },
    onSuccess: (d) => {
      onSaved(d);
      toast(`${formatMoney(minor!, i.currency)} recorded as received`);
      onClose();
    },
    onError: (e) => setErrors(e instanceof ApiError && e.fields ? e.fields : { form: errorMessage(e) }),
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title="Record payment received"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <p className="sm muted" style={{ margin: 0 }}>
        Instalment of {formatMoney(i.amountMinor, i.currency)} due {formatDate(i.dueDate)}.
      </p>
      <div className="grid-2">
        <Input label={`Amount received (${i.currency})`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={errors.amountMinor} hint={part ? `Part payment: ${formatMoney(i.amountMinor - minor!, i.currency)} stays due` : undefined} />
        <Input label="Date received" type="date" max={today} value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} error={errors.receivedOn} />
        <Select label="Method" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)} error={errors.method}>
          {PAYMENT_METHODS.map((m) => (
            <option key={m} value={m}>
              {PAYMENT_METHOD_LABEL[m]}
            </option>
          ))}
        </Select>
        <Input label="Reference" placeholder="Invoice or transaction no." maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} error={errors.reference} />
      </div>
      {errors.form && (
        <span className="field-error" role="alert">
          {errors.form}
        </span>
      )}
    </Dialog>
  );
}

// ============================================================================ page

const FILTERS: { id: PaymentListFilter; label: string }[] = [
  { id: 'open', label: 'To collect' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'due_soon', label: 'Due in 7 days' },
  { id: 'not_planned', label: 'No plan' },
  { id: 'paid', label: 'Paid' },
  { id: 'all', label: 'All' },
];

export function PaymentsPage() {
  usePageTitle('Payments');
  const { session } = useAuthed();
  const { byId } = useMembers();
  const [params, setParams] = useSearchParams();
  const filter = (FILTERS.find((f) => f.id === params.get('status'))?.id ?? 'open') as PaymentListFilter;
  const openDeal = params.get('deal');
  const allowed = useCanSeePayments();
  const manager = canManagePayments({ role: session.role, accountsTeam: session.accountsTeam });

  // One query for everything; filters are applied here so the tab counts stay right.
  const all = useQuery({ queryKey: ['payments-list'], queryFn: () => api.listPayments('all'), enabled: allowed });
  const rows = useMemo(() => {
    const list = all.data ?? [];
    const by: Record<PaymentListFilter, PaymentRow[]> = { all: list, open: [], overdue: [], due_soon: [], not_planned: [], paid: [] };
    for (const r of list) {
      if (r.summary.state === 'paid') by.paid.push(r);
      else {
        by.open.push(r);
        if (r.summary.state !== 'on_track') by[r.summary.state].push(r);
      }
    }
    return by;
  }, [all.data]);

  const totals = useMemo(() => {
    const overdue: Record<string, number> = {};
    const soon: Record<string, number> = {};
    const outstanding: Record<string, number> = {};
    for (const r of all.data ?? []) {
      const c = r.summary.currency;
      if (r.summary.overdueMinor) overdue[c] = (overdue[c] ?? 0) + r.summary.overdueMinor;
      if (r.summary.state === 'due_soon' && r.summary.nextDue) soon[c] = (soon[c] ?? 0) + r.summary.nextDue.amountMinor;
      if (r.summary.outstandingMinor) outstanding[c] = (outstanding[c] ?? 0) + r.summary.outstandingMinor;
    }
    return { overdue, soon, outstanding };
  }, [all.data]);

  const setFilter = (id: PaymentListFilter) => {
    const next = new URLSearchParams(params);
    if (id === 'open') next.delete('status');
    else next.set('status', id);
    setParams(next, { replace: true });
  };
  const setOpen = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set('deal', id);
    else next.delete('deal');
    setParams(next, { replace: !id });
  };

  if (!allowed) return <EmptyState icon="lock" title="Payments are for the accounts team" body="Ask the workspace owner to add you to the accounts team." />;

  const shown = rows[filter];
  const openRow = openDeal ? all.data?.find((r) => r.deal.id === openDeal) : undefined;
  const count = (f: PaymentListFilter) => rows[f].length;

  return (
    <>
      <PageHead
        title="Payments"
        subtitle={manager ? 'Money to collect on won deals, paid in instalments.' : 'Payments on the deals you won.'}
      />
      <div className="grid-3" style={{ marginBottom: 'var(--sp-5)' }}>
        <PayKpi label="Overdue" lines={moneyLines(totals.overdue)} sub={`${count('overdue')} deal${count('overdue') === 1 ? '' : 's'} · ${totalsNote()}`} loading={all.isLoading} tone={count('overdue') ? 'danger' : undefined} onClick={() => setFilter('overdue')} />
        <PayKpi label="Due in the next 7 days" lines={moneyLines(totals.soon)} sub={`${count('due_soon')} deal${count('due_soon') === 1 ? '' : 's'}`} loading={all.isLoading} onClick={() => setFilter('due_soon')} />
        <PayKpi label="Still to collect" lines={moneyLines(totals.outstanding)} sub={`${count('open')} deal${count('open') === 1 ? '' : 's'} · ${count('not_planned')} without a plan`} loading={all.isLoading} onClick={() => setFilter('open')} />
      </div>

      <section className="card" aria-label="Won deals and their payments">
        <Tabs label="Filter payments" value={filter} onChange={setFilter} tabs={FILTERS.map((f) => ({ ...f, count: all.data ? count(f.id) : undefined }))} />
        {all.isLoading ? (
          <div className="stack" style={{ marginTop: 12 }}>
            <Skeleton height={40} />
            <Skeleton height={40} />
            <Skeleton height={40} />
          </div>
        ) : all.isError ? (
          <ErrorState error={all.error} onRetry={() => all.refetch()} />
        ) : shown.length === 0 ? (
          <EmptyState
            icon="check"
            title={filter === 'overdue' ? 'Nothing overdue' : filter === 'not_planned' ? 'Every won deal has a plan' : 'Nothing here'}
            body={filter === 'overdue' ? 'All instalments due so far have been received.' : 'Won deals appear here with their payments.'}
          />
        ) : (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="table pay-table">
              <thead>
                <tr>
                  <th>Deal</th>
                  <th>Won by</th>
                  <th className="num-h">Deal value</th>
                  <th>Collected</th>
                  <th className="num-h">To collect</th>
                  <th>Next due</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.deal.id}>
                    <td>
                      <button type="button" className="link-button pay-deal" onClick={() => setOpen(r.deal.id)}>
                        {r.deal.title}
                      </button>
                      <span className="xs muted">
                        {r.deal.contactName}
                        {r.deal.closedAt ? ` · won ${formatDate(r.deal.closedAt)}` : ''}
                      </span>
                    </td>
                    <td className="sm">{byId(r.deal.ownerId)?.name ?? '—'}</td>
                    <td className="num">{formatMoney(r.deal.amountMinor, r.deal.currency)}</td>
                    <td>
                      <div className="pay-mini">
                        <div className="progress" aria-hidden="true">
                          <div style={{ width: `${r.summary.percentReceived}%`, background: r.summary.state === 'paid' ? 'var(--success)' : undefined }} />
                        </div>
                        <span className="xs muted num">{r.summary.percentReceived}%</span>
                      </div>
                    </td>
                    <td className="num">{r.summary.outstandingMinor ? formatMoney(r.summary.outstandingMinor, r.summary.currency) : '—'}</td>
                    <td className="sm">
                      {r.summary.nextDue ? (
                        <>
                          {formatDate(r.summary.nextDue.dueDate)}
                          <span className="xs muted"> · {formatMoney(r.summary.nextDue.amountMinor, r.summary.currency)}</span>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <Badge tone={STATE_TONE[r.summary.state]}>
                        {r.summary.state === 'overdue' && r.summary.overdueCount > 1 ? `${r.summary.overdueCount} overdue` : PAYMENT_STATE_LABEL[r.summary.state]}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Dialog open={!!openDeal && !!openRow} onClose={() => setOpen(null)} title={openRow?.deal.title ?? 'Payments'}>
        {openRow && (
          <>
            <p className="sm muted" style={{ margin: 0 }}>
              {openRow.deal.contactName}
              {openRow.deal.company ? ` · ${openRow.deal.company}` : ''} · won by {byId(openRow.deal.ownerId)?.name ?? '—'}
              {session.role !== 'viewer' && (
                <>
                  {' · '}
                  <Link to={`/app/deals/${openRow.deal.id}`}>Open deal</Link>
                </>
              )}
            </p>
            <PaymentsPanel dealId={openRow.deal.id} dealTitle={openRow.deal.title} compact />
            <DialogPlanButton dealId={openRow.deal.id} dealTitle={openRow.deal.title} />
          </>
        )}
      </Dialog>
      {openDeal && all.data && !openRow && <MissingDeal onClose={() => setOpen(null)} />}
    </>
  );
}

/** In the page's dialog the panel is compact (no header), so offer the plan button separately. */
function DialogPlanButton({ dealId, dealTitle }: { dealId: string; dealTitle: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['payments', dealId], queryFn: () => api.getDealPayments(dealId) });
  const [open, setOpen] = useState(false);
  if (!q.data?.canManage || q.data.dealStatus !== 'won' || q.data.summary.outstandingMinor === 0 || q.data.installments.length === 0) return null;
  return (
    <>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <Button size="sm" icon="pen" onClick={() => setOpen(true)}>
          Change plan
        </Button>
      </div>
      {open && (
        <PlanDialog
          dealId={dealId}
          dealTitle={dealTitle}
          data={q.data}
          onClose={() => setOpen(false)}
          onSaved={(d) => {
            qc.setQueryData(['payments', dealId], d);
            qc.invalidateQueries({ queryKey: ['payments-list'] });
          }}
        />
      )}
    </>
  );
}

function MissingDeal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  useEffect(() => {
    toast('That deal is not in your payments list.', 'error');
    onClose();
    // Once, when a link points at a deal that is not in the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

function PayKpi({ label, lines, sub, loading, tone, onClick }: { label: string; lines: string[]; sub: string; loading: boolean; tone?: 'danger'; onClick: () => void }) {
  return (
    <button type="button" className="kpi kpi-button" onClick={onClick}>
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
    </button>
  );
}
