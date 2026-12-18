import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { can, createDealSchema, currencyCode, customPatchSchema, isoDate, moveDealSchema, noteSchema, STAGE_OUTCOMES, z, type AutomationEvent } from '@leadpulse/contracts';
import { CUSTOM_MERGE, customPatch, emailLogBody, insertNote, NOTE_COLUMNS, runAutomations, type Subject } from './workflow';
import { DbService, type Db } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { CurrentPrincipal, RequireCap, seesAll, type AuthedRequest, type WsPrincipal } from '../../access/access';
import { audit, notify } from '../../audit/audit';
import { assertCrm, DEAL_SELECT, isUuid } from './shared';
import { announceWonForPayments } from './payments.controller';

const dealPatch = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  amountMinor: z.number().int().nonnegative().optional(),
  currency: currencyCode.optional(),
  expectedCloseDate: isoDate.nullable().optional(),
  ownerId: z.string().uuid().optional(),
  custom: customPatchSchema.optional(),
  version: z.number().int().positive(),
});
const pipelineBody = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1, 'Pipeline name is required').max(80),
  stages: z
    .array(z.object({ id: z.string().optional(), label: z.string().trim().min(1, 'Every stage needs a label').max(60), outcome: z.enum(STAGE_OUTCOMES) }))
    .min(2, 'A pipeline needs at least two stages')
    .max(20)
    .refine((s) => s.some((x) => x.outcome === 'open'), 'Add at least one open stage'),
});
const subjectOf = (d: { id: string; ownerId: string; title: string }): Subject => ({ type: 'deal', id: d.id, ownerId: d.ownerId, label: d.title, link: `/app/deals/${d.id}` });

@Controller()
export class DealsController {
  constructor(private db: DbService) {}

  async load(db: Db, p: WsPrincipal, id: string, lock = false) {
    if (!isUuid(id)) throw Errors.notFound('Deal not found.');
    const r = await db.query(`${DEAL_SELECT} WHERE d.workspace_id = $1 AND d.id = $2 ${lock ? 'FOR UPDATE OF d' : ''}`, [p.workspaceId, id]);
    const deal = r.rows[0];
    if (!deal || (!seesAll(p) && deal.ownerId !== p.userId)) throw Errors.notFound('Deal not found.');
    return deal;
  }

  private async stages(db: Db, wsId: string, pipelineId: string) {
    const r = await db.query<{ id: string; label: string; position: number; outcome: string }>(
      `SELECT id, label, position, outcome FROM stages WHERE workspace_id = $1 AND pipeline_id = $2 ORDER BY position`,
      [wsId, pipelineId],
    );
    return r.rows;
  }

  // ------------------------------------------------------------------ pipelines
  @Get('pipelines')
  async pipelines(@CurrentPrincipal() p: WsPrincipal) {
    const ps = await this.db.query<{ id: string; name: string }>(`SELECT id, name FROM pipelines WHERE workspace_id = $1 ORDER BY is_default DESC, created_at`, [p.workspaceId]);
    return Promise.all(ps.map(async (pl) => ({ ...pl, stages: await this.stages(this.db.pool, p.workspaceId, pl.id) })));
  }

  @Post('pipelines')
  @RequireCap('pipelines.configure')
  async createPipeline(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(pipelineBody)) b: z.infer<typeof pipelineBody>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const pl = await db.query<{ id: string }>(`INSERT INTO pipelines (workspace_id, name) VALUES ($1, $2) RETURNING id`, [p.workspaceId, b.name]);
      for (const [i, s] of b.stages.entries()) {
        await db.query(`INSERT INTO stages (workspace_id, pipeline_id, label, position, outcome) VALUES ($1,$2,$3,$4,$5)`, [p.workspaceId, pl.rows[0].id, s.label, i, s.outcome]);
      }
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'pipeline.created', resourceType: 'pipeline', resourceId: pl.rows[0].id, summary: `Created pipeline ${b.name}`, requestId: req.requestId });
      return { id: pl.rows[0].id, name: b.name, stages: await this.stages(db, p.workspaceId, pl.rows[0].id) };
    });
  }

  /** Rename/reorder/add/remove stages in one transaction; stages that hold deals cannot be removed. */
  @Put('pipelines/:id')
  @RequireCap('pipelines.configure')
  async updatePipeline(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(pipelineBody)) b: z.infer<typeof pipelineBody>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const pl = await db.query(`SELECT id FROM pipelines WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, [p.workspaceId, id]);
      if (!pl.rows.length) throw Errors.notFound();
      const existing = await this.stages(db, p.workspaceId, id);
      const keep = new Set(b.stages.map((s) => s.id).filter((x): x is string => !!x && isUuid(x)));
      for (const s of existing.filter((e) => !keep.has(e.id))) {
        const used = await db.query(`SELECT 1 FROM deals WHERE stage_id = $1 LIMIT 1`, [s.id]);
        if (used.rows.length) throw Errors.conflict(`“${s.label}” still contains deals. Move them to another stage before deleting it.`);
        await db.query(`DELETE FROM stages WHERE id = $1`, [s.id]);
      }
      await db.query(`UPDATE pipelines SET name = $2 WHERE id = $1`, [id, b.name]);
      for (const [i, s] of b.stages.entries()) {
        if (s.id && keep.has(s.id) && existing.some((e) => e.id === s.id)) {
          await db.query(`UPDATE stages SET label = $2, position = $3, outcome = $4 WHERE id = $1`, [s.id, s.label, i, s.outcome]);
        } else {
          await db.query(`INSERT INTO stages (workspace_id, pipeline_id, label, position, outcome) VALUES ($1,$2,$3,$4,$5)`, [p.workspaceId, id, s.label, i, s.outcome]);
        }
      }
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'pipeline.updated', resourceType: 'pipeline', resourceId: id, summary: `Updated pipeline ${b.name}`, requestId: req.requestId });
      return { id, name: b.name, stages: await this.stages(db, p.workspaceId, id) };
    });
  }

  @Get('pipelines/:id/board')
  async board(@CurrentPrincipal() p: WsPrincipal, @Param('id') id: string, @Query('owner') owner?: string) {
    assertCrm(p);
    if (!isUuid(id)) throw Errors.notFound('Pipeline not found.');
    const pl = await this.db.one<{ id: string; name: string }>(`SELECT id, name FROM pipelines WHERE workspace_id = $1 AND id = $2`, [p.workspaceId, id]);
    if (!pl) throw Errors.notFound('Pipeline not found.');
    const params: unknown[] = [p.workspaceId, id];
    let where = 'WHERE d.workspace_id = $1 AND d.pipeline_id = $2';
    if (!seesAll(p)) {
      params.push(p.userId);
      where += ` AND d.owner_id = $${params.length}`;
    } else if (owner && isUuid(owner)) {
      params.push(owner);
      where += ` AND d.owner_id = $${params.length}`;
    }
    const deals = await this.db.query(`${DEAL_SELECT} ${where} ORDER BY d.updated_at DESC LIMIT 1000`, params);
    return { pipeline: { ...pl, stages: await this.stages(this.db.pool, p.workspaceId, id) }, deals };
  }

  // ------------------------------------------------------------------ deals
  @Get('deals/:id')
  get(@CurrentPrincipal() p: WsPrincipal, @Param('id') id: string) {
    assertCrm(p);
    return this.load(this.db.pool, p, id);
  }

  @Post('deals')
  @RequireCap('deals.write')
  async create(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(createDealSchema)) b: z.infer<typeof createDealSchema>, @Req() req: AuthedRequest) {
    if (p.role === 'rep' && b.ownerId !== p.userId) throw Errors.forbidden('Reps can only create deals they own.');
    return this.db.tx(async (db) => {
      const st = await db.query<{ outcome: string }>(`SELECT outcome FROM stages WHERE workspace_id = $1 AND id = $2 AND pipeline_id = $3`, [p.workspaceId, b.stageId, b.pipelineId]);
      if (!st.rows.length) throw Errors.validation({ stageId: 'Choose a valid stage' });
      if (st.rows[0].outcome !== 'open') throw Errors.validation({ stageId: 'New deals start in an open stage' });
      const c = await db.query<{ assigned_user_id: string | null }>(`SELECT assigned_user_id FROM contacts WHERE workspace_id = $1 AND id = $2`, [p.workspaceId, b.contactId]);
      if (!c.rows.length || (!seesAll(p) && c.rows[0].assigned_user_id !== p.userId)) throw Errors.validation({ contactId: 'Choose a contact you can access' });
      const d = await db.query<{ id: string }>(
        `INSERT INTO deals (workspace_id, pipeline_id, stage_id, contact_id, owner_id, title, amount_minor, currency, expected_close_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [p.workspaceId, b.pipelineId, b.stageId, b.contactId, b.ownerId, b.title, b.amountMinor, b.currency, b.expectedCloseDate ?? null],
      );
      const id = d.rows[0].id;
      await db.query(`INSERT INTO deal_stage_history (workspace_id, deal_id, to_stage_id, actor_id, deal_version) VALUES ($1,$2,$3,$4,1)`, [p.workspaceId, id, b.stageId, p.userId]);
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'deal.created', resourceType: 'deal', resourceId: id, summary: `Created deal ${b.title}`, link: `/app/deals/${id}`, requestId: req.requestId });
      return this.load(db, { ...p, canViewAllDeals: true }, id);
    });
  }

  @Patch('deals/:id')
  @RequireCap('deals.write')
  async update(@CurrentPrincipal() p: WsPrincipal, @Param('id') id: string, @Body(new ZodPipe(dealPatch)) b: z.infer<typeof dealPatch>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const deal = await this.load(db, p, id, true);
      if (b.version !== deal.version) throw Errors.conflict('This deal was changed elsewhere. Reload to see the latest version.');
      if (b.ownerId && b.ownerId !== deal.ownerId && !can(p.role, 'leads.assign')) throw Errors.forbidden('Only managers can reassign deals.');
      if (b.amountMinor !== undefined || (b.currency !== undefined && b.currency !== deal.currency)) {
        // Payments are in the deal's currency and cannot exceed its value.
        const pay = (await db.query<{ n: number; received: number }>(`SELECT count(*)::int AS n, COALESCE(sum(amount_minor) FILTER (WHERE status = 'received'), 0)::float8 AS received FROM deal_payments WHERE deal_id = $1`, [id])).rows[0];
        if (pay.n && b.currency !== undefined && b.currency !== deal.currency) throw Errors.validation({ currency: 'This deal has payments recorded, so its currency cannot change' });
        if (b.amountMinor !== undefined && b.amountMinor < pay.received) throw Errors.validation({ amountMinor: 'Amount cannot be less than the payments already received' });
      }
      const custom = await customPatch(db, p.workspaceId, 'deal', b.custom);
      await db.query(
        `UPDATE deals SET title = COALESCE($3, title), amount_minor = COALESCE($4, amount_minor), currency = COALESCE($5, currency),
                expected_close_date = CASE WHEN $6::boolean THEN $7::date ELSE expected_close_date END,
                owner_id = COALESCE($8, owner_id),
                custom = CASE WHEN $10::jsonb IS NULL THEN custom ELSE ${CUSTOM_MERGE('custom', '$10')} END,
                version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND version = $9`,
        [p.workspaceId, id, b.title ?? null, b.amountMinor ?? null, b.currency ?? null, b.expectedCloseDate !== undefined, b.expectedCloseDate ?? null, b.ownerId ?? null, b.version, custom ? JSON.stringify(custom) : null],
      );
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'deal.updated', resourceType: 'deal', resourceId: id, summary: `Updated deal ${deal.title}`, link: `/app/deals/${id}`, requestId: req.requestId });
      return this.load(db, { ...p, canViewAllDeals: true }, id);
    });
  }

  /**
   * Stage move (PRD §4, §16.3): authorize → lock row → check optimistic version → validate transition →
   * update deal + insert exactly one history row + audit, all in one transaction.
   * UNIQUE(deal_id, deal_version) on history makes a duplicate row impossible even under races.
   */
  @Post('deals/:id/move')
  @RequireCap('deals.write')
  async move(@CurrentPrincipal() p: WsPrincipal, @Param('id') id: string, @Body(new ZodPipe(moveDealSchema)) b: z.infer<typeof moveDealSchema>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const deal = await this.load(db, p, id, true);
      if (b.version !== deal.version) throw Errors.conflict('Someone moved or edited this deal since you loaded the board. The board has been refreshed.');
      const stages = await this.stages(db, p.workspaceId, deal.pipelineId);
      const to = stages.find((s) => s.id === b.stageId);
      if (!to) throw Errors.validation({ stageId: 'Choose a stage in this pipeline' });
      if (to.id === deal.stageId) return deal;
      const from = stages.find((s) => s.id === deal.stageId)!;
      if (from.outcome !== 'open' && !can(p.role, 'deals.reopen')) throw Errors.forbidden('Only managers can reopen a closed deal.');
      if (to.outcome === 'lost' && !b.lossReason?.trim()) throw Errors.validation({ lossReason: 'A loss reason is required' });
      if (from.outcome === 'won' && to.outcome !== 'won') {
        const paid = await db.query(`SELECT 1 FROM deal_payments WHERE deal_id = $1 AND status = 'received' LIMIT 1`, [id]);
        if (paid.rows.length) throw Errors.conflict('This deal has payments received. Mark them as not received on the Payments section before reopening it.');
      }
      const status = to.outcome === 'open' ? 'open' : to.outcome;
      const upd = await db.query<{ version: number }>(
        `UPDATE deals SET stage_id = $3, status = $4, loss_reason = $5,
                closed_at = CASE WHEN $4 = 'open' THEN NULL ELSE now() END, version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND version = $6 RETURNING version`,
        [p.workspaceId, id, to.id, status, status === 'lost' ? b.lossReason!.trim() : null, b.version],
      );
      if (!upd.rows.length) throw Errors.conflict('Someone moved or edited this deal since you loaded the board.');
      await db.query(
        `INSERT INTO deal_stage_history (workspace_id, deal_id, from_stage_id, to_stage_id, actor_id, deal_version) VALUES ($1,$2,$3,$4,$5,$6)`,
        [p.workspaceId, id, from.id, to.id, p.userId, upd.rows[0].version],
      );
      const verb = status === 'won' ? 'Marked won' : status === 'lost' ? 'Marked lost' : `Moved to ${to.label}`;
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: `deal.${status === 'open' ? 'moved' : status}`, resourceType: 'deal', resourceId: id, summary: `${verb}: ${deal.title}`, link: `/app/deals/${id}`, requestId: req.requestId });
      if (status === 'won') {
        const leaders = await db.query<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND role IN ('owner','manager') AND status = 'active' AND user_id <> $2`, [p.workspaceId, p.userId]);
        for (const l of leaders.rows) {
          await notify(db, { workspaceId: p.workspaceId, userId: l.user_id, kind: 'deal.won', title: `${deal.title} was marked won`, linkPath: `/app/deals/${id}`, dedupeKey: `won:${id}:${upd.rows[0].version}` });
        }
        await announceWonForPayments(db, p.workspaceId, p.userId, { id, title: deal.title, amountMinor: deal.amountMinor, currency: deal.currency, version: upd.rows[0].version });
      }
      const events: AutomationEvent[] = [{ type: 'deal.stage_entered', stageId: to.id }];
      if (status === 'won') events.push({ type: 'deal.won' });
      if (status === 'lost') events.push({ type: 'deal.lost' });
      await runAutomations(db, p.workspaceId, events, subjectOf(deal), p.userId, req.requestId);
      return this.load(db, { ...p, canViewAllDeals: true }, id);
    });
  }

  @Get('deals/:id/history')
  async history(@CurrentPrincipal() p: WsPrincipal, @Param('id') id: string) {
    assertCrm(p);
    await this.load(this.db.pool, p, id);
    return this.db.query(
      `SELECT id, deal_id AS "dealId", from_stage_id AS "fromStageId", to_stage_id AS "toStageId", actor_id AS "actorId",
              deal_version AS "dealVersion", changed_at AS "changedAt"
         FROM deal_stage_history WHERE workspace_id = $1 AND deal_id = $2 ORDER BY changed_at DESC, deal_version DESC`,
      [p.workspaceId, id],
    );
  }

  @Get('deals/:id/notes')
  async notes(@CurrentPrincipal() p: WsPrincipal, @Param('id') id: string) {
    assertCrm(p);
    await this.load(this.db.pool, p, id);
    return this.db.query(
      `SELECT ${NOTE_COLUMNS} FROM notes WHERE workspace_id = $1 AND subject_type = 'deal' AND subject_id = $2 ORDER BY created_at DESC LIMIT 200`,
      [p.workspaceId, id],
    );
  }

  @Post('deals/:id/notes')
  @RequireCap('deals.write')
  async addNote(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(noteSchema)) b: z.infer<typeof noteSchema>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const deal = await this.load(db, p, id);
      return insertNote(db, p.workspaceId, p.userId, subjectOf(deal), b.body, b.mentions, req.requestId, { kind: b.kind, durationMinutes: b.durationMinutes });
    });
  }

  @Post('deals/:id/emails')
  @RequireCap('deals.write')
  async logEmail(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(emailLogBody)) b: z.infer<typeof emailLogBody>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const deal = await this.load(db, p, id);
      const note = await insertNote(db, p.workspaceId, p.userId, subjectOf(deal), `Email${b.to ? ` to ${b.to}` : ''}: “${b.subject}”`, [], req.requestId);
      await db.query(`UPDATE contacts SET last_contacted_at = now(), updated_at = now() WHERE workspace_id = $1 AND id = $2`, [p.workspaceId, deal.contactId]);
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'email.logged', resourceType: 'deal', resourceId: id, summary: `Emailed about ${deal.title}`, link: `/app/deals/${id}`, requestId: req.requestId });
      return note;
    });
  }
}
