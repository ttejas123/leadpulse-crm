import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { followUpSchema, zodFieldErrors } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { formatDateTime, fromLocalInput, relativeTime, toLocalInput } from '@/lib/format';
import type { FollowUp } from '@/lib/types';
import { useAuthed, useMembers } from '@/app/session';
import { Avatar, Badge, Button, Dialog, Input, Select, Skeleton, Textarea, useToast } from '@/components/ui';

type Subject = { type: 'lead' | 'deal'; id: string };

/** Notes are plain text and rendered as text nodes — never as HTML. */
export function NotesPanel({ subject, canWrite }: { subject: Subject; canWrite: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { byId } = useMembers();
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const key = ['notes', subject.type, subject.id];
  const notes = useQuery({ queryKey: key, queryFn: () => api.listNotes(subject.type, subject.id) });
  const add = useMutation({
    mutationFn: () => api.addNote(subject.type, subject.id, body),
    onSuccess: () => {
      setBody('');
      qc.invalidateQueries({ queryKey: key });
      toast('Note added');
    },
    onError: (e) => setError(errorMessage(e)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!body.trim()) return setError('Write a note first');
    setError('');
    add.mutate();
  }

  return (
    <section className="card" aria-labelledby={`notes-${subject.id}`}>
      <h2 id={`notes-${subject.id}`} className="card-title" style={{ marginBottom: 16 }}>
        Notes
      </h2>
      {canWrite && (
        <form onSubmit={submit} className="stack-sm" style={{ marginBottom: 20 }}>
          <label className="sr-only" htmlFor={`note-${subject.id}`}>
            Add a note
          </label>
          <textarea
            id={`note-${subject.id}`}
            className="textarea"
            placeholder="Add a note…"
            value={body}
            maxLength={10000}
            onChange={(e) => setBody(e.target.value)}
            aria-invalid={error ? true : undefined}
          />
          {error && <span className="field-error">{error}</span>}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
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
              <p style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{n.body}</p>
              <time dateTime={n.createdAt}>
                {byId(n.authorId)?.name ?? 'Former member'} · {relativeTime(n.createdAt)}
              </time>
            </li>
          ))}
        </ul>
      )}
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
