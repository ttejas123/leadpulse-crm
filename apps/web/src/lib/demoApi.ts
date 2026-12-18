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
  ATTACHMENT_TYPES,
  ATTACHMENTS_PER_RECORD,
  attachmentProblem,
  can,
  companyKey,
  createDealSchema,
  fileExtension,
  MONTH_RE,
  safeFileName,
  setTargetSchema,
  summarizeCompanies,
  createLeadSchema,
  followUpSchema,
  moveDealSchema,
  signupSchema,
  totalsByCurrency,
  updateLeadSchema,
  workspaceSchema,
  zodFieldErrors,
  applyCustomPatch,
  automationDueAt,
  canMention,
  cleanCustomPatch,
  customFieldSchema,
  customFieldUpdateSchema,
  LEAD_FORM_SOURCE,
  leadFormSettingsSchema,
  MAX_CUSTOM_FIELDS,
  MAX_RULES,
  MAX_TEMPLATES,
  noteSchema,
  pickRoundRobin,
  publicSubmissionSchema,
  ruleSchema,
  rulesToRun,
  scoreLead,
  templateSchema,
  customPatchSchema,
  buildWorkReport,
  dayInZone,
  DEFAULT_WORK_SCHEDULE,
  describeRange,
  lastCompletePeriod,
  workReportLink,
  workReportQuerySchema,
  workScheduleSchema,
  workShareSchema,
  snapshotForShare,
  MAX_WORK_SHARES,
  SHARE_TOKEN_RE,
  type SharedWorkReport,
  type WorkShare,
  canManagePayments,
  matchesPaymentFilter,
  paymentListQuerySchema,
  paymentPlanSchema,
  planProblem,
  receivePaymentSchema,
  summarizePayments,
  accountsTeamSchema,
  type Installment,
  type PaymentRow,
  buildPortalView,
  clientQuerySchema,
  MAX_PORTAL_LINKS_PER_CLIENT,
  PORTAL_TOKEN_RE,
  PORTAL_TOPIC_LABEL,
  portalLinkSchema,
  portalQueryListSchema,
  teamReplySchema,
  noteListQuerySchema,
  shareNoteSchema,
  type PortalQueryRow,
  type AutomationEvent,
  type Capability,
  type Page,
} from '@leadpulse/contracts';
import type { CrmApi, FollowUpScope } from './api';
import { ApiError, conflict, forbidden, invalid, notFound } from './errors';
import { addPaymentSeed, addPortalSeed, addWorkHistory, createFeatureSeed, createSeed, DEMO_ACCOUNTS_MEMBER, DEMO_USERS, DEMO_WORK_SCHEDULE, type DemoState } from './demoSeed';
import type { ClientPortalAdmin, DealPayments } from './api';
import { parseCsv } from './csv';
import { buildReports } from './reports';
import { buildTargets } from './targets';
import { clearFiles, deleteFile, getFile, putFile, saveBlob } from './demoFiles';
import type { ActivityEvent, Attachment, Deal, FollowUp, ImportJob, ImportPreview, Lead, Member, NoteRow, Session } from './types';

const KEY = 'leadpulse.demo.v1';
const STATE_VERSION = 7;
/** Activity entries kept in the demo (work reports read them, so keep a few months). */
const MAX_ACTIVITY = 3000;
const PAGE = 10;

const uid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
/** 24-character unguessable token (18 random bytes, base64url). */
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const nowIso = () => new Date().toISOString();
const delay = (min = 120, max = 320) => new Promise((r) => setTimeout(r, min + Math.random() * (max - min)));

function load(): DemoState {
  let session: DemoState['session'] = null;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DemoState;
      if (parsed.version === STATE_VERSION) return parsed;
      const v = parsed.version as number;
      if (v === 6) {
        // v6 → v7 adds the client portal.
        const upgraded: DemoState = { ...(parsed as unknown as DemoState), portalLinks: [], portalMessages: [], version: STATE_VERSION };
        addPortalSeed(upgraded);
        localStorage.setItem(KEY, JSON.stringify(upgraded));
        return upgraded;
      }
      if (v >= 2 && v <= 5) {
        // Upgrade in place and keep the visitor's own demo records:
        // v2 → v3 adds targets and attachments; v3 → v4 adds custom fields, templates, rules and the website form;
        // v4 → v5 adds the work-report schedule and sample day-to-day activity for the team;
        // v5 → v6 adds payments on won deals and an accounts-team member.
        const v3 = v === 2 ? { ...parsed, targets: createSeed().targets, attachments: [] } : parsed;
        const v4 = v <= 3 ? { ...v3, ...createFeatureSeed() } : v3;
        const v5 = v <= 4 ? { ...v4, workSchedule: DEMO_WORK_SCHEDULE, workShares: [] } : { ...v4, workShares: v4.workShares ?? [] };
        const upgraded: DemoState = { ...v5, payments: [], portalLinks: [], portalMessages: [], version: STATE_VERSION };
        if (v <= 4) addWorkHistory(upgraded);
        if (!upgraded.members.some((m) => m.id === DEMO_ACCOUNTS_MEMBER.id)) upgraded.members.push({ ...DEMO_ACCOUNTS_MEMBER });
        addPaymentSeed(upgraded);
        addPortalSeed(upgraded);
        localStorage.setItem(KEY, JSON.stringify(upgraded));
        return upgraded;
      }
      session = parsed.session ?? null; // older demo data: reseed, but keep the visitor signed in
    }
  } catch {
    /* corrupted demo state — reseed */
  }
  const seed = createSeed();
  seed.session = session;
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
  void clearFiles();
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

/** The lead/deal must exist and be visible to the caller, else 404 (same rule as the API). */
function assertSubject(s: DemoState, me: Member, type: 'lead' | 'deal', id: string) {
  const ok = type === 'lead' ? s.leads.some((l) => l.id === id && canAccessLead(me, l)) : s.deals.some((d) => d.id === id && canAccessDeal(me, d));
  if (!ok) throw notFound();
}

function audit(s: DemoState, actorId: string, action: string, resourceType: string, resourceId: string, summary: string, link?: string) {
  const ev: ActivityEvent = { id: uid('a'), actorId, action, resourceType, resourceId, summary, link, at: nowIso() };
  s.activity.unshift(ev);
  if (s.activity.length > MAX_ACTIVITY) s.activity.length = MAX_ACTIVITY;
}

/**
 * Automatic work reports: once the last week (or month) has ended, owners and managers get a
 * notification linking to the team report, and with "everyone" each person also gets their own.
 * The dedupe key makes this idempotent, so it can safely run on every notification check.
 */
function deliverWorkReports(s: DemoState): boolean {
  const sched = s.workSchedule ?? DEFAULT_WORK_SCHEDULE;
  if (sched.frequency === 'off') return false;
  const period = lastCompletePeriod(sched.frequency, dayInZone(new Date(), s.workspace.timezone));
  const range = describeRange(period.from, period.to);
  const word = sched.frequency === 'weekly' ? 'Weekly' : 'Monthly';
  const before = s.notifications.length;
  for (const m of s.members) {
    if (m.status !== 'active' || m.role === 'viewer') continue;
    if (m.role === 'owner' || m.role === 'manager') notify(s, m.id, `work-report:${period.key}:team`, `${word} team work report for ${range} is ready`, workReportLink(period.from, period.to));
    else if (sched.recipients === 'everyone') notify(s, m.id, `work-report:${period.key}:${m.id}`, `Your ${word.toLowerCase()} work report for ${range} is ready`, workReportLink(period.from, period.to, m.id));
  }
  return s.notifications.length !== before;
}

function notify(s: DemoState, userId: string, dedupeKey: string, title: string, link?: string) {
  // Unique (user, dedupeKey): a retried send never duplicates a notification.
  if (s.notifications.some((n) => n.userId === userId && n.dedupeKey === dedupeKey)) return;
  s.notifications.unshift({ id: uid('nt'), userId, dedupeKey, title, link, createdAt: nowIso() });
}

function activeMember(s: DemoState, id: string) {
  return s.members.find((m) => m.id === id && m.status === 'active');
}

// ------------------------------------------------------------------ payments
const todayIn = (s: DemoState) => dayInZone(new Date(), s.workspace.timezone);

/** Amount as entered, for notification text (never converted). */
function amountText(minor: number, currency: string) {
  try {
    const f = new Intl.NumberFormat('en-GB', { style: 'currency', currency });
    const digits = f.resolvedOptions().maximumFractionDigits ?? 2;
    return f.format(minor / 10 ** digits);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}

/** The deal's owner sees its payments; owners, managers and the accounts team see every won deal's. */
function canSeePayments(me: Member, deal: Deal) {
  return canManagePayments(me) || (me.role !== 'viewer' && deal.ownerId === me.id);
}

function dealPayments(s: DemoState, me: Member, deal: Deal): DealPayments {
  const installments = s.payments.filter((p) => p.dealId === deal.id).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.createdAt.localeCompare(b.createdAt));
  return { installments, summary: summarizePayments(deal, installments, todayIn(s)), canManage: canManagePayments(me), dealStatus: deal.status };
}

/** Who collects the money: the accounts team, or the owners when nobody is on it. */
function accountsRecipients(s: DemoState) {
  const team = s.members.filter((m) => m.status === 'active' && m.accountsTeam);
  return (team.length ? team : s.members.filter((m) => m.status === 'active' && m.role === 'owner')).map((m) => m.id);
}

/** Overdue and due-in-3-days reminders. Deduped per instalment and due date, so safe on every check. */
function deliverPaymentReminders(s: DemoState): boolean {
  const today = todayIn(s);
  const soon = dayInZone(new Date(Date.now() + 3 * 86_400_000), s.workspace.timezone);
  const before = s.notifications.length;
  const collectors = accountsRecipients(s);
  for (const p of s.payments) {
    if (p.status !== 'due' || p.dueDate > soon) continue;
    const deal = s.deals.find((d) => d.id === p.dealId);
    if (!deal || deal.status !== 'won') continue;
    const link = `/app/payments?deal=${deal.id}`;
    const amount = amountText(p.amountMinor, p.currency);
    if (p.dueDate < today) {
      for (const id of new Set([...collectors, deal.ownerId])) notify(s, id, `payment-overdue:${p.id}:${p.dueDate}`, `Payment overdue: ${amount} from ${deal.contactName} (${deal.title})`, link);
    } else {
      for (const id of collectors) notify(s, id, `payment-due:${p.id}:${p.dueDate}`, `Payment due ${p.dueDate === today ? 'today' : 'soon'}: ${amount} from ${deal.contactName}`, link);
    }
  }
  return s.notifications.length !== before;
}

// ------------------------------------------------------------------ client portal
/** The client's details, from their lead (preferred) or newest deal. Null when no such client. */
function clientInfo(s: DemoState, contactId: string) {
  const lead = s.leads.find((l) => l.contactId === contactId);
  const deals = s.deals.filter((d) => d.contactId === contactId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!lead && !deals.length) return null;
  const managerId = lead?.ownerId ?? deals[0]?.ownerId;
  return { name: lead?.name ?? deals[0].contactName, company: lead?.company ?? deals[0]?.company, lead, deals, managerId };
}

/**
 * Who may manage a client's portal and answer their questions: anyone who can open the client's
 * lead or one of their deals, plus the accounts team for clients with a won deal (payment questions).
 */
function canAccessClient(s: DemoState, me: Member, contactId: string) {
  const c = clientInfo(s, contactId);
  if (!c) return false;
  if ((c.lead && canAccessLead(me, c.lead)) || c.deals.some((d) => canAccessDeal(me, d))) return true;
  return canManagePayments(me) && c.deals.some((d) => d.status === 'won');
}

function portalViewFor(s: DemoState, contactId: string, expiresAt: string) {
  const c = clientInfo(s, contactId)!;
  const manager = c.managerId ? s.members.find((m) => m.id === c.managerId && m.status === 'active') : undefined;
  const pipeline = (id: string) => s.pipelines.find((p) => p.id === id);
  return buildPortalView({
    workspaceName: s.workspace.name,
    contact: { name: c.name, company: c.company },
    manager: manager ? { name: manager.name, email: manager.email } : null,
    deals: c.deals.map((d) => ({
      id: d.id,
      title: d.title,
      status: d.status,
      stageLabel: pipeline(d.pipelineId)?.stages.find((st) => st.id === d.stageId)?.label ?? 'In progress',
      amountMinor: d.amountMinor,
      currency: d.currency,
      expectedCloseDate: d.expectedCloseDate,
      closedAt: d.closedAt,
    })),
    payments: s.payments.filter((p) => c.deals.some((d) => d.id === p.dealId)),
    messages: s.portalMessages.filter((m) => m.contactId === contactId),
    memberNames: Object.fromEntries(s.members.map((m) => [m.id, m.name])),
    expiresAt,
    today: todayIn(s),
  });
}

const liveLink = (l: DemoState['portalLinks'][number]) => !l.revokedAt && new Date(l.expiresAt).getTime() > Date.now();

function portalAdmin(s: DemoState, contactId: string): ClientPortalAdmin {
  const c = clientInfo(s, contactId)!;
  const links = s.portalLinks.filter((l) => l.contactId === contactId && liveLink(l)).map(({ revokedAt: _r, ...l }) => l);
  const latest = links.reduce((a, l) => (l.expiresAt > a ? l.expiresAt : a), new Date(Date.now() + 90 * 86_400_000).toISOString());
  return {
    contactId,
    clientName: c.name,
    ...(c.company ? { company: c.company } : {}),
    links,
    messages: s.portalMessages.filter((m) => m.contactId === contactId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    preview: portalViewFor(s, contactId, latest),
  };
}

function findLiveLink(s: DemoState, token: string) {
  const l = PORTAL_TOKEN_RE.test(token) ? s.portalLinks.find((x) => x.token === token) : undefined;
  if (!l || !liveLink(l) || !clientInfo(s, l.contactId)) throw notFound('This link is not available. Ask your account manager for a new one.');
  return l;
}

function findInstallment(s: DemoState, me: Member, id: string) {
  const inst = s.payments.find((p) => p.id === id);
  const deal = inst && s.deals.find((d) => d.id === inst.dealId);
  if (!inst || !deal || !canSeePayments(me, deal)) throw notFound('Payment not found.');
  if (!canManagePayments(me)) throw forbidden('Only the accounts team, managers and owners can record payments.');
  return { inst, deal };
}

/** Adds the computed score (same function as the API). */
function withScore(s: DemoState, lead: Lead): Lead {
  const noteCount = s.notes.filter((n) => n.subjectType === 'lead' && n.subjectId === lead.id).length;
  const openFollowUps = s.followUps.filter((f) => f.leadId === lead.id && (f.status === 'scheduled' || f.status === 'snoozed')).length;
  return { ...lead, score: scoreLead({ ...lead, noteCount, openFollowUps }) };
}

const subjectLabel = (lead?: Lead, deal?: Deal) => (deal ? deal.title : `${lead!.name}${lead!.company ? ' · ' + lead!.company : ''}`);
const subjectLink = (lead?: Lead, deal?: Deal) => (deal ? `/app/deals/${deal.id}` : `/app/leads/${lead!.id}`);

/**
 * Runs matching automation rules inside the same save as the change that triggered them.
 * Actions never trigger further rules, so rules cannot loop.
 */
function runAutomations(s: DemoState, events: AutomationEvent[], subject: { lead?: Lead; deal?: Deal }, actorId: string) {
  const { lead, deal } = subject;
  for (const rule of rulesToRun(s.rules, events)) {
    const a = rule.action;
    const label = subjectLabel(lead, deal);
    const link = subjectLink(lead, deal);
    let ran = false;
    if (a.type === 'assign_round_robin') {
      if (!lead) continue;
      const pick = pickRoundRobin(a.userIds, rule.rrNext, (id) => {
        const m = activeMember(s, id);
        return !!m && m.role !== 'viewer';
      });
      if (!pick) continue;
      rule.rrNext = pick.next;
      if (pick.userId !== lead.ownerId) {
        lead.ownerId = pick.userId;
        lead.version += 1;
      }
      notify(s, pick.userId, `lead-assigned:${lead.id}:${lead.version}`, `New lead assigned: ${lead.name}`, link);
      ran = true;
    } else if (a.type === 'create_follow_up') {
      const ownerId = deal?.ownerId ?? lead!.ownerId;
      const owner = activeMember(s, ownerId);
      if (!owner || owner.role === 'viewer') continue;
      s.followUps.push({
        id: uid('f'),
        ...(deal ? { dealId: deal.id } : { leadId: lead!.id }),
        subjectLabel: label,
        assigneeId: ownerId,
        dueAt: automationDueAt(a.days),
        note: a.note,
        status: 'scheduled',
        occurrence: 1,
      });
      ran = true;
    } else {
      const ownerId = deal?.ownerId ?? lead!.ownerId;
      const to = a.who === 'owner' ? [ownerId] : s.members.filter((m) => m.status === 'active' && (m.role === 'owner' || m.role === 'manager')).map((m) => m.id);
      for (const id of to) if (id !== actorId) notify(s, id, `rule:${rule.id}:${uid('e')}`, `${a.message} — ${label}`, link);
      ran = true;
    }
    if (ran) {
      rule.runCount += 1;
      rule.lastRunAt = nowIso();
      audit(s, actorId, 'automation.ran', 'automation', rule.id, `Automation “${rule.name}” ran on ${label}`, link);
    }
  }
}

/** Validates a custom-field patch against this workspace's fields for the entity. */
function customPatchFor(s: DemoState, entity: 'lead' | 'deal', raw: unknown) {
  if (raw === undefined) return undefined;
  const shape = customPatchSchema.safeParse(raw);
  if (!shape.success) throw invalid({ custom: 'Invalid custom field values' });
  const { patch, errors } = cleanCustomPatch(s.customFields.filter((f) => f.entity === entity), shape.data);
  if (Object.keys(errors).length) throw invalid(errors);
  return patch;
}

function sessionFor(s: DemoState, userId: string): Session {
  const m = s.members.find((x) => x.id === userId)!;
  return {
    user: { id: m.id, name: m.name, email: m.email, timezone: s.userTimezones[m.id] ?? s.workspace.timezone },
    workspace: s.workspace,
    role: m.role,
    mode: 'demo',
    accountsTeam: !!m.accountsTeam,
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
        'accounts@example.com': DEMO_USERS.accounts,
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
      let scored = rows.map((l) => withScore(s, l));
      if (f.score) scored = scored.filter((l) => l.score?.label === f.score);
      scored.sort((a, b) =>
        f.sort === 'score'
          ? (b.score?.score ?? -1) - (a.score?.score ?? -1) || b.createdAt.localeCompare(a.createdAt)
          : b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
      );
      return paginate(scored, f.cursor, f.limit);
    },

    async getLead(id) {
      await delay(80, 200);
      const s = load();
      const me = principal(s);
      const lead = s.leads.find((l) => l.id === id);
      // 404 rather than 403: do not disclose that another rep's record exists.
      if (!lead || !canAccessLead(me, lead)) throw notFound('Lead not found.');
      return withScore(s, lead);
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
      runAutomations(s, [{ type: 'lead.created', source: lead.source }], { lead }, me.id);
      save(s);
      return withScore(s, lead);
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
      const customPatch = customPatchFor(s, 'lead', d.custom);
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
        custom: customPatch ? applyCustomPatch(lead.custom, customPatch) : lead.custom,
        version: lead.version + 1,
      });
      if (before.ownerId !== lead.ownerId) {
        const owner = activeMember(s, lead.ownerId)!;
        audit(s, me.id, 'lead.assigned', 'lead', lead.id, `Assigned ${lead.name} to ${owner.name}`, `/app/leads/${lead.id}`);
        notify(s, lead.ownerId, `lead-assigned:${lead.id}:${lead.version}`, `Lead assigned to you: ${lead.name}`, `/app/leads/${lead.id}`);
      }
      if (before.status !== lead.status) {
        audit(s, me.id, 'lead.status_changed', 'lead', lead.id, `${lead.name}: ${before.status} → ${lead.status}`, `/app/leads/${lead.id}`);
        runAutomations(s, [{ type: 'lead.status_changed', status: lead.status }], { lead }, me.id);
      }
      save(s);
      return withScore(s, lead);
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

    async listAllNotes(query) {
      await delay(80, 180);
      const s = load();
      const me = principal(s);
      if (me.role === 'viewer') throw forbidden('Viewers can see reports only.');
      const parsed = noteListQuerySchema.safeParse(query);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const f = parsed.data;
      const term = f.q?.toLowerCase() ?? '';
      const rows: NoteRow[] = [];
      for (const n of [...s.notes].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
        if (f.kind && (n.kind ?? 'note') !== f.kind) continue;
        if (f.authorId && n.authorId !== f.authorId) continue;
        if (f.shared && !n.sharedAt) continue;
        const lead = n.subjectType === 'lead' ? s.leads.find((l) => l.id === n.subjectId) : undefined;
        const deal = n.subjectType === 'deal' ? s.deals.find((d) => d.id === n.subjectId) : undefined;
        if (lead ? !canAccessLead(me, lead) : !deal || !canAccessDeal(me, deal)) continue;
        const clientName = lead?.name ?? deal!.contactName;
        const company = lead?.company ?? deal?.company;
        const subjectLabel = deal ? deal.title : clientName;
        if (term && ![n.body, clientName, company ?? '', subjectLabel].some((t) => t.toLowerCase().includes(term))) continue;
        rows.push({
          note: n,
          contactId: (lead ?? deal)!.contactId,
          clientName,
          ...(company ? { company } : {}),
          subjectLabel,
          link: deal ? `/app/deals/${deal.id}` : `/app/leads/${lead!.id}`,
        });
      }
      return paginate(rows, f.cursor, 20);
    },

    async shareNoteWithClient(noteId, input) {
      await delay();
      const s = load();
      const me = requireCap(s, 'leads.write');
      const n = s.notes.find((x) => x.id === noteId);
      const lead = n?.subjectType === 'lead' ? s.leads.find((l) => l.id === n.subjectId) : undefined;
      const deal = n?.subjectType === 'deal' ? s.deals.find((d) => d.id === n.subjectId) : undefined;
      if (!n || (lead ? !canAccessLead(me, lead) : !deal || !canAccessDeal(me, deal))) throw notFound('Note not found.');
      const parsed = shareNoteSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const contactId = (lead ?? deal)!.contactId;
      const now = nowIso();
      s.portalMessages.push({ id: uid('pm'), contactId, from: 'team', authorId: me.id, body: parsed.data.body, createdAt: now });
      n.sharedAt = now;
      audit(s, me.id, 'note.shared', n.subjectType, n.subjectId, `Shared a note with ${lead?.name ?? deal!.contactName} in the client portal`, deal ? `/app/deals/${deal.id}` : `/app/leads/${lead!.id}`);
      save(s);
      return { note: n, contactId, hasPortalLink: s.portalLinks.some((l) => l.contactId === contactId && liveLink(l)) };
    },

    async addNote(subjectType, subjectId, body, mentions = [], extra = {}) {
      await delay();
      const s = load();
      const me = requireCap(s, 'leads.write');
      const parsed = noteSchema.safeParse({ body, mentions, ...extra });
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const lead = subjectType === 'lead' ? s.leads.find((x) => x.id === subjectId) : undefined;
      const deal = subjectType === 'deal' ? s.deals.find((x) => x.id === subjectId) : undefined;
      if (lead ? !canAccessLead(me, lead) : !deal || !canAccessDeal(me, deal)) throw notFound();
      const ownerId = (deal ?? lead)!.ownerId;
      // Each tagged person must be able to open this record, or the notification would lead nowhere.
      const tagged = [...new Set(parsed.data.mentions)].filter((id) => id !== me.id);
      for (const id of tagged) {
        const m = s.members.find((x) => x.id === id);
        if (!m || !canMention(m, ownerId)) throw invalid({ mentions: `${m?.name ?? 'That person'} can't open this ${subjectType}, so they can't be tagged.` });
      }
      const kind = parsed.data.kind;
      const minutes = kind === 'note' ? undefined : parsed.data.durationMinutes;
      const note = {
        id: uid('n'),
        subjectType,
        subjectId,
        authorId: me.id,
        body: parsed.data.body,
        createdAt: nowIso(),
        mentions: tagged,
        ...(kind !== 'note' ? { kind, ...(minutes !== undefined ? { durationMinutes: minutes } : {}) } : {}),
      };
      s.notes.push(note);
      if (kind !== 'note') {
        // A call or meeting is contact with the client: the lead (or the deal's lead) was just contacted.
        const contactLead = lead ?? (deal?.leadId ? s.leads.find((l) => l.id === deal.leadId) : undefined);
        if (contactLead) contactLead.lastContactAt = note.createdAt;
        audit(s, me.id, `${kind}.logged`, subjectType, subjectId, `Logged a ${kind}${minutes ? ` (${minutes} min)` : ''} with ${subjectLabel(lead, deal)}`, subjectLink(lead, deal));
      }
      for (const id of tagged) notify(s, id, `mention:${note.id}`, `${me.name} mentioned you on ${subjectLabel(lead, deal)}`, subjectLink(lead, deal));
      if (tagged.length) audit(s, me.id, 'note.mentioned', subjectType, subjectId, `${me.name} tagged ${tagged.length} ${tagged.length === 1 ? 'person' : 'people'} on ${subjectLabel(lead, deal)}`, subjectLink(lead, deal));
      save(s);
      return note;
    },

    async logEmail(subjectType, subjectId, email) {
      await delay();
      const s = load();
      const me = requireCap(s, 'leads.write');
      const subject = String(email.subject ?? '').trim().slice(0, 200);
      if (!subject) throw invalid({ subject: 'Add a subject line' });
      const lead = subjectType === 'lead' ? s.leads.find((x) => x.id === subjectId) : undefined;
      const deal = subjectType === 'deal' ? s.deals.find((x) => x.id === subjectId) : undefined;
      if (lead ? !canAccessLead(me, lead) : !deal || !canAccessDeal(me, deal)) throw notFound();
      const to = String(email.to ?? '').trim().slice(0, 254);
      const note = { id: uid('n'), subjectType, subjectId, authorId: me.id, body: `Email${to ? ` to ${to}` : ''}: “${subject}”`, createdAt: nowIso(), mentions: [] };
      s.notes.push(note);
      if (lead) lead.lastContactAt = nowIso();
      audit(s, me.id, 'email.logged', subjectType, subjectId, `Emailed ${subjectLabel(lead, deal)}: ${subject}`, subjectLink(lead, deal));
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
      const pays = s.payments.filter((p) => p.dealId === deal.id);
      if (pays.length && patch.currency !== undefined && patch.currency !== deal.currency) fields.currency = 'This deal has payments recorded, so its currency cannot change';
      const receivedSoFar = pays.filter((p) => p.status === 'received').reduce((a, p) => a + p.amountMinor, 0);
      if (patch.amountMinor !== undefined && patch.amountMinor < receivedSoFar) fields.amountMinor = 'Amount cannot be less than the payments already received';
      if (Object.keys(fields).length) throw invalid(fields);
      if (patch.ownerId && patch.ownerId !== deal.ownerId && !can(me.role, 'leads.assign')) throw forbidden('Only managers can reassign deals.');
      const customPatch = customPatchFor(s, 'deal', patch.custom);
      if (customPatch) deal.custom = applyCustomPatch(deal.custom, customPatch);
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
      if (from.outcome === 'won' && to.outcome !== 'won' && s.payments.some((p) => p.dealId === deal.id && p.status === 'received')) {
        throw conflict('This deal has payments received. Mark them as not received on the Payments section before reopening it.');
      }
      // Single transaction: update deal + exactly one history row.
      deal.stageId = to.id;
      deal.status = to.outcome === 'open' ? 'open' : to.outcome;
      deal.lossReason = to.outcome === 'lost' ? parsed.data.lossReason!.trim() : undefined;
      deal.version += 1;
      deal.updatedAt = nowIso();
      deal.closedAt = to.outcome === 'open' ? undefined : deal.updatedAt;
      s.history.push({ id: uid('h'), dealId: deal.id, fromStageId: from.id, toStageId: to.id, actorId: me.id, dealVersion: deal.version, changedAt: nowIso() });
      const verb = to.outcome === 'won' ? 'Marked won' : to.outcome === 'lost' ? 'Marked lost' : `Moved to ${to.label}`;
      audit(s, me.id, `deal.${to.outcome === 'open' ? 'moved' : to.outcome}`, 'deal', deal.id, `${verb}: ${deal.title}`, `/app/deals/${deal.id}`);
      if (to.outcome === 'won') {
        for (const m of s.members.filter((x) => (x.role === 'owner' || x.role === 'manager') && x.id !== me.id)) {
          notify(s, m.id, `won:${deal.id}:${deal.version}`, `${deal.title} was marked won`, `/app/deals/${deal.id}`);
        }
        // Hand-over to the accounts team: set up how the client will pay.
        for (const id of accountsRecipients(s)) {
          if (id !== me.id) notify(s, id, `won-payments:${deal.id}:${deal.version}`, `${deal.title} was won — set up the payment plan (${amountText(deal.amountMinor, deal.currency)})`, `/app/payments?deal=${deal.id}`);
        }
      }
      const events: AutomationEvent[] = [{ type: 'deal.stage_entered', stageId: to.id }];
      if (to.outcome === 'won') events.push({ type: 'deal.won' });
      if (to.outcome === 'lost') events.push({ type: 'deal.lost' });
      runAutomations(s, events, { deal }, me.id);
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
      const won = scoped.filter((d) => d.status === 'won' && new Date(d.closedAt ?? d.updatedAt).getTime() >= since);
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

    async getCalendar({ from, to, ownerId }) {
      await delay();
      const s = load();
      const me = principal(s);
      if (me.role === 'viewer') throw forbidden('Viewers can see reports only.');
      const start = new Date(from);
      const end = new Date(to);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) throw invalid({ to: 'Choose a valid date range' });
      if (end.getTime() - start.getTime() > 62 * 86_400_000) throw invalid({ to: 'The calendar range is limited to 62 days' });
      // Reps: own follow-ups and deals only. Leaders may narrow to one person.
      const who = me.role === 'rep' ? me.id : ownerId || undefined;
      const followUps = s.followUps
        .filter((f) => (seesAll(me) || f.assigneeId === me.id) && (!who || f.assigneeId === who))
        .filter((f) => f.status !== 'cancelled' && new Date(f.dueAt) >= start && new Date(f.dueAt) < end)
        .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
      const fromDay = from.slice(0, 10);
      const toDay = to.slice(0, 10);
      const closings = s.deals
        .filter((d) => canAccessDeal(me, d) && (!who || d.ownerId === who))
        .filter((d) => d.status === 'open' && d.expectedCloseDate && d.expectedCloseDate >= fromDay && d.expectedCloseDate <= toDay)
        .map((d) => ({ id: d.id, title: d.title, company: d.company, expectedCloseDate: d.expectedCloseDate!, amountMinor: d.amountMinor, currency: d.currency, ownerId: d.ownerId }))
        .sort((a, b) => a.expectedCloseDate.localeCompare(b.expectedCloseDate));
      return { followUps, closings };
    },

    // ------------------------------------------------------------------ custom fields
    async listCustomFields() {
      await delay(40, 120);
      const s = load();
      principal(s);
      return [...s.customFields].sort((a, b) => a.entity.localeCompare(b.entity) || a.position - b.position);
    },

    async createCustomField(input) {
      await delay();
      const s = load();
      const me = requireCap(s, 'workspace.configure');
      const parsed = customFieldSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const d = parsed.data;
      const same = s.customFields.filter((f) => f.entity === d.entity);
      if (same.length >= MAX_CUSTOM_FIELDS) throw invalid({ label: `Up to ${MAX_CUSTOM_FIELDS} fields per record type` });
      if (same.some((f) => f.label.toLowerCase() === d.label.toLowerCase())) throw invalid({ label: 'A field with this name already exists' });
      const field = { id: uid('cf'), entity: d.entity, label: d.label, type: d.type, options: d.type === 'select' ? d.options : [], position: same.length };
      s.customFields.push(field);
      audit(s, me.id, 'custom_field.created', 'custom_field', field.id, `Added ${d.entity} field “${d.label}”`);
      save(s);
      return field;
    },

    async updateCustomField(id, input) {
      await delay();
      const s = load();
      const me = requireCap(s, 'workspace.configure');
      const field = s.customFields.find((f) => f.id === id);
      if (!field) throw notFound('Field not found.');
      const parsed = customFieldUpdateSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const recheck = customFieldSchema.safeParse({ entity: field.entity, type: field.type, ...parsed.data });
      if (!recheck.success) throw invalid(zodFieldErrors(recheck.error));
      if (s.customFields.some((f) => f.id !== id && f.entity === field.entity && f.label.toLowerCase() === parsed.data.label.toLowerCase())) throw invalid({ label: 'A field with this name already exists' });
      field.label = parsed.data.label;
      if (field.type === 'select') field.options = parsed.data.options;
      audit(s, me.id, 'custom_field.updated', 'custom_field', id, `Updated field “${field.label}”`);
      save(s);
      return field;
    },

    async deleteCustomField(id) {
      await delay();
      const s = load();
      const me = requireCap(s, 'workspace.configure');
      const field = s.customFields.find((f) => f.id === id);
      if (!field) throw notFound('Field not found.');
      s.customFields = s.customFields.filter((f) => f.id !== id);
      s.customFields.filter((f) => f.entity === field.entity).sort((a, b) => a.position - b.position).forEach((f, i) => (f.position = i));
      audit(s, me.id, 'custom_field.deleted', 'custom_field', id, `Deleted field “${field.label}”`);
      save(s);
    },

    async moveCustomField(id, direction) {
      await delay(60, 140);
      const s = load();
      requireCap(s, 'workspace.configure');
      const field = s.customFields.find((f) => f.id === id);
      if (!field) throw notFound('Field not found.');
      const list = s.customFields.filter((f) => f.entity === field.entity).sort((a, b) => a.position - b.position);
      const i = list.indexOf(field);
      const j = i + direction;
      if (j < 0 || j >= list.length) return;
      [list[i].position, list[j].position] = [list[j].position, list[i].position];
      save(s);
    },

    // ------------------------------------------------------------------ email templates
    async listTemplates() {
      await delay(40, 120);
      const s = load();
      const me = principal(s);
      if (me.role === 'viewer') throw forbidden('Viewers can see reports only.');
      return [...s.templates].sort((a, b) => a.name.localeCompare(b.name));
    },

    async saveTemplate(id, input) {
      await delay();
      const s = load();
      const me = requireCap(s, 'templates.write');
      const parsed = templateSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      if (id) {
        const t = s.templates.find((x) => x.id === id);
        if (!t) throw notFound('Template not found.');
        if (t.createdBy !== me.id && !can(me.role, 'workspace.configure')) throw forbidden('Only the person who made this template, or a manager, can change it.');
        Object.assign(t, parsed.data, { updatedAt: nowIso() });
        audit(s, me.id, 'template.updated', 'template', t.id, `Updated email template “${t.name}”`);
        save(s);
        return t;
      }
      if (s.templates.length >= MAX_TEMPLATES) throw invalid({ name: `Up to ${MAX_TEMPLATES} templates per workspace` });
      const t = { id: uid('tpl'), ...parsed.data, createdBy: me.id, updatedAt: nowIso() };
      s.templates.push(t);
      audit(s, me.id, 'template.created', 'template', t.id, `Created email template “${t.name}”`);
      save(s);
      return t;
    },

    async deleteTemplate(id) {
      await delay();
      const s = load();
      const me = requireCap(s, 'templates.write');
      const t = s.templates.find((x) => x.id === id);
      if (!t) throw notFound('Template not found.');
      if (t.createdBy !== me.id && !can(me.role, 'workspace.configure')) throw forbidden('Only the person who made this template, or a manager, can delete it.');
      s.templates = s.templates.filter((x) => x.id !== id);
      audit(s, me.id, 'template.deleted', 'template', id, `Deleted email template “${t.name}”`);
      save(s);
    },

    // ------------------------------------------------------------------ automation rules
    async listRules() {
      await delay(40, 120);
      const s = load();
      requireCap(s, 'workspace.configure');
      return [...s.rules].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },

    async saveRule(id, input) {
      await delay();
      const s = load();
      const me = requireCap(s, 'workspace.configure');
      const parsed = ruleSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const r = parsed.data;
      if (r.trigger.type === 'deal.stage_entered') {
        const stageId = r.trigger.stageId;
        if (!s.pipelines.some((p) => p.stages.some((st) => st.id === stageId))) throw invalid({ 'trigger.stageId': 'Choose a stage that exists' });
      }
      if (r.action.type === 'assign_round_robin') {
        for (const uidv of r.action.userIds) {
          const m = activeMember(s, uidv);
          if (!m || m.role === 'viewer') throw invalid({ 'action.userIds': 'Choose active reps, managers or owners' });
        }
      }
      if (id) {
        const rule = s.rules.find((x) => x.id === id);
        if (!rule) throw notFound('Rule not found.');
        const pointerReset = JSON.stringify(rule.action) !== JSON.stringify(r.action);
        Object.assign(rule, r, pointerReset ? { rrNext: 0 } : {});
        audit(s, me.id, 'automation.updated', 'automation', id, `${r.enabled ? 'Updated' : 'Paused'} automation “${r.name}”`);
        save(s);
        return rule;
      }
      if (s.rules.length >= MAX_RULES) throw invalid({ name: `Up to ${MAX_RULES} rules per workspace` });
      const rule = { id: uid('rule'), ...r, runCount: 0, rrNext: 0, createdBy: me.id, createdAt: nowIso() };
      s.rules.push(rule);
      audit(s, me.id, 'automation.created', 'automation', rule.id, `Created automation “${r.name}”`);
      save(s);
      return rule;
    },

    async deleteRule(id) {
      await delay();
      const s = load();
      const me = requireCap(s, 'workspace.configure');
      const rule = s.rules.find((x) => x.id === id);
      if (!rule) throw notFound('Rule not found.');
      s.rules = s.rules.filter((x) => x.id !== id);
      audit(s, me.id, 'automation.deleted', 'automation', id, `Deleted automation “${rule.name}”`);
      save(s);
    },

    // ------------------------------------------------------------------ website lead form
    async getLeadForm() {
      await delay(40, 120);
      const s = load();
      requireCap(s, 'workspace.configure');
      return s.leadForm;
    },

    async saveLeadForm(input) {
      await delay();
      const s = load();
      const me = requireCap(s, 'workspace.configure');
      const parsed = leadFormSettingsSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const owner = activeMember(s, parsed.data.ownerId);
      if (!owner || owner.role === 'viewer') throw invalid({ ownerId: 'Choose an active rep, manager or owner' });
      s.leadForm = { ...s.leadForm, ...parsed.data, updatedAt: nowIso() };
      audit(s, me.id, 'lead_form.updated', 'lead_form', s.workspace.id, `${parsed.data.enabled ? 'Updated' : 'Switched off'} the website lead form`);
      save(s);
      return s.leadForm;
    },

    async rotateLeadFormKey() {
      await delay();
      const s = load();
      const me = requireCap(s, 'workspace.configure');
      s.leadForm = { ...s.leadForm, publicKey: crypto.randomUUID().replace(/-/g, '').slice(0, 24), updatedAt: nowIso() };
      audit(s, me.id, 'lead_form.key_rotated', 'lead_form', s.workspace.id, 'Created a new website form link; the old link stopped working');
      save(s);
      return s.leadForm;
    },

    async getPublicForm(key) {
      await delay(60, 160);
      const s = load();
      if (!s.leadForm.enabled || key !== s.leadForm.publicKey) throw notFound('This form is not available.');
      return { title: s.leadForm.title, intro: s.leadForm.intro, thankYou: s.leadForm.thankYou };
    },

    async submitPublicForm(key, input) {
      await delay(200, 400);
      const s = load();
      const form = s.leadForm;
      if (!form.enabled || key !== form.publicKey) throw notFound('This form is not available.');
      const parsed = publicSubmissionSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const d = parsed.data;
      if (d.website) return; // honeypot filled: looks like a bot, accept silently and store nothing
      const SYSTEM = 'website-form';
      const message = d.message ? `Website enquiry:\n${d.message}` : 'Sent the website enquiry form.';
      const existing = s.leads.find((l) => normalizeEmail(l.email) === d.email);
      if (existing) {
        // Same answer either way, so the form never reveals who is already a contact.
        s.notes.push({ id: uid('n'), subjectType: 'lead', subjectId: existing.id, authorId: SYSTEM, body: message, createdAt: nowIso(), mentions: [] });
        notify(s, existing.ownerId, `form:${existing.id}:${uid('e')}`, `${existing.name} sent the website form again`, `/app/leads/${existing.id}`);
        audit(s, SYSTEM, 'lead_form.submitted', 'lead', existing.id, `Website form from an existing contact: ${existing.name}`, `/app/leads/${existing.id}`);
        save(s);
        return;
      }
      const fallback = s.members.find((m) => m.role === 'owner' && m.status === 'active')!;
      const owner = activeMember(s, form.ownerId);
      const lead: Lead = {
        id: uid('l'),
        contactId: uid('c'),
        name: d.name,
        email: d.email,
        phone: d.phone || undefined,
        company: d.company || undefined,
        source: LEAD_FORM_SOURCE,
        ownerId: owner && owner.role !== 'viewer' ? owner.id : fallback.id,
        status: 'new',
        createdAt: nowIso(),
        version: 1,
      };
      s.leads.push(lead);
      s.notes.push({ id: uid('n'), subjectType: 'lead', subjectId: lead.id, authorId: SYSTEM, body: message, createdAt: nowIso(), mentions: [] });
      audit(s, SYSTEM, 'lead.created', 'lead', lead.id, `New lead from the website form: ${lead.name}${lead.company ? ' · ' + lead.company : ''}`, `/app/leads/${lead.id}`);
      runAutomations(s, [{ type: 'form.submitted' }, { type: 'lead.created', source: LEAD_FORM_SOURCE }], { lead }, SYSTEM);
      notify(s, lead.ownerId, `lead-assigned:${lead.id}:${lead.version}`, `New website enquiry: ${lead.name}`, `/app/leads/${lead.id}`);
      save(s);
    },

    // ------------------------------------------------------------------ sales targets
    async getTargets(month) {
      await delay();
      const s = load();
      const me = requireCap(s, 'reports.view');
      if (!MONTH_RE.test(month)) throw invalid({ month: 'Use the format YYYY-MM' });
      return buildTargets({
        month,
        members: s.members,
        targets: s.targets,
        deals: s.deals,
        defaultCurrency: s.workspace.defaultCurrency,
        timezone: s.workspace.timezone,
        onlyUserId: me.role === 'rep' ? me.id : undefined,
      });
    },

    async setTarget(input) {
      await delay();
      const s = load();
      const me = requireCap(s, 'targets.manage');
      const parsed = setTargetSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const { userId, month, amountMinor } = parsed.data;
      const member = activeMember(s, userId);
      if (!member || member.role === 'viewer') throw invalid({ userId: 'Targets can be set for active reps, managers and owners' });
      const i = s.targets.findIndex((t) => t.userId === userId && t.month === month);
      if (!amountMinor) {
        if (i >= 0) s.targets.splice(i, 1);
      } else if (i >= 0) {
        s.targets[i] = { ...s.targets[i], amountMinor };
      } else {
        s.targets.push({ userId, month, amountMinor, currency: s.workspace.defaultCurrency });
      }
      audit(s, me.id, 'target.set', 'member', userId, amountMinor ? `Set ${member.name}'s target for ${month}` : `Removed ${member.name}'s target for ${month}`);
      save(s);
    },

    // ------------------------------------------------------------------ attachments
    async listAttachments(subjectType, subjectId) {
      await delay(60, 160);
      const s = load();
      const me = principal(s);
      assertSubject(s, me, subjectType, subjectId);
      return s.attachments
        .filter((a) => a.subjectType === subjectType && a.subjectId === subjectId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async uploadAttachment(subjectType, subjectId, file) {
      await delay(200, 500);
      const s = load();
      const me = requireCap(s, 'deals.write');
      assertSubject(s, me, subjectType, subjectId);
      const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
      const problem = attachmentProblem(file.name, file.size, head);
      if (problem) throw invalid({ file: problem });
      if (s.attachments.filter((a) => a.subjectType === subjectType && a.subjectId === subjectId).length >= ATTACHMENTS_PER_RECORD) {
        throw invalid({ file: `Each record can hold up to ${ATTACHMENTS_PER_RECORD} files. Delete one first.` });
      }
      const fileName = safeFileName(file.name);
      const a: Attachment = {
        id: uid('att'),
        subjectType,
        subjectId,
        fileName,
        contentType: ATTACHMENT_TYPES[fileExtension(fileName)],
        sizeBytes: file.size,
        uploadedBy: me.id,
        createdAt: nowIso(),
      };
      await putFile(a.id, file);
      const fresh = load(); // re-read: the upload awaited, another tab may have written meanwhile
      fresh.attachments.push(a);
      audit(fresh, me.id, 'attachment.added', subjectType, subjectId, `Attached ${fileName}`, `/app/${subjectType}s/${subjectId}`);
      save(fresh);
      return a;
    },

    async downloadAttachment(attachment) {
      const s = load();
      const me = principal(s);
      const a = s.attachments.find((x) => x.id === attachment.id);
      if (!a) throw notFound('File not found.');
      assertSubject(s, me, a.subjectType, a.subjectId);
      const blob = await getFile(a.id);
      if (!blob) throw notFound('This file is no longer stored in this browser.');
      saveBlob(new Blob([blob], { type: a.contentType }), a.fileName);
    },

    async deleteAttachment(id) {
      await delay();
      const s = load();
      const me = requireCap(s, 'deals.write');
      const a = s.attachments.find((x) => x.id === id);
      if (!a) throw notFound('File not found.');
      assertSubject(s, me, a.subjectType, a.subjectId);
      if (a.uploadedBy !== me.id && !seesAll(me)) throw forbidden('Only the person who uploaded a file, or a manager, can delete it.');
      s.attachments = s.attachments.filter((x) => x.id !== id);
      audit(s, me.id, 'attachment.deleted', a.subjectType, a.subjectId, `Deleted ${a.fileName}`, `/app/${a.subjectType}s/${a.subjectId}`);
      save(s);
      await deleteFile(id);
    },

    async listCompanies(q) {
      await delay();
      const s = load();
      const me = principal(s);
      if (me.role === 'viewer') throw forbidden('Viewers can see reports only.');
      const all = summarizeCompanies(
        s.leads.filter((l) => canAccessLead(me, l)),
        s.deals.filter((d) => canAccessDeal(me, d)),
      );
      const term = companyKey(q);
      return term ? all.filter((c) => companyKey(c.name).includes(term)) : all;
    },

    async getCompany(name) {
      await delay();
      const s = load();
      const me = principal(s);
      if (me.role === 'viewer') throw forbidden('Viewers can see reports only.');
      const key = companyKey(name);
      const leads = s.leads.filter((l) => canAccessLead(me, l) && key && companyKey(l.company) === key);
      const deals = s.deals.filter((d) => canAccessDeal(me, d) && key && companyKey(d.company) === key);
      const [summary] = summarizeCompanies(leads, deals);
      if (!summary) throw notFound('Company not found.');
      return {
        summary,
        leads: [...leads].sort((a, b) => a.name.localeCompare(b.name)),
        deals: [...deals].sort((a, b) => (a.status === b.status ? b.updatedAt.localeCompare(a.updatedAt) : a.status === 'open' ? -1 : b.status === 'open' ? 1 : 0)),
      };
    },

    async getReports({ currency, months, ownerId }) {
      await delay(200, 400);
      const s = load();
      const me = requireCap(s, 'reports.view');
      if (![3, 6, 12].includes(months)) throw invalid({ months: 'Choose 3, 6 or 12 months' });
      // Same scoping as the dashboard: reps report on their own deals; the owner filter is for leaders and viewers.
      let deals = s.deals.filter((d) => (me.role === 'rep' ? d.ownerId === me.id : true));
      if (ownerId && me.role !== 'rep') deals = deals.filter((d) => d.ownerId === ownerId);
      return buildReports(deals, s.members, { currency, months, defaultCurrency: s.workspace.defaultCurrency });
    },

    async getWorkReport({ from, to, userId }) {
      await delay(200, 400);
      const s = load();
      const me = requireCap(s, 'reports.view');
      const parsed = workReportQuerySchema.safeParse({ from, to, userId });
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      // Reps see only their own work. Leaders and viewers see the team; viewers get numbers only,
      // because the activity list names records they are not allowed to open.
      const userIds = me.role === 'rep' ? [me.id] : userId ? [userId] : undefined;
      return buildWorkReport(
        { members: s.members, events: s.activity, notes: s.notes, followUps: s.followUps, deals: s.deals },
        { from, to, timezone: s.workspace.timezone, userIds, includeRecent: me.role !== 'viewer' },
      );
    },

    async getWorkSchedule() {
      await delay(60, 140);
      const s = load();
      requireCap(s, 'reports.view');
      return s.workSchedule ?? DEFAULT_WORK_SCHEDULE;
    },

    async saveWorkSchedule(schedule) {
      await delay();
      const s = load();
      const me = requireCap(s, 'workspace.configure');
      const parsed = workScheduleSchema.safeParse(schedule);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      s.workSchedule = parsed.data;
      audit(
        s,
        me.id,
        'work_report.schedule_updated',
        'workspace',
        s.workspace.id,
        parsed.data.frequency === 'off' ? 'Turned off automatic work reports' : `Automatic work reports: ${parsed.data.frequency}, to ${parsed.data.recipients === 'everyone' ? 'everyone' : 'owners and managers'}`,
      );
      save(s);
      return s.workSchedule;
    },

    async listWorkShares() {
      await delay(60, 140);
      const s = load();
      requireCap(s, 'workspace.configure');
      const now = Date.now();
      return (s.workShares ?? [])
        .filter((x) => !x.revokedAt && new Date(x.expiresAt).getTime() > now)
        .map(({ snapshot: _snapshot, revokedAt: _revoked, ...share }) => share)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async createWorkShare(input) {
      await delay();
      const s = load();
      const me = requireCap(s, 'workspace.configure');
      const parsed = workShareSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const d = parsed.data;
      s.workShares ??= [];
      const now = new Date();
      const live = s.workShares.filter((x) => !x.revokedAt && new Date(x.expiresAt) > now);
      if (live.length >= MAX_WORK_SHARES) throw invalid({ from: `Up to ${MAX_WORK_SHARES} active links. Switch some off first.` });
      const person = d.userId ? s.members.find((m) => m.id === d.userId) : undefined;
      if (d.userId && !person) throw invalid({ userId: 'Choose a team member' });
      const report = buildWorkReport(
        { members: s.members, events: s.activity, notes: s.notes, followUps: s.followUps, deals: s.deals },
        { from: d.from, to: d.to, timezone: s.workspace.timezone, userIds: d.userId ? [d.userId] : undefined, now },
      );
      const expiresAt = new Date(now.getTime() + d.expiresInDays * 86_400_000).toISOString();
      const share: WorkShare = {
        id: uid('sh'),
        token: randomToken(),
        from: d.from,
        to: d.to,
        ...(person ? { userId: person.id, personName: person.name } : {}),
        includeActivity: d.includeActivity,
        createdBy: me.id,
        createdAt: now.toISOString(),
        expiresAt,
      };
      const snapshot: SharedWorkReport = {
        workspaceName: s.workspace.name,
        from: d.from,
        to: d.to,
        ...(person ? { personName: person.name } : {}),
        includeActivity: d.includeActivity,
        createdAt: share.createdAt,
        expiresAt,
        report: snapshotForShare(report, d.includeActivity),
      };
      s.workShares.push({ ...share, snapshot });
      audit(s, me.id, 'work_report.shared', 'workspace', share.id, `Created a view-only link to the work report for ${describeRange(d.from, d.to)}${person ? ` (${person.name})` : ''}`);
      save(s);
      return share;
    },

    async revokeWorkShare(id) {
      await delay();
      const s = load();
      const me = requireCap(s, 'workspace.configure');
      const share = (s.workShares ?? []).find((x) => x.id === id && !x.revokedAt);
      if (!share) throw notFound('Link not found.');
      share.revokedAt = nowIso();
      audit(s, me.id, 'work_report.share_revoked', 'workspace', id, `Switched off a work report link for ${describeRange(share.from, share.to)}`);
      save(s);
    },

    async getSharedReport(token) {
      await delay(120, 260);
      const s = load();
      // Same answer for unknown, switched-off and expired links.
      const share = SHARE_TOKEN_RE.test(token) ? (s.workShares ?? []).find((x) => x.token === token) : undefined;
      if (!share || share.revokedAt || new Date(share.expiresAt).getTime() <= Date.now()) throw notFound('This link is not available.');
      return share.snapshot;
    },

    // ------------------------------------------------------------------ payments
    async getDealPayments(dealId) {
      await delay(80, 180);
      const s = load();
      const me = principal(s);
      const deal = s.deals.find((d) => d.id === dealId);
      if (!deal || !canSeePayments(me, deal)) throw notFound('Deal not found.');
      return dealPayments(s, me, deal);
    },

    async saveDealPaymentPlan(dealId, input) {
      await delay();
      const s = load();
      const me = principal(s);
      const deal = s.deals.find((d) => d.id === dealId);
      if (!deal || !canSeePayments(me, deal)) throw notFound('Deal not found.');
      if (!canManagePayments(me)) throw forbidden('Only the accounts team, managers and owners can set up payments.');
      if (deal.status !== 'won') throw conflict('Payments can be set up once the deal is won.');
      const parsed = paymentPlanSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const mine = s.payments.filter((p) => p.dealId === dealId);
      const received = mine.filter((p) => p.status === 'received');
      const problem = planProblem(deal.amountMinor, received.reduce((a, p) => a + p.amountMinor, 0), parsed.data.installments);
      if (problem) throw invalid({ installments: problem });
      const now = nowIso();
      const plan: Installment[] = parsed.data.installments.map((i) => ({
        id: uid('pay'),
        dealId,
        amountMinor: i.amountMinor,
        currency: deal.currency,
        dueDate: i.dueDate,
        status: 'due',
        note: i.note || undefined,
        createdBy: me.id,
        createdAt: now,
        updatedAt: now,
      }));
      s.payments = [...s.payments.filter((p) => p.dealId !== dealId || p.status === 'received'), ...plan];
      audit(s, me.id, 'payment.plan_saved', 'deal', deal.id, `Set a payment plan of ${plan.length} instalment${plan.length === 1 ? '' : 's'} for ${deal.title}`, `/app/deals/${deal.id}`);
      save(s);
      return dealPayments(s, me, deal);
    },

    async receivePayment(id, input) {
      await delay();
      const s = load();
      const me = principal(s);
      const { inst, deal } = findInstallment(s, me, id);
      const parsed = receivePaymentSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const r = parsed.data;
      if (inst.status === 'received') throw conflict('This instalment is already marked as received.');
      if (r.receivedOn > todayIn(s)) throw invalid({ receivedOn: 'The date received cannot be in the future' });
      const amount = r.amountMinor ?? inst.amountMinor;
      if (amount > inst.amountMinor) throw invalid({ amountMinor: 'More than this instalment. Change the plan first if the client paid extra.' });
      const now = nowIso();
      if (amount < inst.amountMinor) {
        // Part payment: the rest stays due on the same date.
        s.payments.push({ ...inst, id: uid('pay'), amountMinor: inst.amountMinor - amount, createdBy: me.id, createdAt: now, updatedAt: now });
      }
      Object.assign(inst, { amountMinor: amount, status: 'received', receivedOn: r.receivedOn, method: r.method, reference: r.reference || undefined, receivedBy: me.id, updatedAt: now });
      const text = amountText(amount, inst.currency);
      audit(s, me.id, 'payment.received', 'deal', deal.id, `Recorded ${text} received for ${deal.title}`, `/app/deals/${deal.id}`);
      if (deal.ownerId !== me.id) notify(s, deal.ownerId, `payment-received:${inst.id}`, `Payment received: ${text} from ${deal.contactName} (${deal.title})`, `/app/deals/${deal.id}`);
      const after = dealPayments(s, me, deal);
      if (after.summary.state === 'paid') {
        for (const m of s.members.filter((x) => x.status === 'active' && (x.role === 'owner' || x.role === 'manager' || x.id === deal.ownerId) && x.id !== me.id)) {
          notify(s, m.id, `payment-paid:${deal.id}`, `${deal.title} is paid in full`, `/app/deals/${deal.id}`);
        }
      }
      save(s);
      return after;
    },

    async undoPayment(id) {
      await delay();
      const s = load();
      const me = principal(s);
      const { inst, deal } = findInstallment(s, me, id);
      if (inst.status !== 'received') throw conflict('This instalment is not marked as received.');
      Object.assign(inst, { status: 'due', receivedOn: undefined, method: undefined, reference: undefined, receivedBy: undefined, updatedAt: nowIso() });
      audit(s, me.id, 'payment.undone', 'deal', deal.id, `Marked ${amountText(inst.amountMinor, inst.currency)} as not received for ${deal.title}`, `/app/deals/${deal.id}`);
      save(s);
      return dealPayments(s, me, deal);
    },

    async listPayments(filter) {
      await delay(100, 220);
      const s = load();
      const me = principal(s);
      if (!canManagePayments(me) && me.role === 'viewer') throw forbidden('Payments are for the accounts team.');
      const f = paymentListQuerySchema.parse({ status: filter });
      const today = todayIn(s);
      const order = { overdue: 0, due_soon: 1, not_planned: 2, on_track: 3, paid: 4 } as const;
      const rows: PaymentRow[] = s.deals
        .filter((d) => d.status === 'won' && canSeePayments(me, d))
        .map((d) => ({
          deal: { id: d.id, title: d.title, contactName: d.contactName, company: d.company, ownerId: d.ownerId, amountMinor: d.amountMinor, currency: d.currency, closedAt: d.closedAt },
          summary: summarizePayments(d, s.payments.filter((p) => p.dealId === d.id), today),
        }))
        .filter((r) => matchesPaymentFilter(r.summary, f.status));
      return rows.sort(
        (a, b) =>
          order[a.summary.state] - order[b.summary.state] ||
          (a.summary.nextDue?.dueDate ?? '9999').localeCompare(b.summary.nextDue?.dueDate ?? '9999') ||
          (b.deal.closedAt ?? '').localeCompare(a.deal.closedAt ?? ''),
      );
    },

    // ------------------------------------------------------------------ client portal
    async getClientPortal(contactId) {
      await delay(80, 180);
      const s = load();
      const me = principal(s);
      if (!canAccessClient(s, me, contactId)) throw notFound('Client not found.');
      return portalAdmin(s, contactId);
    },

    async createPortalLink(contactId, input) {
      await delay();
      const s = load();
      const me = principal(s);
      if (!canAccessClient(s, me, contactId)) throw notFound('Client not found.');
      const parsed = portalLinkSchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      if (s.portalLinks.filter((l) => l.contactId === contactId && liveLink(l)).length >= MAX_PORTAL_LINKS_PER_CLIENT) {
        throw invalid({ expiresInDays: `Up to ${MAX_PORTAL_LINKS_PER_CLIENT} active links per client. Switch one off first.` });
      }
      const link = { id: uid('pl'), contactId, token: randomToken(), createdBy: me.id, createdAt: nowIso(), expiresAt: new Date(Date.now() + parsed.data.expiresInDays * 86_400_000).toISOString() };
      s.portalLinks.push(link);
      const c = clientInfo(s, contactId)!;
      audit(s, me.id, 'portal.link_created', 'client', contactId, `Created a client portal link for ${c.name}`, c.lead ? `/app/leads/${c.lead.id}` : undefined);
      save(s);
      return link;
    },

    async revokePortalLink(id) {
      await delay();
      const s = load();
      const me = principal(s);
      const l = s.portalLinks.find((x) => x.id === id && !x.revokedAt);
      if (!l || !canAccessClient(s, me, l.contactId)) throw notFound('Link not found.');
      l.revokedAt = nowIso();
      audit(s, me.id, 'portal.link_revoked', 'client', l.contactId, `Switched off a client portal link for ${clientInfo(s, l.contactId)?.name ?? 'a client'}`);
      save(s);
    },

    async replyToClient(contactId, input) {
      await delay();
      const s = load();
      const me = principal(s);
      if (!canAccessClient(s, me, contactId)) throw notFound('Client not found.');
      const parsed = teamReplySchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const now = nowIso();
      s.portalMessages.push({ id: uid('pm'), contactId, from: 'team', authorId: me.id, body: parsed.data.body, createdAt: now });
      if (parsed.data.resolve) {
        for (const m of s.portalMessages) if (m.contactId === contactId && m.from === 'client' && !m.resolvedAt) Object.assign(m, { resolvedAt: now, resolvedBy: me.id });
      }
      audit(s, me.id, 'portal.replied', 'client', contactId, `Replied to ${clientInfo(s, contactId)!.name} in the client portal`);
      save(s);
      return portalAdmin(s, contactId);
    },

    async setQueryResolved(messageId, resolved) {
      await delay();
      const s = load();
      const me = principal(s);
      const m = s.portalMessages.find((x) => x.id === messageId && x.from === 'client');
      if (!m || !canAccessClient(s, me, m.contactId)) throw notFound('Question not found.');
      if (resolved) Object.assign(m, { resolvedAt: m.resolvedAt ?? nowIso(), resolvedBy: m.resolvedBy ?? me.id });
      else {
        delete m.resolvedAt;
        delete m.resolvedBy;
      }
      save(s);
      return portalAdmin(s, m.contactId);
    },

    async listClientQueries(filter) {
      await delay(80, 180);
      const s = load();
      const me = principal(s);
      if (me.role === 'viewer' && !canManagePayments(me)) throw forbidden('Viewers can see reports only.');
      const f = portalQueryListSchema.parse({ status: filter });
      const rows: PortalQueryRow[] = [];
      for (const m of s.portalMessages) {
        if (m.from !== 'client') continue;
        if (f.status === 'open' && m.resolvedAt) continue;
        if (f.status === 'resolved' && !m.resolvedAt) continue;
        if (!canAccessClient(s, me, m.contactId)) continue;
        const c = clientInfo(s, m.contactId)!;
        rows.push({ message: m, contactId: m.contactId, clientName: c.name, ...(c.company ? { company: c.company } : {}), managerId: c.managerId, leadId: c.lead?.id, dealId: c.deals[0]?.id });
      }
      // Open questions oldest first (answer in order); otherwise newest first.
      return rows.sort((a, b) => (f.status === 'open' ? a.message.createdAt.localeCompare(b.message.createdAt) : b.message.createdAt.localeCompare(a.message.createdAt)));
    },

    async openPortal(token) {
      await delay(120, 260);
      const s = load();
      const l = findLiveLink(s, token);
      l.lastSeenAt = nowIso();
      save(s);
      return portalViewFor(s, l.contactId, l.expiresAt);
    },

    async askFromPortal(token, input) {
      await delay(200, 400);
      const s = load();
      const l = findLiveLink(s, token);
      const parsed = clientQuerySchema.safeParse(input);
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const hourAgo = Date.now() - 3_600_000;
      if (s.portalMessages.filter((m) => m.contactId === l.contactId && m.from === 'client' && new Date(m.createdAt).getTime() > hourAgo).length >= 10) {
        throw new ApiError(429, 'RATE_LIMITED', 'You have sent a lot of messages in the last hour. Please wait a little before sending another.');
      }
      const msg = { id: uid('pm'), contactId: l.contactId, from: 'client' as const, topic: parsed.data.topic, body: parsed.data.body, createdAt: nowIso() };
      s.portalMessages.push(msg);
      const c = clientInfo(s, l.contactId)!;
      // The account manager and anyone who owns their deals; the accounts team for payment questions.
      const to = new Set<string>([c.managerId, ...c.deals.filter((d) => d.status !== 'lost').map((d) => d.ownerId)].filter((x): x is string => !!x && !!activeMember(s, x)));
      if (parsed.data.topic === 'payment') for (const id of accountsRecipients(s)) to.add(id);
      if (!to.size) for (const m of s.members) if (m.status === 'active' && m.role === 'owner') to.add(m.id);
      const preview = parsed.data.body.length > 60 ? `${parsed.data.body.slice(0, 57)}…` : parsed.data.body;
      for (const id of to) notify(s, id, `portal-query:${msg.id}`, `${PORTAL_TOPIC_LABEL[parsed.data.topic]} from ${c.name}: ${preview}`, '/app/queries');
      audit(s, 'client-portal', 'portal.query', 'client', l.contactId, `${c.name} asked a question in the client portal`, '/app/queries');
      save(s);
      return portalViewFor(s, l.contactId, l.expiresAt);
    },

    async setAccountsTeam(userId, accountsTeam) {
      await delay();
      const s = load();
      const me = requireCap(s, 'members.manage');
      const parsed = accountsTeamSchema.safeParse({ accountsTeam });
      if (!parsed.success) throw invalid(zodFieldErrors(parsed.error));
      const m = s.members.find((x) => x.id === userId && x.status !== 'deactivated');
      if (!m) throw notFound();
      m.accountsTeam = parsed.data.accountsTeam;
      audit(s, me.id, 'member.accounts_team', 'member', m.id, `${parsed.data.accountsTeam ? 'Added' : 'Removed'} ${m.name} ${parsed.data.accountsTeam ? 'to' : 'from'} the accounts team`);
      save(s);
      return m;
    },

    async search(q) {
      await delay(60, 160);
      const s = load();
      const me = principal(s);
      const term = q.trim().toLowerCase();
      if (me.role === 'viewer' || term.length < 2) return { leads: [], deals: [] };
      const hit = (...vals: (string | undefined)[]) => vals.some((v) => v?.toLowerCase().includes(term));
      return {
        leads: s.leads
          .filter((l) => canAccessLead(me, l) && hit(l.name, l.company, l.email, l.phone))
          .slice(0, 6)
          .map((l) => ({ id: l.id, name: l.name, company: l.company, status: l.status })),
        deals: s.deals
          .filter((d) => canAccessDeal(me, d) && hit(d.title, d.company, d.contactName))
          .slice(0, 6)
          .map((d) => ({ id: d.id, title: d.title, company: d.company, status: d.status, amountMinor: d.amountMinor, currency: d.currency })),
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
      const a = deliverWorkReports(s);
      const b = deliverPaymentReminders(s);
      if (a || b) save(s);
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
