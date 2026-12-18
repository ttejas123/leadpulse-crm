import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Member } from '@/lib/types';
import { Avatar } from '@/components/ui';

/** Finds an "@query" being typed just before the caret (start of text or after whitespace). */
function activeQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([\p{L}\p{M}'’-]{0,30}(?: [\p{L}\p{M}'’-]{0,30})?)$/u.exec(before);
  if (!m) return null;
  return { start: caret - m[2].length - 1, query: m[2] };
}

/**
 * Textarea with @mention suggestions. Picking a person inserts "@Full Name " and records their id.
 * Only `people` (those allowed to open the record) are suggested.
 */
export function MentionInput({
  id,
  value,
  onChange,
  mentions,
  onMentionsChange,
  people,
  placeholder,
  invalid,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  mentions: string[];
  onMentionsChange: (ids: string[]) => void;
  people: Member[];
  placeholder?: string;
  invalid?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [q, setQ] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);

  const matches = useMemo(() => {
    if (!q) return [];
    const needle = q.query.toLowerCase();
    return people.filter((p) => p.name.toLowerCase().split(' ').some((part) => part.startsWith(needle)) || p.name.toLowerCase().startsWith(needle)).slice(0, 6);
  }, [q, people]);
  const open = !!q && matches.length > 0;

  const sync = (text: string, caret: number) => {
    setQ(activeQuery(text, caret));
    setActive(0);
  };

  const pick = (m: Member) => {
    if (!q) return;
    const caret = ref.current?.selectionStart ?? value.length;
    const next = `${value.slice(0, q.start)}@${m.name} ${value.slice(caret)}`;
    onChange(next);
    if (!mentions.includes(m.id)) onMentionsChange([...mentions, m.id]);
    setQ(null);
    const pos = q.start + m.name.length + 2;
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(pos, pos);
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (a + 1) % matches.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a - 1 + matches.length) % matches.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      pick(matches[active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setQ(null);
    }
  };

  const listId = `${id}-mentions`;
  return (
    <div className="mention-wrap">
      <textarea
        ref={ref}
        id={id}
        className="textarea"
        placeholder={placeholder}
        value={value}
        maxLength={10000}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        aria-invalid={invalid || undefined}
        onChange={(e) => {
          onChange(e.target.value);
          sync(e.target.value, e.target.selectionStart);
        }}
        onKeyDown={onKeyDown}
        onClick={(e) => sync(value, e.currentTarget.selectionStart)}
        onBlur={() => setTimeout(() => setQ(null), 120)}
      />
      {open && (
        <ul className="mention-menu" id={listId} role="listbox" aria-label="People you can tag">
          {matches.map((m, i) => (
            <li
              key={m.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(m);
              }}
              onMouseEnter={() => setActive(i)}
            >
              <Avatar name={m.name} />
              <span className="grow">{m.name}</span>
              <span className="xs muted">{m.role}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Keeps only mentions whose "@Name" is still in the text (the user may have deleted it). */
export function mentionsStillPresent(text: string, ids: string[], people: Member[]): string[] {
  return ids.filter((id) => {
    const p = people.find((x) => x.id === id);
    return !!p && text.includes(`@${p.name}`);
  });
}

/** Renders a note: tagged names are highlighted; everything stays a text node (never HTML). */
export function NoteBody({ body, mentions, nameOf }: { body: string; mentions?: string[]; nameOf: (id: string) => string | undefined }) {
  const names = (mentions ?? []).map(nameOf).filter((n): n is string => !!n).sort((a, b) => b.length - a.length);
  if (!names.length) return <>{body}</>;
  const parts: ReactNode[] = [];
  let rest = body;
  let key = 0;
  while (rest) {
    let best = -1;
    let bestName = '';
    for (const n of names) {
      const i = rest.indexOf(`@${n}`);
      if (i >= 0 && (best < 0 || i < best)) {
        best = i;
        bestName = n;
      }
    }
    if (best < 0) {
      parts.push(rest);
      break;
    }
    if (best > 0) parts.push(rest.slice(0, best));
    parts.push(
      <span key={key++} className="mention">
        @{bestName}
      </span>,
    );
    rest = rest.slice(best + bestName.length + 1);
  }
  return <>{parts}</>;
}
