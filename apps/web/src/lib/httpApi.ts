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

    listLeads: (f) => req('GET', `/leads${qs({ q: f.q, owner: f.ownerId, status: f.status, source: f.source, score: f.score, sort: f.sort, cursor: f.cursor, limit: f.limit })}`),
    getLead: (id) => req('GET', `/leads/${id}`),
    createLead: (input) => req('POST', '/leads', input),
    updateLead: (id, input) => req('PATCH', `/leads/${id}`, input),
    bulkAssignLeads: (ids, ownerId) => req('POST', '/leads/bulk-assign', { ids, ownerId }),
    convertLead: (id, input) => req('POST', `/leads/${id}/convert`, input),
    listNotes: (t, id) => req('GET', `/${t}s/${id}/notes`),
    addNote: (t, id, body, mentions = [], extra = {}) => req('POST', `/${t}s/${id}/notes`, { body, mentions, ...extra }),
    logEmail: (t, id, email) => req('POST', `/${t}s/${id}/emails`, email),

    listCustomFields: () => req('GET', '/custom-fields'),
    createCustomField: (input) => req('POST', '/custom-fields', input),
    updateCustomField: (id, input) => req('PUT', `/custom-fields/${id}`, input),
    deleteCustomField: (id) => req('DELETE', `/custom-fields/${id}`),
    moveCustomField: (id, direction) => req('POST', `/custom-fields/${id}/move`, { direction }),

    listTemplates: () => req('GET', '/email-templates'),
    saveTemplate: (id, input) => (id ? req('PUT', `/email-templates/${id}`, input) : req('POST', '/email-templates', input)),
    deleteTemplate: (id) => req('DELETE', `/email-templates/${id}`),

    listRules: () => req('GET', '/automations'),
    saveRule: (id, input) => (id ? req('PUT', `/automations/${id}`, input) : req('POST', '/automations', input)),
    deleteRule: (id) => req('DELETE', `/automations/${id}`),

    getLeadForm: () => req('GET', '/lead-form'),
    saveLeadForm: (input) => req('PUT', '/lead-form', input),
    rotateLeadFormKey: () => req('POST', '/lead-form/rotate-key'),
    getPublicForm: (key) => req('GET', `/public/forms/${encodeURIComponent(key)}`),
    submitPublicForm: (key, input) => req('POST', `/public/forms/${encodeURIComponent(key)}`, input),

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
    getTargets: (month) => req('GET', `/targets${qs({ month })}`),
    setTarget: (input) => req('PUT', '/targets', input),

    listAttachments: (type, id) => req('GET', `/${type}s/${id}/attachments`),
    uploadAttachment: async (type, id, file) => {
      // Raw body upload (no multipart): the server checks size, type and content signature.
      let res: Response;
      try {
        res = await fetch(`${base}/${type}s/${id}/attachments?${new URLSearchParams({ name: file.name })}`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/octet-stream',
            'X-CSRF-Token': decodeURIComponent(csrfToken()),
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: file,
        });
      } catch {
        throw new ApiError(503, 'UNAVAILABLE', 'Cannot reach LeadPulse. Check your connection and try again.');
      }
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const e = (json as ApiErrorBody | null)?.error;
        throw new ApiError(res.status, e?.code ?? 'INTERNAL', e?.message ?? 'Upload failed.', e?.fields, e?.requestId);
      }
      return json;
    },
    downloadAttachment: async (a) => {
      // A plain GET navigation: the session cookie authorises it and the server forces a download.
      const link = document.createElement('a');
      link.href = `${base}/attachments/${a.id}/download`;
      link.rel = 'noopener';
      link.click();
    },
    deleteAttachment: (id) => req('DELETE', `/attachments/${id}`),

    getCalendar: (p) => req('GET', `/calendar${qs({ from: p.from, to: p.to, owner: p.ownerId })}`),
    listCompanies: (q) => req('GET', `/companies${qs({ q })}`),
    getCompany: (name) => req('GET', `/companies/${encodeURIComponent(name)}`),
    getReports: (p) => req('GET', `/reports/summary${qs({ currency: p.currency, months: p.months, owner: p.ownerId })}`),
    search: (q) => req('GET', `/search${qs({ q })}`),
    getWorkReport: (p) => req('GET', `/reports/work${qs({ from: p.from, to: p.to, userId: p.userId })}`),
    getWorkSchedule: () => req('GET', '/reports/work/schedule'),
    saveWorkSchedule: (schedule) => req('PUT', '/reports/work/schedule', schedule),
    listWorkShares: () => req('GET', '/reports/work/shares'),
    createWorkShare: (input) => req('POST', '/reports/work/shares', input),
    revokeWorkShare: (id) => req('DELETE', `/reports/work/shares/${id}`),
    getSharedReport: (token) => req('GET', `/public/reports/${encodeURIComponent(token)}`),

    getDealPayments: (dealId) => req('GET', `/deals/${dealId}/payments`),
    saveDealPaymentPlan: (dealId, input) => req('PUT', `/deals/${dealId}/payments`, input),
    receivePayment: (id, input) => req('POST', `/payments/${id}/receive`, input),
    undoPayment: (id) => req('POST', `/payments/${id}/undo`),
    listPayments: (filter) => req('GET', `/payments?status=${encodeURIComponent(filter)}`),
    setAccountsTeam: (userId, accountsTeam) => req('PUT', `/workspace/members/${userId}/accounts-team`, { accountsTeam }),

    listAllNotes: (q) => {
      const p = new URLSearchParams();
      if (q.q) p.set('q', q.q);
      if (q.kind) p.set('kind', q.kind);
      if (q.authorId) p.set('authorId', q.authorId);
      if (q.shared) p.set('shared', 'true');
      if (q.cursor) p.set('cursor', q.cursor);
      return req('GET', `/notes?${p.toString()}`);
    },
    shareNoteWithClient: (noteId, input) => req('POST', `/notes/${noteId}/share`, input),
    getClientPortal: (contactId) => req('GET', `/clients/${contactId}/portal`),
    createPortalLink: (contactId, input) => req('POST', `/clients/${contactId}/portal/links`, input),
    revokePortalLink: (id) => req('DELETE', `/portal-links/${id}`),
    replyToClient: (contactId, input) => req('POST', `/clients/${contactId}/portal/messages`, input),
    setQueryResolved: (messageId, resolved) => req('PUT', `/portal-messages/${messageId}/resolved`, { resolved }),
    listClientQueries: (filter) => req('GET', `/client-queries?status=${encodeURIComponent(filter)}`),
    openPortal: (token) => req('GET', `/public/portal/${encodeURIComponent(token)}`),
    askFromPortal: (token, input) => req('POST', `/public/portal/${encodeURIComponent(token)}/messages`, input),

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
