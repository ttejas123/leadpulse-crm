/**
 * HTTP implementation of CrmApi against the NestJS API (/api/v1).
 * Session cookies are httpOnly; the client never stores credentials in localStorage.
 * Mutating requests carry an Idempotency-Key and the CSRF token echoed from a readable cookie.
 */
import type { ApiErrorBody } from '@leadpulse/contracts';
import type { CrmApi } from './api';
import type { Session } from './types';
import { ApiError } from './errors';

function csrfToken() {
  return document.cookie.match(/(?:^|; )lp_csrf=([^;]+)/)?.[1] ?? '';
}

export function createHttpApi(base: string): CrmApi {
  async function req<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') {
      headers['X-CSRF-Token'] = decodeURIComponent(csrfToken());
      headers['Idempotency-Key'] = crypto.randomUUID();
    }
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers,
        credentials: 'include',
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
    } catch {
      throw new ApiError(503, 'UNAVAILABLE', 'Cannot reach LeadPulse. Check your connection and try again.');
    }
    if (res.status === 204) return undefined as T;
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const e = (json as ApiErrorBody | null)?.error;
      throw new ApiError(res.status, e?.code ?? 'INTERNAL', e?.message ?? 'Something went wrong.', e?.fields, e?.requestId);
    }
    return json as T;
  }

  const qs = (o: Record<string, string | number | undefined | null>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
    const s = p.toString();
    return s ? `?${s}` : '';
  };

  return {
    mode: 'api',
    getSession: () => req<Session>('GET', '/me').catch((e) => (e instanceof ApiError && e.status === 401 ? null : Promise.reject(e))),
    signIn: (email, password) => req('POST', '/auth/login', { email, password }),
    signInDemo: () => Promise.reject(new ApiError(400, 'VALIDATION_ERROR', 'Demo sign-in is only available in demo mode.')),
    signUp: (input) => req('POST', '/auth/signup', input),
    requestPasswordReset: (email) => req('POST', '/auth/password/forgot', { email }),
    resetPassword: (token, password) => req('POST', '/auth/password/reset', { token, password }),
    verifyEmail: (token) => req('POST', '/auth/verify-email', { token }),
    acceptInvite: (token) => req('POST', `/invitations/${encodeURIComponent(token)}/accept`),
    createWorkspace: (input) => req('POST', '/workspaces', input),
    signOut: () => req('POST', '/auth/logout'),

    listMembers: () => req('GET', '/workspace/members'),
    inviteMember: (email, role) => req('POST', '/workspace/invitations', { email, role }),
    updateMemberRole: (userId, role) => req('PATCH', `/workspace/members/${userId}`, { role }),
    removeMember: (userId) => req('DELETE', `/workspace/members/${userId}`),
    updateWorkspace: (patch) => req('PATCH', '/workspace', patch),
    updateProfile: (patch) => req('PATCH', '/me', patch),

    listLeads: (f) => req('GET', `/leads${qs({ q: f.q, owner: f.ownerId, status: f.status, source: f.source, cursor: f.cursor, limit: f.limit })}`),
    getLead: (id) => req('GET', `/leads/${id}`),
    createLead: (input) => req('POST', '/leads', input),
    updateLead: (id, input) => req('PATCH', `/leads/${id}`, input),
    bulkAssignLeads: (ids, ownerId) => req('POST', '/leads/bulk-assign', { ids, ownerId }),
    convertLead: (id, input) => req('POST', `/leads/${id}/convert`, input),
    listNotes: (t, id) => req('GET', `/${t}s/${id}/notes`),
    addNote: (t, id, body) => req('POST', `/${t}s/${id}/notes`, { body }),

    listPipelines: () => req('GET', '/pipelines'),
    savePipeline: (p) => (p.id ? req('PUT', `/pipelines/${p.id}`, p) : req('POST', '/pipelines', p)),
    getBoard: (id, f) => req('GET', `/pipelines/${id}/board${qs({ owner: f.ownerId })}`),
    getDeal: (id) => req('GET', `/deals/${id}`),
    createDeal: (input) => req('POST', '/deals', input),
    updateDeal: (id, patch) => req('PATCH', `/deals/${id}`, patch),
    moveDeal: (id, input) => req('POST', `/deals/${id}/move`, input),
    getDealHistory: (id) => req('GET', `/deals/${id}/history`),

    listFollowUps: (p) => req('GET', `/follow-ups${qs({ scope: p.scope, dealId: p.dealId, leadId: p.leadId })}`),
    createFollowUp: (subject, input) =>
      subject.dealId ? req('POST', `/deals/${subject.dealId}/follow-ups`, input) : req('POST', `/leads/${subject.leadId}/follow-ups`, input),
    updateFollowUp: (id, action) => req('PATCH', `/follow-ups/${id}`, action),

    getDashboard: (p) => req('GET', `/reports/dashboard${qs({ owner: p.ownerId, periodDays: p.periodDays })}`),

    previewImport: (fileName, csvText, mapping) => req('POST', '/imports/preview', { fileName, csvText, mapping }),
    commitImport: (id) => req('POST', `/imports/${id}/commit`),
    getImport: (id) => req('GET', `/imports/${id}`),

    listActivity: (p) => req('GET', `/workspace/audit-events${qs({ actor: p.actorId, cursor: p.cursor })}`),
    listNotifications: () => req('GET', '/notifications'),
    markNotificationRead: (id) => req('PATCH', `/notifications/${id}/read`),
    markAllNotificationsRead: () => req('POST', '/notifications/read-all'),

    submitContact: (input) => req('POST', '/public/contact', input),
  };
}
