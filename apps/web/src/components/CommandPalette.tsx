import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { Icon, type IconName } from './Icon';
import { companyHref } from './CompanyLink';

export interface PaletteLink {
  label: string;
  to: string;
  icon: IconName;
}

interface Item {
  key: string;
  group: string;
  label: string;
  sub?: string;
  icon: IconName;
  to: string;
}

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * Global search (Ctrl/⌘ + K): leads and deals the user can open, plus page shortcuts.
 * Record search is skipped for viewers (report-only role) — the API returns nothing for them anyway.
 */
export function CommandPalette({ open, onClose, links, searchRecords }: { open: boolean; onClose: () => void; links: PaletteLink[]; searchRecords: boolean }) {
  const nav = useNavigate();
  const [text, setText] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const term = useDebounced(text.trim(), 180);

  const results = useQuery({
    queryKey: ['search', term],
    queryFn: () => api.search(term),
    enabled: open && searchRecords && term.length >= 2,
    staleTime: 10_000,
  });
  // Companies come from the same rollup the Companies page uses, so visibility rules match it.
  const companies = useQuery({
    queryKey: ['companies', 'search', term],
    queryFn: () => api.listCompanies(term),
    enabled: open && searchRecords && term.length >= 2,
    staleTime: 10_000,
  });

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    setText('');
    setIndex(0);
    requestAnimationFrame(() => inputRef.current?.focus());
    return () => prev?.focus?.();
  }, [open]);

  const items = useMemo<Item[]>(() => {
    const t = text.trim().toLowerCase();
    const pages = links
      .filter((l) => !t || l.label.toLowerCase().includes(t))
      .map((l) => ({ key: `p:${l.to}`, group: 'Go to', label: l.label, icon: l.icon, to: l.to }));
    const r = term.length >= 2 ? results.data : undefined;
    const leads = (r?.leads ?? []).map((l) => ({
      key: `l:${l.id}`,
      group: 'Leads',
      label: l.name,
      sub: [l.company, l.status].filter(Boolean).join(' · '),
      icon: 'leads' as IconName,
      to: `/app/leads/${l.id}`,
    }));
    const deals = (r?.deals ?? []).map((d) => ({
      key: `d:${d.id}`,
      group: 'Deals',
      label: d.title,
      sub: `${formatMoney(d.amountMinor, d.currency)} · ${d.status}`,
      icon: 'board' as IconName,
      to: `/app/deals/${d.id}`,
    }));
    const orgs = (term.length >= 2 ? companies.data ?? [] : []).slice(0, 5).map((c) => ({
      key: `c:${c.name}`,
      group: 'Companies',
      label: c.name,
      sub: `${c.contacts} contact${c.contacts === 1 ? '' : 's'} · ${c.openDeals} open deal${c.openDeals === 1 ? '' : 's'}`,
      icon: 'building' as IconName,
      to: companyHref(c.name),
    }));
    return [...leads, ...deals, ...orgs, ...pages];
  }, [links, text, term, results.data, companies.data]);

  useEffect(() => setIndex(0), [items.length, term]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  if (!open) return null;

  const go = (item?: Item) => {
    if (!item) return;
    onClose();
    nav(item.to);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIndex((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go(items[index]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'Tab') {
      e.preventDefault(); // keep focus inside the dialog; arrows move the selection
    }
  };

  const searching = searchRecords && text.trim().length >= 2 && (results.isFetching || companies.isFetching || term !== text.trim());
  let lastGroup = '';

  return (
    <>
      <div className="overlay" onClick={onClose} />
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search" onKeyDown={onKeyDown}>
        <div className="palette-input">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={searchRecords ? 'Search leads, deals, companies…' : 'Jump to a page…'}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items[index] ? `palette-${index}` : undefined}
            aria-autocomplete="list"
            spellCheck={false}
          />
          {searching && <span className="spinner" style={{ width: 14, height: 14 }} aria-label="Searching" />}
        </div>
        <div className="palette-list" id="palette-list" role="listbox" ref={listRef}>
          {items.length === 0 ? (
            <div className="palette-empty">{searching ? 'Searching…' : `No results for “${text.trim()}”`}</div>
          ) : (
            items.map((item, i) => {
              const header = item.group !== lastGroup ? item.group : null;
              lastGroup = item.group;
              return (
                <div key={item.key}>
                  {header && (
                    <div className="palette-group" role="presentation">
                      {header}
                    </div>
                  )}
                  <button
                    type="button"
                    id={`palette-${i}`}
                    data-index={i}
                    className="palette-item"
                    role="option"
                    aria-selected={i === index}
                    tabIndex={-1}
                    onMouseMove={() => setIndex(i)}
                    onClick={() => go(item)}
                  >
                    <Icon name={item.icon} size={16} />
                    <span className="grow" style={{ minWidth: 0 }}>
                      <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.label}</span>
                      {item.sub && <span className="sub" style={{ textTransform: 'capitalize' }}>{item.sub}</span>}
                    </span>
                  </button>
                </div>
              );
            })
          )}
        </div>
        <div className="palette-foot" aria-hidden="true">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> to move
          </span>
          <span>
            <kbd>Enter</kbd> to open
          </span>
          <span>
            <kbd>Esc</kbd> to close
          </span>
        </div>
      </div>
    </>
  );
}
