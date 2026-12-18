import { Controller, Get, Param, Query } from '@nestjs/common';
import { companyKey, summarizeCompanies, z } from '@leadpulse/contracts';
import { DbService } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { CurrentPrincipal, type WsPrincipal } from '../../access/access';
import { assertCrm, DEAL_SELECT, LEAD_SELECT, ownerScope } from './shared';

const listQuery = z.object({ q: z.string().trim().max(120).optional() });

/** SQL equivalent of companyKey(): lower-case, trimmed, inner whitespace collapsed. */
const KEY_SQL = (col: string) => `lower(regexp_replace(btrim(${col}), '\\s+', ' ', 'g'))`;

/** Upper bound on records rolled up per request; small-team workspaces stay far below it. */
const ROLLUP_LIMIT = 20_000;

/**
 * Companies are derived from contacts.company and rolled up over the leads and deals the caller
 * can see (reps: their own). The rollup is shared with the demo store via summarizeCompanies().
 */
@Controller('companies')
export class CompaniesController {
  constructor(private db: DbService) {}

  @Get()
  async list(@CurrentPrincipal() p: WsPrincipal, @Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    assertCrm(p);
    const term = companyKey(q.q);
    const like = term ? `%${term.replace(/[%_\\]/g, '\\$&')}%` : null;
    const [leadScope, leadParams] = ownerScope(p, 'l.assigned_user_id', 3);
    const [dealScope, dealParams] = ownerScope(p, 'd.owner_id', 3);
    const [leads, deals] = await Promise.all([
      this.db.query<{ contactId: string; company: string; ownerId: string; lastContactAt: string | null }>(
        `SELECT l.contact_id AS "contactId", c.company, l.assigned_user_id AS "ownerId", c.last_contacted_at AS "lastContactAt"
           FROM leads l JOIN contacts c ON c.id = l.contact_id AND c.workspace_id = l.workspace_id
          WHERE l.workspace_id = $1 AND btrim(COALESCE(c.company, '')) <> '' AND ($2::text IS NULL OR ${KEY_SQL('c.company')} LIKE $2) ${leadScope}
          LIMIT ${ROLLUP_LIMIT}`,
        [p.workspaceId, like, ...leadParams],
      ),
      this.db.query<{ contactId: string; company: string; ownerId: string; status: string; amountMinor: string; currency: string }>(
        `SELECT d.contact_id AS "contactId", c.company, d.owner_id AS "ownerId", d.status, d.amount_minor::text AS "amountMinor", d.currency
           FROM deals d JOIN contacts c ON c.id = d.contact_id AND c.workspace_id = d.workspace_id
          WHERE d.workspace_id = $1 AND btrim(COALESCE(c.company, '')) <> '' AND ($2::text IS NULL OR ${KEY_SQL('c.company')} LIKE $2) ${dealScope}
          LIMIT ${ROLLUP_LIMIT}`,
        [p.workspaceId, like, ...dealParams],
      ),
    ]);
    return summarizeCompanies(
      leads,
      deals.map((d) => ({ ...d, amountMinor: Number(d.amountMinor) })),
    );
  }

  @Get(':name')
  async get(@CurrentPrincipal() p: WsPrincipal, @Param('name') name: string) {
    assertCrm(p);
    const key = companyKey(name);
    if (!key || key.length > 200) throw Errors.notFound('Company not found.');
    const [leadScope, leadParams] = ownerScope(p, 'l.assigned_user_id', 3);
    const [dealScope, dealParams] = ownerScope(p, 'd.owner_id', 3);
    const [leads, deals] = await Promise.all([
      this.db.query<{ contactId: string; company: string; ownerId: string; lastContactAt: string | null; name: string }>(
        `${LEAD_SELECT} WHERE l.workspace_id = $1 AND ${KEY_SQL('c.company')} = $2 ${leadScope} ORDER BY c.name LIMIT 500`,
        [p.workspaceId, key, ...leadParams],
      ),
      this.db.query<{ contactId: string; company: string; ownerId: string; status: string; amountMinor: number; currency: string }>(
        `${DEAL_SELECT} WHERE d.workspace_id = $1 AND ${KEY_SQL('c.company')} = $2 ${dealScope}
          ORDER BY (d.status = 'open') DESC, d.updated_at DESC LIMIT 500`,
        [p.workspaceId, key, ...dealParams],
      ),
    ]);
    const [summary] = summarizeCompanies(leads, deals);
    if (!summary) throw Errors.notFound('Company not found.');
    return { summary, leads, deals };
  }
}
