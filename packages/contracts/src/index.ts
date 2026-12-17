/**
 * Shared, pure contracts for LeadPulse. The API re-validates every request with
 * these same schemas; the web app uses them for matching client-side validation.
 * Shared types never replace server-side validation.
 */
import { z } from 'zod';

export const ROLES = ['owner', 'manager', 'rep', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'converted', 'disqualified'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/** Allowed lead transitions (section 16.3). "converted" is reached only via the convert endpoint. */
export const LEAD_TRANSITIONS: Record<LeadStatus, readonly LeadStatus[]> = {
  new: ['contacted', 'disqualified'],
  contacted: ['qualified', 'disqualified'],
  qualified: ['contacted', 'disqualified'],
  converted: [],
  disqualified: ['new'],
};

export const STAGE_OUTCOMES = ['open', 'won', 'lost'] as const;
export type StageOutcome = (typeof STAGE_OUTCOMES)[number];

export const FOLLOW_UP_STATUSES = ['scheduled', 'snoozed', 'completed', 'cancelled'] as const;
export type FollowUpStatus = (typeof FOLLOW_UP_STATUSES)[number];

export const IMPORT_STATUSES = ['uploaded', 'previewed', 'queued', 'processing', 'completed', 'partial', 'failed'] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

/** Capability names used by both the UI (display only) and the API (enforcement). */
export const CAPABILITIES = {
  'workspace.update': ['owner'],
  'members.manage': ['owner'],
  'members.invite': ['owner', 'manager'],
  'pipelines.configure': ['owner', 'manager'],
  'leads.write': ['owner', 'manager', 'rep'],
  'leads.assign': ['owner', 'manager'],
  'leads.bulkAssign': ['owner', 'manager'],
  'deals.write': ['owner', 'manager', 'rep'],
  'deals.viewAll': ['owner', 'manager'],
  'deals.reopen': ['owner', 'manager'],
  'imports.run': ['owner', 'manager', 'rep'],
  'reports.view': ['owner', 'manager', 'rep', 'viewer'],
  'audit.view': ['owner', 'manager'],
} as const satisfies Record<string, readonly Role[]>;
export type Capability = keyof typeof CAPABILITIES;

export function can(role: Role, capability: Capability): boolean {
  return (CAPABILITIES[capability] as readonly Role[]).includes(role);
}

// ------------------------------------------------------------ primitives
const trimmed = (max: number) => z.string().trim().max(max);
export const currencyCode = z.string().regex(/^[A-Z]{3}$/, 'Use a 3-letter ISO currency code');
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const uuid = z.string().uuid();
export const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid email address')
  .max(254);

// ------------------------------------------------------------ forms / DTOs
export const createLeadSchema = z.object({
  name: trimmed(200).min(1, 'Contact name is required'),
  email: emailField.optional().or(z.literal('').transform(() => undefined)),
  phone: trimmed(40).optional(),
  company: trimmed(200).optional(),
  source: trimmed(60).optional(),
  ownerId: z.string().min(1, 'Choose an owner'),
  status: z.enum(LEAD_STATUSES).default('new'),
  nextAction: trimmed(200).optional(),
});
export type CreateLeadInput = z.infer<typeof createLeadSchema>;

export const updateLeadSchema = createLeadSchema.partial().extend({
  disqualifyReason: trimmed(500).optional(),
  version: z.number().int().positive(),
});
export type UpdateLeadInput = z.infer<typeof updateLeadSchema>;

export const createDealSchema = z.object({
  title: trimmed(200).min(1, 'Title is required'),
  contactId: z.string().min(1, 'Link a contact'),
  pipelineId: z.string().min(1),
  stageId: z.string().min(1, 'Choose a stage'),
  ownerId: z.string().min(1, 'Choose an owner'),
  /** Integer minor units (e.g. pence). Never floating point. */
  amountMinor: z.number().int('Amount must be whole minor units').nonnegative('Amount cannot be negative'),
  currency: currencyCode,
  expectedCloseDate: isoDate.optional(),
});
export type CreateDealInput = z.infer<typeof createDealSchema>;

export const moveDealSchema = z.object({
  stageId: z.string().min(1),
  version: z.number().int().positive(),
  lossReason: trimmed(500).optional(),
});
export type MoveDealInput = z.infer<typeof moveDealSchema>;

export const followUpSchema = z.object({
  assigneeId: z.string().min(1, 'Choose an assignee'),
  dueAt: z.string().datetime({ offset: true, message: 'Use an ISO-8601 time with offset' }),
  note: trimmed(2000).optional(),
});
export type FollowUpInput = z.infer<typeof followUpSchema>;

export const signupSchema = z.object({
  name: trimmed(120).min(1, 'Name is required'),
  email: emailField,
  password: z
    .string()
    .min(12, 'Use at least 12 characters')
    .max(128)
    .regex(/[A-Za-z]/, 'Include a letter')
    .regex(/[0-9]/, 'Include a number'),
  acceptTerms: z.literal(true, { errorMap: () => ({ message: 'Accept the terms to continue' }) }),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  email: emailField,
  password: z.string().min(1, 'Password is required').max(128),
});

export const workspaceSchema = z.object({
  name: trimmed(120).min(1, 'Workspace name is required'),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/, '3–48 lowercase letters, numbers or hyphens'),
  timezone: z.string().min(1),
  defaultCurrency: currencyCode,
});

export const contactRequestSchema = z.object({
  name: trimmed(120).min(1, 'Name is required'),
  email: emailField,
  topic: z.enum(['sales', 'support', 'feedback', 'privacy']),
  message: trimmed(4000).min(10, 'Tell us a little more (10+ characters)'),
});

// ------------------------------------------------------------ HTTP shapes
export interface Page<T> {
  data: T[];
  pageInfo: { nextCursor: string | null };
}

export interface ApiErrorBody {
  error: {
    code:
      | 'VALIDATION_ERROR'
      | 'UNAUTHENTICATED'
      | 'FORBIDDEN'
      | 'NOT_FOUND'
      | 'CONFLICT'
      | 'RATE_LIMITED'
      | 'UNAVAILABLE'
      | 'INTERNAL';
    message: string;
    fields?: Record<string, string>;
    requestId?: string;
  };
}

/** Money helpers — integer minor units only. */
export function formatMoney(amountMinor: number, currency: string, locale = 'en-GB'): string {
  const digits = new Intl.NumberFormat(locale, { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits ?? 2;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(amountMinor / 10 ** digits);
}

/** Sum amounts per currency — never across unlike currencies. */
export function totalsByCurrency<T extends { amountMinor: number; currency: string }>(
  rows: readonly T[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) out[r.currency] = (out[r.currency] ?? 0) + r.amountMinor;
  return out;
}

/** Map a ZodError to the API's `fields` object. */
export function zodFieldErrors(err: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.join('.') || '_';
    if (!fields[key]) fields[key] = issue.message;
  }
  return fields;
}

export { z };
export { parseCsv, IMPORT_FIELDS, IMPORT_MAX_ROWS, EMAIL_RE, type ImportField } from './csv';
