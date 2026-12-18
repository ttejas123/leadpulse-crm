import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { noteKindLabel, type NoteListQuery } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { formatDateTime, relativeTime } from '@/lib/format';
import type { Note, NoteRow } from '@/lib/types';
import { PageHead } from '@/app/AppShell';
import { usePageTitle } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { Badge, Button, Dialog, EmptyState, ErrorState, Skeleton, useToast } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { NoteBody } from '../shared/MentionInput';
import { useQuickNote } from '../shared/QuickNote';

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** All notes in one place: search, filter by type, person and "shared with client"; share any note. */
export function NotesPage() {
  usePageTitle('Notes');
  const { session, can } = useAuthed();
  const { members, byId } = useMembers();
  const { openQuickNote, enabled: quickNotes } = useQuickNote();
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(params.get('q') ?? '');
  const q = useDebounced(text.trim(), 250);
  const kind = (params.get('kind') as NoteListQuery['kind']) || undefined;
  const author = params.get('by') ?? '';
  const shared = params.get('shared') === '1';
  const [sharing, setSharing] = useState<NoteRow | null>(null);

  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  useEffect(() => {
    if ((params.get('q') ?? '') !== q) setParam('q', q);
    // Keep the search in the URL once typing settles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const filters: NoteListQuery = { ...(q ? { q } : {}), ...(kind ? { kind } : {}), ...(author ? { authorId: author === 'me' ? session.user.id : author } : {}), ...(shared ? { shared: true } : {}) };
  const list = useInfiniteQuery({
    queryKey: ['all-notes', filters],
    queryFn: ({ pageParam }) => api.listAllNotes({ ...filters, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: '' as string,
    getNextPageParam: (last) => last.pageInfo.nextCursor ?? undefined,
  });
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];
  const writers = members.filter((m) => m.status === 'active' && m.role !== 'viewer');

  return (
    <>
      <PageHead
        title="Notes"
        subtitle="Every note, call and meeting in one place. Click a client to open their page."
        actions={
          quickNotes ? (
            <Button variant="primary" icon="pen" onClick={() => openQuickNote({ kind: 'call' })}>
              New quick note
            </Button>
          ) : undefined
        }
      />
      <section className="card">
        <div className="notes-filters">
          <label className="sr-only" htmlFor="notes-search">
            Search notes
          </label>
          <div className="notes-search">
            <Icon name="search" size={16} />
            <input id="notes-search" className="input" placeholder="Search note text or client…" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <select className="select" aria-label="Type" value={kind ?? ''} onChange={(e) => setParam('kind', e.target.value)}>
            <option value="">All types</option>
            <option value="call">Calls</option>
            <option value="meeting">Meetings</option>
            <option value="note">Notes</option>
          </select>
          <select className="select" aria-label="Written by" value={author} onChange={(e) => setParam('by', e.target.value)}>
            <option value="">Everyone</option>
            <option value="me">Me</option>
            {can('deals.viewAll') &&
              writers
                .filter((m) => m.id !== session.user.id)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
          </select>
          <label className="checkbox sm">
            <input type="checkbox" checked={shared} onChange={(e) => setParam('shared', e.target.checked ? '1' : '')} />
            <span>Shared with client</span>
          </label>
        </div>

        {list.isLoading ? (
          <div className="stack" style={{ marginTop: 16 }}>
            <Skeleton height={72} />
            <Skeleton height={72} />
            <Skeleton height={72} />
          </div>
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon="pen"
            title={q || kind || author || shared ? 'No notes match' : 'No notes yet'}
            body={q || kind || author || shared ? 'Try a different search or clear the filters.' : 'Use “Quick note” in the top bar (or Alt+N) during a call or meeting. Every note you save appears here.'}
          />
        ) : (
          <ul className="notes-list">
            {rows.map((r) => {
              const label = noteKindLabel(r.note.kind, r.note.durationMinutes);
              return (
                <li key={r.note.id} className="notes-item">
                  <div className="row between" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
                    <span className="notes-client">
                      <Link to={r.link}>{r.clientName}</Link>
                      {r.company && <span className="muted"> · {r.company}</span>}
                      {r.subjectLabel !== r.clientName && <span className="xs muted"> · {r.subjectLabel}</span>}
                    </span>
                    <span className="row" style={{ gap: 6 }}>
                      {label && <Badge tone="info">{label}</Badge>}
                      {r.note.sharedAt && (
                        <Badge tone="success">
                          <Icon name="check" size={11} /> Shared with client
                        </Badge>
                      )}
                    </span>
                  </div>
                  <p className="notes-body">
                    <NoteBody body={r.note.body} mentions={r.note.mentions} nameOf={(id) => byId(id)?.name} />
                  </p>
                  <div className="row between xs muted" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <time dateTime={r.note.createdAt} title={formatDateTime(r.note.createdAt)}>
                      {r.note.authorId === 'website-form' ? 'Website form' : (byId(r.note.authorId)?.name ?? 'Former member')} · {relativeTime(r.note.createdAt)}
                    </time>
                    {can('leads.write') && (
                      <button type="button" className="link-button xs" onClick={() => setSharing(r)}>
                        <Icon name="globe" size={12} /> {r.note.sharedAt ? 'Share again' : 'Share with client'}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {list.hasNextPage && (
          <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
            <Button loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
              Load more
            </Button>
          </div>
        )}
      </section>
      {sharing && <ShareNoteDialog note={sharing.note} clientName={sharing.clientName} clientLink={sharing.link} onClose={() => setSharing(null)} />}
    </>
  );
}

/**
 * Sends a copy of a note to the client's portal. The text is editable first, because notes are
 * written for the team and may contain things the client should not read.
 */
export function ShareNoteDialog({ note, clientName, clientLink, onClose }: { note: Note; clientName: string; clientLink?: string; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [body, setBody] = useState(note.body);
  const [error, setError] = useState('');
  const [noLink, setNoLink] = useState<string | null>(null);
  const share = useMutation({
    mutationFn: () => api.shareNoteWithClient(note.id, { body: body.trim() }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['all-notes'] });
      qc.invalidateQueries({ queryKey: ['notes', note.subjectType, note.subjectId] });
      qc.invalidateQueries({ queryKey: ['client-portal-admin', r.contactId] });
      if (r.hasPortalLink) {
        toast(`Shared — ${clientName.split(/\s+/)[0]} sees it in their portal`);
        onClose();
      } else setNoLink(r.contactId);
    },
    onError: (e) => setError(e instanceof ApiError && e.fields ? Object.values(e.fields)[0] : errorMessage(e)),
  });

  if (noLink) {
    return (
      <Dialog
        open
        onClose={onClose}
        title="Shared — one more step"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Later
            </Button>
            {clientLink && (
              <Link to={clientLink} className="btn btn-primary" onClick={onClose}>
                Open client page
              </Link>
            )}
          </>
        }
      >
        <p className="sm" style={{ margin: 0 }}>
          The note is in {clientName}’s portal conversation, but they don’t have a portal link yet. On their page, use <strong>Client portal → Give client access</strong> and send them the link. They will then see this note and everything else you share.
        </p>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Share with ${clientName}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon="globe" loading={share.isPending} onClick={() => (body.trim() ? share.mutate() : setError('Write what the client should see'))}>
            Share with client
          </Button>
        </>
      }
    >
      <div className="alert alert-warning sm" role="note">
        The client will read this in their portal. Edit out anything internal (prices you haven’t agreed, colleagues’ comments) before sharing. Your original note is not changed.
      </div>
      <label className="label" htmlFor="share-note-body">
        What the client will see
      </label>
      <textarea id="share-note-body" className="textarea" rows={7} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} aria-invalid={!!error || undefined} />
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </Dialog>
  );
}
