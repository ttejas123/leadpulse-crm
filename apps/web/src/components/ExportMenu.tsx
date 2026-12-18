import { useEffect, useRef, useState } from 'react';
import type { ExportFormat } from '@/lib/exports';
import { Button } from './ui';
import { Icon } from './Icon';

/** "Export" button with a small menu: Excel (.xlsx) or CSV. */
export function ExportMenu({ disabled, loading, title, onExport }: { disabled?: boolean; loading?: boolean; title?: string; onExport: (format: ExportFormat) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (f: ExportFormat) => {
    setOpen(false);
    onExport(f);
  };

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <Button icon="download" loading={loading} disabled={disabled} title={title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        Export
        <Icon name="chevron" size={12} style={{ transform: 'rotate(90deg)', marginLeft: 2 }} />
      </Button>
      {open && (
        <div className="menu" role="menu" style={{ minWidth: 200 }}>
          <button type="button" className="menu-item" role="menuitem" onClick={() => pick('xlsx')}>
            <Icon name="download" size={14} />
            <span className="grow">
              Excel <span className="xs muted">(.xlsx)</span>
            </span>
          </button>
          <button type="button" className="menu-item" role="menuitem" onClick={() => pick('csv')}>
            <Icon name="download" size={14} />
            <span className="grow">
              CSV <span className="xs muted">(any spreadsheet app)</span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
