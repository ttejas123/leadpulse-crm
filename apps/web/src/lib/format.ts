import { formatMoney as formatMoneyAsEntered } from '@leadpulse/contracts';
import { convertMajor, displayTarget, minorDigits, type Country } from './currency';

export { formatMoneyAsEntered };

function inTarget(major: number, t: Country, compact = false): string {
  return new Intl.NumberFormat(t.locale, {
    style: 'currency',
    currency: t.currency,
    maximumFractionDigits: compact ? 1 : 0,
    ...(compact ? { notation: 'compact' as const } : {}),
  }).format(major);
}

/**
 * Formats an amount for display. When the person has picked a display country (top bar), amounts
 * in other currencies are converted and marked "≈"; otherwise they are shown as entered.
 */
export function formatMoney(amountMinor: number, currency: string): string {
  const t = displayTarget();
  if (!t) return formatMoneyAsEntered(amountMinor, currency);
  if (t.currency === currency) return formatMoneyAsEntered(amountMinor, currency, t.locale);
  const v = convertMajor(amountMinor / 10 ** minorDigits(currency), currency, t.currency);
  return v === null ? formatMoneyAsEntered(amountMinor, currency, t.locale) : `≈ ${inTarget(v, t)}`;
}

/** Short form for chart axes, e.g. "£12.5K" (converted the same way as formatMoney). */
export function formatMoneyCompact(amountMinor: number, currency: string): string {
  const t = displayTarget();
  const major = amountMinor / 10 ** minorDigits(currency);
  if (t) {
    const v = convertMajor(major, currency, t.currency);
    if (v !== null) return `${t.currency === currency ? '' : '≈ '}${inTarget(v, t, true)}`;
  }
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(major);
}

/** The amount as entered, when the display shows it converted; otherwise null. */
export function originalAmount(amountMinor: number, currency: string): string | null {
  const t = displayTarget();
  return t && t.currency !== currency ? formatMoneyAsEntered(amountMinor, currency) : null;
}

/**
 * Totals per currency. As entered they are never added together (one line per currency); with a
 * display country chosen they are converted and shown as one approximate total.
 */
export function moneyLines(byCurrency: Record<string, number>): string[] {
  const entries = Object.entries(byCurrency).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return ['—'];
  const t = displayTarget();
  if (t) {
    let total = 0;
    let approx = false;
    let ok = true;
    for (const [c, v] of entries) {
      const conv = convertMajor(v / 10 ** minorDigits(c), c, t.currency);
      if (conv === null) {
        ok = false;
        break;
      }
      total += conv;
      if (c !== t.currency) approx = true;
    }
    if (ok) return [`${approx ? '≈ ' : ''}${inTarget(total, t)}`];
  }
  return entries.map(([c, v]) => formatMoney(v, c));
}

/** Short note describing how totals are shown, for captions. */
export function totalsNote(): string {
  const t = displayTarget();
  return t ? `converted to ${t.currency} (approx.)` : 'grouped by currency';
}

const rtf = new Intl.RelativeTimeFormat('en-GB', { numeric: 'auto' });

export function relativeTime(isoTime?: string): string {
  if (!isoTime) return '—';
  const diff = new Date(isoTime).getTime() - Date.now();
  const abs = Math.abs(diff);
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31_536_000_000],
    ['month', 2_592_000_000],
    ['week', 604_800_000],
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000],
  ];
  for (const [unit, ms] of units) if (abs >= ms) return rtf.format(Math.round(diff / ms), unit);
  return 'just now';
}

export function formatDate(isoDate?: string, tz?: string): string {
  if (!isoDate) return '—';
  // Date-only business dates are rendered without timezone shifting.
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }
  return new Date(isoDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: tz });
}

/** Calendar day ('YYYY-MM-DD') of an instant as seen in a timezone. */
export function dayKey(instant: string | Date, tz?: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instant));
}

/** Time of day (24h) of an instant in a timezone, e.g. "14:30". */
export function formatTime(instant: string, tz?: string): string {
  return new Date(instant).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz });
}

export function formatDateTime(isoTime?: string, tz?: string): string {
  if (!isoTime) return '—';
  return new Date(isoTime).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: tz,
  });
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}

/** "18,500.00" → 1850000 minor units, without floating-point arithmetic. */
export function parseMajorToMinor(input: string): number | null {
  const clean = input.replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{0,2})?$/.test(clean)) return null;
  const [whole, frac = ''] = clean.split('.');
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2));
}

export function minorToMajorInput(minor: number): string {
  const whole = Math.floor(minor / 100);
  const frac = String(minor % 100).padStart(2, '0');
  return frac === '00' ? String(whole) : `${whole}.${frac}`;
}

/** Local datetime-input value ↔ ISO-8601 with offset. */
export function toLocalInput(isoTime: string): string {
  const d = new Date(isoTime);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(value: string): string {
  return new Date(value).toISOString();
}

// Two-decimal currencies only until per-currency minor-unit handling lands (see PRD §15.2).
export const CURRENCIES = ['GBP', 'EUR', 'USD', 'CHF', 'AED', 'INR', 'SGD'];
export const LEAD_SOURCES = ['Website', 'Referral', 'Event', 'Outbound', 'Partner', 'Import'];
export const TIMEZONES = ['UTC', 'Europe/London', 'Europe/Paris', 'Europe/Zurich', 'America/New_York', 'America/Los_Angeles', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore', 'Australia/Sydney'];
