import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { canMention, followUpSchema, noteKindLabel, zodFieldErrors } from '@leadpulse/contracts';
import { MentionInput, mentionsStillPresent, NoteBody } from './MentionInput';
import { useQuickNote } from './QuickNote';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { formatDateTime, fromLocalInput, relativeTime, toLocalInput } from '@/lib/format';
import type { FollowUp, Note } from '@/lib/types';
import { Link } from 'react-router-dom';
import { ShareNoteDialog } from '../notes/NotesPage';
import { useAuthed, useMembers } from '@/app/session';
import { Avatar, Badge, Button, Dialog, Input, Select, Skeleton, Textarea, useToast } from '@/components/ui';

type Subject = { type: 'lead' | 'deal'; id: string };

/** Notes are plain text and rendered as text nodes — never as HTML. Type @ to tag a teammate. */
export function NotesPanel({ subject, canWrite, ownerId, label, clientName }: { subject: Subject; canWrite: boolean; ownerId: string; label?: string; clientName?: string }) {
  const qc = useQueryClient();
  const [sharing, setSharing] = useState<Note | null>(null);
  const { openQuickNote, enabled: quickNotes } = useQuickNote();
  const toast = useToast();
  const { session } = useAuthed();
  const { byId, members } = useMembers();
  const [body, setBody] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [error, setError] = useState('');
  const key = ['notes', subject.type, subject.id];
  const notes = useQuery({ queryKey: key, queryFn: () => api.listNotes(subject.type, subject.id) });
  // Same rule as the server: only people who can open this record can be tagged.
  const people = members.filter((m) => m.id !== session.user.id && canMention(m, ownerId));
  const add = useMutation({
    mutationFn: () => api.addNote(subject.type, subject.id, body, mentionsStillPresent(body, mentions, people)),
    onSuccess: (n) => {
      setBody('');
      setMentions([]);
      qc.invalidateQueries({ queryKey: key });
      const tagged = n.mentions?.length ?? 0;
      toast(tagged ? `Note added · ${tagged} ${tagged === 1 ? 'person' : 'people'} notified` : 'Note added');
    },
    onError: (e) => setError(e instanceof ApiError && e.fields ? Object.values(e.fields)[0] : errorMessage(e)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!body.trim()) return setError('Write a note first');
    setError('');
    add.mutate();
  }

  return (
    <section className="card" aria-labelledby={`notes-${subject.id}`}>
      <div className="row between" style={{ marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
        <h2 id={`notes-${subject.id}`} className="card-title">
          Notes
        </h2>
        {canWrite && quickNotes && label && (
          <div className="row" style={{ gap: 4 }}>
            <Button size="sm" variant="ghost" icon="phone" onClick={() => openQuickNote({ kind: 'call', target: { ...subject, label } })}>
              Log call
            </Button>
            <Button size="sm" variant="ghost" icon="users" onClick={() => openQuickNote({ kind: 'meeting', target: { ...subject, label } })}>
              Log meeting
            </Button>
          </div>
        )}
      </div>
      {canWrite && (
        <form onSubmit={submit} className="stack-sm" style={{ marginBottom: 20 }}>
          <label className="sr-only" htmlFor={`note-${subject.id}`}>
            Add a note
          </label>
          <MentionInput
            id={`note-${subject.id}`}
            placeholder={people.length ? 'Add a note… type @ to tag a teammate' : 'Add a note…'}
            value={body}
            onChange={setBody}
            mentions={mentions}
            onMentionsChange={setMentions}
            people={people}
            invalid={!!error}
          />
          {error && <span className="field-error">{error}</span>}
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="xs muted">{people.length ? 'Tagged people get a notification.' : ''}</span>
            <Button size="sm" type="submit" loading={add.isPending}>
              Add note
            </Button>
          </div>
        </form>
      )}
      {notes.isLoading ? (
        <Skeleton height={48} />
      ) : notes.isError ? (
        <p className="field-error">{errorMessage(notes.error)}</p>
      ) : !notes.data?.length ? (
        <p className="small muted" style={{ margin: 0 }}>
          No notes yet.
        </p>
      ) : (
        <ul className="timeline">
          {notes.data.map((n) => (
            <li key={n.id}>
              {(noteKindLabel(n.kind, n.durationMinutes) || n.sharedAt) && (
                <span className="note-kind row" style={{ gap: 6 }}>
                  {noteKindLabel(n.kind, n.durationMinutes) && <Badge tone="info">{noteKindLabel(n.kind, n.durationMinutes)}</Badge>}
                  {n.sharedAt && <Badge tone="success">Shared with client</Badge>}
                </span>
              )}
              <p style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                <NoteBody body={n.body} mentions={n.mentions} nameOf={(id) => byId(id)?.name} />
              </p>
              <time dateTime={n.createdAt}>
                {n.authorId === 'website-form' ? 'Website form' : (byId(n.authorId)?.name ?? 'Former member')} · {relativeTime(n.createdAt)}
                {canWrite && (
                  <>
                    {' · '}
                    <button type="button" className="link-button xs" onClick={() => setSharing(n)}>
                      {n.sharedAt ? 'Share again' : 'Share with client'}
                    </button>
                  </>
                )}
              </time>
            </li>
          ))}
        </ul>
      )}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
        <Link to="/app/notes" className="xs">
          All notes →
        </Link>
      </div>
      {sharing && <ShareNoteDialog note={sharing} clientName={clientName ?? label ?? 'the client'} onClose={() => setSharing(null)} />}
    </section>
  );
}

export function followUpTone(f: FollowUp): 'danger' | 'gold' | 'success' | 'default' {
  if (f.status === 'completed') return 'success';
  const due = new Date(f.dueAt);
  if (due < new Date()) return 'danger';
  if (due.toDateString() === new Date().toDateString()) return 'gold';
  return 'default';
}

export function FollowUpsPanel({ subject, canWrite }: { subject: Subject; canWrite: boolean }) {
  const { session } = useAuthed();
  const { byId } = useMembers();
  const [open, setOpen] = useState(false);
  const params = subject.type === 'deal' ? { dealId: subject.id } : { leadId: subject.id };
  const list = useQuery({ queryKey: ['follow-ups', 'subject', subject.id], queryFn: () => api.listFollowUps({ scope: 'upcoming', ...params }) });
  const actions = useFollowUpActions();

  return (
    <section className="card" aria-labelledby={`fu-${subject.id}`}>
      <div className="row between" style={{ marginBottom: 16 }}>
        <h2 id={`fu-${subject.id}`} className="card-title">
          Follow-ups
        </h2>
        {canWrite && (
          <Button size="sm" icon="plus" onClick={() => setOpen(true)}>
            Schedule
          </Button>
        )}
      </div>
      {list.isLoading ? (
        <Skeleton height={40} />
      ) : !list.data?.length ? (
        <p className="small muted" style={{ margin: 0 }}>
          Nothing scheduled.
        </p>
      ) : (
        <div className="stack-sm">
          {list.data.map((f) => (
            <div key={f.id} className="row" style={{ padding: 12, border: '1px solid var(--line)', borderRadius: 10, alignItems: 'flex-start' }}>
              <div className="grow">
                <div className="small" style={{ fontWeight: 600, textDecoration: f.status === 'completed' ? 'line-through' : undefined }}>
                  {f.note || 'Follow up'}
                </div>
                <div className="xs muted">
                  {formatDateTime(f.dueAt, session.user.timezone)} · {byId(f.assigneeId)?.name}
                </div>
              </div>
              <Badge tone={followUpTone(f)}>{f.status === 'completed' ? 'Done' : relativeTime(f.dueAt)}</Badge>
              {canWrite && f.status !== 'completed' && (
                <Button size="sm" variant="ghost" aria-label={`Complete: ${f.note ?? 'follow-up'}`} onClick={() => actions.mutate({ id: f.id, action: { type: 'complete' } })}>
                  Done
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      <ScheduleDialog open={open} onClose={() => setOpen(false)} subject={params} />
    </section>
  );
}

export function useFollowUpActions() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: Parameters<typeof api.updateFollowUp>[1] }) => api.updateFollowUp(id, action),
    onSuccess: (_f, v) => {
      toast(v.action.type === 'complete' ? 'Follow-up completed' : v.action.type === 'snooze' ? 'Follow-up snoozed' : 'Follow-up rescheduled');
      qc.invalidateQueries({ queryKey: ['follow-ups'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (e) => {
      toast(errorMessage(e), 'error');
      qc.invalidateQueries({ queryKey: ['follow-ups'] });
    },
  });
}

export function ScheduleDialog({ open, onClose, subject }: { open: boolean; onClose: () => void; subject: { dealId?: string; leadId?: string } }) {
  const { session, can } = useAuthed();
  const { assignable } = useMembers();
  const qc = useQueryClient();
  const toast = useToast();
  const tomorrow = new Date(Date.now() + 86_400_000);
  tomorrow.setHours(10, 0, 0, 0);
  const [form, setForm] = useState({ assigneeId: session.user.id, due: toLocalInput(tomorrow.toISOString()), note: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});

  const create = useMutation({
    mutationFn: () => api.createFollowUp(subject, { assigneeId: form.assigneeId, dueAt: fromLocalInput(form.due), note: form.note || undefined }),
    onSuccess: () => {
      toast('Follow-up scheduled');
      qc.invalidateQueries({ queryKey: ['follow-ups'] });
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.fields) setErrors(e.fields);
      else toast(errorMessage(e), 'error');
    },
  });

  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!form.due) return setErrors({ dueAt: 'Choose a date and time' });
    const parsed = followUpSchema.safeParse({ assigneeId: form.assigneeId, dueAt: fromLocalInput(form.due), note: form.note || undefined });
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    if (new Date(form.due) <= new Date()) return setErrors({ dueAt: 'Choose a time in the future' });
    setErrors({});
    create.mutate();
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Schedule follow-up"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={create.isPending} onClick={() => submit()}>
            Schedule
          </Button>
        </>
      }
    >
      <form className="stack" onSubmit={submit} noValidate>
        <Input
          label="Due"
          type="datetime-local"
          required
          value={form.due}
          onChange={(e) => setForm({ ...form, due: e.target.value })}
          error={errors.dueAt}
          hint={`Your local time. Workspace timezone: ${session.workspace.timezone}`}
        />
        <Select label="Assignee" value={form.assigneeId} onChange={(e) => setForm({ ...form, assigneeId: e.target.value })} error={errors.assigneeId} disabled={!can('leads.assign')}>
          {(can('leads.assign') ? assignable : assignable.filter((m) => m.id === session.user.id)).map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
        <Textarea label="Note" value={form.note} maxLength={2000} onChange={(e) => setForm({ ...form, note: e.target.value })} error={errors.note} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

export function OwnerChip({ id }: { id: string }) {
  const { byId } = useMembers();
  const m = byId(id);
  if (!m) return <span className="muted">—</span>;
  return (
    <span className="row" style={{ gap: 8 }}>
      <Avatar name={m.name} />
      {m.name}
    </span>
  );
}
