/**
 * Shared, pure contracts for LeadPulse. The API re-validates every request with
 * these same schemas; the web app uses them for matching client-side validation.
 * Shared types never replace server-side validation.
 */
import { z } from 'zod';
import { customPatchSchema } from './features';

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
  'targets.manage': ['owner', 'manager'],
  'audit.view': ['owner', 'manager'],
  /** Custom fields, automation rules and the website form are workspace configuration. */
  'workspace.configure': ['owner', 'manager'],
  /** Create email templates; editing someone else's needs workspace.configure. */
  'templates.write': ['owner', 'manager', 'rep'],
  /** Payment plans and receipts on won deals. Members on the accounts team can do this too. */
  'payments.manage': ['owner', 'manager'],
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
  /** Custom field patch: value sets, null clears. Validated against the workspace's field definitions. */
  custom: customPatchSchema.optional(),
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

/* ------------------------------------------------------------------ sales targets */

/** 'YYYY-MM'. Targets are per member per calendar month. */
export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Upper bound for a monthly target, in minor units (100 million in a 2-decimal currency). */
export const TARGET_MAX_MINOR = 10_000_000_000;

export const setTargetSchema = z.object({
  userId: z.string().min(1),
  month: z.string().regex(MONTH_RE, 'Use the format YYYY-MM'),
  /** null (or 0) removes the target. */
  amountMinor: z.number().int().min(0).max(TARGET_MAX_MINOR).nullable(),
});
export type SetTargetInput = z.infer<typeof setTargetSchema>;

/* ------------------------------------------------------------------ attachments */

export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENTS_PER_RECORD = 25;

/**
 * Allowed file types. The served Content-Type always comes from this table (by extension),
 * never from what the uploader's browser claimed, and downloads are forced to `attachment`.
 */
export const ATTACHMENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  txt: 'text/plain',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export const fileExtension = (name: string) => (/\.([a-z0-9]{1,5})$/i.exec(name.trim())?.[1] ?? '').toLowerCase();

/** Strips path parts, control and reserved characters; keeps the extension. Returns '' if nothing usable remains. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  if (cleaned.length <= 200) return cleaned;
  const ext = fileExtension(cleaned);
  return `${cleaned.slice(0, 195 - ext.length).trim()}.${ext}`;
}

const startsWith = (b: Uint8Array, sig: number[], offset = 0) => sig.every((v, i) => b[offset + i] === v);

/**
 * Checks the first bytes match the claimed extension, so a renamed executable or HTML page
 * cannot be uploaded as ".pdf" or ".png". Text formats must not contain NUL bytes.
 */
export function contentMatchesExtension(ext: string, head: Uint8Array): boolean {
  const ZIP = [0x50, 0x4b, 0x03, 0x04];
  const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  switch (ext) {
    case 'pdf':
      return startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
    case 'png':
      return startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'jpg':
    case 'jpeg':
      return startsWith(head, [0xff, 0xd8, 0xff]);
    case 'gif':
      return startsWith(head, [0x47, 0x49, 0x46, 0x38]); // GIF8
    case 'webp':
      return startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8); // RIFF....WEBP
    case 'docx':
    case 'xlsx':
    case 'pptx':
      return startsWith(head, ZIP);
    case 'doc':
    case 'xls':
    case 'ppt':
      return startsWith(head, OLE);
    case 'txt':
    case 'csv':
      return !head.slice(0, 8192).includes(0);
    default:
      return false;
  }
}

/** Validates a file before upload/storage. Returns an error message, or null when acceptable. */
export function attachmentProblem(fileName: string, sizeBytes: number, head: Uint8Array): string | null {
  const name = safeFileName(fileName);
  const ext = fileExtension(name);
  if (!name || !ext) return 'The file needs a name with an extension, such as proposal.pdf.';
  if (!ATTACHMENT_TYPES[ext]) return `.${ext} files are not allowed. Use PDF, images, Office documents, text or CSV.`;
  if (sizeBytes <= 0) return 'The file is empty.';
  if (sizeBytes > ATTACHMENT_MAX_BYTES) return 'Files are limited to 10 MB.';
  if (!contentMatchesExtension(ext, head)) return `This file's contents do not look like a .${ext} file.`;
  return null;
}

/** Companies are grouped by name, ignoring case and surrounding/repeated spaces. */
export function companyKey(name?: string | null): string {
  return (name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export interface CompanyRollup {
  name: string;
  contacts: number;
  leads: number;
  openDeals: number;
  wonDeals: number;
  openByCurrency: Record<string, number>;
  wonByCurrency: Record<string, number>;
  lastContactAt?: string;
  ownerIds: string[];
}

/**
 * Rolls leads and deals up into one summary per company. Used by both the demo store and the API,
 * so the Companies page shows identical figures in either mode. Records without a company are skipped.
 * The display name is the alphabetically first spelling seen, so it is stable between requests.
 */
export function summarizeCompanies(
  leads: readonly { contactId: string; company?: string | null; ownerId: string; lastContactAt?: string | null }[],
  deals: readonly { contactId: string; company?: string | null; ownerId: string; status: string; amountMinor: number; currency: string }[],
): CompanyRollup[] {
  const map = new Map<string, CompanyRollup & { contactSet: Set<string>; ownerSet: Set<string> }>();
  const get = (raw?: string | null) => {
    const key = companyKey(raw);
    if (!key) return null;
    const name = raw!.trim().replace(/\s+/g, ' ');
    let c = map.get(key);
    if (!c) {
      c = { name, contacts: 0, leads: 0, openDeals: 0, wonDeals: 0, openByCurrency: {}, wonByCurrency: {}, ownerIds: [], contactSet: new Set(), ownerSet: new Set() };
      map.set(key, c);
    } else if (name < c.name) c.name = name;
    return c;
  };
  for (const l of leads) {
    const c = get(l.company);
    if (!c) continue;
    c.leads += 1;
    c.contactSet.add(l.contactId);
    c.ownerSet.add(l.ownerId);
    const at = l.lastContactAt ? new Date(l.lastContactAt).toISOString() : undefined;
    if (at && (!c.lastContactAt || at > c.lastContactAt)) c.lastContactAt = at;
  }
  for (const d of deals) {
    const c = get(d.company);
    if (!c) continue;
    c.contactSet.add(d.contactId);
    c.ownerSet.add(d.ownerId);
    if (d.status === 'open') {
      c.openDeals += 1;
      c.openByCurrency[d.currency] = (c.openByCurrency[d.currency] ?? 0) + d.amountMinor;
    } else if (d.status === 'won') {
      c.wonDeals += 1;
      c.wonByCurrency[d.currency] = (c.wonByCurrency[d.currency] ?? 0) + d.amountMinor;
    }
  }
  return [...map.values()]
    .map(({ contactSet, ownerSet, ...c }) => ({ ...c, contacts: contactSet.size, ownerIds: [...ownerSet].sort() }))
    .sort((a, b) => a.name.localeCompare(b.name));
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
export {
  MAX_MENTIONS,
  noteSchema,
  NOTE_KINDS,
  NOTE_KIND_LABEL,
  MAX_NOTE_MINUTES,
  noteKindLabel,
  type NoteKind,
  canMention,
  CUSTOM_FIELD_TYPES,
  CUSTOM_ENTITIES,
  MAX_CUSTOM_FIELDS,
  CUSTOM_TEXT_MAX,
  customFieldSchema,
  customFieldUpdateSchema,
  customPatchSchema,
  cleanCustomPatch,
  applyCustomPatch,
  formatCustomValue,
  templateSchema,
  MAX_TEMPLATES,
  TEMPLATE_VARIABLES,
  renderTemplate,
  MAILTO_MAX,
  mailtoHref,
  MAX_RULES,
  ruleTriggerSchema,
  ruleActionSchema,
  ruleSchema,
  ruleMatches,
  rulesToRun,
  pickRoundRobin,
  describeTrigger,
  describeAction,
  automationDueAt,
  LEAD_FORM_SOURCE,
  leadFormSettingsSchema,
  publicSubmissionSchema,
  scoreLead,
  type NoteInput,
  type CustomFieldType,
  type CustomEntity,
  type CustomFieldInput,
  type CustomFieldDef,
  type CustomValue,
  type CustomValues,
  type TemplateInput,
  type RuleTrigger,
  type RuleAction,
  type RuleInput,
  type AutomationRule,
  type AutomationEvent,
  type LeadFormSettingsInput,
  type LeadFormSettings,
  type PublicLeadForm,
  type PublicSubmission,
  type ScoreLabel,
  type LeadScore,
  type ScoreInput,
} from './features';

export {
  WORK_PERIODS,
  WORK_PERIOD_LABEL,
  WORK_REPORT_MAX_DAYS,
  WORK_FREQUENCIES,
  WORK_METRICS,
  DEFAULT_WORK_SCHEDULE,
  addDayKeys,
  daysBetween,
  dayInZone,
  periodRange,
  lastCompletePeriod,
  workReportLink,
  describeRange,
  workScheduleSchema,
  workReportQuerySchema,
  buildWorkReport,
  MAX_WORK_SHARES,
  SHARE_EXPIRY_DAYS,
  SHARE_TOKEN_RE,
  workShareSchema,
  snapshotForShare,
  shareLink,
  type WorkShareInput,
  type WorkShare,
  type SharedWorkReport,
  type WorkPeriod,
  type WorkFrequency,
  type WorkSchedule,
  type WorkMetric,
  type WorkMetrics,
  type WorkEvent,
  type WorkInput,
  type PersonWork,
  type WorkReport,
} from './work';

export {
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  MAX_INSTALLMENTS,
  PAYMENT_DUE_SOON_DAYS,
  installmentInputSchema,
  paymentPlanSchema,
  receivePaymentSchema,
  accountsTeamSchema,
  paymentListQuerySchema,
  PAYMENT_STATE_LABEL,
  addDays,
  summarizePayments,
  matchesPaymentFilter,
  planProblem,
  splitEvenly,
  PLAN_INTERVALS,
  scheduleDates,
  canManagePayments,
  type PaymentMethod,
  type InstallmentInput,
  type PaymentPlanInput,
  type ReceivePaymentInput,
  type PaymentListFilter,
  type Installment,
  type PaymentState,
  type PaymentSummary,
  type PlanInterval,
  type PaymentRow,
} from './payments';
export {
  PORTAL_TOPICS,
  PORTAL_TOPIC_LABEL,
  PORTAL_EXPIRY_DAYS,
  MAX_PORTAL_LINKS_PER_CLIENT,
  PORTAL_TOKEN_RE,
  portalLinkSchema,
  clientQuerySchema,
  teamReplySchema,
  portalQueryListSchema,
  buildPortalView,
  portalLink,
  noteListQuerySchema,
  shareNoteSchema,
  type NoteListQuery,
  type ShareNoteInput,
  type PortalTopic,
  type PortalLinkInput,
  type ClientQueryInput,
  type TeamReplyInput,
  type PortalQueryFilter,
  type PortalLink,
  type PortalMessage,
  type PortalQueryRow,
  type PortalProject,
  type ClientPortalView,
  type PortalSource,
} from './portal';