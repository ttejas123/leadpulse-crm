/**
 * Synthetic demo data. Every person, company and email here is fictional;
 * emails use the reserved example.com domain. Never replace with real records.
 */
import type { StoredTarget } from './targets';
import type {
  ActivityEvent,
  AppNotification,
  Attachment,
  AutomationRule,
  CustomFieldDef,
  EmailTemplate,
  LeadFormSettings,
  Deal,
  FollowUp,
  Lead,
  Member,
  Note,
  Pipeline,
  StageChange,
  Workspace,
} from './types';
import {
  addDays,
  scheduleDates,
  splitEvenly,
  type Installment,
  type PaymentMethod,
  type PortalLink,
  type PortalMessage,
  type SharedWorkReport,
  type WorkSchedule,
  type WorkShare,
} from '@leadpulse/contracts';

export interface DemoState {
  version: 7;
  /** Client portal links (with their tokens) and the client ↔ team conversation. */
  portalLinks: (PortalLink & { revokedAt?: string })[];
  portalMessages: PortalMessage[];
  /** Instalments on won deals (collected by the accounts team). */
  payments: Installment[];
  /** Automatic work reports (announced as notifications). */
  workSchedule: WorkSchedule;
  /** View-only report links (snapshot stored with each). */
  workShares: (WorkShare & { snapshot: SharedWorkReport; revokedAt?: string })[];
  targets: StoredTarget[];
  customFields: CustomFieldDef[];
  templates: EmailTemplate[];
  rules: AutomationRule[];
  leadForm: LeadFormSettings;
  /** Metadata only; file contents are in IndexedDB (see demoFiles.ts). */
  attachments: Attachment[];
  workspace: Workspace;
  members: Member[];
  leads: Lead[];
  notes: Note[];
  pipelines: Pipeline[];
  deals: Deal[];
  history: StageChange[];
  followUps: FollowUp[];
  activity: ActivityEvent[];
  notifications: (AppNotification & { userId: string; dedupeKey: string })[];
  imports: Record<string, unknown>;
  session: { userId: string } | null;
  userTimezones: Record<string, string>;
}

const DAY = 86_400_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const date = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

export const DEMO_USERS = {
  owner: 'u-owner',
  manager: 'u-manager',
  rep1: 'u-rep-sam',
  rep2: 'u-rep-riley',
  viewer: 'u-viewer',
  accounts: 'u-accounts',
} as const;

/** The accounts-team person added in v6 (read-only CRM access, manages payments). */
export const DEMO_ACCOUNTS_MEMBER: Member = {
  id: DEMO_USERS.accounts,
  name: 'Morgan Ellis',
  email: 'morgan@northwind.example.com',
  role: 'viewer',
  status: 'active',
  accountsTeam: true,
};

/**
 * Payment plans for won deals so the Payments page has something to show: older deals are paid in
 * full, recent ones are part-paid (a few with an overdue instalment), and the newest has no plan yet.
 * Deterministic for a given day.
 */
export function addPaymentSeed(s: DemoState) {
  const today = new Date().toISOString().slice(0, 10);
  const won = s.deals.filter((d) => d.status === 'won' && d.closedAt).sort((a, b) => a.closedAt!.localeCompare(b.closedAt!));
  const methods: PaymentMethod[] = ['bank_transfer', 'bank_transfer', 'upi', 'card', 'cheque'];
  const accounts = s.members.find((m) => m.accountsTeam)?.id ?? DEMO_USERS.owner;
  s.payments = [];
  won.forEach((d, n) => {
    if (n === won.length - 1) return; // newest win: plan not set up yet
    const closed = d.closedAt!.slice(0, 10);
    const parts = n % 3 === 0 ? 2 : n % 3 === 1 ? 3 : 4;
    const dates = scheduleDates(addDays(closed, 14), parts, 'month');
    const amounts = splitEvenly(d.amountMinor, parts);
    let skipped = false;
    amounts.forEach((amount, i) => {
      const due = dates[i];
      // Every third deal has missed its earliest past-due instalment.
      const missed = !skipped && n % 3 === 2 && due < today;
      if (missed) skipped = true;
      const paid = due < today && !missed;
      const receivedOn = paid ? (addDays(due, (n + i) % 4) > today ? today : addDays(due, (n + i) % 4)) : undefined;
      s.payments.push({
        id: `pay-${d.id}-${i + 1}`,
        dealId: d.id,
        amountMinor: amount,
        currency: d.currency,
        dueDate: due,
        status: paid ? 'received' : 'due',
        receivedOn,
        method: paid ? methods[(n + i) % methods.length] : undefined,
        reference: paid ? `INV-${1040 + n * 4 + i}` : undefined,
        createdBy: accounts,
        receivedBy: paid ? accounts : undefined,
        createdAt: d.closedAt!,
        updatedAt: receivedOn ? `${receivedOn}T10:00:00.000Z` : d.closedAt!,
      });
    });
  });
}

/** Fixed demo token so the sample portal can be opened from the docs: /portal/demo-client-portal-link-0001 */
export const DEMO_PORTAL_TOKEN = 'demo-client-portal-link-0001';

/**
 * One client with a portal link and a short conversation: an answered payment question and an
 * open question about delivery, so the Client queries inbox has something in it.
 */
export function addPortalSeed(s: DemoState) {
  s.portalLinks = [];
  s.portalMessages = [];
  const deal = [...s.deals].filter((d) => d.status === 'won' && s.payments.some((p) => p.dealId === d.id && p.status === 'due')).sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''))[0];
  if (!deal) return;
  const now = Date.now();
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
  s.portalLinks.push({ id: 'pl-1', contactId: deal.contactId, token: DEMO_PORTAL_TOKEN, createdBy: deal.ownerId, createdAt: at(24 * 9), expiresAt: new Date(now + 80 * 86_400_000).toISOString(), lastSeenAt: at(5) });
  s.portalMessages.push(
    { id: 'pm-1', contactId: deal.contactId, from: 'client', topic: 'payment', body: 'Hi, could you confirm the bank details for the next instalment? Our finance team wants to set it up this week.', createdAt: at(24 * 6), resolvedAt: at(24 * 5), resolvedBy: DEMO_USERS.accounts },
    { id: 'pm-2', contactId: deal.contactId, from: 'team', authorId: DEMO_USERS.accounts, body: 'Of course — the details are on the invoice we sent on Monday (same account as before). The next instalment is shown below with its due date.', createdAt: at(24 * 5) },
    { id: 'pm-3', contactId: deal.contactId, from: 'client', topic: 'project', body: 'When can we expect the onboarding session for the second team?', createdAt: at(5) },
  );
  s.notifications.unshift({ id: 'nt-portal-1', userId: deal.ownerId, dedupeKey: 'portal-query:pm-3', title: `Question from ${deal.contactName}: When can we expect the onboarding session…`, link: '/app/queries', createdAt: at(5) });
}

export function createSeed(): DemoState {
  const members: Member[] = [
    { id: DEMO_USERS.owner, name: 'Avery Lin', email: 'avery@northwind.example.com', role: 'owner', status: 'active' },
    { id: DEMO_USERS.manager, name: 'Jordan Pike', email: 'jordan@northwind.example.com', role: 'manager', status: 'active' },
    { id: DEMO_USERS.rep1, name: 'Sam Okafor', email: 'sam@northwind.example.com', role: 'rep', status: 'active' },
    { id: DEMO_USERS.rep2, name: 'Riley Novak', email: 'riley@northwind.example.com', role: 'rep', status: 'active' },
    { id: DEMO_USERS.viewer, name: 'Casey Moreau', email: 'casey@northwind.example.com', role: 'viewer', status: 'active' },
    { ...DEMO_ACCOUNTS_MEMBER },
  ];

  const pipeline: Pipeline = {
    id: 'p-main',
    name: 'New business',
    stages: [
      { id: 's-discovery', label: 'Discovery', position: 0, outcome: 'open' },
      { id: 's-proposal', label: 'Proposal', position: 1, outcome: 'open' },
      { id: 's-negotiation', label: 'Negotiation', position: 2, outcome: 'open' },
      { id: 's-won', label: 'Won', position: 3, outcome: 'won' },
      { id: 's-lost', label: 'Lost', position: 4, outcome: 'lost' },
    ],
  };

  const S = DEMO_USERS.rep1;
  const R = DEMO_USERS.rep2;
  const J = DEMO_USERS.manager;

  type L = [string, string, string, string, string, Lead['status'], string, number, string?];
  // name, company, slug, source, owner, status, next action, days since last contact, phone
  const leadRows: L[] = [
    ['Elena Marsh', 'Aurelia Interiors', 'aurelia', 'Referral', S, 'qualified', 'Send proposal deck', 1, '+44 20 7946 0101'],
    ['Tobias Grant', 'Meridian Yachts', 'meridian', 'Website', S, 'converted', 'Charter-desk scoping', 2],
    ['Priya Raman', 'Solace Hotels', 'solace', 'Event', R, 'contacted', 'Book discovery call', 3, '+44 20 7946 0144'],
    ['Henrik Dahl', 'Fjord Atelier', 'fjord', 'Outbound', R, 'converted', 'Showroom walkthrough', 1],
    ['Camille Arnaud', 'Maison Verre', 'maisonverre', 'Referral', S, 'new', 'Intro email', 0],
    ['Oliver Finch', 'Calder & Finch', 'calderfinch', 'Website', R, 'qualified', 'Pricing questions', 4],
    ['Nadia Haddad', 'Oakhaven Estates', 'oakhaven', 'Partner', S, 'contacted', 'Follow up on brochure', 6],
    ['Marcus Bell', 'Lumen Gallery', 'lumen', 'Event', J, 'new', 'Qualify budget', 0],
    ['Isla Moreno', 'Saffron Row', 'saffron', 'Outbound', R, 'disqualified', '', 21],
    ['Kenji Arata', 'Ardent Watchworks', 'ardent', 'Referral', S, 'converted', 'Contract review', 2],
    ['Sofia Lindqvist', 'Northlight Aviation', 'northlight', 'Website', R, 'converted', 'Security review', 5],
    ['Leo Hartmann', 'Verdant Spa Group', 'verdant', 'Partner', S, 'qualified', 'Demo for ops lead', 2],
    ['Amara Osei', 'Halcyon Wines', 'halcyon', 'Event', R, 'contacted', 'Send case study', 8],
    ['Theo Laurent', 'Belmont Tailoring', 'belmont', 'Website', S, 'new', 'Intro call', 0],
    ['Grace Whitlock', 'Cobalt Marine', 'cobalt', 'Outbound', J, 'contacted', 'Second touch', 10],
    ['Rafael Duarte', 'Silverline Concierge', 'silverline', 'Referral', R, 'converted', 'Onboarding plan', 1],
    ['Mira Kovac', 'Willow & Stone', 'willowstone', 'Website', S, 'converted', 'Negotiate term', 3],
    ['Hugo Strand', 'Ivorine Travel', 'ivorine', 'Partner', J, 'converted', 'Close plan', 2],
  ];

  const leads: Lead[] = leadRows.map((r, i) => ({
    id: `l-${i + 1}`,
    contactId: `c-${i + 1}`,
    name: r[0],
    company: r[1],
    email: `${r[0].split(' ')[0].toLowerCase()}@${r[2]}.example.com`,
    phone: r[8],
    source: r[3],
    ownerId: r[4],
    status: r[5],
    disqualifyReason: r[5] === 'disqualified' ? 'No budget this financial year' : undefined,
    nextAction: r[6] || undefined,
    lastContactAt: iso(-r[7] * DAY - 3_600_000 * (i % 5)),
    createdAt: iso(-(30 - i) * DAY),
    version: 1,
  }));

  type D = [number, string, string, number, string, number, Deal['status']?, string?];
  // lead index, title suffix, stage, amount (major), currency, close in days, status, loss reason
  const dealRows: D[] = [
    [2, 'charter desk', 's-discovery', 42_000, 'EUR', 45],
    [4, 'showroom CRM rollout', 's-proposal', 18_500, 'GBP', 21],
    [10, 'boutique network', 's-negotiation', 64_000, 'CHF', 14],
    [11, 'crew scheduling', 's-proposal', 96_000, 'USD', 30],
    [16, 'concierge desk', 's-won', 27_500, 'GBP', -3, 'won'],
    [17, 'project sales', 's-negotiation', 33_000, 'GBP', 9],
    [18, 'agency pipeline', 's-discovery', 12_800, 'EUR', 60],
    [1, 'design studio expansion', 's-proposal', 22_000, 'GBP', 28],
    [6, 'sales team seats', 's-discovery', 15_400, 'GBP', 40],
    [12, 'spa reservations', 's-lost', 9_900, 'EUR', -10, 'lost', 'Chose to delay until next year'],
    [3, 'group rollout', 's-negotiation', 58_000, 'USD', 18],
    [7, 'estate agents', 's-won', 19_750, 'GBP', -12, 'won'],
  ];

  const deals: Deal[] = dealRows.map((r, i) => {
    const lead = leads[r[0] - 1];
    const ownerId = lead.ownerId;
    if (lead.status === 'converted') lead.convertedDealId = `d-${i + 1}`;
    return {
      id: `d-${i + 1}`,
      title: `${lead.company} — ${r[1]}`,
      contactId: lead.contactId,
      contactName: lead.name,
      company: lead.company,
      leadId: lead.status === 'converted' ? lead.id : undefined,
      pipelineId: pipeline.id,
      stageId: r[2],
      ownerId,
      amountMinor: r[3] * 100,
      currency: r[4],
      expectedCloseDate: date(r[5]),
      status: r[6] ?? 'open',
      lossReason: r[7],
      version: 1,
      createdAt: iso(-(20 - i) * DAY),
      updatedAt: iso(-(i % 6) * DAY),
      closedAt: r[6] ? iso(-(i % 6) * DAY) : undefined,
    };
  });

  // Earlier closed business, so reports have a year of history to chart.
  type H = [number, string, 'won' | 'lost', number, string, number, number, string?];
  // lead index, title suffix, outcome, amount (major), currency, closed N days ago, sales cycle in days, loss reason
  const pastRows: H[] = [
    [1, 'lobby refresh', 'won', 14_200, 'GBP', 330, 41],
    [7, 'lettings team', 'won', 9_800, 'GBP', 305, 28],
    [15, 'fleet bookings', 'lost', 21_000, 'GBP', 290, 35, 'Went with an incumbent supplier'],
    [6, 'partner portal', 'won', 17_600, 'GBP', 262, 52],
    [12, 'wellness bookings', 'won', 11_300, 'EUR', 240, 30],
    [13, 'cellar club', 'lost', 7_400, 'GBP', 221, 19, 'Price too high'],
    [3, 'front desk pilot', 'won', 23_900, 'GBP', 198, 47],
    [8, 'collector CRM', 'won', 8_600, 'GBP', 176, 22],
    [14, 'bespoke orders', 'lost', 12_500, 'GBP', 160, 31, 'Price too high'],
    [5, 'trade accounts', 'won', 19_400, 'GBP', 139, 38],
    [11, 'charter ops', 'won', 41_000, 'USD', 120, 64],
    [2, 'owner relations', 'lost', 16_800, 'GBP', 101, 44, 'No decision made'],
    [10, 'dealer network', 'won', 26_300, 'GBP', 84, 36],
    [17, 'site sales', 'won', 15_750, 'GBP', 62, 29],
    [9, 'menu launch', 'lost', 6_200, 'GBP', 47, 15, 'Went with an incumbent supplier'],
    [18, 'group travel', 'won', 31_200, 'GBP', 33, 40],
    [4, 'atelier visits', 'won', 12_900, 'GBP', 18, 26],
  ];
  for (const [i, r] of pastRows.entries()) {
    const lead = leads[r[0] - 1];
    const closed = iso(-r[5] * DAY);
    deals.push({
      id: `d-h${i + 1}`,
      title: `${lead.company} — ${r[1]}`,
      contactId: lead.contactId,
      contactName: lead.name,
      company: lead.company,
      pipelineId: pipeline.id,
      stageId: r[2] === 'won' ? 's-won' : 's-lost',
      ownerId: lead.ownerId,
      amountMinor: r[3] * 100,
      currency: r[4],
      expectedCloseDate: closed.slice(0, 10),
      status: r[2],
      lossReason: r[7],
      version: 1,
      createdAt: iso(-(r[5] + r[6]) * DAY),
      updatedAt: closed,
      closedAt: closed,
    });
  }

  const history: StageChange[] = deals.map((d, i) => ({
    id: `h-${i + 1}`,
    dealId: d.id,
    fromStageId: undefined,
    toStageId: d.stageId,
    actorId: d.ownerId,
    dealVersion: 1,
    changedAt: d.createdAt,
  }));

  const now = new Date();
  const todayAt = (h: number) => {
    const t = new Date(now);
    t.setHours(h, 0, 0, 0);
    return t.toISOString();
  };

  const followUps: FollowUp[] = [
    { id: 'f-1', dealId: 'd-2', subjectLabel: deals[1].title, assigneeId: R, dueAt: iso(-1 * DAY), status: 'scheduled', note: 'Confirm showroom headcount', occurrence: 1 },
    { id: 'f-2', dealId: 'd-3', subjectLabel: deals[2].title, assigneeId: S, dueAt: iso(-2 * DAY), status: 'scheduled', note: 'Send revised commercial terms', occurrence: 1 },
    { id: 'f-3', dealId: 'd-1', subjectLabel: deals[0].title, assigneeId: S, dueAt: todayAt(23), status: 'scheduled', note: 'Share charter-season timeline', occurrence: 1 },
    { id: 'f-4', dealId: 'd-4', subjectLabel: deals[3].title, assigneeId: R, dueAt: todayAt(23), status: 'scheduled', note: 'Security questionnaire answers', occurrence: 1 },
    { id: 'f-5', dealId: 'd-6', subjectLabel: deals[5].title, assigneeId: S, dueAt: iso(2 * DAY), status: 'scheduled', note: 'Legal redlines call', occurrence: 1 },
    { id: 'f-6', leadId: 'l-3', subjectLabel: 'Priya Raman · Solace Hotels', assigneeId: R, dueAt: iso(3 * DAY), status: 'scheduled', note: 'Discovery call', occurrence: 1 },
    { id: 'f-7', dealId: 'd-11', subjectLabel: deals[10].title, assigneeId: R, dueAt: iso(5 * DAY), status: 'scheduled', note: 'Final pricing approval', occurrence: 1 },
    { id: 'f-8', dealId: 'd-5', subjectLabel: deals[4].title, assigneeId: R, dueAt: iso(-4 * DAY), status: 'completed', note: 'Kick-off booked', occurrence: 1, completedAt: iso(-4 * DAY) },
  ];

  const activity: ActivityEvent[] = [
    { id: 'a-1', actorId: R, action: 'deal.won', resourceType: 'deal', resourceId: 'd-5', summary: `Marked ${deals[4].title} as won`, link: '/app/deals/d-5', at: iso(-3 * DAY) },
    { id: 'a-2', actorId: S, action: 'deal.moved', resourceType: 'deal', resourceId: 'd-3', summary: `Moved ${deals[2].title} to Negotiation`, link: '/app/deals/d-3', at: iso(-1 * DAY) },
    { id: 'a-3', actorId: J, action: 'lead.assigned', resourceType: 'lead', resourceId: 'l-8', summary: 'Assigned Marcus Bell to Jordan Pike', link: '/app/leads/l-8', at: iso(-20 * 3_600_000) },
    { id: 'a-4', actorId: S, action: 'lead.created', resourceType: 'lead', resourceId: 'l-5', summary: 'Added lead Camille Arnaud · Maison Verre', link: '/app/leads/l-5', at: iso(-5 * 3_600_000) },
    { id: 'a-5', actorId: R, action: 'deal.lost', resourceType: 'deal', resourceId: 'd-10', summary: `Marked ${deals[9].title} as lost`, link: '/app/deals/d-10', at: iso(-10 * DAY) },
  ];

  const notes: Note[] = [
    { id: 'n-1', subjectType: 'lead', subjectId: 'l-1', authorId: S, body: 'Met at the design week reception. Wants a single view of trade enquiries across two studios.', createdAt: iso(-6 * DAY) },
    { id: 'n-2', subjectType: 'deal', subjectId: 'd-2', authorId: R, body: 'Showroom team is 9 people; decision maker is the MD. Budget confirmed for Q1.', createdAt: iso(-2 * DAY) },
  ];

  const notifications: DemoState['notifications'] = [
    { id: 'nt-1', userId: S, dedupeKey: 'f-2:1', title: 'Overdue: Send revised commercial terms', link: '/app/follow-ups?tab=overdue', createdAt: iso(-2 * DAY) },
    { id: 'nt-2', userId: R, dedupeKey: 'f-1:1', title: 'Overdue: Confirm showroom headcount', link: '/app/follow-ups?tab=overdue', createdAt: iso(-1 * DAY) },
    { id: 'nt-3', userId: DEMO_USERS.owner, dedupeKey: 'a-1', title: `${deals[4].title} was marked won`, link: '/app/deals/d-5', createdAt: iso(-3 * DAY) },
    { id: 'nt-4', userId: J, dedupeKey: 'a-1', title: `${deals[4].title} was marked won`, link: '/app/deals/d-5', createdAt: iso(-3 * DAY) },
  ];

  // Monthly targets (GBP) for the current month and the three before it.
  const targets: StoredTarget[] = [];
  const base = new Date();
  for (let back = 0; back < 4; back++) {
    const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - back, 1));
    const month = d.toISOString().slice(0, 7);
    targets.push(
      { userId: S, month, amountMinor: 25_000_00, currency: 'GBP' },
      { userId: R, month, amountMinor: 22_000_00, currency: 'GBP' },
      { userId: J, month, amountMinor: 15_000_00, currency: 'GBP' },
    );
  }

  const extras = createFeatureSeed();
  // A few custom values so the fields show something straight away.
  const industry = ['Hospitality', 'Retail', 'Real estate', 'Hospitality', 'Retail', 'Professional services'];
  leads.forEach((l, i) => {
    if (i % 3 !== 2) l.custom = { 'cf-industry': industry[i % industry.length], ...(i % 4 === 0 ? { 'cf-employees': 20 + i * 7 } : {}) };
  });
  deals.forEach((d, i) => {
    if (d.status === 'open') d.custom = { 'cf-decision': i % 2 ? 'Operations director' : 'Managing director', ...(i % 3 === 0 ? { 'cf-signed-nda': true } : {}) };
  });

  const state: DemoState = {
    version: 7,
    portalLinks: [],
    portalMessages: [],
    payments: [],
    workSchedule: DEMO_WORK_SCHEDULE,
    workShares: [],
    targets,
    ...extras,
    attachments: [],
    workspace: { id: 'w-northwind', name: 'Northwind Studio', slug: 'northwind', timezone: 'Europe/London', defaultCurrency: 'GBP' },
    members,
    leads,
    notes,
    pipelines: [pipeline],
    deals,
    history,
    followUps,
    activity,
    notifications,
    imports: {},
    session: null,
    userTimezones: {},
  };
  addWorkHistory(state);
  addPaymentSeed(state);
  addPortalSeed(state);
  return state;
}

/** The demo sends a weekly team report to owners and managers, so the feature is visible straight away. */
export const DEMO_WORK_SCHEDULE: WorkSchedule = { frequency: 'weekly', recipients: 'managers' };

/**
 * Eight weeks of fictional day-to-day activity (emails, follow-ups, status changes, deal moves,
 * notes) for the demo team, so work reports have something to show. Deterministic, weekdays only.
 * Used by the seed and by the v4 → v5 upgrade; it only adds activity entries and notes.
 */
export function addWorkHistory(s: DemoState) {
  let seed = 20261218;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const S = DEMO_USERS.rep1;
  const R = DEMO_USERS.rep2;
  const J = DEMO_USERS.manager;
  const O = DEMO_USERS.owner;
  const perDay: [string, number, number][] = [
    [S, 3, 8],
    [R, 2, 7],
    [J, 1, 4],
    [O, 0, 2],
  ];
  const subjects = ['Following up on our call', 'Proposal and next steps', 'Pricing for the next quarter', 'Case study you asked for', 'Booking a short demo', 'Quick check-in'];
  const noteBodies = [
    'Spoke with the buyer; they want pricing for two locations.',
    'Decision expected after their board meeting next week.',
    'Asked for references from a similar client.',
    'Budget confirmed, waiting on legal review.',
    'Not the right time; check back next quarter.',
    'Very positive call, sending the proposal tomorrow.',
  ];
  const followUpNotes = ['Call back about pricing', 'Send the case study', 'Confirm meeting time', 'Chase signed contract', 'Check proposal was read'];
  const stageLabels = ['Discovery', 'Proposal', 'Negotiation'];
  const events: ActivityEvent[] = [];
  const notes: Note[] = [];
  let n = 0;

  for (let back = 56; back >= 1; back--) {
    const day = new Date(Date.now() - back * DAY);
    const dow = day.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    for (const [actor, min, max] of perDay) {
      const leads = s.leads.filter((l) => l.ownerId === actor || actor === O);
      const deals = s.deals.filter((d) => d.status === 'open' && (d.ownerId === actor || actor === O || actor === J));
      if (!leads.length) continue;
      const count = min + Math.floor(rand() * (max - min + 1));
      for (let i = 0; i < count; i++) {
        const at = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 8 + Math.floor(rand() * 9), Math.floor(rand() * 60))).toISOString();
        const lead = pick(leads);
        const label = `${lead.name}${lead.company ? ' · ' + lead.company : ''}`;
        const deal = deals.length ? pick(deals) : undefined;
        const roll = rand();
        const id = `a-h${++n}`;
        if (roll < 0.3) {
          events.push({ id, actorId: actor, action: 'email.logged', resourceType: 'lead', resourceId: lead.id, summary: `Emailed ${label}: ${pick(subjects)}`, link: `/app/leads/${lead.id}`, at });
        } else if (roll < 0.45) {
          events.push({ id, actorId: actor, action: 'lead.status_changed', resourceType: 'lead', resourceId: lead.id, summary: `${lead.name}: ${pick(['new → contacted', 'contacted → qualified'])}`, link: `/app/leads/${lead.id}`, at });
        } else if (roll < 0.65) {
          events.push({ id, actorId: actor, action: 'follow_up.complete', resourceType: 'follow_up', resourceId: `f-h${n}`, summary: `Completed follow-up: ${pick(followUpNotes)}`, link: `/app/leads/${lead.id}`, at });
        } else if (roll < 0.78) {
          events.push({ id, actorId: actor, action: 'follow_up.scheduled', resourceType: 'follow_up', resourceId: `f-h${n}`, summary: `Scheduled follow-up for ${label}`, link: `/app/leads/${lead.id}`, at });
        } else if (roll < 0.82 && deal) {
          events.push({ id, actorId: actor, action: 'deal.moved', resourceType: 'deal', resourceId: deal.id, summary: `Moved ${deal.title} to ${pick(stageLabels)}`, link: `/app/deals/${deal.id}`, at });
        } else {
          const k = rand();
          const kind = k < 0.45 ? 'call' : k < 0.7 ? 'meeting' : undefined;
          notes.push({
            id: `n-h${n}`,
            subjectType: 'lead',
            subjectId: lead.id,
            authorId: actor,
            body: pick(noteBodies),
            createdAt: at,
            ...(kind ? { kind, durationMinutes: kind === 'call' ? 5 + Math.floor(rand() * 25) : 30 + Math.floor(rand() * 4) * 15 } : {}),
          });
        }
      }
    }
  }
  s.activity = [...s.activity, ...events].sort((a, b) => b.at.localeCompare(a.at));
  s.notes = [...s.notes, ...notes];
}

/** Custom fields, templates, automation rules and the website form, used by the seed and the v3 → v4 upgrade. */
export function createFeatureSeed(): Pick<DemoState, 'customFields' | 'templates' | 'rules' | 'leadForm'> {
  const now = new Date().toISOString();
  return {
    customFields: [
      { id: 'cf-industry', entity: 'lead', label: 'Industry', type: 'select', options: ['Hospitality', 'Retail', 'Real estate', 'Professional services', 'Other'], position: 0 },
      { id: 'cf-employees', entity: 'lead', label: 'Employees', type: 'number', options: [], position: 1 },
      { id: 'cf-decision', entity: 'deal', label: 'Decision maker', type: 'text', options: [], position: 0 },
      { id: 'cf-signed-nda', entity: 'deal', label: 'NDA signed', type: 'checkbox', options: [], position: 1 },
      { id: 'cf-renewal', entity: 'deal', label: 'Renewal date', type: 'date', options: [], position: 2 },
    ],
    templates: [
      {
        id: 'tpl-demo',
        name: 'Follow-up after demo',
        subject: 'Thanks for your time today, {{contact.firstName}}',
        body: 'Hi {{contact.firstName}},\n\nThank you for joining the demo today. As promised, I have attached a short summary of what we covered for {{contact.company}}.\n\nWould next Tuesday or Wednesday suit you for a follow-up call?\n\nBest regards,\n{{me.name}}\n{{workspace.name}}',
        createdBy: DEMO_USERS.manager,
        updatedAt: now,
      },
      {
        id: 'tpl-proposal',
        name: 'Proposal sent',
        subject: 'Your proposal: {{deal.title}}',
        body: 'Hi {{contact.firstName}},\n\nPlease find our proposal for {{deal.title}} ({{deal.amount}}).\n\nI am happy to walk you through it whenever suits you.\n\nKind regards,\n{{me.name}}',
        createdBy: DEMO_USERS.manager,
        updatedAt: now,
      },
      {
        id: 'tpl-intro',
        name: 'First introduction',
        subject: 'Introduction from {{workspace.name}}',
        body: 'Hi {{contact.firstName}},\n\nI hope you are well. I lead new business at {{workspace.name}} and thought it would be worth a short conversation about how we could help {{contact.company}}.\n\nWould you have 20 minutes this week?\n\nThanks,\n{{me.firstName}}',
        createdBy: DEMO_USERS.rep1,
        updatedAt: now,
      },
    ],
    rules: [
      {
        id: 'rule-proposal',
        name: 'Chase proposals after 3 days',
        enabled: true,
        trigger: { type: 'deal.stage_entered', stageId: 's-proposal' },
        action: { type: 'create_follow_up', days: 3, note: 'Check the proposal has been read' },
        runCount: 0,
        rrNext: 0,
        createdBy: DEMO_USERS.manager,
        createdAt: now,
      },
      {
        id: 'rule-form-rr',
        name: 'Share website enquiries between reps',
        enabled: true,
        trigger: { type: 'form.submitted' },
        action: { type: 'assign_round_robin', userIds: [DEMO_USERS.rep1, DEMO_USERS.rep2] },
        runCount: 0,
        rrNext: 0,
        createdBy: DEMO_USERS.manager,
        createdAt: now,
      },
      {
        id: 'rule-won',
        name: 'Tell managers about wins',
        enabled: false,
        trigger: { type: 'deal.won' },
        action: { type: 'notify', who: 'managers', message: 'Deal won — consider a thank-you call' },
        runCount: 0,
        rrNext: 0,
        createdBy: DEMO_USERS.owner,
        createdAt: now,
      },
    ],
    leadForm: {
      enabled: true,
      ownerId: DEMO_USERS.manager,
      title: 'Talk to our team',
      intro: 'Tell us a little about your business and we will get back to you within one working day.',
      thankYou: 'Thank you — we have your message and will be in touch shortly.',
      publicKey: 'demo-northwind-enquiries',
      updatedAt: now,
    },
  };
}
