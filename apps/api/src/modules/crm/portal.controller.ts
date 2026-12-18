import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import {
  buildPortalView,
  canManagePayments,
  clientQuerySchema,
  dayInZone,
  MAX_PORTAL_LINKS_PER_CLIENT,
  PORTAL_TOKEN_RE,
  PORTAL_TOPIC_LABEL,
  portalLinkSchema,
  portalQueryListSchema,
  teamReplySchema,
  type ClientQueryInput,
  type Installment,
  type PortalLink,
  type PortalMessage,
  type PortalQueryRow,
  type PortalLinkInput,
  type TeamReplyInput,
  z,
} from '@leadpulse/contracts';
import { DbService, type Db } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { CurrentPrincipal, Public, rateLimit, seesAll, type AuthedRequest, type WsPrincipal } from '../../access/access';
import { audit, notify } from '../../audit/audit';
import { collectors } from './payments.controller';

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? undefined : String(v));
const LINK_COLS = `id, contact_id AS "contactId", token, created_by AS "createdBy", created_at AS "createdAt", expires_at AS "expiresAt", last_seen_at AS "lastSeenAt"`;
const MSG_COLS = `id, contact_id AS "contactId", sender AS "from", author_id AS "authorId", topic, body, created_at AS "createdAt", resolved_at AS "resolvedAt", resolved_by AS "resolvedBy"`;

function cleanRow<T extends object>(r: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) if (v !== null && v !== undefined) out[k] = v instanceof Date ? v.toISOString() : v;
  return out as T;
}

interface ClientRow {
  name: string;
  company: string | null;
  leadId: string | null;
  leadOwner: string | null;
}

/** The client's name and lead; null when the contact is not in this workspace. */
async function client(db: Db, ws: string, contactId: string) {
  const c = (
    await db.query<ClientRow>(
      `SELECT c.name, c.company, l.id AS "leadId", l.assigned_user_id AS "leadOwner"
         FROM contacts c LEFT JOIN leads l ON l.contact_id = c.id AND l.workspace_id = c.workspace_id
        WHERE c.workspace_id = $1 AND c.id = $2 LIMIT 1`,
      [ws, contactId],
    )
  ).rows[0];
  if (!c) return null;
  const deals = (
    await db.query<{ id: string; title: string; status: 'open' | 'won' | 'lost'; stageLabel: string; ownerId: string; amountMinor: number; currency: string; expectedCloseDate: string | null; closedAt: Date | null; updatedAt: Date }>(
      `SELECT d.id, d.title, d.status::text AS status, s.label AS "stageLabel", d.owner_id AS "ownerId", d.amount_minor::float8 AS "amountMinor", d.currency,
              to_char(d.expected_close_date, 'YYYY-MM-DD') AS "expectedCloseDate", d.closed_at AS "closedAt", d.updated_at AS "updatedAt"
         FROM deals d JOIN stages s ON s.id = d.stage_id
        WHERE d.workspace_id = $1 AND d.contact_id = $2 ORDER BY d.updated_at DESC`,
      [ws, contactId],
    )
  ).rows;
  return { ...c, deals, managerId: c.leadOwner ?? deals[0]?.ownerId ?? null };
}

/**
 * Same rule as the demo: anyone who can open the client's lead or one of their deals, plus the
 * accounts team for clients with a won deal. Otherwise 404.
 */
async function accessClient(db: Db, p: WsPrincipal, contactId: string) {
  const c = await client(db, p.workspaceId, contactId);
  if (!c) throw Errors.notFound('Client not found.');
  const crm = p.role !== 'viewer' && (seesAll(p) || c.leadOwner === p.userId || c.deals.some((d) => d.ownerId === p.userId));
  const accounts = canManagePayments({ role: p.role, accountsTeam: p.accountsTeam }) && c.deals.some((d) => d.status === 'won');
  if (!crm && !accounts) throw Errors.notFound('Client not found.');
  return c;
}

async function view(db: Db, ws: string, contactId: string, expiresAt: string) {
  const c = (await client(db, ws, contactId))!;
  const w = (await db.query<{ name: string; timezone: string }>(`SELECT name, timezone FROM workspaces WHERE id = $1`, [ws])).rows[0];
  const manager = c.managerId
    ? (await db.query<{ name: string; email: string }>(`SELECT u.display_name AS name, u.email FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 AND m.user_id = $2 AND m.status = 'active'`, [ws, c.managerId])).rows[0]
    : undefined;
  const dealIds = c.deals.map((d) => d.id);
  const payments = dealIds.length
    ? (
        await db.query<Installment>(
          `SELECT id, deal_id AS "dealId", amount_minor::float8 AS "amountMinor", currency, due_date::text AS "dueDate", status, received_on::text AS "receivedOn"
             FROM deal_payments WHERE workspace_id = $1 AND deal_id = ANY($2::uuid[])`,
          [ws, dealIds],
        )
      ).rows.map(cleanRow)
    : [];
  const messages = (await db.query<PortalMessage>(`SELECT ${MSG_COLS} FROM portal_messages WHERE workspace_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT 100`, [ws, contactId])).rows.map(cleanRow);
  const authorIds = [...new Set(messages.map((m) => m.authorId).filter((x): x is string => !!x))];
  const names = authorIds.length ? (await db.query<{ id: string; name: string }>(`SELECT id, display_name AS name FROM users WHERE id = ANY($1::uuid[])`, [authorIds])).rows : [];
  return buildPortalView({
    workspaceName: w?.name ?? 'Workspace',
    contact: { name: c.name, ...(c.company ? { company: c.company } : {}) },
    manager: manager ?? null,
    deals: c.deals.map((d) => ({ ...d, expectedCloseDate: d.expectedCloseDate ?? undefined, closedAt: iso(d.closedAt) })),
    payments,
    messages,
    memberNames: Object.fromEntries(names.map((n) => [n.id, n.name])),
    expiresAt,
    today: dayInZone(new Date(), w?.timezone ?? 'UTC'),
  });
}

async function admin(db: Db, ws: string, contactId: string) {
  const c = (await client(db, ws, contactId))!;
  const links = (await db.query<PortalLink>(`SELECT ${LINK_COLS} FROM portal_links WHERE workspace_id = $1 AND contact_id = $2 AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at`, [ws, contactId])).rows.map(cleanRow);
  const messages = (await db.query<PortalMessage>(`SELECT ${MSG_COLS} FROM portal_messages WHERE workspace_id = $1 AND contact_id = $2 ORDER BY created_at`, [ws, contactId])).rows.map(cleanRow);
  const latest = links.reduce((a, l) => (l.expiresAt > a ? l.expiresAt : a), new Date(Date.now() + 90 * 86_400_000).toISOString());
  return { contactId, clientName: c.name, ...(c.company ? { company: c.company } : {}), links, messages, preview: await view(db, ws, contactId, latest) };
}

/** Client portal: links, the conversation and the team inbox; plus the public portal itself. */
@Controller()
export class PortalController {
  constructor(private db: DbService) {}

  @Get('clients/:contactId/portal')
  get(@CurrentPrincipal() p: WsPrincipal, @Param('contactId', ParseUUIDPipe) contactId: string) {
    return this.db.tx(async (db) => {
      await accessClient(db, p, contactId);
      return admin(db, p.workspaceId, contactId);
    });
  }

  @Post('clients/:contactId/portal/links')
  createLink(@CurrentPrincipal() p: WsPrincipal, @Param('contactId', ParseUUIDPipe) contactId: string, @Body(new ZodPipe(portalLinkSchema)) b: PortalLinkInput, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const c = await accessClient(db, p, contactId);
      const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM portal_links WHERE workspace_id = $1 AND contact_id = $2 AND revoked_at IS NULL AND expires_at > now()`, [p.workspaceId, contactId])).rows[0].n;
      if (n >= MAX_PORTAL_LINKS_PER_CLIENT) throw Errors.validation({ expiresInDays: `Up to ${MAX_PORTAL_LINKS_PER_CLIENT} active links per client. Switch one off first.` });
      const link = (
        await db.query<PortalLink>(
          `INSERT INTO portal_links (workspace_id, contact_id, token, created_by, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(days => $5)) RETURNING ${LINK_COLS}`,
          [p.workspaceId, contactId, randomBytes(18).toString('base64url'), p.userId, b.expiresInDays],
        )
      ).rows[0];
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'portal.link_created', resourceType: 'client', resourceId: contactId, summary: `Created a client portal link for ${c.name}`, link: c.leadId ? `/app/leads/${c.leadId}` : undefined, requestId: req.requestId });
      return cleanRow(link);
    });
  }

  @Delete('portal-links/:id')
  @HttpCode(204)
  async revokeLink(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) {
    await this.db.tx(async (db) => {
      const l = (await db.query<{ contactId: string }>(`SELECT contact_id AS "contactId" FROM portal_links WHERE workspace_id = $1 AND id = $2 AND revoked_at IS NULL FOR UPDATE`, [p.workspaceId, id])).rows[0];
      if (!l) throw Errors.notFound('Link not found.');
      const c = await accessClient(db, p, l.contactId).catch(() => {
        throw Errors.notFound('Link not found.');
      });
      await db.query(`UPDATE portal_links SET revoked_at = now() WHERE id = $1`, [id]);
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'portal.link_revoked', resourceType: 'client', resourceId: l.contactId, summary: `Switched off a client portal link for ${c.name}`, requestId: req.requestId });
    });
  }

  @Post('clients/:contactId/portal/messages')
  @HttpCode(200)
  reply(@CurrentPrincipal() p: WsPrincipal, @Param('contactId', ParseUUIDPipe) contactId: string, @Body(new ZodPipe(teamReplySchema)) b: TeamReplyInput, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const c = await accessClient(db, p, contactId);
      await db.query(`INSERT INTO portal_messages (workspace_id, contact_id, sender, author_id, body) VALUES ($1, $2, 'team', $3, $4)`, [p.workspaceId, contactId, p.userId, b.body]);
      if (b.resolve) {
        await db.query(`UPDATE portal_messages SET resolved_at = now(), resolved_by = $3 WHERE workspace_id = $1 AND contact_id = $2 AND sender = 'client' AND resolved_at IS NULL`, [p.workspaceId, contactId, p.userId]);
      }
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'portal.replied', resourceType: 'client', resourceId: contactId, summary: `Replied to ${c.name} in the client portal`, requestId: req.requestId });
      return admin(db, p.workspaceId, contactId);
    });
  }

  @Put('portal-messages/:id/resolved')
  setResolved(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(z.object({ resolved: z.boolean() }))) b: { resolved: boolean }) {
    return this.db.tx(async (db) => {
      const m = (await db.query<{ contactId: string }>(`SELECT contact_id AS "contactId" FROM portal_messages WHERE workspace_id = $1 AND id = $2 AND sender = 'client' FOR UPDATE`, [p.workspaceId, id])).rows[0];
      if (!m) throw Errors.notFound('Question not found.');
      await accessClient(db, p, m.contactId).catch(() => {
        throw Errors.notFound('Question not found.');
      });
      if (b.resolved) await db.query(`UPDATE portal_messages SET resolved_at = COALESCE(resolved_at, now()), resolved_by = COALESCE(resolved_by, $2) WHERE id = $1`, [id, p.userId]);
      else await db.query(`UPDATE portal_messages SET resolved_at = NULL, resolved_by = NULL WHERE id = $1`, [id]);
      return admin(db, p.workspaceId, m.contactId);
    });
  }

  @Get('client-queries')
  list(@CurrentPrincipal() p: WsPrincipal, @Query(new ZodPipe(portalQueryListSchema)) q: z.infer<typeof portalQueryListSchema>) {
    const accounts = canManagePayments({ role: p.role, accountsTeam: p.accountsTeam });
    if (p.role === 'viewer' && !accounts) throw Errors.forbidden('Viewers can see reports only.');
    return this.db.tx(async (db) => {
      const all = seesAll(p) && p.role !== 'viewer';
      const rows = (
        await db.query<PortalMessage & { clientName: string; company: string | null; leadId: string | null; leadOwner: string | null; dealId: string | null; dealOwner: string | null }>(
          `SELECT m.id, m.contact_id AS "contactId", m.sender AS "from", m.author_id AS "authorId", m.topic, m.body, m.created_at AS "createdAt", m.resolved_at AS "resolvedAt", m.resolved_by AS "resolvedBy",
                  c.name AS "clientName", c.company, l.id AS "leadId", l.assigned_user_id AS "leadOwner",
                  (SELECT d.id FROM deals d WHERE d.contact_id = c.id ORDER BY d.updated_at DESC LIMIT 1) AS "dealId",
                  (SELECT d.owner_id FROM deals d WHERE d.contact_id = c.id ORDER BY d.updated_at DESC LIMIT 1) AS "dealOwner"
             FROM portal_messages m
             JOIN contacts c ON c.id = m.contact_id
        LEFT JOIN leads l ON l.contact_id = c.id AND l.workspace_id = c.workspace_id
            WHERE m.workspace_id = $1 AND m.sender = 'client'
              AND ($2 = 'all' OR ($2 = 'open' AND m.resolved_at IS NULL) OR ($2 = 'resolved' AND m.resolved_at IS NOT NULL))
              AND (
                $3::boolean
                OR ($4::boolean AND (l.assigned_user_id = $5 OR EXISTS (SELECT 1 FROM deals d WHERE d.contact_id = c.id AND d.owner_id = $5)))
                OR ($6::boolean AND EXISTS (SELECT 1 FROM deals d WHERE d.contact_id = c.id AND d.status = 'won'))
              )
            ORDER BY m.created_at ${q.status === 'open' ? 'ASC' : 'DESC'} LIMIT 500`,
          [p.workspaceId, q.status, all, p.role !== 'viewer', p.userId, accounts],
        )
      ).rows;
      return rows.map(
        (r): PortalQueryRow => ({
          message: cleanRow({ id: r.id, contactId: r.contactId, from: r.from, authorId: r.authorId, topic: r.topic, body: r.body, createdAt: r.createdAt, resolvedAt: r.resolvedAt, resolvedBy: r.resolvedBy }) as PortalMessage,
          contactId: r.contactId,
          clientName: r.clientName,
          ...(r.company ? { company: r.company } : {}),
          ...((r.leadOwner ?? r.dealOwner) ? { managerId: (r.leadOwner ?? r.dealOwner)! } : {}),
          ...(r.leadId ? { leadId: r.leadId } : {}),
          ...(r.dealId ? { dealId: r.dealId } : {}),
        }),
      );
    });
  }

  // ------------------------------------------------------------------ public portal
  private async live(db: Db, token: string) {
    if (!PORTAL_TOKEN_RE.test(token)) throw Errors.notFound('This link is not available. Ask your account manager for a new one.');
    const l = (
      await db.query<{ id: string; workspaceId: string; contactId: string; expiresAt: Date }>(
        `SELECT pl.id, pl.workspace_id AS "workspaceId", pl.contact_id AS "contactId", pl.expires_at AS "expiresAt"
           FROM portal_links pl JOIN workspaces w ON w.id = pl.workspace_id AND w.status = 'active'
          WHERE pl.token = $1 AND pl.revoked_at IS NULL AND pl.expires_at > now()`,
        [token],
      )
    ).rows[0];
    if (!l) throw Errors.notFound('This link is not available. Ask your account manager for a new one.');
    return { ...l, expiresAt: iso(l.expiresAt)! };
  }

  /** Public: same 404 for unknown, expired and switched-off links. */
  @Public()
  @Get('public/portal/:token')
  @Header('Cache-Control', 'no-store')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  open(@Param('token') token: string, @Req() req: AuthedRequest) {
    rateLimit(`portal:${req.ip}`, 120, 60_000);
    return this.db.tx(async (db) => {
      const l = await this.live(db, token);
      await db.query(`UPDATE portal_links SET last_seen_at = now() WHERE id = $1`, [l.id]);
      return view(db, l.workspaceId, l.contactId, l.expiresAt);
    });
  }

  @Public()
  @Post('public/portal/:token/messages')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  ask(@Param('token') token: string, @Body(new ZodPipe(clientQuerySchema)) b: ClientQueryInput, @Req() req: AuthedRequest) {
    rateLimit(`portal-ask:${req.ip}`, 10, 60 * 60_000);
    return this.db.tx(async (db) => {
      const l = await this.live(db, token);
      const recent = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM portal_messages WHERE contact_id = $1 AND sender = 'client' AND created_at > now() - interval '1 hour'`, [l.contactId])).rows[0].n;
      if (recent >= 10) throw Errors.rateLimited();
      const msg = (
        await db.query<{ id: string }>(`INSERT INTO portal_messages (workspace_id, contact_id, sender, topic, body) VALUES ($1, $2, 'client', $3, $4) RETURNING id`, [l.workspaceId, l.contactId, b.topic, b.body])
      ).rows[0];
      const c = (await client(db, l.workspaceId, l.contactId))!;
      // The account manager and anyone who owns their deals; the accounts team for payment questions.
      const to = new Set<string>([c.managerId, ...c.deals.filter((d) => d.status !== 'lost').map((d) => d.ownerId)].filter((x): x is string => !!x));
      if (b.topic === 'payment') for (const id of await collectors(db, l.workspaceId)) to.add(id);
      const active = to.size
        ? (await db.query<{ id: string }>(`SELECT user_id AS id FROM workspace_members WHERE workspace_id = $1 AND status = 'active' AND user_id = ANY($2::uuid[])`, [l.workspaceId, [...to]])).rows.map((r) => r.id)
        : [];
      const recipients = active.length ? active : (await db.query<{ id: string }>(`SELECT user_id AS id FROM workspace_members WHERE workspace_id = $1 AND status = 'active' AND role = 'owner'`, [l.workspaceId])).rows.map((r) => r.id);
      const preview = b.body.length > 60 ? `${b.body.slice(0, 57)}…` : b.body;
      for (const userId of recipients) {
        await notify(db, { workspaceId: l.workspaceId, userId, kind: 'portal', title: `${PORTAL_TOPIC_LABEL[b.topic]} from ${c.name}: ${preview}`, linkPath: '/app/queries', dedupeKey: `portal-query:${msg.id}` });
      }
      await audit(db, { workspaceId: l.workspaceId, actorId: null, action: 'portal.query', resourceType: 'client', resourceId: l.contactId, summary: `${c.name} asked a question in the client portal`, link: '/app/queries', requestId: req.requestId });
      return view(db, l.workspaceId, l.contactId, l.expiresAt);
    });
  }
}
