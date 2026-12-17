import { Body, Controller, Get, HttpCode, Injectable, Logger, OnModuleDestroy, OnModuleInit, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { EMAIL_RE, IMPORT_FIELDS, IMPORT_MAX_ROWS, parseCsv, z } from '@leadpulse/contracts';
import { DbService } from '../../common/db.service';
import { Errors, ZodPipe } from '../../common/errors';
import { CurrentPrincipal, RequireCap, type AuthedRequest, type WsPrincipal } from '../../access/access';
import { audit, notify } from '../../audit/audit';
import { config } from '../../config/config';

const previewBody = z.object({
  fileName: z.string().trim().min(1).max(200).regex(/\.csv$/i, 'Choose a .csv file'),
  csvText: z.string().min(1),
  mapping: z.record(z.enum(IMPORT_FIELDS), z.string().max(200)).refine((m) => !!m.name, 'Map a column to Contact name'),
});

type Values = Partial<Record<(typeof IMPORT_FIELDS)[number], string>>;

/**
 * Import pipeline: uploaded → previewed → queued → processing → completed | partial | failed.
 * Rows live in import_rows (UNIQUE job,row_number) so processing is idempotent and resumable.
 * Pilot note: the CSV body is posted inline (≤5 MB). The object-storage upload adapter and a
 * separate BullMQ worker replace this in-process processor before production (PRD §5, §18).
 */
@Controller('imports')
export class ImportsController {
  constructor(
    private db: DbService,
    private processor: ImportProcessor,
  ) {}

  @Post('preview')
  @RequireCap('imports.run')
  async preview(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(previewBody)) b: z.infer<typeof previewBody>) {
    if (Buffer.byteLength(b.csvText) > config.importMaxBytes) throw Errors.validation({ file: 'Files are limited to 5 MB' });
    const table = parseCsv(b.csvText);
    const header = (table[0] ?? []).map((h) => h.trim());
    const body = table.slice(1).filter((r) => r.some((c) => c.trim()));
    if (!body.length) throw Errors.validation({ file: 'The file has no data rows' });
    if (body.length > IMPORT_MAX_ROWS) throw Errors.validation({ file: `Imports are limited to ${IMPORT_MAX_ROWS} rows` });
    for (const col of Object.values(b.mapping)) if (col && !header.includes(col)) throw Errors.validation({ mapping: `Column “${col}” is not in the file` });

    const existing = new Set(
      (await this.db.query<{ e: string }>(`SELECT email_normalized::text AS e FROM contacts WHERE workspace_id = $1 AND email_normalized IS NOT NULL`, [p.workspaceId])).map((r) => r.e),
    );
    const seen = new Set<string>();
    const rows = body.map((r, i) => {
      const values: Values = {};
      for (const [field, col] of Object.entries(b.mapping)) values[field as keyof Values] = (r[header.indexOf(col)] ?? '').trim().slice(0, 200);
      const email = values.email?.toLowerCase() || undefined;
      let status: 'valid' | 'duplicate' | 'invalid' = 'valid';
      let error: string | undefined;
      if (!values.name) [status, error] = ['invalid', 'Contact name is missing'];
      else if (email && !EMAIL_RE.test(email)) [status, error] = ['invalid', 'Email address is not valid'];
      else if (email && existing.has(email)) [status, error] = ['duplicate', 'A contact with this email already exists — it will not be overwritten'];
      else if (email && seen.has(email)) [status, error] = ['duplicate', 'Repeated email within this file'];
      if (email) seen.add(email);
      return { rowNumber: i + 2, values, status, error };
    });

    const jobId = await this.db.tx(async (db) => {
      const j = await db.query<{ id: string }>(
        `INSERT INTO import_jobs (workspace_id, created_by, object_key, original_name, column_mapping, status, row_count)
         VALUES ($1, $2, $3, $4, $5, 'previewed', $6) RETURNING id`,
        [p.workspaceId, p.userId, `inline:${p.workspaceId}`, b.fileName, b.mapping, rows.length],
      );
      const id = j.rows[0].id;
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500);
        await db.query(
          `INSERT INTO import_rows (import_job_id, row_number, raw, status, error)
           SELECT $1, x.row_number, x.raw, x.status::import_row_status, x.error
             FROM jsonb_to_recordset($2::jsonb) AS x(row_number int, raw jsonb, status text, error text)`,
          [id, JSON.stringify(chunk.map((r) => ({ row_number: r.rowNumber, raw: r.values, status: r.status, error: r.error ?? null })))],
        );
      }
      return id;
    });

    return {
      id: jobId,
      fileName: b.fileName,
      rows,
      counts: { valid: rows.filter((r) => r.status === 'valid').length, duplicate: rows.filter((r) => r.status === 'duplicate').length, invalid: rows.filter((r) => r.status === 'invalid').length },
    };
  }

  /** Idempotent: committing an already-queued job returns its current state. */
  @Post(':id/commit')
  @RequireCap('imports.run')
  @HttpCode(202)
  async commit(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) {
    const updated = await this.db.tx(async (db) => {
      const r = await db.query(`UPDATE import_jobs SET status = 'queued', updated_at = now() WHERE id = $1 AND workspace_id = $2 AND created_by = $3 AND status = 'previewed' RETURNING id`, [
        id,
        p.workspaceId,
        p.userId,
      ]);
      if (r.rows.length) await audit(db, { workspaceId: p.workspaceId, actorId: p.userId, action: 'import.queued', resourceType: 'import', resourceId: id, summary: 'Queued a CSV import', requestId: req.requestId });
      return r.rows.length > 0;
    });
    if (updated) this.processor.kick();
    return this.get(p, id);
  }

  @Get(':id')
  @RequireCap('imports.run')
  async get(@CurrentPrincipal() p: WsPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    const job = await this.db.one<{ id: string; fileName: string; status: string; rowCount: number }>(
      `SELECT id, original_name AS "fileName", status, row_count AS "rowCount" FROM import_jobs WHERE id = $1 AND workspace_id = $2 AND created_by = $3`,
      [id, p.workspaceId, p.userId],
    );
    if (!job) throw Errors.notFound('Import not found.');
    const rows = await this.db.query<{ rowNumber: number; values: Values; status: string; error: string | null }>(
      `SELECT row_number AS "rowNumber", raw AS values, status, error FROM import_rows WHERE import_job_id = $1 ORDER BY row_number`,
      [id],
    );
    const outcome = (s: string) => (s === 'imported' ? 'imported' : s === 'duplicate' || s === 'skipped' ? 'skipped' : s === 'invalid' || s === 'failed' ? 'failed' : 'pending');
    const mapped = rows.map((r) => ({ ...r, error: r.error ?? undefined, outcome: job.status === 'previewed' ? 'pending' : outcome(r.status) }));
    const count = (o: string) => mapped.filter((r) => r.outcome === o).length;
    return {
      ...job,
      processedCount: mapped.length - count('pending'),
      importedCount: count('imported'),
      skippedCount: count('skipped'),
      errorCount: count('failed'),
      rows: mapped,
    };
  }
}

@Injectable()
export class ImportProcessor implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('ImportProcessor');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private db: DbService) {}

  onModuleInit() {
    this.timer = setInterval(() => this.kick(), 5_000); // also resumes jobs after a restart
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  kick() {
    if (this.running) return;
    this.running = true;
    this.drain()
      .catch((e) => this.log.error(`import drain failed: ${e instanceof Error ? e.message : e}`))
      .finally(() => (this.running = false));
  }

  private async drain() {
    for (;;) {
      // Claim one job at a time; SKIP LOCKED lets several API instances share the queue safely.
      const job = await this.db.tx(async (db) => {
        const r = await db.query<{ id: string; workspace_id: string; created_by: string; original_name: string }>(
          `SELECT id, workspace_id, created_by, original_name FROM import_jobs WHERE status IN ('queued','processing') ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
        );
        if (r.rows[0]) await db.query(`UPDATE import_jobs SET status = 'processing', updated_at = now() WHERE id = $1`, [r.rows[0].id]);
        return r.rows[0];
      });
      if (!job) return;

      for (;;) {
        const processed = await this.db.tx(async (db) => {
          const rows = await db.query<{ id: string; raw: Values }>(
            `SELECT id, raw FROM import_rows WHERE import_job_id = $1 AND status = 'valid' ORDER BY row_number LIMIT 100 FOR UPDATE SKIP LOCKED`,
            [job.id],
          );
          for (const row of rows.rows) {
            await db.query('SAVEPOINT r');
            try {
              const c = await db.query<{ id: string }>(
                `INSERT INTO contacts (workspace_id, name, email, phone, company, source, assigned_user_id)
                 VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
                [job.workspace_id, row.raw.name, row.raw.email?.toLowerCase() || null, row.raw.phone || null, row.raw.company || null, row.raw.source || 'Import', job.created_by],
              );
              if (!c.rows.length) {
                await db.query(`UPDATE import_rows SET status = 'skipped', error = 'Duplicate found at commit time' WHERE id = $1`, [row.id]);
                continue;
              }
              const l = await db.query<{ id: string }>(`INSERT INTO leads (workspace_id, contact_id, assigned_user_id) VALUES ($1,$2,$3) RETURNING id`, [job.workspace_id, c.rows[0].id, job.created_by]);
              await db.query(`UPDATE import_rows SET status = 'imported', contact_id = $2, lead_id = $3 WHERE id = $1`, [row.id, c.rows[0].id, l.rows[0].id]);
            } catch (e) {
              await db.query('ROLLBACK TO SAVEPOINT r');
              await db.query(`UPDATE import_rows SET status = 'failed', error = 'Could not import this row' WHERE id = $1`, [row.id]);
              this.log.warn(`row ${row.id} failed: ${e instanceof Error ? e.message : e}`);
            }
          }
          return rows.rows.length;
        });
        if (!processed) break;
      }

      await this.db.tx(async (db) => {
        const s = await db.query<{ imported: number; other: number }>(
          `SELECT COUNT(*) FILTER (WHERE status = 'imported')::int AS imported, COUNT(*) FILTER (WHERE status <> 'imported')::int AS other FROM import_rows WHERE import_job_id = $1`,
          [job.id],
        );
        const { imported, other } = s.rows[0];
        const status = imported === 0 ? 'failed' : other > 0 ? 'partial' : 'completed';
        await db.query(`UPDATE import_jobs SET status = $2, processed_count = row_count, error_count = $3, updated_at = now() WHERE id = $1`, [job.id, status, other]);
        await audit(db, { workspaceId: job.workspace_id, actorId: job.created_by, action: 'import.finished', resourceType: 'import', resourceId: job.id, summary: `Import finished: ${imported} imported, ${other} skipped or failed`, link: '/app/leads' });
        await notify(db, { workspaceId: job.workspace_id, userId: job.created_by, kind: 'import.finished', title: `Import of ${job.original_name} finished (${status})`, linkPath: '/app/leads', dedupeKey: `import:${job.id}` });
      });
    }
  }
}

/**
 * Reminder dispatcher: for each due follow-up occurrence, insert one notification keyed by
 * `follow-up:{id}:{occurrence}`. The unique key makes retries and overlapping runs harmless.
 */
@Injectable()
export class ReminderScheduler implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private log = new Logger('Reminders');
  constructor(private db: DbService) {}

  onModuleInit() {
    this.timer = setInterval(() => this.run().catch((e) => this.log.error(e instanceof Error ? e.message : String(e))), 60_000);
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async run() {
    await this.db.query(
      `INSERT INTO notifications (workspace_id, user_id, kind, title, link_path, dedupe_key)
       SELECT f.workspace_id, f.assignee_id, 'follow_up.due', 'Follow-up due: ' || COALESCE(f.note, 'reminder'),
              COALESCE('/app/deals/' || f.deal_id, '/app/leads/' || f.lead_id), 'follow-up:' || f.id || ':' || f.occurrence
         FROM follow_ups f
        WHERE f.status IN ('scheduled','snoozed') AND f.due_at <= now() AND f.due_at > now() - interval '7 days'
       ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
    );
  }
}
