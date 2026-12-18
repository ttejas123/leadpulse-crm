import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Req } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import {
  can,
  customFieldSchema,
  customFieldUpdateSchema,
  leadFormSettingsSchema,
  MAX_CUSTOM_FIELDS,
  MAX_RULES,
  MAX_TEMPLATES,
  ruleSchema,
  templateSchema,
  z,
} from '@leadpulse/contracts';
import { DbService, type Db } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { CurrentPrincipal, RequireCap, type AuthedRequest, type WsPrincipal } from '../../access/access';
import { audit } from '../../audit/audit';
import { assertCrm } from './shared';

const FIELD_COLS = `id, entity, label, type, options, position`;
const TEMPLATE_COLS = `id, name, subject, body, created_by AS "createdBy", updated_at AS "updatedAt"`;
const RULE_COLS = `id, name, enabled, trigger, action, run_count AS "runCount", last_run_at AS "lastRunAt", rr_next AS "rrNext", created_by AS "createdBy", created_at AS "createdAt"`;
const FORM_COLS = `enabled, owner_id AS "ownerId", title, intro, thank_you AS "thankYou", public_key AS "publicKey", updated_at AS "updatedAt"`;
const moveBody = z.object({ direction: z.union([z.literal(-1), z.literal(1)]) });
const newKey = () => randomBytes(18).toString('base64url'); // 24 chars, unguessable

/** Workspace configuration: custom fields, email templates, automation rules, website lead form. */
@Controller()
export class SettingsController {
  constructor(private db: DbService) {}

  // ------------------------------------------------------------------ custom fields
  @Get('custom-fields')
  fields(@CurrentPrincipal() p: WsPrincipal) {
    return this.db.query(`SELECT ${FIELD_COLS} FROM custom_field_defs WHERE workspace_id = $1 ORDER BY entity, position, created_at`, [p.workspaceId]);
  }

  @Post('custom-fields')
  @RequireCap('workspace.configure')
  async createField(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(customFieldSchema)) b: z.infer<typeof customFieldSchema>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      // Serialise field creation per workspace so the count and position stay correct.
      await db.query(`SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE`, [p.workspaceId]);
      const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM custom_field_defs WHERE workspace_id = $1 AND entity = $2`, [p.workspaceId, b.entity])).rows[0].n;
      if (n >= MAX_CUSTOM_FIELDS) throw Errors.validation({ label: `Up to ${MAX_CUSTOM_FIELDS} fields per record type` });
      const dup = await db.query(`SELECT 1 FROM custom_field_defs WHERE workspace_id = $1 AND entity = $2 AND lower(label) = lower($3)`, [p.workspaceId, b.entity, b.label]);
      if (dup.rows.length) throw Errors.validation({ label: 'A field with this name already exists' });
      const f = (
        await db.query(
          `INSERT INTO custom_field_defs (workspace_id, entity, label, type, options, position) VALUES ($1,$2,$3,$4,$5::jsonb,$6) RETURNING ${FIELD_COLS}`,
          [p.workspaceId, b.entity, b.label, b.type, JSON.stringify(b.type === 'select' ? b.options : []), n],
        )
      ).rows[0];
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'custom_field.created', resourceType: 'custom_field', resourceId: f.id, summary: `Added ${b.entity} field “${b.label}”`, requestId: req.requestId });
      return f;
    });
  }

  @Put('custom-fields/:id')
  @RequireCap('workspace.configure')
  async updateField(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(customFieldUpdateSchema)) b: z.infer<typeof customFieldUpdateSchema>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const f = (await db.query<{ entity: string; type: string }>(`SELECT entity, type FROM custom_field_defs WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, [p.workspaceId, id])).rows[0];
      if (!f) throw Errors.notFound('Field not found.');
      const recheck = customFieldSchema.safeParse({ entity: f.entity, type: f.type, ...b });
      if (!recheck.success) throw Errors.validation(Object.fromEntries(recheck.error.issues.map((i) => [i.path.join('.') || 'label', i.message])));
      const dup = await db.query(`SELECT 1 FROM custom_field_defs WHERE workspace_id = $1 AND entity = $2 AND lower(label) = lower($3) AND id <> $4`, [p.workspaceId, f.entity, b.label, id]);
      if (dup.rows.length) throw Errors.validation({ label: 'A field with this name already exists' });
      const out = (
        await db.query(`UPDATE custom_field_defs SET label = $3, options = CASE WHEN type = 'select' THEN $4::jsonb ELSE options END WHERE workspace_id = $1 AND id = $2 RETURNING ${FIELD_COLS}`, [
          p.workspaceId,
          id,
          b.label,
          JSON.stringify(b.options),
        ])
      ).rows[0];
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'custom_field.updated', resourceType: 'custom_field', resourceId: id, summary: `Updated field “${b.label}”`, requestId: req.requestId });
      return out;
    });
  }

  @Delete('custom-fields/:id')
  @RequireCap('workspace.configure')
  @HttpCode(204)
  async deleteField(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) {
    await this.db.tx(async (db) => {
      const f = (await db.query<{ entity: string; label: string }>(`DELETE FROM custom_field_defs WHERE workspace_id = $1 AND id = $2 RETURNING entity, label`, [p.workspaceId, id])).rows[0];
      if (!f) throw Errors.notFound('Field not found.');
      await this.renumber(db, p.workspaceId, f.entity);
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'custom_field.deleted', resourceType: 'custom_field', resourceId: id, summary: `Deleted field “${f.label}”`, requestId: req.requestId });
    });
  }

  @Post('custom-fields/:id/move')
  @RequireCap('workspace.configure')
  @HttpCode(204)
  async moveField(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(moveBody)) b: z.infer<typeof moveBody>) {
    await this.db.tx(async (db) => {
      const f = (await db.query<{ entity: string }>(`SELECT entity FROM custom_field_defs WHERE workspace_id = $1 AND id = $2`, [p.workspaceId, id])).rows[0];
      if (!f) throw Errors.notFound('Field not found.');
      const list = (await db.query<{ id: string }>(`SELECT id FROM custom_field_defs WHERE workspace_id = $1 AND entity = $2 ORDER BY position, created_at FOR UPDATE`, [p.workspaceId, f.entity])).rows.map((r) => r.id);
      const i = list.indexOf(id);
      const j = i + b.direction;
      if (j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      for (const [pos, fid] of list.entries()) await db.query(`UPDATE custom_field_defs SET position = $2 WHERE id = $1`, [fid, pos]);
    });
  }

  private async renumber(db: Db, ws: string, entity: string) {
    const list = (await db.query<{ id: string }>(`SELECT id FROM custom_field_defs WHERE workspace_id = $1 AND entity = $2 ORDER BY position, created_at`, [ws, entity])).rows;
    for (const [pos, f] of list.entries()) await db.query(`UPDATE custom_field_defs SET position = $2 WHERE id = $1`, [f.id, pos]);
  }

  // ------------------------------------------------------------------ email templates
  @Get('email-templates')
  templates(@CurrentPrincipal() p: WsPrincipal) {
    assertCrm(p);
    return this.db.query(`SELECT ${TEMPLATE_COLS} FROM email_templates WHERE workspace_id = $1 ORDER BY lower(name)`, [p.workspaceId]);
  }

  @Post('email-templates')
  @RequireCap('templates.write')
  async createTemplate(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(templateSchema)) b: z.infer<typeof templateSchema>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM email_templates WHERE workspace_id = $1`, [p.workspaceId])).rows[0].n;
      if (n >= MAX_TEMPLATES) throw Errors.validation({ name: `Up to ${MAX_TEMPLATES} templates per workspace` });
      const t = (await db.query(`INSERT INTO email_templates (workspace_id, name, subject, body, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING ${TEMPLATE_COLS}`, [p.workspaceId, b.name, b.subject, b.body, p.userId])).rows[0];
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'template.created', resourceType: 'template', resourceId: t.id, summary: `Created email template “${b.name}”`, requestId: req.requestId });
      return t;
    });
  }

  @Put('email-templates/:id')
  @RequireCap('templates.write')
  async updateTemplate(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(templateSchema)) b: z.infer<typeof templateSchema>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      await this.assertTemplateEditable(db, p, id);
      const t = (await db.query(`UPDATE email_templates SET name = $3, subject = $4, body = $5, updated_at = now() WHERE workspace_id = $1 AND id = $2 RETURNING ${TEMPLATE_COLS}`, [p.workspaceId, id, b.name, b.subject, b.body])).rows[0];
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'template.updated', resourceType: 'template', resourceId: id, summary: `Updated email template “${b.name}”`, requestId: req.requestId });
      return t;
    });
  }

  @Delete('email-templates/:id')
  @RequireCap('templates.write')
  @HttpCode(204)
  async deleteTemplate(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) {
    await this.db.tx(async (db) => {
      const name = await this.assertTemplateEditable(db, p, id);
      await db.query(`DELETE FROM email_templates WHERE workspace_id = $1 AND id = $2`, [p.workspaceId, id]);
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'template.deleted', resourceType: 'template', resourceId: id, summary: `Deleted email template “${name}”`, requestId: req.requestId });
    });
  }

  /** The creator, or an owner/manager, may change a template. */
  private async assertTemplateEditable(db: Db, p: WsPrincipal, id: string) {
    const t = (await db.query<{ created_by: string | null; name: string }>(`SELECT created_by, name FROM email_templates WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, [p.workspaceId, id])).rows[0];
    if (!t) throw Errors.notFound('Template not found.');
    if (t.created_by !== p.userId && !can(p.role, 'workspace.configure')) throw Errors.forbidden('Only the person who made this template, or a manager, can change it.');
    return t.name;
  }

  // ------------------------------------------------------------------ automation rules
  @Get('automations')
  @RequireCap('workspace.configure')
  rules(@CurrentPrincipal() p: WsPrincipal) {
    return this.db.query(`SELECT ${RULE_COLS} FROM automation_rules WHERE workspace_id = $1 ORDER BY created_at, id`, [p.workspaceId]);
  }

  @Post('automations')
  @RequireCap('workspace.configure')
  async createRule(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(ruleSchema)) b: z.infer<typeof ruleSchema>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      await this.validateRuleRefs(db, p.workspaceId, b);
      const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM automation_rules WHERE workspace_id = $1`, [p.workspaceId])).rows[0].n;
      if (n >= MAX_RULES) throw Errors.validation({ name: `Up to ${MAX_RULES} rules per workspace` });
      const r = (
        await db.query(`INSERT INTO automation_rules (workspace_id, name, enabled, trigger, action, created_by) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6) RETURNING ${RULE_COLS}`, [
          p.workspaceId,
          b.name,
          b.enabled,
          JSON.stringify(b.trigger),
          JSON.stringify(b.action),
          p.userId,
        ])
      ).rows[0];
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'automation.created', resourceType: 'automation', resourceId: r.id, summary: `Created automation “${b.name}”`, requestId: req.requestId });
      return r;
    });
  }

  @Put('automations/:id')
  @RequireCap('workspace.configure')
  async updateRule(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ruleSchema)) b: z.infer<typeof ruleSchema>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      await this.validateRuleRefs(db, p.workspaceId, b);
      // A changed action (e.g. a different list of people) restarts the round-robin.
      const r = (
        await db.query(
          `UPDATE automation_rules SET name = $3, enabled = $4, trigger = $5::jsonb,
                  rr_next = CASE WHEN action = $6::jsonb THEN rr_next ELSE 0 END, action = $6::jsonb
            WHERE workspace_id = $1 AND id = $2 RETURNING ${RULE_COLS}`,
          [p.workspaceId, id, b.name, b.enabled, JSON.stringify(b.trigger), JSON.stringify(b.action)],
        )
      ).rows[0];
      if (!r) throw Errors.notFound('Rule not found.');
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'automation.updated', resourceType: 'automation', resourceId: id, summary: `${b.enabled ? 'Updated' : 'Paused'} automation “${b.name}”`, requestId: req.requestId });
      return r;
    });
  }

  @Delete('automations/:id')
  @RequireCap('workspace.configure')
  @HttpCode(204)
  async deleteRule(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) {
    await this.db.tx(async (db) => {
      const r = (await db.query<{ name: string }>(`DELETE FROM automation_rules WHERE workspace_id = $1 AND id = $2 RETURNING name`, [p.workspaceId, id])).rows[0];
      if (!r) throw Errors.notFound('Rule not found.');
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'automation.deleted', resourceType: 'automation', resourceId: id, summary: `Deleted automation “${r.name}”`, requestId: req.requestId });
    });
  }

  /** Stages and people named in a rule must belong to this workspace. */
  private async validateRuleRefs(db: Db, ws: string, b: z.infer<typeof ruleSchema>) {
    if (b.trigger.type === 'deal.stage_entered') {
      const ok = /^[0-9a-f-]{36}$/i.test(b.trigger.stageId) && (await db.query(`SELECT 1 FROM stages WHERE workspace_id = $1 AND id = $2`, [ws, b.trigger.stageId])).rows.length;
      if (!ok) throw Errors.validation({ 'trigger.stageId': 'Choose a stage that exists' });
    }
    if (b.action.type === 'assign_round_robin') {
      const ids = [...new Set(b.action.userIds)];
      const r = await db.query(`SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND status = 'active' AND role <> 'viewer' AND user_id::text = ANY($2::text[])`, [ws, ids]);
      if (r.rows.length !== ids.length) throw Errors.validation({ 'action.userIds': 'Choose active reps, managers or owners' });
    }
  }

  // ------------------------------------------------------------------ website lead form
  @Get('lead-form')
  @RequireCap('workspace.configure')
  async leadForm(@CurrentPrincipal() p: WsPrincipal) {
    const existing = await this.db.one(`SELECT ${FORM_COLS} FROM lead_forms WHERE workspace_id = $1`, [p.workspaceId]);
    if (existing) return existing;
    // First visit: create a switched-off form owned by the current user.
    return this.db.one(
      `INSERT INTO lead_forms (workspace_id, public_key, enabled, owner_id, title, intro, thank_you)
       VALUES ($1, $2, false, $3, 'Talk to our team', '', 'Thank you — we will be in touch shortly.')
       ON CONFLICT (workspace_id) DO UPDATE SET workspace_id = EXCLUDED.workspace_id RETURNING ${FORM_COLS}`,
      [p.workspaceId, newKey(), p.userId],
    );
  }

  @Put('lead-form')
  @RequireCap('workspace.configure')
  async saveLeadForm(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(leadFormSettingsSchema)) b: z.infer<typeof leadFormSettingsSchema>, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const ok = await db.query(`SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id::text = $2 AND status = 'active' AND role <> 'viewer'`, [p.workspaceId, b.ownerId]);
      if (!ok.rows.length) throw Errors.validation({ ownerId: 'Choose an active rep, manager or owner' });
      const f = (
        await db.query(
          `INSERT INTO lead_forms (workspace_id, public_key, enabled, owner_id, title, intro, thank_you) VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (workspace_id) DO UPDATE SET enabled = $3, owner_id = $4, title = $5, intro = $6, thank_you = $7, updated_at = now()
           RETURNING ${FORM_COLS}`,
          [p.workspaceId, newKey(), b.enabled, b.ownerId, b.title, b.intro, b.thankYou],
        )
      ).rows[0];
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'lead_form.updated', resourceType: 'lead_form', resourceId: p.workspaceId, summary: `${b.enabled ? 'Updated' : 'Switched off'} the website lead form`, requestId: req.requestId });
      return f;
    });
  }

  @Post('lead-form/rotate-key')
  @RequireCap('workspace.configure')
  async rotate(@CurrentPrincipal() p: WsPrincipal, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const f = (await db.query(`UPDATE lead_forms SET public_key = $2, updated_at = now() WHERE workspace_id = $1 RETURNING ${FORM_COLS}`, [p.workspaceId, newKey()])).rows[0];
      if (!f) throw Errors.notFound('Set up the form first.');
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'lead_form.key_rotated', resourceType: 'lead_form', resourceId: p.workspaceId, summary: 'Created a new website form link', requestId: req.requestId });
      return f;
    });
  }
}
