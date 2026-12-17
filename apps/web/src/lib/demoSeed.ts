/**
 * Synthetic demo data. Every person, company and email here is fictional;
 * emails use the reserved example.com domain. Never replace with real records.
 */
import type {
  ActivityEvent,
  AppNotification,
  Deal,
  FollowUp,
  Lead,
  Member,
  Note,
  Pipeline,
  StageChange,
  Workspace,
} from './types';

export interface DemoState {
  version: 1;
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
} as const;

export function createSeed(): DemoState {
  const members: Member[] = [
    { id: DEMO_USERS.owner, name: 'Avery Lin', email: 'avery@northwind.example.com', role: 'owner', status: 'active' },
    { id: DEMO_USERS.manager, name: 'Jordan Pike', email: 'jordan@northwind.example.com', role: 'manager', status: 'active' },
    { id: DEMO_USERS.rep1, name: 'Sam Okafor', email: 'sam@northwind.example.com', role: 'rep', status: 'active' },
    { id: DEMO_USERS.rep2, name: 'Riley Novak', email: 'riley@northwind.example.com', role: 'rep', status: 'active' },
    { id: DEMO_USERS.viewer, name: 'Casey Moreau', email: 'casey@northwind.example.com', role: 'viewer', status: 'active' },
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
    };
  });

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

  return {
    version: 1,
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
}
