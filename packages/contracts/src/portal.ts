/**
 * Client portal. A client opens a private link (no account needed) and sees who looks after them,
 * how their work is going, their payment schedule, and can ask a question. Questions land in the
 * team's "Client queries" inbox; replies appear in the portal.
 *
 * Never shown to clients: internal notes, activity, follow-ups, lost deals, payment references,
 * other clients, or anything about the team beyond the account manager's name and email.
 */
import { z } from 'zod';
import { summarizePayments, type Installment, type PaymentSummary } from './payments';

const trimmed = (max: number) => z.string().trim().max(max);

export const PORTAL_TOPICS = ['general', 'payment', 'project', 'other'] as const;
export type PortalTopic = (typeof PORTAL_TOPICS)[number];
export const PORTAL_TOPIC_LABEL: Record<PortalTopic, string> = {
  general: 'General question',
  payment: 'Payment or invoice',
  project: 'Work or delivery',
  other: 'Something else',
};

export const PORTAL_EXPIRY_DAYS = [30, 90, 365] as const;
export const MAX_PORTAL_LINKS_PER_CLIENT = 5;
/** Same shape as report share tokens: 18 random bytes, base64url. */
export const PORTAL_TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;

export const portalLinkSchema = z.object({
  expiresInDays: z
    .number()
    .int()
    .refine((n) => (PORTAL_EXPIRY_DAYS as readonly number[]).includes(n), 'Choose 30, 90 or 365 days')
    .default(90),
});
export type PortalLinkInput = z.infer<typeof portalLinkSchema>;

export const clientQuerySchema = z.object({
  topic: z.enum(PORTAL_TOPICS),
  body: trimmed(2000).min(2, 'Write your question'),
});
export type ClientQueryInput = z.infer<typeof clientQuerySchema>;

export const teamReplySchema = z.object({
  body: trimmed(4000).min(1, 'Write a reply'),
  /** Also mark the client's open questions as answered. */
  resolve: z.boolean().default(true),
});
export type TeamReplyInput = z.infer<typeof teamReplySchema>;

export const portalQueryListSchema = z.object({ status: z.enum(['open', 'resolved', 'all']).default('open') });
export type PortalQueryFilter = z.infer<typeof portalQueryListSchema>['status'];

export interface PortalLink {
  id: string;
  contactId: string;
  token: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt?: string;
}

export interface PortalMessage {
  id: string;
  contactId: string;
  from: 'client' | 'team';
  /** Team member who replied (team messages only). */
  authorId?: string;
  topic?: PortalTopic;
  body: string;
  createdAt: string;
  /** Client questions: when someone answered or closed it. */
  resolvedAt?: string;
  resolvedBy?: string;
}

/** One row in the Client queries inbox. */
export interface PortalQueryRow {
  message: PortalMessage;
  contactId: string;
  clientName: string;
  company?: string;
  managerId?: string;
  leadId?: string;
  dealId?: string;
}

export interface PortalProject {
  id: string;
  title: string;
  /** Plain-language stage: the pipeline stage label while open, "Won" (confirmed) once won. */
  stage: string;
  status: 'open' | 'won';
  amountMinor: number;
  currency: string;
  expectedCloseDate?: string;
  closedAt?: string;
  payments?: {
    installments: { amountMinor: number; currency: string; dueDate: string; status: 'due' | 'received'; receivedOn?: string }[];
    summary: PaymentSummary;
  };
}

export interface ClientPortalView {
  workspaceName: string;
  clientName: string;
  company?: string;
  manager: { name: string; email: string } | null;
  projects: PortalProject[];
  messages: { id: string; from: 'client' | 'team'; authorName: string; topic?: PortalTopic; body: string; createdAt: string; answered: boolean }[];
  expiresAt: string;
}

export interface PortalSource {
  workspaceName: string;
  contact: { name: string; company?: string };
  manager: { name: string; email: string } | null;
  deals: { id: string; title: string; status: 'open' | 'won' | 'lost'; stageLabel: string; amountMinor: number; currency: string; expectedCloseDate?: string; closedAt?: string }[];
  payments: readonly Installment[];
  messages: readonly PortalMessage[];
  memberNames: Record<string, string>;
  expiresAt: string;
  today: string;
}

/** Builds exactly what the client may see. Both the API and the demo use this. */
export function buildPortalView(src: PortalSource): ClientPortalView {
  const firstName = (n: string) => n.split(/\s+/)[0] || n;
  const projects: PortalProject[] = src.deals
    .filter((d) => d.status !== 'lost')
    .sort((a, b) => (a.status === b.status ? (b.closedAt ?? '').localeCompare(a.closedAt ?? '') : a.status === 'won' ? -1 : 1))
    .map((d) => {
      const inst = src.payments.filter((p) => p.dealId === d.id).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
      return {
        id: d.id,
        title: d.title,
        stage: d.status === 'won' ? 'Confirmed' : d.stageLabel,
        status: d.status as 'open' | 'won',
        amountMinor: d.amountMinor,
        currency: d.currency,
        ...(d.expectedCloseDate && d.status === 'open' ? { expectedCloseDate: d.expectedCloseDate } : {}),
        ...(d.closedAt && d.status === 'won' ? { closedAt: d.closedAt } : {}),
        ...(d.status === 'won'
          ? {
              payments: {
                installments: inst.map((i) => ({ amountMinor: i.amountMinor, currency: i.currency, dueDate: i.dueDate, status: i.status, ...(i.receivedOn ? { receivedOn: i.receivedOn } : {}) })),
                summary: summarizePayments(d, inst, src.today),
              },
            }
          : {}),
      };
    });
  const messages = [...src.messages]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(-100)
    .map((m) => ({
      id: m.id,
      from: m.from,
      authorName: m.from === 'client' ? 'You' : firstName(src.memberNames[m.authorId ?? ''] ?? 'The team'),
      ...(m.topic ? { topic: m.topic } : {}),
      body: m.body,
      createdAt: m.createdAt,
      answered: m.from === 'team' || !!m.resolvedAt,
    }));
  return {
    workspaceName: src.workspaceName,
    clientName: src.contact.name,
    ...(src.contact.company ? { company: src.contact.company } : {}),
    manager: src.manager,
    projects,
    messages,
    expiresAt: src.expiresAt,
  };
}

// ------------------------------------------------------------------ notes collection + sharing a note

/** Filters for the Notes page (all notes the person can see, newest first). */
export const noteListQuerySchema = z.object({
  q: trimmed(100).optional(),
  kind: z.enum(['note', 'call', 'meeting']).optional(),
  authorId: z.string().max(64).optional(),
  /** Only notes already shared with the client. */
  shared: z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]).optional(),
  cursor: z.string().max(200).optional(),
});
export type NoteListQuery = z.infer<typeof noteListQuerySchema>;

/** Sends (an edited copy of) a note to the client's portal conversation. */
export const shareNoteSchema = z.object({ body: trimmed(4000).min(1, 'Write what the client should see') });
export type ShareNoteInput = z.infer<typeof shareNoteSchema>;

export function portalLink(origin: string, token: string) {
  return `${origin.replace(/\/$/, '')}/portal/${token}`;
}
