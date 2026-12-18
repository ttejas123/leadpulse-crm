import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PORTAL_EXPIRY_DAYS, PORTAL_TOPIC_LABEL, portalLink, type PortalLink, type PortalQueryFilter, type PortalQueryRow } from '@leadpulse/contracts';
import { api, type ClientPortalAdmin } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { formatDate, formatDateTime, relativeTime } from '@/lib/format';
import { PageHead } from '@/app/AppShell';
import { usePageTitle } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, ErrorState, Select, Skeleton, Tabs, useToast } from '@/components/ui';
import { Icon } from '@/components/Icon';

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function useRefresh(contactId: string) {
  const qc = useQueryClient();
  return (data?: ClientPortalAdmin) => {
    if (data) qc.setQueryData(['client-portal-admin', contactId], data);
    else qc.invalidateQueries({ queryKey: ['client-portal-admin', contactId] });
    qc.invalidateQueries({ queryKey: ['client-queries'] });
  };
}

/** Card on lead and deal pages: the client's portal link and their conversation with the team. */
export function ClientPortalPanel({ contactId }: { contactId: string }) {
  const toast = useToast();
  const key = ['client-portal-admin', contactId];
  const q = useQuery({ queryKey: key, queryFn: () => api.getClientPortal(contactId) });
  const refresh = useRefresh(contactId);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<PortalLink | null>(null);

  const revoke = useMutation({
    mutationFn: (l: PortalLink) => api.revokePortalLink(l.id),
    onSuccess: () => {
      refresh();
      setRevoking(null);
      toast('Link switched off. The client can no longer open it.');
    },
    onError: (e) => {
      setRevoking(null);
      toast(errorMessage(e), 'error');
    },
  });

  if (q.isLoading) return <Skeleton height={140} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data!;
  const open = d.messages.filter((m) => m.from === 'client' && !m.resolvedAt).length;

  return (
    <section className="card" aria-labelledby={`portal-${contactId}`}>
      <div className="row between" style={{ marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
        <h2 id={`portal-${contactId}`} className="card-title">
          Client portal {open > 0 && <Badge tone="warning">{open} open question{open === 1 ? '' : 's'}</Badge>}
        </h2>
        <Button size="sm" icon="globe" onClick={() => setCreating(true)}>
          {d.links.length ? 'New link' : 'Give client access'}
        </Button>
      </div>

      {d.links.length === 0 ? (
        <p className="sm muted" style={{ marginTop: 0 }}>
          Give {d.clientName.split(/\s+/)[0]} a private link to see their account manager, the status of their work and their payment schedule, and to send you questions. Internal notes are never shown.
        </p>
      ) : (
        <ul className="portal-links">
          {d.links.map((l) => {
            const url = portalLink(window.location.origin, l.token);
            return (
              <li key={l.id} className="portal-link-row">
                <div className="grow" style={{ minWidth: 0 }}>
                  <code className="share-link">{url}</code>
                  <span className="xs muted">
                    Works until {formatDate(l.expiresAt)} · {l.lastSeenAt ? `last opened ${relativeTime(l.lastSeenAt)}` : 'not opened yet'}
                  </span>
                </div>
                <div className="row" style={{ gap: 4 }}>
                  <Button size="sm" onClick={async () => (await copy(url)) ? toast('Link copied — send it to your client') : toast('Could not copy. Select the link and copy it.', 'error')}>
                    Copy
                  </Button>
                  <a className="btn btn-ghost btn-sm" href={url} target="_blank" rel="noreferrer">
                    Open
                  </a>
                  <Button size="sm" variant="ghost" onClick={() => setRevoking(l)}>
                    Switch off
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Thread contactId={contactId} data={d} />

      {creating && <CreateLinkDialog contactId={contactId} clientName={d.clientName} onClose={() => setCreating(false)} />}
      <ConfirmDialog
        open={!!revoking}
        title="Switch off this link?"
        body="The client will see “This link is not available” if they open it. You can create a new link at any time."
        confirmLabel="Switch off"
        tone="danger"
        loading={revoke.isPending}
        onConfirm={() => revoking && revoke.mutate(revoking)}
        onClose={() => setRevoking(null)}
      />
    </section>
  );
}

function CreateLinkDialog({ contactId, clientName, onClose }: { contactId: string; clientName: string; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefresh(contactId);
  const [days, setDays] = useState<number>(90);
  const [error, setError] = useState('');
  const create = useMutation({
    mutationFn: () => api.createPortalLink(contactId, { expiresInDays: days }),
    onSuccess: async (l) => {
      refresh();
      const ok = await copy(portalLink(window.location.origin, l.token));
      toast(ok ? 'Link created and copied — send it to your client' : 'Link created');
      onClose();
    },
    onError: (e) => setError(e instanceof ApiError && e.fields ? Object.values(e.fields)[0] : errorMessage(e)),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Client portal for ${clientName}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={create.isPending} onClick={() => create.mutate()}>
            Create link
          </Button>
        </>
      }
    >
      <p className="sm" style={{ margin: 0 }}>
        Anyone with this link can see this client’s page, so send it only to them. It shows live information:
      </p>
      <ul className="sm portal-shows">
        <li>Their account manager (name and email)</li>
        <li>Deals in progress (stage, value, expected date) and confirmed work</li>
        <li>Payment schedule: what is paid, what is due, what is overdue</li>
        <li>Your conversation with them, and a box to ask questions</li>
      </ul>
      <p className="xs muted" style={{ margin: 0 }}>
        Never shown: internal notes, activity, follow-ups, lost deals, payment references or anything about other clients.
      </p>
      <Select label="Link works for" value={String(days)} onChange={(e) => setDays(Number(e.target.value))} error={error}>
        {PORTAL_EXPIRY_DAYS.map((n) => (
          <option key={n} value={n}>
            {n === 365 ? '1 year' : `${n} days`}
          </option>
        ))}
      </Select>
    </Dialog>
  );
}

/** The client ↔ team conversation with a reply box. Used on record pages and in the inbox. */
function Thread({ contactId, data }: { contactId: string; data: ClientPortalAdmin }) {
  const toast = useToast();
  const { byId } = useMembers();
  const refresh = useRefresh(contactId);
  const [body, setBody] = useState('');
  const [resolve, setResolve] = useState(true);
  const [error, setError] = useState('');
  const reply = useMutation({
    mutationFn: () => api.replyToClient(contactId, { body: body.trim(), resolve }),
    onSuccess: (d) => {
      refresh(d);
      setBody('');
      setError('');
      toast(data.links.length ? 'Reply sent — the client sees it in their portal' : 'Reply saved. Give the client a portal link so they can read it.');
    },
    onError: (e) => setError(e instanceof ApiError && e.fields ? Object.values(e.fields)[0] : errorMessage(e)),
  });
  const mark = useMutation({
    mutationFn: ({ id, resolved }: { id: string; resolved: boolean }) => api.setQueryResolved(id, resolved),
    onSuccess: (d) => refresh(d),
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  const hasOpen = data.messages.some((m) => m.from === 'client' && !m.resolvedAt);

  return (
    <div className="portal-thread">
      {data.messages.length > 0 ? (
        <ol className="portal-messages">
          {data.messages.map((m) => (
            <li key={m.id} className={`portal-msg from-${m.from === 'client' ? 'them' : 'us'} ${m.from === 'client' && !m.resolvedAt ? 'is-open' : ''}`}>
              <div className="portal-msg-meta xs muted">
                <strong>{m.from === 'client' ? data.clientName : (byId(m.authorId ?? '')?.name ?? 'Team')}</strong>
                {m.topic && ` · ${PORTAL_TOPIC_LABEL[m.topic]}`} · {formatDateTime(m.createdAt)}
              </div>
              <p className="portal-msg-body">{m.body}</p>
              {m.from === 'client' && (
                <div className="row xs" style={{ gap: 8 }}>
                  {m.resolvedAt ? (
                    <>
                      <span className="muted">
                        <Icon name="check" size={12} /> Answered{m.resolvedBy ? ` by ${byId(m.resolvedBy)?.name ?? 'someone'}` : ''}
                      </span>
                      <button type="button" className="link-button xs" onClick={() => mark.mutate({ id: m.id, resolved: false })}>
                        Reopen
                      </button>
                    </>
                  ) : (
                    <button type="button" className="link-button xs" onClick={() => mark.mutate({ id: m.id, resolved: true })}>
                      Mark answered without replying
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className="xs muted">No messages yet.</p>
      )}
      <div className="stack-sm" style={{ marginTop: 12 }}>
        <label className="sr-only" htmlFor={`reply-${contactId}`}>
          Reply to {data.clientName}
        </label>
        <textarea
          id={`reply-${contactId}`}
          className="textarea"
          rows={3}
          maxLength={4000}
          placeholder={`Message ${data.clientName.split(/\s+/)[0]} (they see it in their portal)`}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && body.trim()) {
              e.preventDefault();
              reply.mutate();
            }
          }}
        />
        {error && (
          <span className="field-error" role="alert">
            {error}
          </span>
        )}
        <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
          {hasOpen ? (
            <label className="checkbox xs">
              <input type="checkbox" checked={resolve} onChange={(e) => setResolve(e.target.checked)} />
              <span>Mark their questions as answered</span>
            </label>
          ) : (
            <span />
          )}
          <Button size="sm" variant="primary" loading={reply.isPending} disabled={!body.trim()} onClick={() => reply.mutate()}>
            Send to client
          </Button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================ inbox

const FILTERS: { id: PortalQueryFilter; label: string }[] = [
  { id: 'open', label: 'Waiting for reply' },
  { id: 'resolved', label: 'Answered' },
  { id: 'all', label: 'All' },
];

/** All client questions the person can answer, oldest open first. Opens the conversation in a dialog. */
export function ClientQueriesPage() {
  usePageTitle('Client queries');
  const { session } = useAuthed();
  const { byId } = useMembers();
  const [params, setParams] = useSearchParams();
  const filter = (FILTERS.find((f) => f.id === params.get('status'))?.id ?? 'open') as PortalQueryFilter;
  const q = useQuery({ queryKey: ['client-queries', filter], queryFn: () => api.listClientQueries(filter) });
  const [openRow, setOpenRow] = useState<PortalQueryRow | null>(null);
  const crm = session.role !== 'viewer';

  return (
    <>
      <PageHead title="Client queries" subtitle="Questions clients sent from their portal. Reply here; they see your answer in their portal." />
      <section className="card">
        <Tabs
          label="Filter questions"
          value={filter}
          onChange={(id) => {
            const next = new URLSearchParams(params);
            if (id === 'open') next.delete('status');
            else next.set('status', id);
            setParams(next, { replace: true });
          }}
          tabs={FILTERS}
        />
        {q.isLoading ? (
          <div className="stack" style={{ marginTop: 12 }}>
            <Skeleton height={56} />
            <Skeleton height={56} />
          </div>
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data!.length ? (
          <EmptyState icon="check" title={filter === 'open' ? 'No questions waiting' : 'Nothing here yet'} body="When a client asks something in their portal it appears here, and the account manager is notified." />
        ) : (
          <ul className="query-list">
            {q.data!.map((r) => (
              <li key={r.message.id}>
                <button type="button" className="query-row" onClick={() => setOpenRow(r)}>
                  <span className="row between" style={{ gap: 8 }}>
                    <strong>
                      {r.clientName}
                      {r.company ? <span className="muted"> · {r.company}</span> : null}
                    </strong>
                    <span className="xs muted">{relativeTime(r.message.createdAt)}</span>
                  </span>
                  <span className="query-body sm">{r.message.body}</span>
                  <span className="row xs muted" style={{ gap: 8, flexWrap: 'wrap' }}>
                    {r.message.topic && <Badge tone={r.message.topic === 'payment' ? 'gold' : 'default'}>{PORTAL_TOPIC_LABEL[r.message.topic]}</Badge>}
                    <span>Account manager: {byId(r.managerId ?? '')?.name ?? '—'}</span>
                    {r.message.resolvedAt ? <Badge tone="success">Answered</Badge> : <Badge tone="warning">Waiting</Badge>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Dialog open={!!openRow} onClose={() => setOpenRow(null)} title={openRow ? `${openRow.clientName}${openRow.company ? ' · ' + openRow.company : ''}` : 'Conversation'}>
        {openRow && (
          <>
            {crm && (openRow.leadId || openRow.dealId) && (
              <p className="sm" style={{ margin: 0 }}>
                <Link to={openRow.leadId ? `/app/leads/${openRow.leadId}` : `/app/deals/${openRow.dealId}`}>Open the client’s record</Link>
              </p>
            )}
            <InboxThread contactId={openRow.contactId} />
          </>
        )}
      </Dialog>
    </>
  );
}

function InboxThread({ contactId }: { contactId: string }) {
  const q = useQuery({ queryKey: ['client-portal-admin', contactId], queryFn: () => api.getClientPortal(contactId) });
  if (q.isLoading) return <Skeleton height={160} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return <Thread contactId={contactId} data={q.data!} />;
}
