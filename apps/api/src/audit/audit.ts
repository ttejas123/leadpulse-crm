import type { Db } from '../common/db.service';

/**
 * Append an audit event inside the caller's transaction. Metadata must be redacted:
 * ids, field names and enum values only — never secrets, tokens or full contact details.
 */
export async function audit(
  db: Db,
  /** actorId null = done by the system (website form, automation started by the form). */
  e: { workspaceId: string; actorId: string | null; action: string; resourceType: string; resourceId?: string; summary: string; link?: string; requestId?: string },
) {
  await db.query(
    `INSERT INTO audit_events (workspace_id, actor_id, action, resource_type, resource_id, request_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [e.workspaceId, e.actorId, e.action, e.resourceType, e.resourceId ?? null, e.requestId ?? null, { summary: e.summary, link: e.link }],
  );
}

/** In-app notification, deduplicated by (user_id, dedupe_key) — safe under retries. */
export async function notify(db: Db, n: { workspaceId: string; userId: string; kind: string; title: string; linkPath?: string; dedupeKey: string }) {
  await db.query(
    `INSERT INTO notifications (workspace_id, user_id, kind, title, link_path, dedupe_key)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
    [n.workspaceId, n.userId, n.kind, n.title, n.linkPath ?? null, n.dedupeKey],
  );
}

/** Durable hand-off for side effects (emails, webhooks) dispatched after commit by the worker. */
export async function outbox(db: Db, o: { workspaceId: string | null; topic: string; payload: object; idempotencyKey: string }) {
  await db.query(
    `INSERT INTO outbox (workspace_id, topic, payload, idempotency_key) VALUES ($1, $2, $3, $4)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [o.workspaceId, o.topic, o.payload, o.idempotencyKey],
  );
}
