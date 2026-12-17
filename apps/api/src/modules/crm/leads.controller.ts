import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { can, createDealSchema, createLeadSchema, LEAD_STATUSES, LEAD_TRANSITIONS, updateLeadSchema, z, type LeadStatus } from '@leadpulse/contracts';
import { DbService, type Db } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { CurrentPrincipal, RequireCap, seesAll, type AuthedRequest, type WsPrincipal } from '../../access/access';
import { audit, notify } from '../../audit/audit';
import { assertCrm, DEAL_SELECT, decodeCursor, encodeCursor, isUuid, LEAD_SELECT, ownerScope } from './shared';

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  owner: z.string().optional(),
  status: z.enum(LEAD_STATUSES).optional().or(z.literal('')),
  source: z.string().max(60).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});
const convertBody = createDealSchema.omit({ contactId: true, ownerId: true });
const bulkBody = z.object({ ids: z.array(z.string().uuid()).min(1).max(500), ownerId: z.string().uuid() });
const noteBody = z.object({ body: z.string().trim().min(1, 'Write a note first').max(10_000) });

@Controller('leads')
export class LeadsController {
  constructor(private db: DbService) {}

  /** Loads a lead the principal may access, or 404 (never reveals another rep's record). */
  async load(db: Db, p: WsPrincipal, id: string, lock = false) {
    if (!isUuid(id)) throw Errors.notFound('Lead not found.');
    const r = await db.query(`${LEAD_SELECT} WHERE l.workspace_id = $1 AND l.id = $2 ${lock ? 'FOR UPDATE OF l' : ''}`, [p.workspaceId, id]);
    const lead = r.rows[0];
    if (!lead || (!seesAll(p) && lead.ownerId !== p.userId)) throw Errors.notFound('Lead not found.');
    return lead;
  }

  private async activeAssignee(db: Db, wsId: string, userId: string) {
    const r = await db.query(`SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND status = 'active' AND role <> 'viewer'`, [wsId, userId]);
    if (!r.rows.length) throw Errors.validation({ ownerId: 'Choose an active team member' });
  }

  @Get()
  async list(@CurrentPrincipal() p: WsPrincipal, @Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    assertCrm(p);
    const params: unknown[] = [p.workspaceId];
    let where = 'WHERE l.workspace_id = $1';
    const [scopeSql, scopeParams] = ownerScope(p, 'l.assigned_user_id', params.length + 1);
    where += scopeSql;
    params.push(...scopeParams);
    if (q.q) {
      params.push(`%${q.q.replace(/[%_\\]/g, '\\$&')}%`);
      where += ` AND (c.name ILIKE $${params.length} OR c.company ILIKE $${params.length} OR c.email::text ILIKE $${params.length})`;
    }
    if (q.owner && isUuid(q.owner)) {
      params.push(q.owner);
      where += ` AND l.assigned_user_id = $${params.length}`;
    }
    if (q.status) {
      params.push(q.status);
      where += ` AND l.status = $${params.length}`;
    }
    if (q.source) {
      params.push(q.source);
      where += ` AND c.source = $${params.length}`;
    }
    const [ts, cid] = decodeCursor(q.cursor);
    if (ts) {
      params.push(ts, cid);
      where += ` AND (l.created_at, l.id) < ($${params.length - 1}, $${params.length})`;
    }
    params.push(q.limit + 1);
    const rows = await this.db.query<{ id: string; createdAt: Date }>(`${LEAD_SELECT} ${where} ORDER BY l.created_at DESC, l.id DESC LIMIT $${params.length}`, params);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { data: page, pageInfo: { nextCursor: rows.length > q.limit && last ? encodeCursor(last.createdAt, last.id) : null } };
  }

  @Get(':id')
  get(@CurrentPrincipal() p: WsPrincipal, @Param('id') id: string) {
    assertCrm(p);
    return this.load(this.db.pool, p, id);
  }

  @Post()
  @RequireCap('leads.write')
  async create(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(createLeadSchema)) b: z.infer<typeof createLeadSchema>, @Req() req: AuthedRequest) {
    if (p.role === 'rep' && b.ownerId !== p.userId) throw Errors.forbidden('Reps can only create leads assigned to themselves.');
    if (b.status === 'converted') throw Errors.validation({ status: 'Use “Convert to deal” instead' });
    return this.db.tx(async (db) => {
      await this.activeAssignee(db, p.workspaceId, b.ownerId);
      let contactId: string;
      try {
        await db.query('SAVEPOINT c');
        const c = await db.query<{ id: string }>(
          `INSERT INTO contacts (workspace_id, name, email, phone, company, source, assigned_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [p.workspaceId, b.name, b.email ?? null, b.phone || null, b.company || null, b.source || null, b.ownerId],
        );
        contactId = c.rows[0].id;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') {
          await db.query('ROLLBACK TO SAVEPOINT c');
          throw Errors.validation({ email: 'A contact with this email already exists in this workspace' }, 'Possible duplicate contact.');
        }
        throw e;
      }
      const l = await db.query<{ id: string }>(
        `INSERT INTO leads (workspace_id, contact_id, status, assigned_user_id, next_action) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [p.workspaceId, contactId, b.status, b.ownerId, b.nextAction || null],
      );
      const id = l.rows[0].id;
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'lead.created', resourceType: 'lead', resourceId: id, summary: `Added lead ${b.name}`, link: `/app/leads/${id}`, requestId: req.requestId });
      if (b.ownerId !== p.userId) await notify(db, { workspaceId: p.workspaceId, userId: b.ownerId, kind: 'lead.assigned', title: `New lead assigned: ${b.name}`, linkPath: `/app/leads/${id}`, dedupeKey: `lead-assigned:${id}:1` });
      return this.load(db, { ...p, canViewAllDeals: true }, id);
    });
  }

  @Patch(':id')
  @RequireCap('leads.write')
  async update(@CurrentPrincipal() p: WsPrincipal, @Param('id') id: string, @Body(new ZodPipe(updateLeadSchema)) b: z.infer<typeof updateLeadSchema>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const lead = await this.load(db, p, id, true);
      if (b.version !== lead.version) throw Errors.conflict('This lead was changed by someone else. Reload to see the latest version.');
      if (b.ownerId && b.ownerId !== lead.ownerId) {
        if (!can(p.role, 'leads.assign')) throw Errors.forbidden('Only managers can reassign leads.');
        await this.activeAssignee(db, p.workspaceId, b.ownerId);
      }
      if (b.status && b.status !== lead.status) {
        if (b.status === 'converted') throw Errors.validation({ status: 'Use “Convert to deal” instead' });
        if (!LEAD_TRANSITIONS[lead.status as LeadStatus].includes(b.status)) throw Errors.validation({ status: `A ${lead.status} lead cannot move to ${b.status}` });
        if (b.status === 'disqualified' && !b.disqualifyReason?.trim()) throw Errors.validation({ disqualifyReason: 'Give a reason for disqualifying' });
      }
      try {
        await db.query('SAVEPOINT u');
        await db.query(
          `UPDATE contacts SET name = COALESCE($3, name), email = CASE WHEN $4::boolean THEN $5 ELSE email END,
                  phone = COALESCE($6, phone), company = COALESCE($7, company), source = COALESCE($8, source),
                  assigned_user_id = COALESCE($9, assigned_user_id),
                  last_contacted_at = CASE WHEN $10 = 'contacted' THEN now() ELSE last_contacted_at END, updated_at = now()
            WHERE workspace_id = $1 AND id = $2`,
          [p.workspaceId, lead.contactId, b.name ?? null, b.email !== undefined, b.email || null, b.phone ?? null, b.company ?? null, b.source ?? null, b.ownerId ?? null, b.status ?? null],
        );
      } catch (e) {
        if ((e as { code?: string }).code === '23505') {
          await db.query('ROLLBACK TO SAVEPOINT u');
          throw Errors.validation({ email: 'A contact with this email already exists in this workspace' });
        }
        throw e;
      }
      await db.query(
        `UPDATE leads SET status = COALESCE($3, status), assigned_user_id = COALESCE($4, assigned_user_id),
                next_action = COALESCE($5, next_action),
                disqualify_reason = CASE WHEN $3 = 'disqualified' THEN $6 WHEN $3 IS NOT NULL THEN NULL ELSE disqualify_reason END,
                version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND version = $7`,
        [p.workspaceId, id, b.status ?? null, b.ownerId ?? null, b.nextAction ?? null, b.disqualifyReason ?? null, b.version],
      );
      if (b.ownerId && b.ownerId !== lead.ownerId) {
        await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'lead.assigned', resourceType: 'lead', resourceId: id, summary: `Reassigned ${lead.name}`, link: `/app/leads/${id}`, requestId: req.requestId });
        await notify(db, { workspaceId: p.workspaceId, userId: b.ownerId, kind: 'lead.assigned', title: `Lead assigned to you: ${lead.name}`, linkPath: `/app/leads/${id}`, dedupeKey: `lead-assigned:${id}:${lead.version + 1}` });
      }
      if (b.status && b.status !== lead.status) {
        await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'lead.status_changed', resourceType: 'lead', resourceId: id, summary: `${lead.name}: ${lead.status} → ${b.status}`, link: `/app/leads/${id}`, requestId: req.requestId });
      }
      return this.load(db, { ...p, canViewAllDeals: true }, id);
    });
  }

  @Post('bulk-assign')
  @RequireCap('leads.bulkAssign')
  @HttpCode(204)
  async bulk(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(bulkBody)) b: z.infer<typeof bulkBody>, @Req() req: AuthedRequest) {
    await this.db.tx(async (db) => {
      await this.activeAssignee(db, p.workspaceId, b.ownerId);
      const r = await db.query<{ contact_id: string }>(
        `UPDATE leads SET assigned_user_id = $2, version = version + 1, updated_at = now() WHERE workspace_id = $1 AND id = ANY($3::uuid[]) RETURNING contact_id`,
        [p.workspaceId, b.ownerId, b.ids],
      );
      await db.query(`UPDATE contacts SET assigned_user_id = $2 WHERE workspace_id = $1 AND id = ANY($3::uuid[])`, [p.workspaceId, b.ownerId, r.rows.map((x) => x.contact_id)]);
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'lead.bulk_assigned', resourceType: 'lead', summary: `Assigned ${r.rows.length} leads`, requestId: req.requestId });
      await notify(db, { workspaceId: p.workspaceId, userId: b.ownerId, kind: 'lead.assigned', title: `${r.rows.length} leads assigned to you`, linkPath: '/app/leads', dedupeKey: `bulk:${req.requestId}` });
    });
  }

  /** Conversion: one transaction creates exactly one deal + history and links the lead. */
  @Post(':id/convert')
  @RequireCap('deals.write')
  async convert(@CurrentPrincipal() p: WsPrincipal, @Param('id') id: string, @Body(new ZodPipe(convertBody)) b: z.infer<typeof convertBody>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const lead = await this.load(db, p, id, true);
      if (lead.status === 'converted' || lead.convertedDealId) throw Errors.conflict('This lead has already been converted.');
      if (lead.status !== 'qualified') throw Errors.validation({ status: 'Only qualified leads can be converted' });
      const st = await db.query<{ outcome: string }>(`SELECT outcome FROM stages WHERE workspace_id = $1 AND id = $2 AND pipeline_id = $3`, [p.workspaceId, b.stageId, b.pipelineId]);
      if (!st.rows.length) throw Errors.validation({ stageId: 'Choose a valid stage' });
      if (st.rows[0].outcome !== 'open') throw Errors.validation({ stageId: 'Choose an open stage' });
      const d = await db.query<{ id: string }>(
        `INSERT INTO deals (workspace_id, pipeline_id, stage_id, contact_id, lead_id, owner_id, title, amount_minor, currency, expected_close_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [p.workspaceId, b.pipelineId, b.stageId, lead.contactId, id, lead.ownerId, b.title, b.amountMinor, b.currency, b.expectedCloseDate ?? null],
      );
      const dealId = d.rows[0].id;
      await db.query(`INSERT INTO deal_stage_history (workspace_id, deal_id, to_stage_id, actor_id, deal_version) VALUES ($1,$2,$3,$4,1)`, [p.workspaceId, dealId, b.stageId, p.userId]);
      await db.query(`UPDATE leads SET status = 'converted', converted_at = now(), version = version + 1 WHERE id = $1`, [id]);
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'lead.converted', resourceType: 'deal', resourceId: dealId, summary: `Converted ${lead.name} to a deal`, link: `/app/deals/${dealId}`, requestId: req.requestId });
      return (await db.query(`${DEAL_SELECT} WHERE d.id = $1`, [dealId])).rows[0];
    });
  }

  @Get(':id/notes')
  async notes(@CurrentPrincipal() p: WsPrincipal, @Param('id') id: string) {
    assertCrm(p);
    await this.load(this.db.pool, p, id);
    return this.db.query(
      `SELECT id, subject_type AS "subjectType", subject_id AS "subjectId", author_id AS "authorId", body, created_at AS "createdAt"
         FROM notes WHERE workspace_id = $1 AND subject_type = 'lead' AND subject_id = $2 ORDER BY created_at DESC LIMIT 200`,
      [p.workspaceId, id],
    );
  }

  @Post(':id/notes')
  @RequireCap('leads.write')
  async addNote(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(noteBody)) b: z.infer<typeof noteBody>) {
    await this.load(this.db.pool, p, id);
    return this.db.one(
      `INSERT INTO notes (workspace_id, subject_type, subject_id, author_id, body) VALUES ($1, 'lead', $2, $3, $4)
       RETURNING id, subject_type AS "subjectType", subject_id AS "subjectId", author_id AS "authorId", body, created_at AS "createdAt"`,
      [p.workspaceId, id, p.userId, b.body],
    );
  }
}
