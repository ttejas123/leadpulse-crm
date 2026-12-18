import type { Deal, Member, TargetRow, TargetsData } from './types';
import { dayKey } from './format';

export interface StoredTarget {
  userId: string;
  month: string; // YYYY-MM
  amountMinor: number;
  currency: string;
}

/** Share of `month` elapsed on `today` (both in the workspace timezone). */
export function monthElapsed(month: string, today: string): number {
  const current = today.slice(0, 7);
  if (month < current) return 1;
  if (month > current) return 0;
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Number(today.slice(8, 10)) / days;
}

/**
 * Builds the targets view for one month. Progress = won deals closed in that month (workspace
 * timezone) in the target's currency. Used by the demo store; the API computes the same in SQL.
 */
export function buildTargets(opts: {
  month: string;
  members: Pick<Member, 'id' | 'name' | 'role' | 'status'>[];
  targets: StoredTarget[];
  deals: Pick<Deal, 'ownerId' | 'status' | 'amountMinor' | 'currency' | 'closedAt' | 'updatedAt'>[];
  defaultCurrency: string;
  timezone: string;
  now?: Date;
  onlyUserId?: string;
}): TargetsData {
  const now = opts.now ?? new Date();
  const monthTargets = opts.targets.filter((t) => t.month === opts.month);
  const wonThisMonth = opts.deals.filter((d) => d.status === 'won' && dayKey(d.closedAt ?? d.updatedAt, opts.timezone).slice(0, 7) === opts.month);

  // Everyone who can sell (active, not viewers), plus anyone who has a target this month.
  const ids = new Set([
    ...opts.members.filter((m) => m.status === 'active' && m.role !== 'viewer').map((m) => m.id),
    ...monthTargets.map((t) => t.userId),
  ]);

  const allRows: TargetRow[] = [...ids].map((userId) => {
    const t = monthTargets.find((x) => x.userId === userId);
    const currency = t?.currency ?? opts.defaultCurrency;
    const mine = wonThisMonth.filter((d) => d.ownerId === userId);
    const same = mine.filter((d) => d.currency === currency);
    return {
      userId,
      name: opts.members.find((m) => m.id === userId)?.name ?? 'Former member',
      targetMinor: t?.amountMinor ?? null,
      currency,
      achievedMinor: same.reduce((s, d) => s + d.amountMinor, 0),
      wonCount: same.length,
      otherCurrencyWins: mine.length - same.length,
    };
  });
  allRows.sort((a, b) => a.name.localeCompare(b.name));

  const inTeamCurrency = allRows.filter((r) => r.currency === opts.defaultCurrency);
  const team = {
    targetMinor: inTeamCurrency.reduce((s, r) => s + (r.targetMinor ?? 0), 0),
    achievedMinor: inTeamCurrency.reduce((s, r) => s + r.achievedMinor, 0),
    members: inTeamCurrency.filter((r) => r.targetMinor != null).length,
  };

  return {
    month: opts.month,
    currency: opts.defaultCurrency,
    elapsed: monthElapsed(opts.month, dayKey(now, opts.timezone)),
    rows: opts.onlyUserId ? allRows.filter((r) => r.userId === opts.onlyUserId) : allRows,
    team,
  };
}
