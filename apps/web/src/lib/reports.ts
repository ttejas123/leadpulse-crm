import type { Deal, Member, ReportsData } from './types';

const DAY = 86_400_000;

/** 'YYYY-MM' for a date, in UTC (matches the API's date_trunc on timestamptz in a UTC session). */
export const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

/** Month keys from `offset` months relative to `now` (0 = current month). */
function monthAt(now: Date, offset: number) {
  return monthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1)));
}

/**
 * Builds the sales report from the deals the caller may report on. Used by the demo store;
 * the real API computes the same figures in SQL (apps/api/src/modules/crm/reports.controller.ts).
 */
export function buildReports(
  visibleDeals: Deal[],
  members: Pick<Member, 'id' | 'name'>[],
  opts: { currency?: string; months: number; defaultCurrency: string; now?: Date },
): ReportsData {
  const now = opts.now ?? new Date();
  const currencies = [...new Set(visibleDeals.map((d) => d.currency))].sort();
  const currency =
    opts.currency && currencies.includes(opts.currency)
      ? opts.currency
      : currencies.includes(opts.defaultCurrency)
        ? opts.defaultCurrency
        : (currencies[0] ?? opts.defaultCurrency);

  const deals = visibleDeals.filter((d) => d.currency === currency);
  const keys = Array.from({ length: opts.months }, (_, i) => monthAt(now, i - opts.months + 1));
  const firstKey = keys[0];
  const closedAt = (d: Deal) => d.closedAt ?? d.updatedAt;
  const closedInPeriod = deals.filter((d) => d.status !== 'open' && monthKey(new Date(closedAt(d))) >= firstKey);
  const won = closedInPeriod.filter((d) => d.status === 'won');
  const lost = closedInPeriod.filter((d) => d.status === 'lost');
  const open = deals.filter((d) => d.status === 'open');
  const sum = (ds: Deal[]) => ds.reduce((t, d) => t + d.amountMinor, 0);

  const monthly = keys.map((month) => {
    const inMonth = closedInPeriod.filter((d) => monthKey(new Date(closedAt(d))) === month);
    const w = inMonth.filter((d) => d.status === 'won');
    return { month, wonMinor: sum(w), wonCount: w.length, lostCount: inMonth.length - w.length };
  });

  const ownerIds = [...new Set([...won, ...open].map((d) => d.ownerId))];
  const byOwner = ownerIds
    .map((ownerId) => {
      const w = won.filter((d) => d.ownerId === ownerId);
      const o = open.filter((d) => d.ownerId === ownerId);
      return {
        ownerId,
        name: members.find((m) => m.id === ownerId)?.name ?? 'Former member',
        wonMinor: sum(w),
        wonCount: w.length,
        openMinor: sum(o),
        openCount: o.length,
      };
    })
    .sort((a, b) => b.wonMinor - a.wonMinor || b.openMinor - a.openMinor || a.name.localeCompare(b.name));

  const reasons = new Map<string, number>();
  for (const d of lost) {
    const r = d.lossReason?.trim() || 'No reason given';
    reasons.set(r, (reasons.get(r) ?? 0) + 1);
  }

  const today = now.toISOString().slice(0, 10);
  const forecastKeys = [0, 1, 2].map((i) => monthAt(now, i));
  const forecast = forecastKeys.map((month) => {
    const ds = open.filter((d) => d.expectedCloseDate && d.expectedCloseDate >= today && d.expectedCloseDate.slice(0, 7) === month);
    return { month, amountMinor: sum(ds), count: ds.length };
  });
  const overdue = open.filter((d) => d.expectedCloseDate && d.expectedCloseDate < today);

  const days = won.map((d) => (new Date(closedAt(d)).getTime() - new Date(d.createdAt).getTime()) / DAY).filter((n) => n >= 0);

  return {
    currency,
    currencies,
    months: opts.months,
    monthly,
    wonCount: won.length,
    lostCount: lost.length,
    wonMinor: sum(won),
    winRate: won.length + lost.length ? won.length / (won.length + lost.length) : null,
    avgWonMinor: won.length ? Math.round(sum(won) / won.length) : null,
    avgDaysToClose: days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : null,
    byOwner,
    lossReasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    forecast,
    overdueClose: { amountMinor: sum(overdue), count: overdue.length },
    generatedAt: now.toISOString(),
  };
}
