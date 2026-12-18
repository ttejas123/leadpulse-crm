import { createHash } from 'node:crypto';
import { Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ATTACHMENT_TYPES, ATTACHMENTS_PER_RECORD, attachmentProblem, fileExtension, safeFileName, z } from '@leadpulse/contracts';
import { DbService, type Db } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { CurrentPrincipal, RequireCap, seesAll, type AuthedRequest, type WsPrincipal } from '../../access/access';
import { audit } from '../../audit/audit';
import { assertCrm } from './shared';

const nameQuery = z.object({ name: z.string().min(1).max(255) });

const ATT_SELECT = `
  SELECT a.id, CASE WHEN a.deal_id IS NOT NULL THEN 'deal' ELSE 'lead' END AS "subjectType",
         COALESCE(a.deal_id, a.lead_id) AS "subjectId", a.file_name AS "fileName", a.content_type AS "contentType",
         a.size_bytes AS "sizeBytes", a.uploaded_by AS "uploadedBy", a.created_at AS "createdAt"
    FROM attachments a`;

/**
 * Files on leads and deals. Upload is a raw request body (see main.ts for the 10 MB route limit).
 * Safety: extension allowlist + content-signature check, server-chosen Content-Type, forced
 * `Content-Disposition: attachment`, nosniff, and the same visibility rule as the parent record.
 */
@Controller()
export class AttachmentsController {
  constructor(private db: DbService) {}

  /** The lead/deal must exist in this workspace and be visible to the caller, else 404. */
  private async assertSubject(db: Db, p: WsPrincipal, type: 'deal' | 'lead', id: string) {
    const sql =
      type === 'deal'
        ? `SELECT owner_id AS owner FROM deals WHERE workspace_id = $1 AND id = $2`
        : `SELECT assigned_user_id AS owner FROM leads WHERE workspace_id = $1 AND id = $2`;
    const row = (await db.query<{ owner: string }>(sql, [p.workspaceId, id])).rows[0];
    if (!row || (!seesAll(p) && row.owner !== p.userId)) throw Errors.notFound();
  }

  private subjectOf(req: AuthedRequest): 'deal' | 'lead' {
    return req.path.includes('/deals/') ? 'deal' : 'lead';
  }

  @Get(['deals/:id/attachments', 'leads/:id/attachments'])
  async list(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) {
    assertCrm(p);
    const type = this.subjectOf(req);
    await this.assertSubject(this.db.pool, p, type, id);
    return this.db.query(`${ATT_SELECT} WHERE a.workspace_id = $1 AND a.${type}_id = $2 ORDER BY a.created_at DESC`, [p.workspaceId, id]);
  }

  @Post(['deals/:id/attachments', 'leads/:id/attachments'])
  @RequireCap('deals.write')
  async upload(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(nameQuery)) q: z.infer<typeof nameQuery>, @Req() req: AuthedRequest) {
    const type = this.subjectOf(req);
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) throw Errors.validation({ file: 'The file is empty.' });
    const problem = attachmentProblem(q.name, body.length, new Uint8Array(body.subarray(0, 8192)));
    if (problem) throw Errors.validation({ file: problem });
    const fileName = safeFileName(q.name);
    const contentType = ATTACHMENT_TYPES[fileExtension(fileName)];
    const sha256 = createHash('sha256').update(body).digest('hex');

    return this.db.tx(async (db) => {
      await this.assertSubject(db, p, type, id);
      // Lock the parent row so concurrent uploads cannot both pass the per-record limit.
      await db.query(`SELECT 1 FROM ${type === 'deal' ? 'deals' : 'leads'} WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, [p.workspaceId, id]);
      const count = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM attachments WHERE workspace_id = $1 AND ${type}_id = $2`, [p.workspaceId, id]);
      if ((count.rows[0]?.n ?? 0) >= ATTACHMENTS_PER_RECORD) throw Errors.validation({ file: `Each record can hold up to ${ATTACHMENTS_PER_RECORD} files. Delete one first.` });
      const r = await db.query<{ id: string }>(
        `INSERT INTO attachments (workspace_id, deal_id, lead_id, file_name, content_type, size_bytes, sha256, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [p.workspaceId, type === 'deal' ? id : null, type === 'lead' ? id : null, fileName, contentType, body.length, sha256, p.userId],
      );
      await db.query(`INSERT INTO attachment_contents (attachment_id, content) VALUES ($1, $2)`, [r.rows[0].id, body]);
      await audit(db, {
        workspaceId: p.workspaceId,
        actorId: p.userId,
        action: 'attachment.added',
        resourceType: type,
        resourceId: id,
        summary: `Attached a ${fileExtension(fileName).toUpperCase()} file`,
        link: `/app/${type}s/${id}`,
        requestId: req.requestId,
      });
      return (await db.query(`${ATT_SELECT} WHERE a.id = $1`, [r.rows[0].id])).rows[0];
    });
  }

  @Get('attachments/:id/download')
  async download(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    assertCrm(p);
    const a = await this.db.one<{ dealId: string | null; leadId: string | null; fileName: string; contentType: string; content: Buffer }>(
      `SELECT a.deal_id AS "dealId", a.lead_id AS "leadId", a.file_name AS "fileName", a.content_type AS "contentType", c.content
         FROM attachments a JOIN attachment_contents c ON c.attachment_id = a.id
        WHERE a.workspace_id = $1 AND a.id = $2`,
      [p.workspaceId, id],
    );
    if (!a) throw Errors.notFound('File not found.');
    await this.assertSubject(this.db.pool, p, a.dealId ? 'deal' : 'lead', (a.dealId ?? a.leadId)!);
    const ascii = a.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    res.set({
      'Content-Type': a.contentType,
      'Content-Length': String(a.content.length),
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(a.fileName)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    });
    res.end(a.content);
  }

  @Delete('attachments/:id')
  @RequireCap('deals.write')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) {
    await this.db.tx(async (db) => {
      const r = await db.query<{ dealId: string | null; leadId: string | null; uploadedBy: string; fileName: string }>(
        `SELECT deal_id AS "dealId", lead_id AS "leadId", uploaded_by AS "uploadedBy", file_name AS "fileName"
           FROM attachments WHERE workspace_id = $1 AND id = $2 FOR UPDATE`,
        [p.workspaceId, id],
      );
      const a = r.rows[0];
      if (!a) throw Errors.notFound('File not found.');
      const type = a.dealId ? 'deal' : 'lead';
      const subjectId = (a.dealId ?? a.leadId)!;
      await this.assertSubject(db, p, type, subjectId);
      if (a.uploadedBy !== p.userId && !seesAll(p)) throw Errors.forbidden('Only the person who uploaded a file, or a manager, can delete it.');
      await db.query(`DELETE FROM attachments WHERE id = $1`, [id]); // contents cascade
      await audit(db, {
        workspaceId: p.workspaceId,
        actorId: p.userId,
        action: 'attachment.deleted',
        resourceType: type,
        resourceId: subjectId,
        summary: `Deleted a ${fileExtension(a.fileName).toUpperCase()} file`,
        link: `/app/${type}s/${subjectId}`,
        requestId: req.requestId,
      });
    });
  }
}
