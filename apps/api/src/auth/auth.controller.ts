import { Body, Controller, Get, HttpCode, Patch, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { loginSchema, signupSchema, z } from '@leadpulse/contracts';
import { DbService } from '../common/db.service';
import { AppError, Errors, ZodPipe } from '../common/errors';
import { config } from '../config/config';
import {
  CurrentPrincipal,
  hashPassword,
  newToken,
  NoWorkspace,
  Public,
  rateLimit,
  SESSION_COOKIE,
  sha256,
  verifyPassword,
  type AuthedRequest,
  type Principal,
} from '../access/access';
import { outbox } from '../audit/audit';
import { SessionService } from './session.service';

const tokenBody = z.object({ token: z.string().min(16).max(200) });
const resetBody = tokenBody.extend({ password: signupSchema.shape.password });
const forgotBody = z.object({ email: z.string().trim().toLowerCase().email().max(254) });
const profileBody = z.object({ name: z.string().trim().min(1).max(120).optional(), timezone: z.string().min(1).max(64).optional() }).strict();

@Controller()
export class AuthController {
  constructor(
    private db: DbService,
    private sessions: SessionService,
  ) {}

  private async startSession(res: Response, userId: string, userAgent?: string) {
    const token = newToken();
    const ws = await this.db.one<{ workspace_id: string }>(
      `SELECT workspace_id FROM workspace_members WHERE user_id = $1 AND status = 'active' ORDER BY updated_at DESC LIMIT 1`,
      [userId],
    );
    await this.db.query(
      `INSERT INTO sessions (user_id, token_hash, active_workspace_id, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))`,
      [userId, sha256(token), ws?.workspace_id ?? null, userAgent?.slice(0, 200) ?? null, config.refreshTtlDays],
    );
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: config.isProd,
      sameSite: 'lax',
      path: '/',
      maxAge: config.refreshTtlDays * 86_400_000,
    });
  }

  @Public()
  @Post('auth/signup')
  @HttpCode(202)
  async signup(@Body(new ZodPipe(signupSchema)) body: z.infer<typeof signupSchema>, @Req() req: AuthedRequest) {
    rateLimit(`signup:${req.ip}`, 10, 3_600_000);
    const hash = await hashPassword(body.password);
    // Same response whether or not the email exists — no account enumeration.
    await this.db.tx(async (db) => {
      const existing = await db.query(`SELECT id FROM users WHERE email = $1`, [body.email]);
      if (existing.rows.length) return;
      const u = await db.query<{ id: string }>(`INSERT INTO users (email, display_name, password_hash) VALUES ($1, $2, $3) RETURNING id`, [body.email, body.name, hash]);
      const token = newToken();
      await db.query(
        `INSERT INTO one_time_tokens (user_id, purpose, token_hash, expires_at) VALUES ($1, 'verify_email', $2, now() + interval '24 hours')`,
        [u.rows[0].id, sha256(token)],
      );
      // Email is sent by the worker after commit; the token travels only in the outbox payload.
      await outbox(db, { workspaceId: null, topic: 'email.verify', payload: { userId: u.rows[0].id, token }, idempotencyKey: `verify:${u.rows[0].id}` });
    });
    return { verificationRequired: true };
  }

  @Public()
  @Post('auth/verify-email')
  @HttpCode(204)
  async verify(@Body(new ZodPipe(tokenBody)) body: z.infer<typeof tokenBody>) {
    const ok = await this.db.tx(async (db) => {
      const t = await db.query<{ user_id: string }>(
        `UPDATE one_time_tokens SET used_at = now()
          WHERE token_hash = $1 AND purpose = 'verify_email' AND used_at IS NULL AND expires_at > now()
          RETURNING user_id`,
        [sha256(body.token)],
      );
      if (!t.rows.length) return false;
      await db.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [t.rows[0].user_id]);
      return true;
    });
    if (!ok) throw Errors.validation({ token: 'This verification link is invalid or has expired.' }, 'This verification link is invalid or has expired.');
  }

  @Public()
  @Post('auth/login')
  async login(@Body(new ZodPipe(loginSchema)) body: z.infer<typeof loginSchema>, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    rateLimit(`login:${req.ip}`, 20, 60_000);
    rateLimit(`login:${body.email}`, 10, 15 * 60_000);
    const user = await this.db.one<{ id: string; password_hash: string | null; email_verified_at: string | null }>(
      `SELECT id, password_hash, email_verified_at FROM users WHERE email = $1 AND status = 'active'`,
      [body.email],
    );
    const ok = await verifyPassword(body.password, user?.password_hash ?? null);
    if (!user || !ok) throw new AppError(401, 'UNAUTHENTICATED', 'That email and password combination is not recognised.');
    if (!user.email_verified_at) throw Errors.forbidden('Verify your email address before signing in.');
    await this.startSession(res, user.id, req.header('user-agent'));
    return this.sessionDto(user.id);
  }

  @Post('auth/logout')
  @NoWorkspace()
  @HttpCode(204)
  async logout(@CurrentPrincipal() p: Principal, @Res({ passthrough: true }) res: Response) {
    await this.db.query(`UPDATE sessions SET revoked_at = now() WHERE id = $1`, [p.sessionId]);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  @Public()
  @Post('auth/password/forgot')
  @HttpCode(202)
  async forgot(@Body(new ZodPipe(forgotBody)) body: z.infer<typeof forgotBody>, @Req() req: AuthedRequest) {
    rateLimit(`forgot:${req.ip}`, 5, 15 * 60_000);
    const user = await this.db.one<{ id: string }>(`SELECT id FROM users WHERE email = $1 AND status = 'active'`, [body.email]);
    if (user) {
      await this.db.tx(async (db) => {
        const token = newToken();
        await db.query(
          `INSERT INTO one_time_tokens (user_id, purpose, token_hash, expires_at) VALUES ($1, 'reset_password', $2, now() + interval '30 minutes')`,
          [user.id, sha256(token)],
        );
        await outbox(db, { workspaceId: null, topic: 'email.reset', payload: { userId: user.id, token }, idempotencyKey: `reset:${sha256(token)}` });
      });
    }
    return { ok: true }; // generic either way
  }

  @Public()
  @Post('auth/password/reset')
  @HttpCode(204)
  async reset(@Body(new ZodPipe(resetBody)) body: z.infer<typeof resetBody>) {
    const hash = await hashPassword(body.password);
    const ok = await this.db.tx(async (db) => {
      const t = await db.query<{ user_id: string }>(
        `UPDATE one_time_tokens SET used_at = now()
          WHERE token_hash = $1 AND purpose = 'reset_password' AND used_at IS NULL AND expires_at > now()
          RETURNING user_id`,
        [sha256(body.token)],
      );
      if (!t.rows.length) return false;
      await db.query(`UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2`, [hash, t.rows[0].user_id]);
      await db.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [t.rows[0].user_id]);
      return true;
    });
    if (!ok) throw Errors.validation({ token: 'This reset link is invalid or has expired.' }, 'This reset link is invalid or has expired.');
  }

  @Get('me')
  @NoWorkspace()
  async me(@CurrentPrincipal() p: Principal) {
    return this.sessionDto(p.userId, p.sessionId);
  }

  @Patch('me')
  @NoWorkspace()
  async updateMe(@CurrentPrincipal() p: Principal, @Body(new ZodPipe(profileBody)) body: z.infer<typeof profileBody>) {
    await this.db.query(
      `UPDATE users SET display_name = COALESCE($2, display_name), timezone = COALESCE($3, timezone), updated_at = now() WHERE id = $1`,
      [p.userId, body.name ?? null, body.timezone ?? null],
    );
    return (await this.sessionDto(p.userId, p.sessionId)).user;
  }

  private sessionDto(userId: string, sessionId?: string) {
    return this.sessions.dto(userId, sessionId);
  }
}
