import { useEffect, useRef, useState } from 'react';
import { COUNTRIES, ratesLabel, refreshRates, setDisplayCountry, useDisplayCurrency } from '@/lib/currency';
import { Icon } from './Icon';

const symbolOf = (currency: string, locale: string) =>
  new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).formatToParts(0).find((p) => p.type === 'currency')?.value ?? currency;

/**
 * Top-bar button: choose a country to see every amount converted into its currency.
 * The choice is personal (saved in this browser) and changes only how amounts are shown.
 */
export function CurrencySwitcher() {
  const { country, rates } = useDisplayCurrency();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = COUNTRIES.find((c) => c.code === country);

  // A saved choice from an earlier visit: make sure today's rates are loaded.
  useEffect(() => {
    if (country) void refreshRates();
  }, [country]);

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

  const choose = (code: string) => {
    setDisplayCountry(code);
    setOpen(false);
  };

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        type="button"
        className="btn btn-ghost currency-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={current ? `Amounts shown in ${current.currency} (${current.name}). Change currency` : 'Amounts shown as entered. Change currency'}
        title="Show amounts in another currency"
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="globe" size={17} />
        <span className="currency-code">{current ? current.currency : 'Currency'}</span>
      </button>
      {open && (
        <div className="menu currency-menu" role="menu" aria-label="Show amounts in">
          <div className="side-label" style={{ padding: '6px 12px 4px' }}>
            Show amounts in
          </div>
          <button type="button" className="menu-item" role="menuitemradio" aria-checked={!current} onClick={() => choose('')}>
            <span className="currency-sym" aria-hidden="true">
              ⇄
            </span>
            <span className="grow">
              As entered
              <span className="xs muted" style={{ display: 'block' }}>
                Each deal in its own currency
              </span>
            </span>
            {!current && <Icon name="check" size={14} style={{ color: 'var(--accent-text)' }} />}
          </button>
          <hr className="hairline" />
          <div className="currency-list">
            {COUNTRIES.map((c) => (
              <button key={c.code} type="button" className="menu-item" role="menuitemradio" aria-checked={c.code === country} onClick={() => choose(c.code)}>
                <span className="currency-sym" aria-hidden="true">
                  {symbolOf(c.currency, c.locale)}
                </span>
                <span className="grow">{c.name}</span>
                <span className="xs muted mono">{c.currency}</span>
                {c.code === country && <Icon name="check" size={14} style={{ color: 'var(--accent-text)' }} />}
              </button>
            ))}
          </div>
          <hr className="hairline" />
          <p className="xs muted" style={{ margin: 0, padding: '6px 12px 8px', lineHeight: 1.45 }}>
            Converted amounts are marked ≈ and are approximate. Deals keep the currency they were entered in.
            {current && (
              <>
                <br />
                {ratesLabel(rates)}.
              </>
            )}
          </p>
        </div>
      )}
    </div>
  );
}
