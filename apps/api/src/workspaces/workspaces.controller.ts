import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { accountsTeamSchema, ROLES, workspaceSchema, z, type Role } from '@leadpulse/contracts';
import { DbService } from '../common/db.service';
import { Errors, ZodPipe } from '../common/errors';
import { CurrentPrincipal, newToken, NoWorkspace, RequireCap, sha256, type AuthedRequest, type Principal, type WsPrincipal } from '../access/access';
import { audit, outbox } from '../audit/audit';
import { SessionService } from '../auth/session.service';

const inviteBody = z.object({ email: z.string().trim().toLowerCase().email().max(254), role: z.enum(ROLES) });
const roleBody = z.object({ role: z.enum(ROLES) });
const wsPatch = workspaceSchema.partial().strict();

/**
 * Workspace-scoped routes resolve the active workspace from the server-side session
 * (`/workspace/...`). The spec's `/workspaces/:id/...` form is accepted too, but the id
 * must equal the session's verified workspace — a client-supplied id is never trusted alone.
 */
@Controller()
export class WorkspacesController {
  constructor(
    private db: DbService,
    private sessions: SessionService,
  ) {}

  private scope(p: WsPrincipal, id?: string) {
    if (id && id !== p.workspaceId) throw Errors.notFound();
    return p.workspaceId;
  }

  @Get('workspaces')
  @NoWorkspace()
  list(@CurrentPrincipal() p: Principal) {
    return this.db
      .query(
        `SELECT w.id, w.name, w.slug, m.role FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
          WHERE m.user_id = $1 AND m.status = 'active' AND w.status = 'active' ORDER BY w.name`,
        [p.userId],
      )
      .then((data) => ({ data, pageInfo: { nextCursor: null } }));
  }

  /** Create workspace + owner membership + default pipeline atomically, then switch to it. */
  @Post('workspaces')
  @NoWorkspace()
  async create(@CurrentPrincipal() p: Principal, @Body(new ZodPipe(workspaceSchema)) body: z.infer<typeof workspaceSchema>) {
    await this.db.tx(async (db) => {
      const w = await db.query<{ id: string }>(
        `INSERT INTO workspaces (name, slug, timezone, default_currency) VALUES ($1, $2, $3, $4) RETURNING id`,
        [body.name, body.slug, body.timezone, body.defaultCurrency],
      );
      const wsId = w.rows[0].id;
      await db.query(`INSERT INTO workspace_members (workspace_id, user_id, role, can_view_all_deals) VALUES ($1, $2, 'owner', true)`, [wsId, p.userId]);
      const pl = await db.query<{ id: string }>(`INSERT INTO pipelines (workspace_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [wsId]);
      const stages: [string, string][] = [['Discovery', 'open'], ['Proposal', 'open'], ['Negotiation', 'open'], ['Won', 'won'], ['Lost', 'lost']];
      for (const [i, [label, outcome]] of stages.entries()) {
        await db.query(`INSERT INTO stages (workspace_id, pipeline_id, label, position, outcome) VALUES ($1, $2, $3, $4, $5)`, [wsId, pl.rows[0].id, label, i, outcome]);
      }
      await db.query(`UPDATE sessions SET active_workspace_id = $1 WHERE id = $2`, [wsId, p.sessionId]);
      await audit(db, { workspaceId: wsId, actorId: p.userId, action: 'workspace.created', resourceType: 'workspace', resourceId: wsId, summary: `Created workspace ${body.name}` });
    });
    return this.current(p.userId, p.sessionId);
  }

  @Post('workspaces/:id/switch')
  @NoWorkspace()
  @HttpCode(200)
  async switch(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const m = await this.db.one(`SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND status = 'active'`, [id, p.userId]);
    if (!m) throw Errors.notFound();
    await this.db.query(`UPDATE sessions SET active_workspace_id = $1 WHERE id = $2`, [id, p.sessionId]);
    return this.current(p.userId, p.sessionId);
  }

  @Patch(['workspace', 'workspaces/:id'])
  @RequireCap('workspace.update')
  async update(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(wsPatch)) body: z.infer<typeof wsPatch>, @Req() req: AuthedRequest, @Param('id') id?: string) {
    const wsId = this.scope(p, id);
    return this.db.tx(async (db) => {
      const r = await db.query(
        `UPDATE workspaces SET name = COALESCE($2, name), slug = COALESCE($3, slug), timezone = COALESCE($4, timezone),
                default_currency = COALESCE($5, default_currency), updated_at = now()
          WHERE id = $1 RETURNING id, name, slug, timezone, default_currency AS "defaultCurrency"`,
        [wsId, body.name ?? null, body.slug ?? null, body.timezone ?? null, body.defaultCurrency ?? null],
      );
      await audit(db, { workspaceId: wsId, actorId: p.userId, action: 'workspace.updated', resourceType: 'workspace', resourceId: wsId, summary: 'Updated workspace settings', requestId: req.requestId });
      return r.rows[0];
    });
  }

  @Get(['workspace/members', 'workspaces/:id/members'])
  members(@CurrentPrincipal() p: WsPrincipal, @Param('id') id?: string) {
    const wsId = this.scope(p, id);
    return this.db.query(
      `SELECT u.id, u.display_name AS name, u.email, m.role, m.status, m.accounts_team AS "accountsTeam"
         FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1
       UNION ALL
       SELECT i.id, split_part(i.email::text, '@', 1), i.email, i.role, 'invited', false
         FROM invitations i WHERE i.workspace_id = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
       ORDER BY 2`,
      [wsId],
    );
  }

  @Post(['workspace/invitations', 'workspaces/:id/invitations'])
  @RequireCap('members.invite')
  async invite(@CurrentPrincipal() p: WsPrincipal, @Body(new ZodPipe(inviteBody)) body: z.infer<typeof inviteBody>, @Req() req: AuthedRequest, @Param('id') id?: string) {
    const wsId = this.scope(p, id);
    // Role delegation limit: owners invite managers and below; managers invite reps and viewers.
    if (body.role === 'owner') throw Errors.forbidden('Owners can only be added by transferring ownership.');
    if (p.role === 'manager' && body.role === 'manager') throw Errors.forbidden('Managers can invite reps and viewers only.');
    const exists = await this.db.one(
      `SELECT 1 FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 AND u.email = $2 AND m.status <> 'deactivated'`,
      [wsId, body.email],
    );
    if (exists) throw Errors.conflict('That person is already a member.');
    return this.db.tx(async (db) => {
      const token = newToken();
      const r = await db.query<{ id: string }>(
        `INSERT INTO invitations (workspace_id, email, role, token_hash, invited_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + interval '7 days') RETURNING id`,
        [wsId, body.email, body.role, sha256(token), p.userId],
      );
      await outbox(db, { workspaceId: wsId, topic: 'email.invite', payload: { invitationId: r.rows[0].id, token }, idempotencyKey: `invite:${r.rows[0].id}` });
      await audit(db, { workspaceId: wsId, actorId: p.userId, action: 'member.invited', resourceType: 'invitation', resourceId: r.rows[0].id, summary: `Invited a ${body.role}`, requestId: req.requestId });
      return { id: r.rows[0].id, name: body.email.split('@')[0], email: body.email, role: body.role, status: 'invited' };
    });
  }

  /** Accept: the signed-in user's verified email must match the invitation's email. */
  @Post('invitations/:token/accept')
  @NoWorkspace()
  @HttpCode(200)
  async accept(@CurrentPrincipal() p: Principal, @Param('token') token: string) {
    const ok = await this.db.tx(async (db) => {
      const inv = await db.query<{ id: string; workspace_id: string; role: Role }>(
        `SELECT i.id, i.workspace_id, i.role FROM invitations i JOIN users u ON u.email = i.email AND u.id = $2 AND u.email_verified_at IS NOT NULL
          WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now() FOR UPDATE OF i`,
        [sha256(token), p.userId],
      );
      const i = inv.rows[0];
      if (!i) return false;
      await db.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET status = 'active', role = EXCLUDED.role, updated_at = now()`,
        [i.workspace_id, p.userId, i.role],
      );
      await db.query(`UPDATE invitations SET accepted_at = now() WHERE id = $1`, [i.id]);
      await db.query(`UPDATE sessions SET active_workspace_id = $1 WHERE id = $2`, [i.workspace_id, p.sessionId]);
      await audit(db, { workspaceId: i.workspace_id, actorId: p.userId, action: 'member.joined', resourceType: 'member', resourceId: p.userId, summary: `Joined as ${i.role}` });
      return true;
    });
    if (!ok) throw Errors.notFound('This invitation is invalid, expired or was meant for another account.');
    return this.current(p.userId, p.sessionId);
  }

  @Patch(['workspace/members/:userId', 'workspaces/:id/members/:userId'])
  @RequireCap('members.manage')
  async changeRole(
    @CurrentPrincipal() p: WsPrincipal,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body(new ZodPipe(roleBody)) body: z.infer<typeof roleBody>,
    @Req() req: AuthedRequest,
    @Param('id') id?: string,
  ) {
    const wsId = this.scope(p, id);
    return this.db.tx(async (db) => {
      // Lock owner rows so two concurrent demotions cannot remove the last owner.
      const owners = await db.query<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND role = 'owner' AND status = 'active' FOR UPDATE`, [wsId]);
      const target = await db.query<{ role: Role }>(`SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, [wsId, userId]);
      if (!target.rows.length) throw Errors.notFound();
      if (target.rows[0].role === 'owner' && body.role !== 'owner' && owners.rows.length <= 1) throw Errors.conflict('A workspace must keep at least one owner.');
      const r = await db.query(
        `UPDATE workspace_members m SET role = $3, can_view_all_deals = ($3 IN ('owner','manager')), updated_at = now()
           FROM users u WHERE u.id = m.user_id AND m.workspace_id = $1 AND m.user_id = $2
         RETURNING u.id, u.display_name AS name, u.email, m.role, m.status, m.accounts_team AS "accountsTeam"`,
        [wsId, userId, body.role],
      );
      await audit(db, { workspaceId: wsId, actorId: p.userId, action: 'member.role_changed', resourceType: 'member', resourceId: userId, summary: `Changed role to ${body.role}`, requestId: req.requestId });
      return r.rows[0];
    });
  }

  /** Owner only: put a member on (or take them off) the accounts team, which manages payments. */
  @Put(['workspace/members/:userId/accounts-team', 'workspaces/:id/members/:userId/accounts-team'])
  @RequireCap('members.manage')
  async accountsTeam(
    @CurrentPrincipal() p: WsPrincipal,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body(new ZodPipe(accountsTeamSchema)) body: z.infer<typeof accountsTeamSchema>,
    @Req() req: AuthedRequest,
    @Param('id') id?: string,
  ) {
    const wsId = this.scope(p, id);
    return this.db.tx(async (db) => {
      const r = await db.query(
        `UPDATE workspace_members m SET accounts_team = $3, updated_at = now()
           FROM users u WHERE u.id = m.user_id AND m.workspace_id = $1 AND m.user_id = $2 AND m.status <> 'deactivated'
         RETURNING u.id, u.display_name AS name, u.email, m.role, m.status, m.accounts_team AS "accountsTeam"`,
        [wsId, userId, body.accountsTeam],
      );
      if (!r.rows.length) throw Errors.notFound();
      await audit(db, {
        workspaceId: wsId,
        actorId: p.userId,
        action: 'member.accounts_team',
        resourceType: 'member',
        resourceId: userId,
        summary: body.accountsTeam ? 'Added a member to the accounts team' : 'Removed a member from the accounts team',
        requestId: req.requestId,
      });
      return r.rows[0];
    });
  }

  @Delete(['workspace/members/:userId', 'workspaces/:id/members/:userId'])
  @RequireCap('members.manage')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: WsPrincipal, @Param('userId', ParseUUIDPipe) userId: string, @Req() req: AuthedRequest, @Param('id') id?: string) {
    const wsId = this.scope(p, id);
    await this.db.tx(async (db) => {
      const revoked = await db.query(`UPDATE invitations SET revoked_at = now() WHERE id = $1 AND workspace_id = $2 AND accepted_at IS NULL RETURNING id`, [userId, wsId]);
      if (revoked.rows.length) return;
      const owners = await db.query(`SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND role = 'owner' AND status = 'active' FOR UPDATE`, [wsId]);
      const t = await db.query<{ role: Role }>(`SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, [wsId, userId]);
      if (!t.rows.length) throw Errors.notFound();
      if (t.rows[0].role === 'owner' && owners.rows.length <= 1) throw Errors.conflict('You cannot remove the last owner.');
      await db.query(`UPDATE workspace_members SET status = 'deactivated', updated_at = now() WHERE workspace_id = $1 AND user_id = $2`, [wsId, userId]);
      await db.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND active_workspace_id = $2 AND revoked_at IS NULL`, [userId, wsId]);
      await audit(db, { workspaceId: wsId, actorId: p.userId, action: 'member.removed', resourceType: 'member', resourceId: userId, summary: 'Deactivated a member', requestId: req.requestId });
    });
  }

  @Get(['workspace/audit-events', 'workspaces/:id/audit-events'])
  @RequireCap('audit.view')
  async auditEvents(@CurrentPrincipal() p: WsPrincipal, @Query('actor') actor?: string, @Query('cursor') cursor?: string, @Param('id') id?: string) {
    const wsId = this.scope(p, id);
    const limit = 15;
    const [ts, cid] = cursor ? Buffer.from(cursor, 'base64url').toString().split('|') : [null, null];
    const rows = await this.db.query<{ id: string; at: Date }>(
      `SELECT id, actor_id AS "actorId", action, resource_type AS "resourceType", resource_id AS "resourceId",
              metadata->>'summary' AS summary, metadata->>'link' AS link, occurred_at AS at
         FROM audit_events
        WHERE workspace_id = $1 AND ($2::uuid IS NULL OR actor_id = $2)
          AND ($3::timestamptz IS NULL OR (occurred_at, id) < ($3, $4::uuid))
        ORDER BY occurred_at DESC, id DESC LIMIT $5`,
      [wsId, actor && /^[0-9a-f-]{36}$/.test(actor) ? actor : null, ts, cid, limit + 1],
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      data: page,
      pageInfo: { nextCursor: rows.length > limit && last ? Buffer.from(`${new Date(last.at).toISOString()}|${last.id}`).toString('base64url') : null },
    };
  }

  private current(userId: string, sessionId: string) {
    return this.sessions.dto(userId, sessionId);
  }
}
