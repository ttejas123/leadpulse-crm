/**
 * Shared server logic for notes with @mentions, custom-field writes, automation rules and lead scores.
 * Every function runs inside the caller's transaction (`db`).
 */
import { randomUUID } from 'node:crypto';
import {
  automationDueAt,
  cleanCustomPatch,
  customPatchSchema,
  pickRoundRobin,
  ruleActionSchema,
  ruleTriggerSchema,
  rulesToRun,
  scoreLead,
  type AutomationEvent,
  type CustomFieldDef,
  type CustomValue,
  type NoteKind,
  z,
} from '@leadpulse/contracts';
import type { Db } from '../../common/db.service';
import { Errors } from '../../common/errors';
import { audit, notify } from '../../audit/audit';

export interface Subject {
  type: 'lead' | 'deal';
  id: string;
  ownerId: string;
  label: string;
  link: string;
}

/** An email written from a template and sent from the user's own mail app, logged against a record. */
export const emailLogBody = z.object({ to: z.string().trim().max(254).default(''), subject: z.string().trim().min(1, 'Add a subject line').max(200) });

export const NOTE_COLUMNS = `id, subject_type AS "subjectType", subject_id AS "subjectId",
  COALESCE(author_id::text, 'website-form') AS "authorId", body, created_at AS "createdAt", mentions,
  kind, duration_minutes AS "durationMinutes", shared_at AS "sharedAt"`;

/**
 * Inserts a note. Each mentioned user must be an active member who can open the record
 * (owner/manager, widened visibility, or the record's owner); each gets one notification.
 * Notes taken on a call or in a meeting also count as contact with the lead.
 */
export async function insertNote(
  db: Db,
  ws: string,
  actorId: string,
  subject: Subject,
  body: string,
  mentions: string[],
  requestId?: string,
  extra: { kind?: NoteKind; durationMinutes?: number } = {},
) {
  const kind: NoteKind = extra.kind ?? 'note';
  const minutes = kind === 'note' ? null : (extra.durationMinutes ?? null);
  const tagged = [...new Set(mentions)].filter((id) => id !== actorId);
  if (tagged.length) {
    const r = await db.query<{ user_id: string; name: string; ok: boolean }>(
      `SELECT m.user_id, u.display_name AS name,
              (m.status = 'active' AND m.role <> 'viewer' AND (m.role IN ('owner','manager') OR m.can_view_all_deals OR m.user_id = $3)) AS ok
         FROM workspace_members m JOIN users u ON u.id = m.user_id
        WHERE m.workspace_id = $1 AND m.user_id::text = ANY($2::text[])`,
      [ws, tagged, subject.ownerId],
    );
    for (const id of tagged) {
      const row = r.rows.find((x) => x.user_id === id);
      if (!row?.ok) throw Errors.validation({ mentions: `${row?.name ?? 'That person'} can't open this ${subject.type}, so they can't be tagged.` });
    }
  }
  const note = (
    await db.query(
      `INSERT INTO notes (workspace_id, subject_type, subject_id, author_id, body, mentions, kind, duration_minutes)
       VALUES ($1,$2,$3,$4,$5,$6::uuid[],$7,$8) RETURNING ${NOTE_COLUMNS}`,
      [ws, subject.type, subject.id, actorId, body, tagged, kind, minutes],
    )
  ).rows[0];
  if (kind !== 'note') {
    // A call or meeting is contact: update the contact behind the lead or deal, so scoring and lists reflect it.
    await db.query(
      `UPDATE contacts SET last_contacted_at = now(), updated_at = now()
        WHERE workspace_id = $1 AND id = (SELECT contact_id FROM ${subject.type === 'lead' ? 'leads' : 'deals'} WHERE workspace_id = $1 AND id = $2)`,
      [ws, subject.id],
    );
    await audit(db, {
      workspaceId: ws,
      actorId,
      action: `${kind}.logged`,
      resourceType: subject.type,
      resourceId: subject.id,
      summary: `Logged a ${kind}${minutes ? ` (${minutes} min)` : ''} with ${subject.label}`,
      link: subject.link,
      requestId,
    });
  }
  if (tagged.length) {
    const me = (await db.query<{ name: string }>(`SELECT display_name AS name FROM users WHERE id = $1`, [actorId])).rows[0]?.name ?? 'A teammate';
    for (const id of tagged) {
      await notify(db, { workspaceId: ws, userId: id, kind: 'note.mention', title: `${me} mentioned you on ${subject.label}`, linkPath: subject.link, dedupeKey: `mention:${note.id}` });
    }
    await audit(db, { workspaceId: ws, actorId, action: 'note.mentioned', resourceType: subject.type, resourceId: subject.id, summary: `Tagged ${tagged.length} on ${subject.label}`, link: subject.link, requestId });
  }
  return note;
}

/** Validates a custom-field patch against the workspace's definitions; returns the cleaned patch or undefined. */
export async function customPatch(db: Db, ws: string, entity: 'lead' | 'deal', raw: unknown): Promise<Record<string, CustomValue | null> | undefined> {
  if (raw === undefined) return undefined;
  const shape = customPatchSchema.safeParse(raw);
  if (!shape.success) throw Errors.validation({ custom: 'Invalid custom field values' });
  const defs = (
    await db.query<CustomFieldDef>(`SELECT id, entity, label, type, options, position FROM custom_field_defs WHERE workspace_id = $1 AND entity = $2`, [ws, entity])
  ).rows;
  const { patch, errors } = cleanCustomPatch(defs, shape.data);
  if (Object.keys(errors).length) throw Errors.validation(errors);
  return patch;
}

/** SQL expression applying a patch to a jsonb column: sets non-null keys, removes null ones. */
export const CUSTOM_MERGE = (column: string, param: string) =>
  `(SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(${column} || ${param}::jsonb) AS e(k, v) WHERE v <> 'null'::jsonb)`;

/**
 * Runs enabled rules matching the events. Rules are locked (FOR UPDATE) so the round-robin pointer
 * advances exactly once per lead under concurrency. Actions never trigger further rules.
 * `subject.ownerId` is updated in place when a rule reassigns the lead.
 */
export async function runAutomations(db: Db, ws: string, events: AutomationEvent[], subject: Subject, actorId: string | null, requestId?: string) {
  const rows = (
    await db.query<{ id: string; name: string; trigger: unknown; action: unknown; rr_next: number }>(
      `SELECT id, name, trigger, action, rr_next FROM automation_rules
        WHERE workspace_id = $1 AND enabled AND trigger->>'type' = ANY($2::text[]) ORDER BY created_at, id FOR UPDATE`,
      [ws, events.map((e) => e.type)],
    )
  ).rows;
  const rules = rows.flatMap((r) => {
    const t = ruleTriggerSchema.safeParse(r.trigger);
    const a = ruleActionSchema.safeParse(r.action);
    return t.success && a.success ? [{ id: r.id, name: r.name, enabled: true, trigger: t.data, action: a.data, rrNext: r.rr_next }] : [];
  });

  for (const rule of rulesToRun(rules, events)) {
    const a = rule.action;
    let ran = false;
    if (a.type === 'assign_round_robin') {
      if (subject.type !== 'lead') continue;
      const eligible = new Set(
        (
          await db.query<{ user_id: string }>(
            `SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND status = 'active' AND role <> 'viewer' AND user_id::text = ANY($2::text[])`,
            [ws, a.userIds],
          )
        ).rows.map((r) => r.user_id),
      );
      const pick = pickRoundRobin(a.userIds, rule.rrNext, (id) => eligible.has(id));
      if (!pick) continue;
      await db.query(`UPDATE automation_rules SET rr_next = $2 WHERE id = $1`, [rule.id, pick.next]);
      if (pick.userId !== subject.ownerId) {
        const l = await db.query<{ contact_id: string; version: number }>(
          `UPDATE leads SET assigned_user_id = $3, version = version + 1, updated_at = now() WHERE workspace_id = $1 AND id = $2 RETURNING contact_id, version`,
          [ws, subject.id, pick.userId],
        );
        await db.query(`UPDATE contacts SET assigned_user_id = $3 WHERE workspace_id = $1 AND id = $2`, [ws, l.rows[0].contact_id, pick.userId]);
        subject.ownerId = pick.userId;
      }
      await notify(db, { workspaceId: ws, userId: pick.userId, kind: 'lead.assigned', title: `New lead assigned: ${subject.label}`, linkPath: subject.link, dedupeKey: `rr:${rule.id}:${subject.id}` });
      ran = true;
    } else if (a.type === 'create_follow_up') {
      const ok = await db.query(`SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND status = 'active' AND role <> 'viewer'`, [ws, subject.ownerId]);
      if (!ok.rows.length) continue;
      await db.query(
        `INSERT INTO follow_ups (workspace_id, deal_id, lead_id, assignee_id, note, due_at) VALUES ($1,$2,$3,$4,$5,$6)`,
        [ws, subject.type === 'deal' ? subject.id : null, subject.type === 'lead' ? subject.id : null, subject.ownerId, a.note, automationDueAt(a.days)],
      );
      ran = true;
    } else {
      const to =
        a.who === 'owner'
          ? [subject.ownerId]
          : (await db.query<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND status = 'active' AND role IN ('owner','manager')`, [ws])).rows.map((r) => r.user_id);
      for (const id of to) {
        if (id !== actorId) await notify(db, { workspaceId: ws, userId: id, kind: 'automation', title: `${a.message} — ${subject.label}`, linkPath: subject.link, dedupeKey: `rule:${rule.id}:${randomUUID()}` });
      }
      ran = true;
    }
    if (ran) {
      await db.query(`UPDATE automation_rules SET run_count = run_count + 1, last_run_at = now() WHERE id = $1`, [rule.id]);
      await audit(db, { workspaceId: ws, actorId, action: 'automation.ran', resourceType: 'automation', resourceId: rule.id, summary: `Automation “${rule.name}” ran on ${subject.label}`, link: subject.link, requestId });
    }
  }
}

/** Extra columns LEAD_SELECT returns for scoring; stripped from the response. */
export function withScore<T extends Record<string, unknown>>(row: T) {
  const { noteCount, openFollowUps, ...lead } = row as T & { noteCount?: number; openFollowUps?: number };
  const score = scoreLead({
    status: String(lead.status),
    email: lead.email as string | null,
    phone: lead.phone as string | null,
    company: lead.company as string | null,
    source: lead.source as string | null,
    lastContactAt: lead.lastContactAt as string | null,
    createdAt: lead.createdAt as string,
    noteCount: Number(noteCount ?? 0),
    openFollowUps: Number(openFollowUps ?? 0),
  });
  return { ...lead, score };
}
