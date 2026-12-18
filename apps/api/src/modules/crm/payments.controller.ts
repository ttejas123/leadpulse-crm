import { Body, Controller, Get, HttpCode, Injectable, Logger, Param, ParseUUIDPipe, Post, Put, Query, Req, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  canManagePayments,
  dayInZone,
  formatMoney,
  matchesPaymentFilter,
  paymentListQuerySchema,
  paymentPlanSchema,
  planProblem,
  receivePaymentSchema,
  summarizePayments,
  type Installment,
  type PaymentPlanInput,
  type PaymentRow,
  type ReceivePaymentInput,
  z,
} from '@leadpulse/contracts';
import { DbService, type Db } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { CurrentPrincipal, type AuthedRequest, type WsPrincipal } from '../../access/access';
import { audit, notify } from '../../audit/audit';

const INST_COLS = `id, deal_id AS "dealId", amount_minor::float8 AS "amountMinor", currency, due_date::text AS "dueDate", status,
  received_on::text AS "receivedOn", method, reference, note, created_by AS "createdBy", received_by AS "receivedBy",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

interface DealRow {
  id: string;
  title: string;
  ownerId: string;
  amountMinor: number;
  currency: string;
  status: 'open' | 'won' | 'lost';
  contactName: string;
  company: string | null;
  closedAt: Date | null;
}

const clean = (i: Installment): Installment => {
  // Drop nulls so the shape matches the demo (optional fields absent).
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(i)) if (v !== null) out[k] = v instanceof Date ? v.toISOString() : v;
  return out as unknown as Installment;
};

const canManage = (p: WsPrincipal) => canManagePayments({ role: p.role, accountsTeam: p.accountsTeam });

async function today(db: Db, ws: string) {
  const w = (await db.query<{ timezone: string }>(`SELECT timezone FROM workspaces WHERE id = $1`, [ws])).rows[0];
  return dayInZone(new Date(), w?.timezone ?? 'UTC');
}

/**
 * The deal, if the caller may see its payments: the accounts team, managers and owners see every
 * deal's; a rep only their own. Anything else is a 404 (same rule as deals).
 */
async function loadDeal(db: Db, p: WsPrincipal, dealId: string, lock = false): Promise<DealRow> {
  const d = (
    await db.query<DealRow>(
      `SELECT d.id, d.title, d.owner_id AS "ownerId", d.amount_minor::float8 AS "amountMinor", d.currency, d.status::text AS status,
              c.name AS "contactName", c.company, d.closed_at AS "closedAt"
         FROM deals d JOIN contacts c ON c.id = d.contact_id AND c.workspace_id = d.workspace_id
        WHERE d.workspace_id = $1 AND d.id = $2 ${lock ? 'FOR UPDATE OF d' : ''}`,
      [p.workspaceId, dealId],
    )
  ).rows[0];
  if (!d || !(canManage(p) || (p.role !== 'viewer' && d.ownerId === p.userId))) throw Errors.notFound('Deal not found.');
  return d;
}

async function snapshot(db: Db, p: WsPrincipal, deal: DealRow) {
  const rows = (await db.query<Installment>(`SELECT ${INST_COLS} FROM deal_payments WHERE workspace_id = $1 AND deal_id = $2 ORDER BY due_date, created_at`, [p.workspaceId, deal.id])).rows.map(clean);
  return { installments: rows, summary: summarizePayments(deal, rows, await today(db, p.workspaceId)), canManage: canManage(p), dealStatus: deal.status };
}

/** Who collects the money: the accounts team, or the owners when nobody is on it. */
export async function collectors(db: Db, ws: string): Promise<string[]> {
  const team = (await db.query<{ id: string }>(`SELECT user_id AS id FROM workspace_members WHERE workspace_id = $1 AND status = 'active' AND accounts_team`, [ws])).rows;
  if (team.length) return team.map((r) => r.id);
  return (await db.query<{ id: string }>(`SELECT user_id AS id FROM workspace_members WHERE workspace_id = $1 AND status = 'active' AND role = 'owner'`, [ws])).rows.map((r) => r.id);
}

/** Tells the accounts team a deal was won so they can set up how the client pays. Called by DealsController. */
export async function announceWonForPayments(db: Db, ws: string, actorId: string, deal: { id: string; title: string; amountMinor: number; currency: string; version: number }) {
  for (const id of await collectors(db, ws)) {
    if (id === actorId) continue;
    await notify(db, {
      workspaceId: ws,
      userId: id,
      kind: 'payment',
      title: `${deal.title} was won — set up the payment plan (${formatMoney(deal.amountMinor, deal.currency)})`,
      linkPath: `/app/payments?deal=${deal.id}`,
      dedupeKey: `won-payments:${deal.id}:${deal.version}`,
    });
  }
}

/** Payment plans and receipts on won deals. */
@Controller()
export class PaymentsController {
  constructor(private db: DbService) {}

  @Get('deals/:id/payments')
  get(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(async (db) => snapshot(db, p, await loadDeal(db, p, id)));
  }

  /** Replaces the instalments still due; received ones are kept. */
  @Put('deals/:id/payments')
  savePlan(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(paymentPlanSchema)) b: PaymentPlanInput, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const deal = await loadDeal(db, p, id, true);
      if (!canManage(p)) throw Errors.forbidden('Only the accounts team, managers and owners can set up payments.');
      if (deal.status !== 'won') throw Errors.conflict('Payments can be set up once the deal is won.');
      const received = (await db.query<{ n: number }>(`SELECT COALESCE(sum(amount_minor), 0)::float8 AS n FROM deal_payments WHERE deal_id = $1 AND status = 'received'`, [id])).rows[0].n;
      const problem = planProblem(deal.amountMinor, received, b.installments);
      if (problem) throw Errors.validation({ installments: problem });
      await db.query(`DELETE FROM deal_payments WHERE workspace_id = $1 AND deal_id = $2 AND status = 'due'`, [p.workspaceId, id]);
      for (const i of b.installments) {
        await db.query(
          `INSERT INTO deal_payments (workspace_id, deal_id, amount_minor, currency, due_date, note, created_by) VALUES ($1, $2, $3, $4, $5::date, $6, $7)`,
          [p.workspaceId, id, i.amountMinor, deal.currency, i.dueDate, i.note || null, p.userId],
        );
      }
      const n = b.installments.length;
      await audit(db, {
        workspaceId: p.workspaceId,
        actorId: p.userId,
        action: 'payment.plan_saved',
        resourceType: 'deal',
        resourceId: id,
        summary: `Set a payment plan of ${n} instalment${n === 1 ? '' : 's'} for ${deal.title}`,
        link: `/app/deals/${id}`,
        requestId: req.requestId,
      });
      return snapshot(db, p, deal);
    });
  }

  @Post('payments/:id/receive')
  @HttpCode(200)
  receive(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(receivePaymentSchema)) b: ReceivePaymentInput, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const inst = (await db.query<Installment>(`SELECT ${INST_COLS} FROM deal_payments WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, [p.workspaceId, id])).rows[0];
      if (!inst) throw Errors.notFound('Payment not found.');
      const deal = await loadDeal(db, p, inst.dealId);
      if (!canManage(p)) throw Errors.forbidden('Only the accounts team, managers and owners can record payments.');
      if (inst.status === 'received') throw Errors.conflict('This instalment is already marked as received.');
      if (b.receivedOn > (await today(db, p.workspaceId))) throw Errors.validation({ receivedOn: 'The date received cannot be in the future' });
      const amount = b.amountMinor ?? inst.amountMinor;
      if (amount > inst.amountMinor) throw Errors.validation({ amountMinor: 'More than this instalment. Change the plan first if the client paid extra.' });
      if (amount < inst.amountMinor) {
        // Part payment: the rest stays due on the same date.
        await db.query(
          `INSERT INTO deal_payments (workspace_id, deal_id, amount_minor, currency, due_date, note, created_by) VALUES ($1, $2, $3, $4, $5::date, $6, $7)`,
          [p.workspaceId, inst.dealId, inst.amountMinor - amount, inst.currency, inst.dueDate, inst.note ?? null, p.userId],
        );
      }
      await db.query(
        `UPDATE deal_payments SET amount_minor = $3, status = 'received', received_on = $4::date, method = $5, reference = $6, received_by = $7, updated_at = now()
          WHERE workspace_id = $1 AND id = $2`,
        [p.workspaceId, id, amount, b.receivedOn, b.method, b.reference || null, p.userId],
      );
      const text = formatMoney(amount, inst.currency);
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'payment.received', resourceType: 'deal', resourceId: deal.id, summary: `Recorded ${text} received for ${deal.title}`, link: `/app/deals/${deal.id}`, requestId: req.requestId });
      if (deal.ownerId !== p.userId) {
        await notify(db, { workspaceId: p.workspaceId, userId: deal.ownerId, kind: 'payment', title: `Payment received: ${text} from ${deal.contactName} (${deal.title})`, linkPath: `/app/deals/${deal.id}`, dedupeKey: `payment-received:${id}` });
      }
      const after = await snapshot(db, p, deal);
      if (after.summary.state === 'paid') {
        const people = (
          await db.query<{ id: string }>(`SELECT user_id AS id FROM workspace_members WHERE workspace_id = $1 AND status = 'active' AND (role IN ('owner','manager') OR user_id = $2) AND user_id <> $3`, [
            p.workspaceId,
            deal.ownerId,
            p.userId,
          ])
        ).rows;
        for (const m of people) await notify(db, { workspaceId: p.workspaceId, userId: m.id, kind: 'payment', title: `${deal.title} is paid in full`, linkPath: `/app/deals/${deal.id}`, dedupeKey: `payment-paid:${deal.id}` });
      }
      return after;
    });
  }

  /** Puts a received instalment back to due (it was recorded by mistake). */
  @Post('payments/:id/undo')
  @HttpCode(200)
  undo(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const inst = (await db.query<Installment>(`SELECT ${INST_COLS} FROM deal_payments WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, [p.workspaceId, id])).rows[0];
      if (!inst) throw Errors.notFound('Payment not found.');
      const deal = await loadDeal(db, p, inst.dealId);
      if (!canManage(p)) throw Errors.forbidden('Only the accounts team, managers and owners can record payments.');
      if (inst.status !== 'received') throw Errors.conflict('This instalment is not marked as received.');
      await db.query(
        `UPDATE deal_payments SET status = 'due', received_on = NULL, method = NULL, reference = NULL, received_by = NULL, updated_at = now() WHERE workspace_id = $1 AND id = $2`,
        [p.workspaceId, id],
      );
      await audit(db, {
        workspaceId: p.workspaceId,
        actorId: p.userId,
        action: 'payment.undone',
        resourceType: 'deal',
        resourceId: deal.id,
        summary: `Marked ${formatMoney(inst.amountMinor, inst.currency)} as not received for ${deal.title}`,
        link: `/app/deals/${deal.id}`,
        requestId: req.requestId,
      });
      return snapshot(db, p, deal);
    });
  }

  /** Won deals with their payment state. Accounts team, managers and owners: all; reps: their own. */
  @Get('payments')
  list(@CurrentPrincipal() p: WsPrincipal, @Query(new ZodPipe(paymentListQuerySchema)) q: z.infer<typeof paymentListQuerySchema>) {
    if (!canManage(p) && p.role === 'viewer') throw Errors.forbidden('Payments are for the accounts team.');
    return this.db.tx(async (db) => {
      const own = canManage(p) ? null : p.userId;
      const deals = (
        await db.query<DealRow>(
          `SELECT d.id, d.title, d.owner_id AS "ownerId", d.amount_minor::float8 AS "amountMinor", d.currency, d.status::text AS status,
                  c.name AS "contactName", c.company, d.closed_at AS "closedAt"
             FROM deals d JOIN contacts c ON c.id = d.contact_id AND c.workspace_id = d.workspace_id
            WHERE d.workspace_id = $1 AND d.status = 'won' AND ($2::uuid IS NULL OR d.owner_id = $2)
            ORDER BY d.closed_at DESC NULLS LAST LIMIT 2000`,
          [p.workspaceId, own],
        )
      ).rows;
      const ids = deals.map((d) => d.id);
      const inst = ids.length
        ? (await db.query<Installment>(`SELECT ${INST_COLS} FROM deal_payments WHERE workspace_id = $1 AND deal_id = ANY($2::uuid[])`, [p.workspaceId, ids])).rows
        : [];
      const byDeal = new Map<string, Installment[]>();
      for (const i of inst) byDeal.set(i.dealId, [...(byDeal.get(i.dealId) ?? []), i]);
      const day = await today(db, p.workspaceId);
      const order = { overdue: 0, due_soon: 1, not_planned: 2, on_track: 3, paid: 4 } as const;
      const rows: PaymentRow[] = deals
        .map((d) => ({
          deal: {
            id: d.id,
            title: d.title,
            contactName: d.contactName,
            ...(d.company ? { company: d.company } : {}),
            ownerId: d.ownerId,
            amountMinor: d.amountMinor,
            currency: d.currency,
            ...(d.closedAt ? { closedAt: new Date(d.closedAt).toISOString() } : {}),
          },
          summary: summarizePayments(d, byDeal.get(d.id) ?? [], day),
        }))
        .filter((r) => matchesPaymentFilter(r.summary, q.status));
      return rows.sort(
        (a, b) =>
          order[a.summary.state] - order[b.summary.state] ||
          (a.summary.nextDue?.dueDate ?? '9999').localeCompare(b.summary.nextDue?.dueDate ?? '9999') ||
          (b.deal.closedAt ?? '').localeCompare(a.deal.closedAt ?? ''),
      );
    });
  }
}

/**
 * Payment reminders, hourly: when an instalment on a won deal is overdue, the accounts team (or
 * the owners when nobody is on it) and the deal's owner are told once; three days before it is due
 * the accounts team gets a heads-up. The dedupe key includes the due date, so moving the date
 * re-arms the reminder.
 */
@Injectable()
export class PaymentReminderScheduler implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private log = new Logger('PaymentReminders');
  constructor(private db: DbService) {}

  onModuleInit() {
    this.timer = setInterval(() => this.run().catch((e) => this.log.error(e instanceof Error ? e.message : String(e))), 60 * 60_000);
    setTimeout(() => this.run().catch((e) => this.log.error(e instanceof Error ? e.message : String(e))), 45_000).unref?.();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async run() {
    const workspaces = await this.db.query<{ id: string; timezone: string }>(
      `SELECT DISTINCT w.id, w.timezone FROM workspaces w JOIN deal_payments p ON p.workspace_id = w.id AND p.status = 'due' WHERE w.status = 'active'`,
    );
    for (const w of workspaces) {
      const today = dayInZone(new Date(), w.timezone);
      const soon = dayInZone(new Date(Date.now() + 3 * 86_400_000), w.timezone);
      await this.db.tx(async (db) => {
        const due = (
          await db.query<{ id: string; amountMinor: number; currency: string; dueDate: string; dealId: string; title: string; ownerId: string; contactName: string }>(
            `SELECT p.id, p.amount_minor::float8 AS "amountMinor", p.currency, p.due_date::text AS "dueDate", d.id AS "dealId", d.title, d.owner_id AS "ownerId", c.name AS "contactName"
               FROM deal_payments p
               JOIN deals d ON d.id = p.deal_id AND d.status = 'won'
               JOIN contacts c ON c.id = d.contact_id
              WHERE p.workspace_id = $1 AND p.status = 'due' AND p.due_date <= $2::date`,
            [w.id, soon],
          )
        ).rows;
        if (!due.length) return;
        const team = await collectors(db, w.id);
        for (const p of due) {
          const amount = formatMoney(p.amountMinor, p.currency);
          const linkPath = `/app/payments?deal=${p.dealId}`;
          if (p.dueDate < today) {
            for (const userId of new Set([...team, p.ownerId])) {
              await notify(db, { workspaceId: w.id, userId, kind: 'payment', title: `Payment overdue: ${amount} from ${p.contactName} (${p.title})`, linkPath, dedupeKey: `payment-overdue:${p.id}:${p.dueDate}` });
            }
          } else {
            for (const userId of team) {
              await notify(db, { workspaceId: w.id, userId, kind: 'payment', title: `Payment due ${p.dueDate === today ? 'today' : 'soon'}: ${amount} from ${p.contactName}`, linkPath, dedupeKey: `payment-due:${p.id}:${p.dueDate}` });
            }
          }
        }
      });
    }
  }
}
