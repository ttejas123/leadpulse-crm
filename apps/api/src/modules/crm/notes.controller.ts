import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { noteListQuerySchema, shareNoteSchema, type NoteListQuery, type ShareNoteInput } from '@leadpulse/contracts';
import { DbService } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { CurrentPrincipal, RequireCap, seesAll, type AuthedRequest, type WsPrincipal } from '../../access/access';
import { audit } from '../../audit/audit';
import { assertCrm, decodeCursor, encodeCursor } from './shared';
import { NOTE_COLUMNS } from './workflow';

const PAGE = 20;

/** Notes joined to their client. Reps see notes on their own leads and deals; owners/managers see all. */
const NOTE_ROWS = `
  SELECT n.id, n.subject_type AS "subjectType", n.subject_id AS "subjectId",
         COALESCE(n.author_id::text, 'website-form') AS "authorId", n.body, n.created_at AS "createdAt", n.mentions,
         n.kind, n.duration_minutes AS "durationMinutes", n.shared_at AS "sharedAt",
         c.id AS "contactId", c.name AS "clientName", c.company, d.title AS "dealTitle",
         COALESCE(l.assigned_user_id, d.owner_id) AS "ownerId"
    FROM notes n
    LEFT JOIN leads l ON n.subject_type = 'lead' AND l.id = n.subject_id AND l.workspace_id = n.workspace_id
    LEFT JOIN deals d ON n.subject_type = 'deal' AND d.id = n.subject_id AND d.workspace_id = n.workspace_id
    JOIN contacts c ON c.id = COALESCE(l.contact_id, d.contact_id) AND c.workspace_id = n.workspace_id`;

interface Row {
  id: string;
  subjectType: 'lead' | 'deal';
  subjectId: string;
  authorId: string;
  body: string;
  createdAt: Date;
  mentions: string[];
  kind: 'note' | 'call' | 'meeting';
  durationMinutes: number | null;
  sharedAt: Date | null;
  contactId: string;
  clientName: string;
  company: string | null;
  dealTitle: string | null;
  ownerId: string;
}

const iso = (v: Date | null) => (v ? v.toISOString() : undefined);

@Controller()
export class NotesController {
  constructor(private db: DbService) {}

  /** The Notes page: every note the caller can see, newest first, with filters. */
  @Get('notes')
  async list(@CurrentPrincipal() p: WsPrincipal, @Query(new ZodPipe(noteListQuerySchema)) q: NoteListQuery) {
    assertCrm(p);
    const params: unknown[] = [p.workspaceId];
    const where: string[] = ['n.workspace_id = $1'];
    const add = (sql: (i: number) => string, v: unknown) => {
      params.push(v);
      where.push(sql(params.length));
    };
    if (!seesAll(p)) add((i) => `COALESCE(l.assigned_user_id, d.owner_id) = $${i}`, p.userId);
    if (q.kind) add((i) => `n.kind = $${i}`, q.kind);
    if (q.authorId) {
      if (q.authorId === 'website-form') where.push('n.author_id IS NULL');
      else if (/^[0-9a-f-]{36}$/i.test(q.authorId)) add((i) => `n.author_id = $${i}`, q.authorId);
      else return { data: [], pageInfo: { nextCursor: null } };
    }
    if (q.shared) where.push('n.shared_at IS NOT NULL');
    if (q.q) {
      const like = `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      add((i) => `(n.body ILIKE $${i} OR c.name ILIKE $${i} OR c.company ILIKE $${i} OR d.title ILIKE $${i})`, like);
    }
    const [ts, cid] = decodeCursor(q.cursor);
    if (ts && cid) {
      params.push(ts, cid);
      where.push(`(n.created_at, n.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    params.push(PAGE + 1);
    const rows = await this.db.query<Row>(`${NOTE_ROWS} WHERE ${where.join(' AND ')} ORDER BY n.created_at DESC, n.id DESC LIMIT $${params.length}`, params);
    const page = rows.slice(0, PAGE);
    const last = page[page.length - 1];
    return {
      data: page.map((r) => ({
        note: {
          id: r.id,
          subjectType: r.subjectType,
          subjectId: r.subjectId,
          authorId: r.authorId,
          body: r.body,
          createdAt: r.createdAt.toISOString(),
          mentions: r.mentions,
          kind: r.kind,
          durationMinutes: r.durationMinutes,
          ...(r.sharedAt ? { sharedAt: iso(r.sharedAt) } : {}),
        },
        contactId: r.contactId,
        clientName: r.clientName,
        ...(r.company ? { company: r.company } : {}),
        subjectLabel: r.dealTitle ?? r.clientName,
        link: r.subjectType === 'deal' ? `/app/deals/${r.subjectId}` : `/app/leads/${r.subjectId}`,
      })),
      pageInfo: { nextCursor: rows.length > PAGE && last ? encodeCursor(last.createdAt, last.id) : null },
    };
  }

  /**
   * Copies (an edited version of) a note into the client's portal conversation and marks the note
   * as shared. The note itself is never shown to the client.
   */
  @Post('notes/:id/share')
  @HttpCode(200)
  @RequireCap('leads.write')
  share(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(shareNoteSchema)) b: ShareNoteInput, @Req() req: AuthedRequest) {
    return this.db.tx(async (db) => {
      const r = (await db.query<Row>(`${NOTE_ROWS} WHERE n.workspace_id = $1 AND n.id = $2 FOR UPDATE OF n`, [p.workspaceId, id])).rows[0];
      if (!r || (!seesAll(p) && r.ownerId !== p.userId)) throw Errors.notFound('Note not found.');
      await db.query(`INSERT INTO portal_messages (workspace_id, contact_id, sender, author_id, body) VALUES ($1, $2, 'team', $3, $4)`, [p.workspaceId, r.contactId, p.userId, b.body]);
      const note = (await db.query<Record<string, unknown>>(`UPDATE notes SET shared_at = now() WHERE id = $1 RETURNING ${NOTE_COLUMNS}`, [id])).rows[0];
      const live = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM portal_links WHERE workspace_id = $1 AND contact_id = $2 AND revoked_at IS NULL AND expires_at > now()`, [p.workspaceId, r.contactId])).rows[0].n;
      const link = r.subjectType === 'deal' ? `/app/deals/${r.subjectId}` : `/app/leads/${r.subjectId}`;
      await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'note.shared', resourceType: r.subjectType, resourceId: r.subjectId, summary: `Shared a note with ${r.clientName} in the client portal`, link, requestId: req.requestId });
      return { note, contactId: r.contactId, hasPortalLink: live > 0 };
    });
  }
}
