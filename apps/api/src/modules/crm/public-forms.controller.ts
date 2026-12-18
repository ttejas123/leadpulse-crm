import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { LEAD_FORM_SOURCE, publicSubmissionSchema, z } from '@leadpulse/contracts';
import { DbService } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { Public, rateLimit, type AuthedRequest } from '../../access/access';
import { audit, notify } from '../../audit/audit';
import { runAutomations } from './workflow';

const KEY_RE = /^[A-Za-z0-9_-]{20,64}$/;

/**
 * Public website form (no sign-in, no CSRF: it may be embedded on another site).
 * Abuse controls: unguessable key, per-IP and per-form rate limits, size-capped body,
 * honeypot field, and the same reply whether or not the email already exists.
 */
@Controller('public/forms')
export class PublicFormsController {
  constructor(private db: DbService) {}

  private async form(key: string) {
    if (!KEY_RE.test(key)) throw Errors.notFound('This form is not available.');
    const f = await this.db.one<{ workspace_id: string; owner_id: string; title: string; intro: string; thank_you: string }>(
      `SELECT f.workspace_id, f.owner_id, f.title, f.intro, f.thank_you
         FROM lead_forms f JOIN workspaces w ON w.id = f.workspace_id AND w.status = 'active'
        WHERE f.public_key = $1 AND f.enabled`,
      [key],
    );
    if (!f) throw Errors.notFound('This form is not available.');
    return f;
  }

  @Public()
  @Get(':key')
  async get(@Param('key') key: string, @Req() req: AuthedRequest) {
    rateLimit(`form-view:${req.ip}`, 120, 60_000);
    const f = await this.form(key);
    return { title: f.title, intro: f.intro, thankYou: f.thank_you };
  }

  @Public()
  @Post(':key')
  @HttpCode(202)
  async submit(@Param('key') key: string, @Body(new ZodPipe(publicSubmissionSchema)) b: z.infer<typeof publicSubmissionSchema>, @Req() req: AuthedRequest) {
    rateLimit(`form-ip:${req.ip}`, 10, 10 * 60_000);
    rateLimit(`form-key:${key}`, 200, 60 * 60_000);
    const f = await this.form(key);
    if (b.website) return { ok: true }; // honeypot: accept silently, store nothing
    const message = b.message ? `Website enquiry:\n${b.message}` : 'Sent the website enquiry form.';

    await this.db
      .tx(async (db) => {
      const ws = f.workspace_id;
      const existing = (
        await db.query<{ lead_id: string; owner: string; name: string }>(
          `SELECT l.id AS lead_id, l.assigned_user_id AS owner, c.name
             FROM contacts c JOIN leads l ON l.contact_id = c.id AND l.workspace_id = c.workspace_id
            WHERE c.workspace_id = $1 AND c.email_normalized = lower(btrim($2)) ORDER BY l.created_at DESC LIMIT 1`,
          [ws, b.email],
        )
      ).rows[0];
      if (existing) {
        await db.query(`INSERT INTO notes (workspace_id, subject_type, subject_id, author_id, body) VALUES ($1, 'lead', $2, NULL, $3)`, [ws, existing.lead_id, message]);
        if (existing.owner)
          await notify(db, { workspaceId: ws, userId: existing.owner, kind: 'lead_form', title: `${existing.name} sent the website form again`, linkPath: `/app/leads/${existing.lead_id}`, dedupeKey: `form:${existing.lead_id}:${req.requestId}` });
        await audit(db, { workspaceId: ws, actorId: null, action: 'lead_form.submitted', resourceType: 'lead', resourceId: existing.lead_id, summary: 'Website form from an existing contact', link: `/app/leads/${existing.lead_id}`, requestId: req.requestId });
        return;
      }
      // The configured owner, or the workspace owner if they have since left.
      const owner =
        (await db.query<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND status = 'active' AND role <> 'viewer'`, [ws, f.owner_id])).rows[0]?.user_id ??
        (await db.query<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND role = 'owner' AND status = 'active' ORDER BY created_at LIMIT 1`, [ws])).rows[0]?.user_id;
      if (!owner) throw Errors.notFound('This form is not available.');
      const c = await db.query<{ id: string }>(
        `INSERT INTO contacts (workspace_id, name, email, phone, company, source, assigned_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [ws, b.name, b.email, b.phone || null, b.company || null, LEAD_FORM_SOURCE, owner],
      );
      const l = await db.query<{ id: string }>(`INSERT INTO leads (workspace_id, contact_id, status, assigned_user_id) VALUES ($1,$2,'new',$3) RETURNING id`, [ws, c.rows[0].id, owner]);
      const leadId = l.rows[0].id;
      await db.query(`INSERT INTO notes (workspace_id, subject_type, subject_id, author_id, body) VALUES ($1, 'lead', $2, NULL, $3)`, [ws, leadId, message]);
      await audit(db, { workspaceId: ws, actorId: null, action: 'lead.created', resourceType: 'lead', resourceId: leadId, summary: 'New lead from the website form', link: `/app/leads/${leadId}`, requestId: req.requestId });
      const label = `${b.name}${b.company ? ' · ' + b.company : ''}`;
      const subject = { type: 'lead' as const, id: leadId, ownerId: owner, label, link: `/app/leads/${leadId}` };
      await runAutomations(db, ws, [{ type: 'form.submitted' }, { type: 'lead.created', source: LEAD_FORM_SOURCE }], subject, null, req.requestId);
      await notify(db, { workspaceId: ws, userId: subject.ownerId, kind: 'lead.assigned', title: `New website enquiry: ${b.name}`, linkPath: subject.link, dedupeKey: `form-new:${leadId}` });
      })
      .catch((e: { code?: string }) => {
        // Same email sent twice at the same moment: the other request created the contact. Same reply either way.
        if (e?.code !== '23505') throw e;
      });
    return { ok: true };
  }
}
