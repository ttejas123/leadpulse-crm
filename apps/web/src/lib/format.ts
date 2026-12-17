import { formatMoney } from '@leadpulse/contracts';

export { formatMoney };

export function moneyLines(byCurrency: Record<string, number>): string[] {
  const entries = Object.entries(byCurrency).sort((a, b) => b[1] - a[1]);
  return entries.length ? entries.map(([c, v]) => formatMoney(v, c)) : ['—'];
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
