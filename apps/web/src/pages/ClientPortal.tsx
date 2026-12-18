import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PORTAL_TOPICS, PORTAL_TOPIC_LABEL, type ClientPortalView, type PaymentState, type PortalProject, type PortalTopic } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { formatDate, formatDateTime, formatMoneyAsEntered } from '@/lib/format';
import { Badge, Button, Select, Skeleton } from '@/components/ui';
import { Icon, LogoMark } from '@/components/Icon';

/** Payment states in the client's words. */
const PORTAL_STATE_FOR_CLIENT: Record<PaymentState, { label: string; tone: 'success' | 'danger' | 'warning' | 'info' | 'default' }> = {
  paid: { label: 'Fully paid', tone: 'success' },
  overdue: { label: 'Payment overdue', tone: 'danger' },
  due_soon: { label: 'Payment due soon', tone: 'warning' },
  on_track: { label: 'On schedule', tone: 'info' },
  not_planned: { label: 'Schedule coming soon', tone: 'default' },
};

/**
 * The client's own page, opened from a private link (no account needed): who looks after them,
 * how their work is going, their payment schedule, and a place to ask questions.
 * Amounts are always shown as entered (never converted).
 */
export function ClientPortal() {
  const { token = '' } = useParams();
  const qc = useQueryClient();
  const key = ['client-portal', token];
  const q = useQuery({ queryKey: key, queryFn: () => api.openPortal(token), retry: false, refetchInterval: 60_000, refetchOnWindowFocus: true });
  const d = q.data;

  useEffect(() => {
    document.title = d ? `${d.workspaceName} · Your account` : 'Your account';
  }, [d]);

  // Private page: keep it out of search engines (the API also sends X-Robots-Tag).
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  return (
    <main className="shared-report-page portal-page">
      <header className="shared-report-head">
        <span className="row" style={{ gap: 8, fontWeight: 600 }}>
          <LogoMark size={18} /> {d?.workspaceName ?? 'Client portal'}
        </span>
        {d && (
          <Button size="sm" className="no-print" icon="file" onClick={() => window.print()}>
            Print
          </Button>
        )}
      </header>

      {q.isLoading ? (
        <div className="stack-lg">
          <Skeleton height={32} width="50%" />
          <Skeleton height={200} />
        </div>
      ) : q.isError || !d ? (
        <div className="card" style={{ maxWidth: 520, margin: '48px auto', textAlign: 'center' }}>
          <h1 className="display" style={{ fontSize: 24, margin: 0 }}>
            This link is not available
          </h1>
          <p className="muted" style={{ marginBottom: 0 }}>
            It may have expired or been switched off. Please ask your account manager for a new link.
          </p>
        </div>
      ) : (
        <PortalBody d={d} token={token} onUpdate={(v) => qc.setQueryData(key, v)} />
      )}
    </main>
  );
}

function PortalBody({ d, token, onUpdate }: { d: ClientPortalView; token: string; onUpdate: (v: ClientPortalView) => void }) {
  const won = d.projects.filter((p) => p.status === 'won');
  const open = d.projects.filter((p) => p.status === 'open');
  const nextDue = won
    .flatMap((p) => (p.payments?.summary.nextDue ? [{ ...p.payments.summary.nextDue, currency: p.currency, title: p.title, overdue: p.payments.summary.overdueCount > 0 }] : []))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];

  return (
    <>
      <div className="page-head" style={{ marginBottom: 20 }}>
        <div>
          <h1>Hello, {d.clientName.split(/\s+/)[0]}</h1>
          <p>
            {d.company ? `${d.company} · ` : ''}Your account with {d.workspaceName}
          </p>
        </div>
      </div>

      <div className="portal-grid">
        <section className="card portal-manager" aria-labelledby="pm-h">
          <h2 id="pm-h" className="card-title">
            Your account manager
          </h2>
          {d.manager ? (
            <div className="row" style={{ gap: 12 }}>
              <span className="avatar avatar-lg" aria-hidden="true">
                {d.manager.name
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((p) => p[0])
                  .join('')
                  .toUpperCase()}
              </span>
              <div>
                <strong>{d.manager.name}</strong>
                <div className="sm">
                  <a href={`mailto:${d.manager.email}`}>{d.manager.email}</a>
                </div>
              </div>
            </div>
          ) : (
            <p className="muted sm">Your account manager will be assigned shortly. You can still send us a question below.</p>
          )}
        </section>
        <section className="card" aria-labelledby="pn-h">
          <h2 id="pn-h" className="card-title">
            Next payment
          </h2>
          {nextDue ? (
            <>
              <div className="kpi-value">{formatMoneyAsEntered(nextDue.amountMinor, nextDue.currency)}</div>
              <p className="sm" style={{ margin: '4px 0 0', color: nextDue.overdue ? 'var(--danger)' : undefined }}>
                {nextDue.overdue ? `Overdue — was due ${formatDate(nextDue.dueDate)}` : `Due ${formatDate(nextDue.dueDate)}`} · {nextDue.title}
              </p>
            </>
          ) : (
            <p className="muted sm" style={{ margin: 0 }}>
              {won.length ? 'Nothing due right now.' : 'Payments appear here once your order is confirmed.'}
            </p>
          )}
        </section>
      </div>

      {won.length > 0 && (
        <section className="stack" aria-labelledby="pw-h" style={{ marginTop: 'var(--sp-6)' }}>
          <h2 id="pw-h" className="h-3" style={{ margin: 0 }}>
            Confirmed work and payments
          </h2>
          {won.map((p) => (
            <ProjectCard key={p.id} p={p} />
          ))}
        </section>
      )}

      {open.length > 0 && (
        <section className="stack" aria-labelledby="po-h" style={{ marginTop: 'var(--sp-6)' }}>
          <h2 id="po-h" className="h-3" style={{ margin: 0 }}>
            In discussion
          </h2>
          {open.map((p) => (
            <ProjectCard key={p.id} p={p} />
          ))}
        </section>
      )}

      {d.projects.length === 0 && (
        <p className="muted" style={{ marginTop: 'var(--sp-6)' }}>
          There is nothing to show yet. Your account manager will add details here as things progress.
        </p>
      )}

      <Conversation d={d} token={token} onUpdate={onUpdate} />

      <p className="xs muted shared-report-foot">
        This private page shows live information from {d.workspaceName}. Please don’t share the link. It works until {formatDate(d.expiresAt)}.
      </p>
    </>
  );
}

function ProjectCard({ p }: { p: PortalProject }) {
  const s = p.payments?.summary;
  return (
    <article className="card portal-project">
      <div className="row between" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 'var(--fs-md, 1rem)' }}>{p.title}</h3>
          <span className="sm muted">
            {p.status === 'won'
              ? `Confirmed${p.closedAt ? ` ${formatDate(p.closedAt)}` : ''} · ${formatMoneyAsEntered(p.amountMinor, p.currency)}`
              : `${p.stage}${p.expectedCloseDate ? ` · expected ${formatDate(p.expectedCloseDate)}` : ''} · ${formatMoneyAsEntered(p.amountMinor, p.currency)}`}
          </span>
        </div>
        {s ? <Badge tone={PORTAL_STATE_FOR_CLIENT[s.state].tone}>{PORTAL_STATE_FOR_CLIENT[s.state].label}</Badge> : <Badge tone="info">{p.stage}</Badge>}
      </div>
      {s && p.payments && (
        <div className="stack-sm" style={{ marginTop: 'var(--sp-4)' }}>
          <div className="progress" role="progressbar" aria-label="Paid so far" aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.percentReceived}>
            <div style={{ width: `${s.percentReceived}%`, background: s.state === 'paid' ? 'var(--success)' : undefined }} />
          </div>
          <div className="row xs muted" style={{ gap: 12, flexWrap: 'wrap' }}>
            <span>Paid {formatMoneyAsEntered(s.receivedMinor, p.currency)}</span>
            {s.outstandingMinor > 0 && <span>Remaining {formatMoneyAsEntered(s.outstandingMinor, p.currency)}</span>}
          </div>
          {p.payments.installments.length > 0 ? (
            <div className="table-wrap">
              <table className="table portal-pay-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Due</th>
                    <th className="num-h">Amount</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {p.payments.installments.map((i, n) => (
                    <tr key={n}>
                      <td className="num">{n + 1}</td>
                      <td>{formatDate(i.dueDate)}</td>
                      <td className="num">{formatMoneyAsEntered(i.amountMinor, i.currency)}</td>
                      <td>
                        {i.status === 'received' ? (
                          <Badge tone="success">Paid {formatDate(i.receivedOn)}</Badge>
                        ) : i.dueDate < new Date().toISOString().slice(0, 10) ? (
                          <Badge tone="danger">Overdue</Badge>
                        ) : (
                          <Badge>Upcoming</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="xs muted" style={{ margin: 0 }}>
              The payment schedule will appear here soon.
            </p>
          )}
        </div>
      )}
    </article>
  );
}

function Conversation({ d, token, onUpdate }: { d: ClientPortalView; token: string; onUpdate: (v: ClientPortalView) => void }) {
  const [topic, setTopic] = useState<PortalTopic>('general');
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const ask = useMutation({
    mutationFn: () => api.askFromPortal(token, { topic, body: body.trim() }),
    onSuccess: (v) => {
      onUpdate(v);
      setBody('');
      setError('');
      setSent(true);
    },
    onError: (e) => setError(e instanceof ApiError && e.fields ? Object.values(e.fields)[0] : errorMessage(e)),
  });
  const open = d.messages.filter((m) => m.from === 'client' && !m.answered).length;

  return (
    <section className="card portal-chat" aria-labelledby="pq-h" style={{ marginTop: 'var(--sp-6)' }}>
      <div className="row between" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <h2 id="pq-h" className="card-title">
          Questions and messages
        </h2>
        {open > 0 && <Badge tone="warning">{open} waiting for a reply</Badge>}
      </div>
      {d.messages.length > 0 ? (
        <ol className="portal-messages">
          {d.messages.map((m) => (
            <li key={m.id} className={`portal-msg from-${m.from}`}>
              <div className="portal-msg-meta xs muted">
                <strong>{m.authorName}</strong>
                {m.topic && ` · ${PORTAL_TOPIC_LABEL[m.topic]}`} · {formatDateTime(m.createdAt)}
                {m.from === 'client' && (m.answered ? ' · answered' : ' · waiting for a reply')}
              </div>
              <p className="portal-msg-body">{m.body}</p>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted sm">No messages yet. Ask anything about your order, delivery or payments — your account manager will reply here.</p>
      )}
      <form
        className="stack no-print"
        style={{ marginTop: 'var(--sp-4)' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (body.trim().length < 2) return setError('Write your question');
          ask.mutate();
        }}
      >
        <Select label="About" value={topic} onChange={(e) => setTopic(e.target.value as PortalTopic)}>
          {PORTAL_TOPICS.map((t) => (
            <option key={t} value={t}>
              {PORTAL_TOPIC_LABEL[t]}
            </option>
          ))}
        </Select>
        <label className="label" htmlFor="portal-q">
          Your message
        </label>
        <textarea
          id="portal-q"
          className="textarea"
          rows={4}
          maxLength={2000}
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            setSent(false);
          }}
          placeholder="Type your question…"
          aria-invalid={!!error || undefined}
        />
        {error && (
          <span className="field-error" role="alert">
            {error}
          </span>
        )}
        <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <span className="xs muted" role="status">
            {sent ? (
              <>
                <Icon name="check" size={12} /> Sent. We’ll reply here — check back on this page.
              </>
            ) : (
              'Your account manager is notified straight away.'
            )}
          </span>
          <Button type="submit" variant="primary" loading={ask.isPending}>
            Send
          </Button>
        </div>
      </form>
    </section>
  );
}
