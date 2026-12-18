import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MAX_NOTE_MINUTES, NOTE_KIND_LABEL, type NoteKind } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { Button, useToast } from '@/components/ui';
import { Icon, type IconName } from '@/components/Icon';
import { useAuthed } from '@/app/session';

/**
 * Quick notes: jot things down while on a call or in a meeting with a client, from any page.
 * The panel is docked (not a modal), so the rest of the app stays usable; it can be minimised
 * with the timer still running. The draft is kept in this browser until it is saved or discarded,
 * so navigating away or reloading never loses it.
 */

export interface QuickNoteTarget {
  type: 'lead' | 'deal';
  id: string;
  label: string;
}

interface Draft {
  open: boolean;
  minimised: boolean;
  kind: NoteKind;
  target: QuickNoteTarget | null;
  body: string;
  /** Timer: when it was (re)started, plus time already counted before that. */
  startedAt: number | null;
  elapsedMs: number;
  minutes: string;
}

const EMPTY: Draft = { open: false, minimised: false, kind: 'call', target: null, body: '', startedAt: null, elapsedMs: 0, minutes: '' };
const KIND_ICON: Record<NoteKind, IconName> = { call: 'phone', meeting: 'users', note: 'pen' };
const PLACEHOLDER: Record<NoteKind, string> = {
  call: 'What did you talk about? What happens next?',
  meeting: 'Who was there, what was agreed, next steps…',
  note: 'Write a note…',
};
const PROMPTS = ['Next steps: ', 'Budget: ', 'Decision maker: ', 'Timeline: ', 'Concerns: '];

interface Ctx {
  /** Opens the panel, optionally preset to a kind and a client. Keeps an unsaved draft's text. */
  openQuickNote: (preset?: { kind?: NoteKind; target?: QuickNoteTarget }) => void;
  enabled: boolean;
}
const QuickNoteCtx = createContext<Ctx>({ openQuickNote: () => {}, enabled: false });
export const useQuickNote = () => useContext(QuickNoteCtx);

const storageKey = (userId: string) => `leadpulse.quicknote.v1:${userId}`;
function loadDraft(userId: string): Draft {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return EMPTY;
    const d = { ...EMPTY, ...(JSON.parse(raw) as Partial<Draft>) };
    return { ...d, kind: (['call', 'meeting', 'note'] as const).includes(d.kind) ? d.kind : 'call' };
  } catch {
    return EMPTY;
  }
}

const elapsed = (d: Draft, now = Date.now()) => d.elapsedMs + (d.startedAt ? now - d.startedAt : 0);
const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

export function QuickNoteProvider({ userId, enabled, children }: { userId: string; enabled: boolean; children: ReactNode }) {
  const [draft, setDraft] = useState<Draft>(() => (enabled ? loadDraft(userId) : EMPTY));
  const update = useCallback((patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => setDraft((d) => ({ ...d, ...(typeof patch === 'function' ? patch(d) : patch) })), []);

  // Persist every change, so a reload or a crash never loses what was typed.
  useEffect(() => {
    if (!enabled) return;
    try {
      if (draft === EMPTY) localStorage.removeItem(storageKey(userId));
      else localStorage.setItem(storageKey(userId), JSON.stringify(draft));
    } catch {
      /* storage full or blocked: the draft still lives in memory */
    }
  }, [draft, enabled, userId]);

  // Warn before closing the tab with unsaved text.
  useEffect(() => {
    if (!draft.body.trim()) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [draft.body]);

  const openQuickNote = useCallback<Ctx['openQuickNote']>(
    (preset) =>
      update((d) => ({
        open: true,
        minimised: false,
        kind: preset?.kind ?? d.kind,
        // A preset client replaces the current one only when nothing has been written yet.
        target: preset?.target && (!d.body.trim() || !d.target) ? preset.target : d.target,
      })),
    [update],
  );

  // Alt+N opens the panel from anywhere.
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        openQuickNote();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [enabled, openQuickNote]);

  const value = useMemo(() => ({ openQuickNote, enabled }), [openQuickNote, enabled]);
  return (
    <QuickNoteCtx.Provider value={value}>
      {children}
      {enabled && draft.open && <QuickNotePanel draft={draft} update={update} reset={() => setDraft(EMPTY)} />}
    </QuickNoteCtx.Provider>
  );
}

/** Top-bar button. */
export function QuickNoteButton() {
  const { openQuickNote, enabled } = useQuickNote();
  if (!enabled) return null;
  return (
    <button type="button" className="btn btn-ghost quicknote-trigger" onClick={() => openQuickNote()} title="Quick note (Alt+N)" aria-keyshortcuts="Alt+N">
      <Icon name="pen" size={16} />
      <span className="label-text">Quick note</span>
    </button>
  );
}

function useTick(running: boolean) {
  const [, setN] = useState(0);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setN((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [running]);
}

/** The record open on the current page, offered as the client when none is chosen. */
function usePageRecord(active: boolean): QuickNoteTarget | null {
  const { pathname } = useLocation();
  const m = /^\/app\/(leads|deals)\/([^/]+)$/.exec(pathname);
  const type = m ? (m[1] === 'leads' ? 'lead' : 'deal') : null;
  const id = m?.[2] ?? '';
  const q = useQuery({
    queryKey: ['quicknote-page', type, id],
    queryFn: async (): Promise<QuickNoteTarget> => {
      if (type === 'lead') {
        const l = await api.getLead(id);
        return { type: 'lead', id, label: `${l.name}${l.company ? ' · ' + l.company : ''}` };
      }
      const d = await api.getDeal(id);
      return { type: 'deal', id, label: d.title };
    },
    enabled: active && !!type && id !== 'new',
    staleTime: 60_000,
    retry: false,
  });
  return q.data ?? null;
}

function QuickNotePanel({ draft, update, reset }: { draft: Draft; update: (p: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => void; reset: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const nav = useNavigate();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState('');
  const timed = draft.kind !== 'note';
  useTick(!!draft.startedAt);
  const pageRecord = usePageRecord(!draft.target);
  const [pickerHint, setPickerHint] = useState(false);

  // Opened on a lead or deal page with no client chosen yet: use that record (one click to change it).
  useEffect(() => {
    if (pageRecord && !draft.target) update({ target: pageRecord });
    // Only when the page's record first loads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageRecord]);

  useEffect(() => {
    if (!draft.minimised) requestAnimationFrame(() => (draft.target ? textRef.current?.focus() : document.getElementById('quicknote-search')?.focus()));
    // Focus only when the panel opens or is restored.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.minimised]);

  const startStop = () =>
    update((d) =>
      d.startedAt
        ? { startedAt: null, elapsedMs: elapsed(d), minutes: d.minutes || String(Math.max(1, Math.ceil(elapsed(d) / 60_000))) }
        : { startedAt: Date.now() },
    );

  const minutesValue = (): number | undefined => {
    if (!timed) return undefined;
    const typed = draft.minutes.trim();
    if (typed) return Number(typed);
    const ms = elapsed(draft);
    return ms > 0 ? Math.max(1, Math.ceil(ms / 60_000)) : undefined;
  };

  const save = useMutation({
    mutationFn: () => {
      const t = draft.target!;
      return api.addNote(t.type, t.id, draft.body.trim(), [], { kind: draft.kind, durationMinutes: minutesValue() });
    },
    onSuccess: () => {
      const t = draft.target!;
      qc.invalidateQueries({ queryKey: ['notes', t.type, t.id] });
      qc.invalidateQueries({ queryKey: [t.type === 'lead' ? 'lead' : 'deal', t.id] });
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['work-report'] });
      qc.invalidateQueries({ queryKey: ['all-notes'] });
      reset();
      toast(`${NOTE_KIND_LABEL[draft.kind]} saved to ${t.label}. Find it any time under Notes in the sidebar.`);
    },
    onError: (e) => setError(e instanceof ApiError && e.fields ? Object.values(e.fields)[0] : errorMessage(e)),
  });

  const submit = () => {
    if (!draft.body.trim()) return setError('Write something first');
    if (!draft.target) {
      // Keep the note; send the user to the client box instead of just refusing.
      setError('');
      setPickerHint(true);
      requestAnimationFrame(() => document.getElementById('quicknote-search')?.focus());
      return;
    }
    const m = minutesValue();
    if (m !== undefined && (!Number.isInteger(m) || m < 0 || m > MAX_NOTE_MINUTES)) return setError(`Duration must be 0–${MAX_NOTE_MINUTES} minutes`);
    setError('');
    save.mutate();
  };

  const addPrompt = (p: string) => {
    update((d) => ({ body: d.body && !d.body.endsWith('\n') ? `${d.body}\n${p}` : `${d.body}${p}` }));
    requestAnimationFrame(() => {
      const el = textRef.current;
      if (el) {
        el.focus();
        el.selectionStart = el.selectionEnd = el.value.length;
      }
    });
  };

  if (draft.minimised) {
    return (
      <button type="button" className="quicknote-pill" onClick={() => update({ minimised: false })} aria-label="Open quick note">
        <Icon name={KIND_ICON[draft.kind]} size={15} />
        <span>{NOTE_KIND_LABEL[draft.kind]}</span>
        {timed && (draft.startedAt || draft.elapsedMs > 0) && (
          <span className={`num ${draft.startedAt ? 'quicknote-live' : ''}`}>{clock(elapsed(draft))}</span>
        )}
        {draft.target && <span className="quicknote-pill-target">{draft.target.label}</span>}
      </button>
    );
  }

  return (
    <section
      className="quicknote"
      role="dialog"
      aria-modal="false"
      aria-labelledby="quicknote-h"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          submit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          update({ minimised: true });
        }
      }}
    >
      <header className="quicknote-head">
        <h2 id="quicknote-h">Quick note</h2>
        <div className="row" style={{ gap: 2 }}>
          <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Minimise (keeps your note and timer)" title="Minimise" onClick={() => update({ minimised: true })}>
            <Icon name="minus" size={16} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            aria-label="Close"
            title="Close"
            onClick={() => {
              if (draft.body.trim() && !window.confirm('Discard this note? What you wrote will be lost.')) return;
              reset();
            }}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      </header>

      <div className="quicknote-body">
        <div className="quicknote-kinds" role="group" aria-label="Type of note">
          {(['call', 'meeting', 'note'] as const).map((k) => (
            <button key={k} type="button" aria-pressed={draft.kind === k} onClick={() => update({ kind: k })}>
              <Icon name={KIND_ICON[k]} size={14} /> {NOTE_KIND_LABEL[k]}
            </button>
          ))}
        </div>

        <ClientPicker
          target={draft.target}
          suggestion={pageRecord}
          hint={pickerHint}
          onPick={(t) => {
            update({ target: t });
            setError('');
            setPickerHint(false);
            requestAnimationFrame(() => textRef.current?.focus());
          }}
          onClear={() => update({ target: null })}
          onOpen={(t) => nav(t.type === 'lead' ? `/app/leads/${t.id}` : `/app/deals/${t.id}`)}
        />

        {timed && (
          <div className="quicknote-timer">
            <span className={`num quicknote-clock ${draft.startedAt ? 'quicknote-live' : ''}`} aria-live="off">
              {clock(elapsed(draft))}
            </span>
            <Button size="sm" variant={draft.startedAt ? 'secondary' : 'ghost'} onClick={startStop}>
              {draft.startedAt ? 'Stop timer' : draft.elapsedMs ? 'Resume timer' : 'Start timer'}
            </Button>
            <label className="quicknote-minutes">
              <input
                className="input"
                type="number"
                min={0}
                max={MAX_NOTE_MINUTES}
                inputMode="numeric"
                placeholder={elapsed(draft) ? String(Math.max(1, Math.ceil(elapsed(draft) / 60_000))) : '—'}
                value={draft.minutes}
                onChange={(e) => update({ minutes: e.target.value })}
                aria-label="Duration in minutes"
              />
              <span className="xs muted">min</span>
            </label>
          </div>
        )}

        <label className="sr-only" htmlFor="quicknote-text">
          Note
        </label>
        <textarea
          id="quicknote-text"
          ref={textRef}
          className="textarea quicknote-text"
          placeholder={PLACEHOLDER[draft.kind]}
          value={draft.body}
          maxLength={10_000}
          onChange={(e) => update({ body: e.target.value })}
          aria-invalid={!!error || undefined}
        />
        <div className="quicknote-prompts" aria-label="Add a heading">
          {PROMPTS.map((p) => (
            <button key={p} type="button" className="chip" onClick={() => addPrompt(p)}>
              + {p.replace(': ', '')}
            </button>
          ))}
        </div>
        {error && (
          <span className="field-error" role="alert">
            {error}
          </span>
        )}
      </div>

      <footer className="quicknote-foot">
        <span className="xs muted">Saved as you type in this browser · Ctrl+Enter to save</span>
        <Button variant="primary" size="sm" loading={save.isPending} onClick={submit}>
          Save {NOTE_KIND_LABEL[draft.kind].toLowerCase()}
        </Button>
      </footer>
    </section>
  );
}

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Search leads and deals the user can open; suggest the record on the current page. */
function ClientPicker({
  target,
  suggestion,
  hint,
  onPick,
  onClear,
  onOpen,
}: {
  target: QuickNoteTarget | null;
  suggestion: QuickNoteTarget | null;
  hint: boolean;
  onPick: (t: QuickNoteTarget) => void;
  onClear: () => void;
  onOpen: (t: QuickNoteTarget) => void;
}) {
  const { session } = useAuthed();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [addError, setAddError] = useState('');
  const term = useDebounced(text.trim(), 180);
  const results = useQuery({ queryKey: ['search', term], queryFn: () => api.search(term), enabled: !target && term.length >= 2, staleTime: 10_000 });
  // A new caller who is not in the CRM yet: add them as a lead owned by me, then attach the note.
  const addLead = useMutation({
    mutationFn: () => api.createLead({ name: text.trim(), ownerId: session.user.id, status: 'new', source: 'Call' }),
    onSuccess: (l) => {
      qc.invalidateQueries({ queryKey: ['leads'] });
      setText('');
      setAddError('');
      onPick({ type: 'lead', id: l.id, label: l.name });
    },
    onError: (e) => setAddError(e instanceof ApiError && e.fields ? Object.values(e.fields)[0] : errorMessage(e)),
  });

  if (target) {
    return (
      <div className="quicknote-target">
        <Icon name={target.type === 'lead' ? 'leads' : 'board'} size={15} />
        <button type="button" className="link-button quicknote-target-name" onClick={() => onOpen(target)} title="Open this record">
          {target.label}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClear}>
          Change
        </button>
      </div>
    );
  }

  const options: QuickNoteTarget[] = [
    ...(results.data?.leads ?? []).map((l) => ({ type: 'lead' as const, id: l.id, label: `${l.name}${l.company ? ' · ' + l.company : ''}` })),
    ...(results.data?.deals ?? []).map((d) => ({ type: 'deal' as const, id: d.id, label: d.title })),
  ];

  return (
    <div className="quicknote-picker">
      {suggestion && !text && (
        <button type="button" className="quicknote-suggest" onClick={() => onPick(suggestion)}>
          <Icon name={suggestion.type === 'lead' ? 'leads' : 'board'} size={14} />
          <span className="grow">
            Use this page: <strong>{suggestion.label}</strong>
          </span>
        </button>
      )}
      <label className={hint ? 'quicknote-hint' : 'sr-only'} htmlFor="quicknote-search">
        {hint ? 'Your note is kept. Which client is it for? Type a name below and pick it, then save again.' : 'Client'}
      </label>
      <input
        id="quicknote-search"
        className="input"
        placeholder="Which client? Search name, company or deal…"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // Enter picks the top match (Ctrl+Enter still saves the note).
          if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && options.length) {
            e.preventDefault();
            onPick(options[0]);
          }
        }}
        aria-invalid={hint || undefined}
        autoComplete="off"
        spellCheck={false}
      />
      {term.length >= 2 && (
        <ul className="quicknote-results" role="listbox" aria-label="Matching clients">
          {results.isFetching && !options.length ? (
            <li className="xs muted">Searching…</li>
          ) : options.length === 0 ? (
            <li className="xs muted">No leads or deals match “{term}”.</li>
          ) : (
            options.map((o) => (
              <li key={`${o.type}:${o.id}`}>
                <button type="button" role="option" aria-selected="false" onClick={() => onPick(o)}>
                  <Icon name={o.type === 'lead' ? 'leads' : 'board'} size={14} />
                  <span>{o.label}</span>
                  <span className="xs muted">{o.type === 'lead' ? 'Lead' : 'Deal'}</span>
                </button>
              </li>
            ))
          )}
          {!results.isFetching && term === text.trim() && (
            <li>
              <button type="button" className="quicknote-add" disabled={addLead.isPending} onClick={() => addLead.mutate()}>
                <Icon name="plus" size={14} />
                <span>{addLead.isPending ? 'Adding…' : <>Add “{term}” as a new lead</>}</span>
              </button>
            </li>
          )}
        </ul>
      )}
      {addError && (
        <span className="field-error" role="alert">
          {addError}
        </span>
      )}
    </div>
  );
}

/** Dashboard card: one click to start a call, meeting or note. */
export function QuickNoteCard() {
  const { openQuickNote, enabled } = useQuickNote();
  if (!enabled) return null;
  return (
    <section className="card quicknote-card" aria-labelledby="quicknote-card-h">
      <div>
        <h2 id="quicknote-card-h" className="card-title">
          On a call or in a meeting?
        </h2>
        <p className="small muted" style={{ margin: '4px 0 0' }}>
          Jot it down as you talk. It is saved to the client&rsquo;s notes and to the Notes page. Press <kbd>Alt</kbd> + <kbd>N</kbd> from any page.
        </p>
      </div>
      <div className="row-wrap" style={{ gap: 8 }}>
        <Button icon="phone" onClick={() => openQuickNote({ kind: 'call' })}>
          Log a call
        </Button>
        <Button icon="users" onClick={() => openQuickNote({ kind: 'meeting' })}>
          Log a meeting
        </Button>
        <Button icon="pen" variant="ghost" onClick={() => openQuickNote({ kind: 'note' })}>
          Write a note
        </Button>
      </div>
    </section>
  );
}
