import { Injectable } from '@nestjs/common';
import { DbService } from '../common/db.service';
import { Errors } from '../common/errors';

@Injectable()
export class SessionService {
  constructor(private db: DbService) {}

  /** Allowlisted session DTO — never includes hashes, tokens or internal flags. */
  async dto(userId: string, sessionId?: string) {
    const row = await this.db.one<{
      id: string;
      email: string;
      display_name: string;
      timezone: string;
      ws_id: string | null;
      ws_name: string | null;
      ws_slug: string | null;
      ws_tz: string | null;
      ws_currency: string | null;
      role: string | null;
      accounts_team: boolean | null;
    }>(
      `SELECT u.id, u.email, u.display_name, u.timezone,
              w.id AS ws_id, w.name AS ws_name, w.slug AS ws_slug, w.timezone AS ws_tz, w.default_currency AS ws_currency, m.role, m.accounts_team
         FROM users u
    LEFT JOIN sessions s ON s.id = $2
    LEFT JOIN workspace_members m ON m.user_id = u.id AND m.status = 'active'
              AND m.workspace_id = COALESCE(s.active_workspace_id, (SELECT workspace_id FROM workspace_members WHERE user_id = u.id AND status = 'active' LIMIT 1))
    LEFT JOIN workspaces w ON w.id = m.workspace_id AND w.status = 'active'
        WHERE u.id = $1`,
      [userId, sessionId ?? null],
    );
    if (!row) throw Errors.unauthenticated();
    return {
      user: { id: row.id, name: row.display_name, email: row.email, timezone: row.timezone },
      workspace: row.ws_id ? { id: row.ws_id, name: row.ws_name, slug: row.ws_slug, timezone: row.ws_tz, defaultCurrency: row.ws_currency } : null,
      role: row.role,
      accountsTeam: !!row.accounts_team,
      mode: 'api' as const,
    };
  }
}
