/**
 * In-browser demo backend. It is deliberately strict: it applies the same authorization,
 * validation, optimistic-version and state-transition rules as the real API so the UI is
 * exercised against realistic failure modes (403, 404, 409, 422).
 *
 * State lives in localStorage, and is re-read on every call, so two browser tabs share it:
 * moving the same deal from a stale tab genuinely returns a 409 conflict.
 */
import {
  LEAD_TRANSITIONS,
  can,
  createDealSchema,
  createLeadSchema,
  followUpSchema,
  moveDealSchema,
  signupSchema,
  totalsByCurrency,
  updateLeadSchema,
  workspaceSchema,
  zodFieldErrors,
  type Capability,
  type Page,
} from '@leadpulse/contracts';
import type { CrmApi, FollowUpScope } from './api';
import { ApiError, conflict, forbidden, invalid, notFound } from './errors';
import { createSeed, DEMO_USERS, type DemoState } from './demoSeed';
import { parseCsv } from './csv';
import type { ActivityEvent, Deal, FollowUp, ImportJob, ImportPreview, Lead, Member, Session } from './types';

const KEY = 'leadpulse.demo.v1';
const PAGE = 10;

const uid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const delay = (min = 120, max = 320) => new Promise((r) => setTimeout(r, min + Math.random() * (max - min)));

function load(): DemoState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DemoState;
      if (parsed.version === 1) return parsed;
    }
  } catch {
    /* corrupted demo state — reseed */
  }
  const seed = createSeed();
  localStorage.setItem(KEY, JSON.stringify(seed));
  return seed;
}

function save(s: DemoState) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export function resetDemo() {
  const seed = createSeed();
  const prev = load();
  seed.session = prev.session;
  save(seed);
}

function principal(s: DemoState): Member {
  if (!s.session) throw new ApiError(401, 'UNAUTHENTICATED', 'Your session has ended. Please sign in again.');
  const m = s.members.find((x) => x.id === s.session!.userId && x.status === 'active');
  if (!m) throw new ApiError(401, 'UNAUTHENTICATED', 'Your session has ended. Please sign in again.');
  return m;
}

function requireCap(s: DemoState, cap: Capability): Member {
  const me = principal(s);
  if (!can(me.role, cap)) throw forbidden();
  return me;
}

/** Reps see only records they own; owners and managers see the workspace. */
const seesAll = (m: Member) => can(m.role, 'deals.viewAll');

function canAccessLead(me: Member, lead: Lead) {
  if (me.role === 'viewer') return false;
  return seesAll(me) || lead.ownerId === me.id;
}
function canAccessDeal(me: Member, deal: Deal) {
  if (me.role === 'viewer') return false;
  return seesAll(me) || deal.ownerId === me.id;
}

function audit(s: DemoState, actorId: string, action: string, resourceType: string, resourceId: string, summary: string, link?: string) {
  const ev: ActivityEvent = { id: uid('a'), actorId, action, resourceType, resourceId, summary, link, at: nowIso() };
  s.activity.unshift(ev);
  if (s.activity.length > 400) s.activity.length = 400;
}

function notify(s: DemoState, userId: string, dedupeKey: string, title: string, link?: string) {
  // Unique (user, dedupeKey): a retried send never duplicates a notification.
  if (s.notifications.some((n) => n.userId === userId && n.dedupeKey === dedupeKey)) return;
  s.notifications.unshift({ id: uid('nt'), userId, dedupeKey, title, link, createdAt: nowIso() });
}

function activeMember(s: DemoState, id: string) {
  return s.members.find((m) => m.id === id && m.status === 'active');
}

function sessionFor(s: DemoState, userId: string): Session {
  const m = s.members.find((x) => x.id === userId)!;
  return {
    user: { id: m.id, name: m.name, email: m.email, timezone: s.userTimezones[m.id] ?? s.workspace.timezone },
    workspace: s.workspace,
    role: m.role,
    mode: 'demo',
  };
}

function paginate<T>(rows: T[], cursor?: string | null, limit = PAGE): Page<T> {
  const start = cursor ? Number(atob(cursor)) : 0;
  const slice = rows.slice(start, start + limit);
  const next = start + limit < rows.length ? btoa(String(start + limit)) : null;
  return { data: slice, pageInfo: { nextCursor: next } };
}

const normalizeEmail = (e?: string) => (e ? e.trim().toLowerCase() : undefined);

function scopeFollowUps(list: FollowUp[], scope: FollowUpScope) {
  const now = new Date();
  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const open = list.filter((f) => f.status === 'scheduled' || f.status === 'snoozed');
  switch (scope) {
    case 'overdue':
      return open.filter((f) => new Date(f.dueAt) < now);
    case 'today':
      return open.filter((f) => new Date(f.dueAt) >= now && new Date(f.dueAt) <= endOfDay);
    case 'upcoming':
      return open.filter((f) => new Date(f.dueAt) > endOfDay);
    case 'done':
      return list.filter((f) => f.status === 'completed');
  }
}

export function createDemoApi(): CrmApi {
  return {
    mode: 'demo',

    // ------------------------------------------------------------------ identity
    async getSession() {
      const s = load();
      if (!s.session) return null;
      const m = s.members.find((x) => x.id === s.session!.userId && x.status === 'active');
      return m ? sessionFor(s, m.id) : null;
    },

    async signIn(email, password) {
      await delay(300, 600);
      const s = load();
      // The README's full-stack seed accounts also work in demo mode, so either set of emails signs in.
      const aliases: Record<string, string> = {
        'owner@example.com': DEMO_USERS.owner,
        'manager@example.com': DEMO_USERS.manager,
        'rep1@example.com': DEMO_USERS.rep1,
        'rep2@example.com': DEMO_USERS.rep2,
        'viewer@example.com': DEMO_USERS.viewer,
      };
      const e = normalizeEmail(email) ?? '';
      const m = s.members.find((x) => (x.email === e || x.id === aliases[e]) && x.status === 'active');
      // Demo accounts accept the published demo password only. Generic error either way.
      if (!m || password !== 'LeadPulse-demo-2026') {
        throw new ApiError(401, 'UNAUTHENTICATED', 'That email and password combination is not recognised.');
      }
      s.session = { userId: m.id };
      save(s);
      return sessionFor(s, m.id);
    },

    async signInDemo(role) {
      await delay(200, 400);
      const s = load();
      const id = { owner: DEMO_USERS.owner, manager: DEMO_USERS.manager, rep: DEMO_USERS.rep1, viewer: DEMO_USERS.viewer }[role];
      s.session = { userId: id };
      save(s);
      return sessionFor(s, id);
    },

    async signUp(input) {
      await delay(400, 700);
      const parsed = signupSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      return { verificationRequired: true };
    },

    async requestPasswordReset() {
      await delay(400, 700);
      // Always generic — never reveal whether an account exists.
    },

    async resetPassword(token, password) {
      await delay();
      if (!token || token.length < 8) throw new ApiError(400, 'VALIDATION_ERROR', 'This reset link is invalid or has expired.');
      if (password.length < 12) throw invalid({ password: 'Use at least 12 characters' });
    },

    async verifyEmail(token) {
      await delay();
      if (!token || token.length < 8) throw new ApiError(400, 'VALIDATION_ERROR', 'This verification link is invalid or has expired.');
    },

    async acceptInvite(token) {
      await delay();
      if (!token.startsWith('demo-')) throw new ApiError(404, 'NOT_FOUND', 'This invitation is invalid, expired or was meant for another account.');
      const s = load();
      s.session = { userId: DEMO_USERS.rep2 };
      save(s);
      return sessionFor(s, DEMO_USERS.rep2);
    },

    async createWorkspace(input) {
      await delay();
      const parsed = workspaceSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const s = load();
      s.workspace = { ...s.workspace, ...parsed.data };
      s.session = { userId: DEMO_USERS.owner };
      save(s);
      return sessionFor(s, DEMO_USERS.owner);
    },

    async signOut() {
      const s = load();
      s.session = null;
      save(s);
    },

    // ------------------------------------------------------------------ workspace & members
    async listMembers() {
      await delay(80, 160);
      const s = load();
      principal(s);
      return s.members;
    },

    async inviteMember(email, role) {
      await delay();
      const s = load();
      const me = requireCap(s, 'members.invite');
      if (role === 'owner') throw forbidden('Owners can only be added by transferring ownership.');
      if (me.role === 'manager' && role === 'manager') throw forbidden('Managers can invite reps and viewers only.');
      const e = normalizeEmail(email);
      if (!e || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw invalid({ email: 'Enter a valid email address' });
      if (s.members.some((m) => m.email === e && m.status !== 'deactivated')) throw conflict('That person is already a member or has a pending invite.');
      const m: Member = { id: uid('u'), name: e.split('@')[0], email: e, role, status: 'invited' };
      s.members.push(m);
      audit(s, me.id, 'member.invited', 'member', m.id, `Invited ${e} as ${role}`);
      save(s);
      return m;
    },

    async updateMemberRole(userId, role) {
      await delay();
      const s = load();
      const me = requireCap(s, 'members.manage');
      const m = s.members.find((x) => x.id === userId);
      if (!m) throw notFound();
      const owners = s.members.filter((x) => x.role === 'owner' && x.status === 'active');
      if (m.role === 'owner' && role !== 'owner' && owners.length <= 1) throw conflict('A workspace must keep at least one owner.');
      m.role = role;
      audit(s, me.id, 'member.role_changed', 'member', m.id, `Changed ${m.name}'s role to ${role}`);
      save(s);
      return m;
    },

    async removeMember(userId) {
      await delay();
      const s = load();
      const me = requireCap(s, 'members.manage');
      const m = s.members.find((x) => x.id === userId);
      if (!m) throw notFound();
      const owners = s.members.filter((x) => x.role === 'owner' && x.status === 'active');
      if (m.role === 'owner' && owners.length <= 1) throw conflict('You cannot remove the last owner.');
      if (m.status === 'invited') s.members = s.members.filter((x) => x.id !== userId);
      else m.status = 'deactivated';
      audit(s, me.id, 'member.removed', 'member', m.id, `Removed ${m.name}`);
      save(s);
    },

    async updateWorkspace(patch) {
      await delay();
      const s = load();
      const me = requireCap(s, 'workspace.update');
      const merged = { ...s.workspace, ...patch };
      const parsed = workspaceSchema.safeParse(merged);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      s.workspace = { ...s.workspace, ...parsed.data };
      audit(s, me.id, 'workspace.updated', 'workspace', s.workspace.id, 'Updated workspace settings');
      save(s);
      return s.workspace;
    },

    async updateProfile(patch) {
      await delay();
      const s = load();
      const me = principal(s);
      if (patch.name !== undefined) {
        const name = patch.name.trim();
        if (!name) throw invalid({ name: 'Name is required' });
        me.name = name.slice(0, 120);
      }
      if (patch.timezone) s.userTimezones[me.id] = patch.timezone;
      save(s);
      return sessionFor(s, me.id).user;
    },

    // ------------------------------------------------------------------ leads
    async listLeads(f) {
      await delay();
      const s = load();
      const me = principal(s);
      if (me.role === 'viewer') throw forbidden('Viewers can see reports only.');
      const q = f.q?.trim().toLowerCase();
      let rows = s.leads.filter((l) => canAccessLead(me, l));
      if (q) rows = rows.filter((l) => [l.name, l.company, l.email].some((v) => v?.toLowerCase().includes(q)));
      if (f.ownerId) rows = rows.filter((l) => l.ownerId === f.ownerId);
      if (f.status) rows = rows.filter((l) => l.status === f.status);
      if (f.source) rows = rows.filter((l) => l.source === f.source);
      rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      return paginate(rows, f.cursor, f.limit);
    },

    async getLead(id) {
      await delay(80, 200);
      const s = load();
      const me = principal(s);
      const lead = s.leads.find((l) => l.id === id);
      // 404 rather than 403: do not disclose that another rep's record exists.
      if (!lead || !canAccessLead(me, lead)) throw notFound('Lead not found.');
      return lead;
    },

    async createLead(input) {
      await delay();
      const s = load();
      const me = requireCap(s, 'leads.write');
      const parsed = createLeadSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const d = parsed.data;
      if (!activeMember(s, d.ownerId)) throw invalid({ ownerId: 'Choose an active team member' });
      if (me.role === 'rep' && d.ownerId !== me.id) throw forbidden('Reps can only create leads assigned to themselves.');
      if (d.status === 'converted') throw invalid({ status: 'Use “Convert to deal” instead' });
      const email = normalizeEmail(d.email);
      if (email && s.leads.some((l) => normalizeEmail(l.email) === email)) {
        throw invalid({ email: 'A contact with this email already exists in this workspace' }, 'Possible duplicate contact.');
      }
      const lead: Lead = {
        id: uid('l'),
        contactId: uid('c'),
        name: d.name,
        email,
        phone: d.phone || undefined,
        company: d.company || undefined,
        source: d.source || undefined,
        ownerId: d.ownerId,
        status: d.status,
        nextAction: d.nextAction || undefined,
        createdAt: nowIso(),
        version: 1,
      };
      s.leads.push(lead);
      audit(s, me.id, 'lead.created', 'lead', lead.id, `Added lead ${lead.name}${lead.company ? ' · ' + lead.company : ''}`, `/app/leads/${lead.id}`);
      if (lead.ownerId !== me.id) notify(s, lead.ownerId, `lead-assigned:${lead.id}:1`, `New lead assigned: ${lead.name}`, `/app/leads/${lead.id}`);
      save(s);
      return lead;
    },

    async updateLead(id, input) {
      await delay();
      const s = load();
      const me = requireCap(s, 'leads.write');
      const parsed = updateLeadSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const lead = s.leads.find((l) => l.id === id);
      if (!lead || !canAccessLead(me, lead)) throw notFound('Lead not found.');
      const d = parsed.data;
      if (d.version !== lead.version) throw conflict('This lead was changed by someone else. Reload to see the latest version.');
      if (d.ownerId && d.ownerId !== lead.ownerId) {
        if (!can(me.role, 'leads.assign')) throw forbidden('Only managers can reassign leads.');
        if (!activeMember(s, d.ownerId)) throw invalid({ ownerId: 'Choose an active team member' });
      }
      if (d.status && d.status !== lead.status) {
        if (d.status === 'converted') throw invalid({ status: 'Use “Convert to deal” instead' });
        if (!LEAD_TRANSITIONS[lead.status].includes(d.status)) {
          throw invalid({ status: `A ${lead.status} lead cannot move to ${d.status}` });
        }
        if (d.status === 'disqualified' && !d.disqualifyReason?.trim()) throw invalid({ disqualifyReason: 'Give a reason for disqualifying' });
      }
      const email = d.email !== undefined ? normalizeEmail(d.email) : lead.email;
      if (email && email !== lead.email && s.leads.some((l) => l.id !== id && normalizeEmail(l.email) === email)) {
        throw invalid({ email: 'A contact with this email already exists in this workspace' });
      }
      const before = { ownerId: lead.ownerId, status: lead.status };
      Object.assign(lead, {
        name: d.name ?? lead.name,
        email,
        phone: d.phone ?? lead.phone,
        company: d.company ?? lead.company,
        source: d.source ?? lead.source,
        ownerId: d.ownerId ?? lead.ownerId,
        status: d.status ?? lead.status,
        nextAction: d.nextAction ?? lead.nextAction,
        disqualifyReason: d.status === 'disqualified' ? d.disqualifyReason : d.status ? undefined : lead.disqualifyReason,
        lastContactAt: d.status === 'contacted' ? nowIso() : lead.lastContactAt,
        version: lead.version + 1,
      });
      if (before.ownerId !== lead.ownerId) {
        const owner = activeMember(s, lead.ownerId)!;
        audit(s, me.id, 'lead.assigned', 'lead', lead.id, `Assigned ${lead.name} to ${owner.name}`, `/app/leads/${lead.id}`);
        notify(s, lead.ownerId, `lead-assigned:${lead.id}:${lead.version}`, `Lead assigned to you: ${lead.name}`, `/app/leads/${lead.id}`);
      }
      if (before.status !== lead.status) audit(s, me.id, 'lead.status_changed', 'lead', lead.id, `${lead.name}: ${before.status} → ${lead.status}`, `/app/leads/${lead.id}`);
      save(s);
      return lead;
    },

    async bulkAssignLeads(ids, ownerId) {
      await delay();
      const s = load();
      const me = requireCap(s, 'leads.bulkAssign');
      const owner = activeMember(s, ownerId);
      if (!owner || owner.role === 'viewer') throw invalid({ ownerId: 'Choose an active rep or manager' });
      for (const id of ids) {
        const lead = s.leads.find((l) => l.id === id);
        if (!lead) continue;
        lead.ownerId = ownerId;
        lead.version += 1;
      }
      audit(s, me.id, 'lead.bulk_assigned', 'lead', ids[0] ?? '', `Assigned ${ids.length} leads to ${owner.name}`);
      notify(s, ownerId, `bulk:${ids.join(',')}`, `${ids.length} leads assigned to you`, '/app/leads');
      save(s);
    },

    async convertLead(id, input) {
      await delay(300, 500);
      const s = load();
      const me = requireCap(s, 'deals.write');
      const lead = s.leads.find((l) => l.id === id);
      if (!lead || !canAccessLead(me, lead)) throw notFound('Lead not found.');
      if (lead.status === 'converted' || lead.convertedDealId) throw conflict('This lead has already been converted.');
      if (lead.status !== 'qualified') throw invalid({ status: 'Only qualified leads can be converted' });
      const pipeline = s.pipelines.find((p) => p.id === input.pipelineId);
      const stage = pipeline?.stages.find((st) => st.id === input.stageId);
      if (!pipeline || !stage) throw invalid({ stageId: 'Choose a valid stage' });
      if (stage.outcome !== 'open') throw invalid({ stageId: 'Choose an open stage' });
      const parsed = createDealSchema.safeParse({ ...input, contactId: lead.contactId, ownerId: lead.ownerId });
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      // One transaction: create deal + history, link lead, mark converted.
      const deal: Deal = {
        id: uid('d'),
        title: input.title,
        contactId: lead.contactId,
        contactName: lead.name,
        company: lead.company,
        leadId: lead.id,
        pipelineId: pipeline.id,
        stageId: stage.id,
        ownerId: lead.ownerId,
        amountMinor: input.amountMinor,
        currency: input.currency,
        expectedCloseDate: input.expectedCloseDate,
        status: 'open',
        version: 1,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      s.deals.push(deal);
      s.history.push({ id: uid('h'), dealId: deal.id, toStageId: stage.id, actorId: me.id, dealVersion: 1, changedAt: nowIso() });
      lead.status = 'converted';
      lead.convertedDealId = deal.id;
      lead.version += 1;
      audit(s, me.id, 'lead.converted', 'deal', deal.id, `Converted ${lead.name} to deal “${deal.title}”`, `/app/deals/${deal.id}`);
      save(s);
      return deal;
    },

    async listNotes(subjectType, subjectId) {
      await delay(60, 140);
      const s = load();
      const me = principal(s);
      if (subjectType === 'lead') {
        const l = s.leads.find((x) => x.id === subjectId);
        if (!l || !canAccessLead(me, l)) throw notFound();
      } else {
        const d = s.deals.find((x) => x.id === subjectId);
        if (!d || !canAccessDeal(me, d)) throw notFound();
      }
      return s.notes.filter((n) => n.subjectType === subjectType && n.subjectId === subjectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async addNote(subjectType, subjectId, body) {
      await delay();
      const s = load();
      const me = requireCap(s, 'leads.write');
      const text = body.trim();
      if (!text) throw invalid({ body: 'Write a note first' });
      if (text.length > 10_000) throw invalid({ body: 'Notes are limited to 10,000 characters' });
      const subject = subjectType === 'lead' ? s.leads.find((x) => x.id === subjectId) : s.deals.find((x) => x.id === subjectId);
      if (!subject) throw notFound();
      if (subjectType === 'lead' ? !canAccessLead(me, subject as Lead) : !canAccessDeal(me, subject as Deal)) throw notFound();
      const note = { id: uid('n'), subjectType, subjectId, authorId: me.id, body: text, createdAt: nowIso() };
      s.notes.push(note);
      save(s);
      return note;
    },

    // ------------------------------------------------------------------ pipelines & deals
    async listPipelines() {
      await delay(60, 140);
      const s = load();
      principal(s);
      return s.pipelines.map((p) => ({ ...p, stages: [...p.stages].sort((a, b) => a.position - b.position) }));
    },

    async savePipeline(pipeline) {
      await delay();
      const s = load();
      const me = requireCap(s, 'pipelines.configure');
      if (!pipeline.name.trim()) throw invalid({ name: 'Pipeline name is required' });
      if (pipeline.stages.length < 2) throw invalid({ stages: 'A pipeline needs at least two stages' });
      if (pipeline.stages.some((st) => !st.label.trim())) throw invalid({ stages: 'Every stage needs a label' });
      if (!pipeline.stages.some((st) => st.outcome === 'open')) throw invalid({ stages: 'Add at least one open stage' });
      const existing = s.pipelines.find((p) => p.id === pipeline.id);
      if (existing) {
        const removed = existing.stages.filter((st) => !pipeline.stages.some((n) => n.id === st.id));
        const blocking = removed.find((st) => s.deals.some((d) => d.stageId === st.id));
        if (blocking) throw conflict(`“${blocking.label}” still contains deals. Move them to another stage before deleting it.`);
        existing.name = pipeline.name.trim();
        existing.stages = pipeline.stages.map((st, i) => ({ ...st, label: st.label.trim(), position: i }));
        audit(s, me.id, 'pipeline.updated', 'pipeline', existing.id, `Updated pipeline “${existing.name}”`);
        save(s);
        return existing;
      }
      const created = { id: uid('p'), name: pipeline.name.trim(), stages: pipeline.stages.map((st, i) => ({ ...st, id: st.id || uid('s'), position: i })) };
      s.pipelines.push(created);
      audit(s, me.id, 'pipeline.created', 'pipeline', created.id, `Created pipeline “${created.name}”`);
      save(s);
      return created;
    },

    async getBoard(pipelineId, filters) {
      await delay();
      const s = load();
      const me = principal(s);
      if (me.role === 'viewer') throw forbidden('Viewers can see reports only.');
      const pipeline = s.pipelines.find((p) => p.id === pipelineId);
      if (!pipeline) throw notFound('Pipeline not found.');
      let deals = s.deals.filter((d) => d.pipelineId === pipelineId && canAccessDeal(me, d));
      if (filters.ownerId) deals = deals.filter((d) => d.ownerId === filters.ownerId);
      return { pipeline: { ...pipeline, stages: [...pipeline.stages].sort((a, b) => a.position - b.position) }, deals };
    },

    async getDeal(id) {
      await delay(80, 200);
      const s = load();
      const me = principal(s);
      const deal = s.deals.find((d) => d.id === id);
      if (!deal || !canAccessDeal(me, deal)) throw notFound('Deal not found.');
      return deal;
    },

    async createDeal(input) {
      await delay();
      const s = load();
      const me = requireCap(s, 'deals.write');
      const parsed = createDealSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const d = parsed.data;
      if (me.role === 'rep' && d.ownerId !== me.id) throw forbidden('Reps can only create deals they own.');
      const pipeline = s.pipelines.find((p) => p.id === d.pipelineId);
      const stage = pipeline?.stages.find((st) => st.id === d.stageId);
      if (!stage) throw invalid({ stageId: 'Choose a valid stage' });
      if (stage.outcome !== 'open') throw invalid({ stageId: 'New deals start in an open stage' });
      const lead = s.leads.find((l) => l.contactId === d.contactId);
      if (!lead || !canAccessLead(me, lead)) throw invalid({ contactId: 'Choose a contact you can access' });
      const deal: Deal = {
        id: uid('d'),
        title: d.title,
        contactId: d.contactId,
        contactName: lead.name,
        company: lead.company,
        pipelineId: d.pipelineId,
        stageId: d.stageId,
        ownerId: d.ownerId,
        amountMinor: d.amountMinor,
        currency: d.currency,
        expectedCloseDate: d.expectedCloseDate,
        status: 'open',
        version: 1,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      s.deals.push(deal);
      s.history.push({ id: uid('h'), dealId: deal.id, toStageId: stage.id, actorId: me.id, dealVersion: 1, changedAt: nowIso() });
      audit(s, me.id, 'deal.created', 'deal', deal.id, `Created deal “${deal.title}”`, `/app/deals/${deal.id}`);
      save(s);
      return deal;
    },

    async updateDeal(id, patch) {
      await delay();
      const s = load();
      const me = requireCap(s, 'deals.write');
      const deal = s.deals.find((d) => d.id === id);
      if (!deal || !canAccessDeal(me, deal)) throw notFound('Deal not found.');
      if (patch.version !== deal.version) throw conflict('This deal was changed elsewhere. Reload to see the latest version.');
      const fields: Record<string, string> = {};
      if (patch.title !== undefined && !patch.title.trim()) fields.title = 'Title is required';
      if (patch.amountMinor !== undefined && (!Number.isInteger(patch.amountMinor) || patch.amountMinor < 0)) fields.amountMinor = 'Amount cannot be negative';
      if (patch.currency !== undefined && !/^[A-Z]{3}$/.test(patch.currency)) fields.currency = 'Use a 3-letter ISO currency code';
      if (Object.keys(fields).length) throw invalid(fields);
      if (patch.ownerId && patch.ownerId !== deal.ownerId && !can(me.role, 'leads.assign')) throw forbidden('Only managers can reassign deals.');
      Object.assign(deal, {
        title: patch.title?.trim() ?? deal.title,
        amountMinor: patch.amountMinor ?? deal.amountMinor,
        currency: patch.currency ?? deal.currency,
        expectedCloseDate: patch.expectedCloseDate === null ? undefined : (patch.expectedCloseDate ?? deal.expectedCloseDate),
        ownerId: patch.ownerId ?? deal.ownerId,
        version: deal.version + 1,
        updatedAt: nowIso(),
      });
      audit(s, me.id, 'deal.updated', 'deal', deal.id, `Updated deal “${deal.title}”`, `/app/deals/${deal.id}`);
      save(s);
      return deal;
    },

    async moveDeal(id, input) {
      await delay(200, 420);
      const s = load();
      const me = requireCap(s, 'deals.write');
      const parsed = moveDealSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const deal = s.deals.find((d) => d.id === id);
      if (!deal || !canAccessDeal(me, deal)) throw notFound('Deal not found.');
      // Optimistic concurrency: stale version → 409, nothing written.
      if (parsed.data.version !== deal.version) {
        throw conflict('Someone moved or edited this deal since you loaded the board. The board has been refreshed.');
      }
      const pipeline = s.pipelines.find((p) => p.id === deal.pipelineId)!;
      const to = pipeline.stages.find((st) => st.id === parsed.data.stageId);
      if (!to) throw invalid({ stageId: 'Choose a stage in this pipeline' });
      if (to.id === deal.stageId) return deal;
      const from = pipeline.stages.find((st) => st.id === deal.stageId)!;
      if (from.outcome !== 'open' && !can(me.role, 'deals.reopen')) throw forbidden('Only managers can reopen a closed deal.');
      if (to.outcome === 'lost' && !parsed.data.lossReason?.trim()) throw invalid({ lossReason: 'A loss reason is required' });
      // Single transaction: update deal + exactly one history row.
      deal.stageId = to.id;
      deal.status = to.outcome === 'open' ? 'open' : to.outcome;
      deal.lossReason = to.outcome === 'lost' ? parsed.data.lossReason!.trim() : undefined;
      deal.version += 1;
      deal.updatedAt = nowIso();
      s.history.push({ id: uid('h'), dealId: deal.id, fromStageId: from.id, toStageId: to.id, actorId: me.id, dealVersion: deal.version, changedAt: nowIso() });
      const verb = to.outcome === 'won' ? 'Marked won' : to.outcome === 'lost' ? 'Marked lost' : `Moved to ${to.label}`;
      audit(s, me.id, `deal.${to.outcome === 'open' ? 'moved' : to.outcome}`, 'deal', deal.id, `${verb}: ${deal.title}`, `/app/deals/${deal.id}`);
      if (to.outcome === 'won') {
        for (const m of s.members.filter((x) => (x.role === 'owner' || x.role === 'manager') && x.id !== me.id)) {
          notify(s, m.id, `won:${deal.id}:${deal.version}`, `${deal.title} was marked won`, `/app/deals/${deal.id}`);
        }
      }
      save(s);
      return deal;
    },

    async getDealHistory(id) {
      await delay(60, 160);
      const s = load();
      const me = principal(s);
      const deal = s.deals.find((d) => d.id === id);
      if (!deal || !canAccessDeal(me, deal)) throw notFound();
      return s.history.filter((h) => h.dealId === id).sort((a, b) => b.changedAt.localeCompare(a.changedAt));
    },

    // ------------------------------------------------------------------ follow-ups
    async listFollowUps({ scope, dealId, leadId }) {
      await delay();
      const s = load();
      const me = principal(s);
      if (me.role === 'viewer') throw forbidden('Viewers can see reports only.');
      let rows = s.followUps.filter((f) => seesAll(me) || f.assigneeId === me.id);
      if (dealId) rows = rows.filter((f) => f.dealId === dealId);
      if (leadId) rows = rows.filter((f) => f.leadId === leadId);
      const scoped = dealId || leadId ? rows : scopeFollowUps(rows, scope);
      return scoped.sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    },

    async createFollowUp(subject, input) {
      await delay();
      const s = load();
      const me = requireCap(s, 'deals.write');
      const parsed = followUpSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      if (new Date(parsed.data.dueAt) <= new Date()) throw invalid({ dueAt: 'Choose a time in the future' });
      const assignee = activeMember(s, parsed.data.assigneeId);
      if (!assignee || assignee.role === 'viewer') throw invalid({ assigneeId: 'Choose an active rep or manager' });
      if (me.role === 'rep' && assignee.id !== me.id) throw forbidden('Reps can only schedule follow-ups for themselves.');
      let label = '';
      if (subject.dealId) {
        const d = s.deals.find((x) => x.id === subject.dealId);
        if (!d || !canAccessDeal(me, d)) throw notFound();
        label = d.title;
      } else if (subject.leadId) {
        const l = s.leads.find((x) => x.id === subject.leadId);
        if (!l || !canAccessLead(me, l)) throw notFound();
        label = `${l.name}${l.company ? ' · ' + l.company : ''}`;
      } else throw invalid({ subject: 'Link the follow-up to a deal or lead' });
      const f: FollowUp = { id: uid('f'), ...subject, subjectLabel: label, assigneeId: assignee.id, dueAt: parsed.data.dueAt, note: parsed.data.note, status: 'scheduled', occurrence: 1 };
      s.followUps.push(f);
      audit(s, me.id, 'follow_up.scheduled', 'follow_up', f.id, `Scheduled follow-up for ${label}`);
      save(s);
      return f;
    },

    async updateFollowUp(id, action) {
      await delay();
      const s = load();
      const me = requireCap(s, 'deals.write');
      const f = s.followUps.find((x) => x.id === id);
      if (!f || (!seesAll(me) && f.assigneeId !== me.id)) throw notFound();
      if (f.status === 'completed' || f.status === 'cancelled') throw conflict('This follow-up is already closed.');
      if (action.type === 'complete') {
        f.status = 'completed';
        f.completedAt = nowIso();
      } else if (action.type === 'snooze') {
        f.dueAt = new Date(Math.max(Date.now(), new Date(f.dueAt).getTime()) + action.minutes * 60_000).toISOString();
        f.status = 'snoozed';
        f.occurrence += 1; // new occurrence → its own single reminder
      } else {
        if (new Date(action.dueAt) <= new Date()) throw invalid({ dueAt: 'Choose a time in the future' });
        f.dueAt = action.dueAt;
        f.status = 'scheduled';
        f.occurrence += 1;
      }
      audit(s, me.id, `follow_up.${action.type}`, 'follow_up', f.id, `${action.type === 'complete' ? 'Completed' : action.type === 'snooze' ? 'Snoozed' : 'Rescheduled'} follow-up: ${f.note ?? f.subjectLabel}`);
      save(s);
      return f;
    },

    // ------------------------------------------------------------------ reporting
    async getDashboard({ ownerId, periodDays }) {
      await delay(200, 400);
      const s = load();
      const me = requireCap(s, 'reports.view');
      const visible = s.deals.filter((d) => (me.role === 'rep' ? d.ownerId === me.id : true));
      const scoped = ownerId ? visible.filter((d) => d.ownerId === ownerId) : visible;
      const open = scoped.filter((d) => d.status === 'open');
      const since = Date.now() - periodDays * 86_400_000;
      const won = scoped.filter((d) => d.status === 'won' && new Date(d.updatedAt).getTime() >= since);
      const pipeline = s.pipelines[0];
      const fu = s.followUps.filter((f) => (me.role === 'rep' ? f.assigneeId === me.id : true) && (!ownerId || f.assigneeId === ownerId));
      const visibleIds = new Set(scoped.map((d) => d.id));
      return {
        openByCurrency: totalsByCurrency(open),
        openCount: open.length,
        wonByCurrency: totalsByCurrency(won),
        wonCount: won.length,
        overdueFollowUps: scopeFollowUps(fu, 'overdue').length,
        stageFunnel: [...pipeline.stages]
          .sort((a, b) => a.position - b.position)
          .map((st) => {
            const inStage = scoped.filter((d) => d.stageId === st.id);
            return { stageId: st.id, label: st.label, count: inStage.length, byCurrency: totalsByCurrency(inStage) };
          }),
        recent: s.activity
          .filter((a) => me.role !== 'rep' || a.actorId === me.id || (a.resourceType === 'deal' && visibleIds.has(a.resourceId)))
          .filter((a) => new Date(a.at).getTime() >= since)
          .slice(0, 8),
        generatedAt: nowIso(),
      };
    },

    // ------------------------------------------------------------------ imports
    async previewImport(fileName, csvText, mapping) {
      await delay(400, 700);
      const s = load();
      requireCap(s, 'imports.run');
      if (csvText.length > 5 * 1024 * 1024) throw invalid({ file: 'Files are limited to 5 MB' });
      if (!mapping.name) throw invalid({ mapping: 'Map a column to Contact name' });
      const table = parseCsv(csvText);
      const header = table[0] ?? [];
      const body = table.slice(1).filter((r) => r.some((c) => c.trim()));
      if (body.length === 0) throw invalid({ file: 'The file has no data rows' });
      if (body.length > 5000) throw invalid({ file: 'Imports are limited to 5,000 rows' });
      const idx = (col?: string) => (col ? header.indexOf(col) : -1);
      const existing = new Set(s.leads.map((l) => normalizeEmail(l.email)).filter(Boolean));
      const seen = new Set<string>();
      const rows = body.map((r, i) => {
        const values: Record<string, string> = {};
        for (const [field, col] of Object.entries(mapping)) values[field] = (r[idx(col)] ?? '').trim();
        const email = normalizeEmail(values.email);
        let status: 'valid' | 'duplicate' | 'invalid' = 'valid';
        let error: string | undefined;
        if (!values.name) [status, error] = ['invalid', 'Contact name is missing'];
        else if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) [status, error] = ['invalid', 'Email address is not valid'];
        else if (email && existing.has(email)) [status, error] = ['duplicate', 'A contact with this email already exists — it will not be overwritten'];
        else if (email && seen.has(email)) [status, error] = ['duplicate', 'Repeated email within this file'];
        if (email) seen.add(email);
        return { rowNumber: i + 2, values, status, error };
      });
      const preview: ImportPreview = {
        id: uid('imp'),
        fileName,
        rows,
        counts: {
          valid: rows.filter((r) => r.status === 'valid').length,
          duplicate: rows.filter((r) => r.status === 'duplicate').length,
          invalid: rows.filter((r) => r.status === 'invalid').length,
        },
      };
      s.imports[preview.id] = { preview, job: null };
      save(s);
      return preview;
    },

    async commitImport(previewId) {
      await delay();
      const s = load();
      const me = requireCap(s, 'imports.run');
      const entry = s.imports[previewId] as { preview: ImportPreview; job: ImportJob | null } | undefined;
      if (!entry) throw notFound('Import not found.');
      if (entry.job) return entry.job; // idempotent commit
      const job: ImportJob = {
        id: previewId,
        fileName: entry.preview.fileName,
        status: 'queued',
        rowCount: entry.preview.rows.length,
        processedCount: 0,
        importedCount: 0,
        errorCount: 0,
        skippedCount: 0,
        rows: entry.preview.rows.map((r) => ({ ...r, outcome: 'pending' })),
      };
      entry.job = job;
      audit(s, me.id, 'import.queued', 'import', job.id, `Queued import of ${job.rowCount} rows from ${job.fileName}`);
      save(s);
      return job;
    },

    async getImport(id) {
      await delay(250, 400);
      const s = load();
      const me = requireCap(s, 'imports.run');
      const entry = s.imports[id] as { preview: ImportPreview; job: ImportJob | null } | undefined;
      if (!entry?.job) throw notFound('Import not found.');
      const job = entry.job;
      // Simulated worker: process a chunk per poll, idempotently per row.
      if (job.status === 'queued' || job.status === 'processing') {
        job.status = 'processing';
        const chunk = job.rows.filter((r) => r.outcome === 'pending').slice(0, 4);
        for (const r of chunk) {
          if (r.status === 'valid') {
            const email = normalizeEmail(r.values.email);
            if (email && s.leads.some((l) => normalizeEmail(l.email) === email)) {
              r.outcome = 'skipped';
              r.error = 'Duplicate found at commit time';
            } else {
              s.leads.push({
                id: uid('l'),
                contactId: uid('c'),
                name: r.values.name,
                email,
                phone: r.values.phone || undefined,
                company: r.values.company || undefined,
                source: r.values.source || 'Import',
                ownerId: me.role === 'viewer' ? DEMO_USERS.manager : me.id,
                status: 'new',
                createdAt: nowIso(),
                version: 1,
              });
              r.outcome = 'imported';
            }
          } else {
            r.outcome = r.status === 'duplicate' ? 'skipped' : 'failed';
          }
        }
        job.processedCount = job.rows.filter((r) => r.outcome !== 'pending').length;
        job.importedCount = job.rows.filter((r) => r.outcome === 'imported').length;
        job.skippedCount = job.rows.filter((r) => r.outcome === 'skipped').length;
        job.errorCount = job.rows.filter((r) => r.outcome === 'failed').length;
        if (job.processedCount === job.rowCount) {
          job.status = job.importedCount === 0 ? 'failed' : job.errorCount + job.skippedCount > 0 ? 'partial' : 'completed';
          audit(s, me.id, 'import.finished', 'import', job.id, `Import finished: ${job.importedCount} imported, ${job.skippedCount} skipped, ${job.errorCount} failed`, '/app/leads');
          notify(s, me.id, `import:${job.id}`, `Import of ${job.fileName} finished (${job.status})`, '/app/imports/new');
        }
        save(s);
      }
      return job;
    },

    // ------------------------------------------------------------------ activity & notifications
    async listActivity({ actorId, cursor }) {
      await delay();
      const s = load();
      requireCap(s, 'audit.view');
      const rows = s.activity.filter((a) => !actorId || a.actorId === actorId);
      return paginate(rows, cursor, 15);
    },

    async listNotifications() {
      await delay(60, 140);
      const s = load();
      const me = principal(s);
      return s.notifications.filter((n) => n.userId === me.id);
    },

    async markNotificationRead(id) {
      const s = load();
      const me = principal(s);
      const n = s.notifications.find((x) => x.id === id && x.userId === me.id);
      if (n && !n.readAt) n.readAt = nowIso(); // idempotent
      save(s);
    },

    async markAllNotificationsRead() {
      await delay(80, 160);
      const s = load();
      const me = principal(s);
      for (const n of s.notifications) if (n.userId === me.id && !n.readAt) n.readAt = nowIso();
      save(s);
    },

    async submitContact() {
      await delay(500, 800);
    },
  };
}
