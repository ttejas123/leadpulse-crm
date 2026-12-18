import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  SetMetadata,
  type NestMiddleware,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { can, type Capability, type Role } from '@leadpulse/contracts';
import { DbService } from '../common/db.service';
import { Errors } from '../common/errors';
import { config } from '../config/config';

export interface Principal {
  userId: string;
  sessionId: string;
  workspaceId: string | null;
  role: Role | null;
  canViewAllDeals: boolean;
  /** On the accounts team: manages payments on won deals. */
  accountsTeam: boolean;
}

export type AuthedRequest = Request & { principal?: Principal; requestId?: string };

export const SESSION_COOKIE = 'lp_session';
export const CSRF_COOKIE = 'lp_csrf';

// ------------------------------------------------------------------ crypto helpers
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

export { hashPassword, verifyPassword } from './passwords';

// ------------------------------------------------------------------ decorators
export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);
export const REQUIRE_CAP = 'requireCap';
export const RequireCap = (cap: Capability) => SetMetadata(REQUIRE_CAP, cap);
/** Routes that need an authenticated user but not an active workspace (e.g. create workspace). */
export const NO_WORKSPACE = 'noWorkspace';
export const NoWorkspace = () => SetMetadata(NO_WORKSPACE, true);

export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.principal) throw Errors.unauthenticated();
  return req.principal;
});

/** Principal guaranteed to have an active workspace membership. */
export interface WsPrincipal extends Principal {
  workspaceId: string;
  role: Role;
}

// ------------------------------------------------------------------ middleware
export function requestId(req: AuthedRequest, res: Response, next: NextFunction) {
  const incoming = req.header('x-request-id');
  req.requestId = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
}

/** Double-submit CSRF protection for cookie-authenticated mutations. */
@Injectable()
export class CsrfMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    let token = req.cookies?.[CSRF_COOKIE] as string | undefined;
    if (!token) {
      token = newToken();
      res.cookie(CSRF_COOKIE, token, { sameSite: 'lax', secure: config.isProd, httpOnly: false, path: '/' });
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const header = req.header('x-csrf-token') ?? '';
      const a = Buffer.from(header);
      const b = Buffer.from(req.cookies?.[CSRF_COOKIE] ?? '');
      if (!b.length || a.length !== b.length || !timingSafeEqual(a, b)) {
        res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Security token missing or invalid. Refresh the page and try again.' } });
        return;
      }
    }
    next();
  }
}

/** Fixed-window limiter. Single-instance only — replace with Redis when scaling out. */
const buckets = new Map<string, { n: number; reset: number }>();
export function rateLimit(key: string, limit: number, windowMs: number) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset < now) {
    buckets.set(key, { n: 1, reset: now + windowMs });
    return;
  }
  if (++b.n > limit) throw Errors.rateLimited();
}

// ------------------------------------------------------------------ guard
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private db: DbService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);

    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (token) {
      const row = await this.db.one<{
        session_id: string;
        user_id: string;
        workspace_id: string | null;
        role: Role | null;
        can_view_all_deals: boolean | null;
        accounts_team: boolean | null;
      }>(
        `SELECT s.id AS session_id, u.id AS user_id, m.workspace_id, m.role, m.can_view_all_deals, m.accounts_team
           FROM sessions s
           JOIN users u ON u.id = s.user_id AND u.status = 'active'
      LEFT JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = s.active_workspace_id AND m.status = 'active'
      LEFT JOIN workspaces w ON w.id = m.workspace_id AND w.status = 'active'
          WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
        [sha256(token)],
      );
      if (row) {
        req.principal = {
          userId: row.user_id,
          sessionId: row.session_id,
          workspaceId: row.workspace_id,
          role: row.role,
          canViewAllDeals: !!row.can_view_all_deals,
          accountsTeam: !!row.accounts_team,
        };
      }
    }

    if (isPublic) return true;
    if (!req.principal) throw Errors.unauthenticated();

    const noWs = this.reflector.getAllAndOverride<boolean>(NO_WORKSPACE, targets);
    if (!noWs && !req.principal.workspaceId) throw Errors.forbidden('Choose or create a workspace first.');

    const cap = this.reflector.getAllAndOverride<Capability | undefined>(REQUIRE_CAP, targets);
    if (cap && (!req.principal.role || !can(req.principal.role, cap))) throw Errors.forbidden();
    return true;
  }
}

/** Reps see only what they own unless the workspace grants wider visibility. */
export function seesAll(p: WsPrincipal) {
  return can(p.role, 'deals.viewAll') || p.canViewAllDeals;
}
