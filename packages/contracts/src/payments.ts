/**
 * Payments on won deals. After a deal is won the accounts team collects the money, often in
 * several instalments ("chunks"). Each instalment is either due or received, in the deal's own
 * currency, in integer minor units. Pure functions here are shared by the API and the demo.
 */
import { z } from 'zod';

const trimmed = (max: number) => z.string().trim().max(max);
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const minor = z.number().int('Amount must be whole minor units').positive('Amount must be more than zero');

export const PAYMENT_METHODS = ['bank_transfer', 'upi', 'card', 'cash', 'cheque', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  bank_transfer: 'Bank transfer',
  upi: 'UPI',
  card: 'Card',
  cash: 'Cash',
  cheque: 'Cheque',
  other: 'Other',
};

export const MAX_INSTALLMENTS = 36;
/** "Due soon" window for reminders and the Payments page. */
export const PAYMENT_DUE_SOON_DAYS = 7;

export const installmentInputSchema = z.object({
  amountMinor: minor,
  dueDate: isoDay,
  note: trimmed(300).optional(),
});
export type InstallmentInput = z.infer<typeof installmentInputSchema>;

/** Replaces the deal's instalments that are still due. Received ones are never touched by a plan. */
export const paymentPlanSchema = z.object({
  installments: z.array(installmentInputSchema).max(MAX_INSTALLMENTS, `Up to ${MAX_INSTALLMENTS} instalments`),
});
export type PaymentPlanInput = z.infer<typeof paymentPlanSchema>;

export const receivePaymentSchema = z.object({
  receivedOn: isoDay,
  method: z.enum(PAYMENT_METHODS),
  reference: trimmed(120).optional(),
  /** Less than the instalment = part payment; the rest stays due on the same date. */
  amountMinor: minor.optional(),
});
export type ReceivePaymentInput = z.infer<typeof receivePaymentSchema>;

export const accountsTeamSchema = z.object({ accountsTeam: z.boolean() });

export const paymentListQuerySchema = z.object({
  status: z.enum(['all', 'overdue', 'due_soon', 'not_planned', 'open', 'paid']).default('open'),
});
export type PaymentListFilter = z.infer<typeof paymentListQuerySchema>['status'];

export interface Installment {
  id: string;
  dealId: string;
  amountMinor: number;
  currency: string;
  dueDate: string;
  status: 'due' | 'received';
  receivedOn?: string;
  method?: PaymentMethod;
  reference?: string;
  note?: string;
  createdBy: string;
  receivedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export type PaymentState = 'not_planned' | 'on_track' | 'due_soon' | 'overdue' | 'paid';
export const PAYMENT_STATE_LABEL: Record<PaymentState, string> = {
  not_planned: 'No plan yet',
  on_track: 'On track',
  due_soon: 'Due soon',
  overdue: 'Overdue',
  paid: 'Paid in full',
};

export interface PaymentSummary {
  amountMinor: number;
  currency: string;
  plannedMinor: number;
  receivedMinor: number;
  /** Deal value still to collect (never negative). */
  outstandingMinor: number;
  /** Deal value not yet in any instalment (never negative). */
  unplannedMinor: number;
  overdueMinor: number;
  overdueCount: number;
  nextDue: { dueDate: string; amountMinor: number } | null;
  lastReceivedOn: string | null;
  percentReceived: number;
  state: PaymentState;
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function summarizePayments(deal: { amountMinor: number; currency: string }, installments: readonly Pick<Installment, 'amountMinor' | 'dueDate' | 'status' | 'receivedOn'>[], today: string): PaymentSummary {
  let planned = 0;
  let received = 0;
  let overdue = 0;
  let overdueCount = 0;
  let nextDue: PaymentSummary['nextDue'] = null;
  let lastReceivedOn: string | null = null;
  for (const i of installments) {
    planned += i.amountMinor;
    if (i.status === 'received') {
      received += i.amountMinor;
      if (i.receivedOn && (!lastReceivedOn || i.receivedOn > lastReceivedOn)) lastReceivedOn = i.receivedOn;
      continue;
    }
    if (i.dueDate < today) {
      overdue += i.amountMinor;
      overdueCount++;
    }
    if (!nextDue || i.dueDate < nextDue.dueDate) nextDue = { dueDate: i.dueDate, amountMinor: i.amountMinor };
  }
  const outstanding = Math.max(0, deal.amountMinor - received);
  const unplanned = Math.max(0, deal.amountMinor - planned);
  const state: PaymentState =
    deal.amountMinor > 0 && outstanding === 0
      ? 'paid'
      : overdueCount > 0
        ? 'overdue'
        : installments.length === 0 || (unplanned > 0 && !nextDue)
          ? 'not_planned'
          : nextDue && nextDue.dueDate <= addDays(today, PAYMENT_DUE_SOON_DAYS)
            ? 'due_soon'
            : 'on_track';
  return {
    amountMinor: deal.amountMinor,
    currency: deal.currency,
    plannedMinor: planned,
    receivedMinor: received,
    outstandingMinor: outstanding,
    unplannedMinor: unplanned,
    overdueMinor: overdue,
    overdueCount,
    nextDue,
    lastReceivedOn,
    percentReceived: deal.amountMinor > 0 ? Math.min(100, Math.round((received / deal.amountMinor) * 100)) : 0,
    state,
  };
}

export function matchesPaymentFilter(s: PaymentSummary, f: PaymentListFilter): boolean {
  switch (f) {
    case 'all':
      return true;
    case 'paid':
      return s.state === 'paid';
    case 'open':
      return s.state !== 'paid';
    default:
      return s.state === f;
  }
}

/** A new plan for the due part must fit in what is left after the money already received. */
export function planProblem(dealAmountMinor: number, receivedMinor: number, plan: readonly InstallmentInput[]): string | null {
  const total = plan.reduce((a, i) => a + i.amountMinor, 0);
  if (receivedMinor + total > dealAmountMinor) return 'The instalments add up to more than the deal value still to collect.';
  return null;
}

/** Splits an amount into equal parts that add up exactly (leftover minor units go on the first parts). */
export function splitEvenly(totalMinor: number, parts: number): number[] {
  const n = Math.max(1, Math.min(MAX_INSTALLMENTS, Math.floor(parts)));
  const base = Math.floor(totalMinor / n);
  const extra = totalMinor - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0)).filter((x) => x > 0);
}

export const PLAN_INTERVALS = ['week', 'month', 'quarter'] as const;
export type PlanInterval = (typeof PLAN_INTERVALS)[number];

/** Due dates for a schedule. Months keep the same day, clamped to the month's last day (31 Jan → 28 Feb). */
export function scheduleDates(firstDue: string, parts: number, every: PlanInterval): string[] {
  const [y, m, d] = firstDue.split('-').map(Number);
  const out: string[] = [];
  for (let i = 0; i < parts; i++) {
    if (every === 'week') {
      out.push(addDays(firstDue, i * 7));
      continue;
    }
    const step = every === 'month' ? i : i * 3;
    const first = new Date(Date.UTC(y, m - 1 + step, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    first.setUTCDate(Math.min(d, last));
    out.push(first.toISOString().slice(0, 10));
  }
  return out;
}

/** Owners and managers, plus anyone the owner has put on the accounts team. */
export function canManagePayments(member: { role: string; accountsTeam?: boolean | null }): boolean {
  return member.role === 'owner' || member.role === 'manager' || !!member.accountsTeam;
}

export interface PaymentRow {
  deal: { id: string; title: string; contactName: string; company?: string; ownerId: string; amountMinor: number; currency: string; closedAt?: string };
  summary: PaymentSummary;
}
