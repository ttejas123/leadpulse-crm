/**
 * Shared rules for mentions, custom fields, email templates, automation rules, the website
 * lead form and lead scoring. The demo store and the API both call these, so behaviour matches.
 */
import { z } from 'zod';

const LEAD_STATUS_VALUES = ['new', 'contacted', 'qualified', 'converted', 'disqualified'] as const;
const text = (max: number) => z.string().trim().max(max);

/* ------------------------------------------------------------------ notes & @mentions */

export const MAX_MENTIONS = 20;

/** A plain note, or notes taken during a call or a meeting with the client (quick notes). */
export const NOTE_KINDS = ['note', 'call', 'meeting'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export const NOTE_KIND_LABEL: Record<NoteKind, string> = { note: 'Note', call: 'Call', meeting: 'Meeting' };
export const MAX_NOTE_MINUTES = 600;

export const noteSchema = z.object({
  body: text(10_000).min(1, 'Write a note first'),
  /** User ids tagged with @Name in the body. */
  mentions: z.array(z.string().min(1).max(64)).max(MAX_MENTIONS, `Tag at most ${MAX_MENTIONS} people`).default([]),
  kind: z.enum(NOTE_KINDS).default('note'),
  /** How long the call or meeting lasted. Only for calls and meetings. */
  durationMinutes: z.number().int().min(0).max(MAX_NOTE_MINUTES, `At most ${MAX_NOTE_MINUTES} minutes`).optional(),
});
export type NoteInput = z.infer<typeof noteSchema>;

/** "Call · 12 min" style label for a note, or null for a plain note. */
export function noteKindLabel(kind?: string | null, minutes?: number | null): string | null {
  if (kind !== 'call' && kind !== 'meeting') return null;
  return `${NOTE_KIND_LABEL[kind]}${minutes ? ` · ${minutes} min` : ''}`;
}

/** Only people who can open the record may be tagged: leaders, or the record's owner. */
export function canMention(member: { status: string; role: string; seesAll?: boolean; id: string }, recordOwnerId: string): boolean {
  if (member.status !== 'active' || member.role === 'viewer') return false;
  return member.role === 'owner' || member.role === 'manager' || !!member.seesAll || member.id === recordOwnerId;
}

/* ------------------------------------------------------------------ custom fields */

export const CUSTOM_FIELD_TYPES = ['text', 'number', 'date', 'select', 'checkbox'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];
export const CUSTOM_ENTITIES = ['lead', 'deal'] as const;
export type CustomEntity = (typeof CUSTOM_ENTITIES)[number];
export const MAX_CUSTOM_FIELDS = 30;
export const CUSTOM_TEXT_MAX = 500;

export const customFieldSchema = z
  .object({
    entity: z.enum(CUSTOM_ENTITIES),
    label: text(60).min(1, 'Give the field a name'),
    type: z.enum(CUSTOM_FIELD_TYPES),
    options: z.array(text(60).min(1, 'Options cannot be empty')).max(50, 'Up to 50 options').default([]),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'select' && v.options.length < 1) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Add at least one option' });
    const seen = new Set<string>();
    for (const o of v.options) {
      const k = o.toLowerCase();
      if (seen.has(k)) ctx.addIssue({ code: 'custom', path: ['options'], message: `“${o}” is listed twice` });
      seen.add(k);
    }
  });
export type CustomFieldInput = z.infer<typeof customFieldSchema>;
/** Editing a field: its type cannot change (existing values would stop making sense). */
export const customFieldUpdateSchema = z.object({
  label: text(60).min(1, 'Give the field a name'),
  options: z.array(text(60).min(1)).max(50).default([]),
});

export interface CustomFieldDef {
  id: string;
  entity: CustomEntity;
  label: string;
  type: CustomFieldType;
  options: string[];
  position: number;
}

export type CustomValue = string | number | boolean;
export type CustomValues = Record<string, CustomValue>;

/** A patch: a value sets the field, null clears it. */
export const customPatchSchema = z.record(z.string().max(64), z.union([z.string().max(CUSTOM_TEXT_MAX), z.number(), z.boolean(), z.null()])).refine((r) => Object.keys(r).length <= MAX_CUSTOM_FIELDS, 'Too many fields');

/**
 * Validates a patch against the field definitions. Returns the cleaned patch (null = remove) and
 * per-field errors keyed `custom.<fieldId>`. Unknown or deleted fields are rejected.
 */
export function cleanCustomPatch(defs: readonly CustomFieldDef[], patch: Record<string, unknown>): { patch: Record<string, CustomValue | null>; errors: Record<string, string> } {
  const out: Record<string, CustomValue | null> = {};
  const errors: Record<string, string> = {};
  for (const [id, raw] of Object.entries(patch)) {
    const def = defs.find((d) => d.id === id);
    const key = `custom.${id}`;
    if (!def) {
      errors[key] = 'This field no longer exists';
      continue;
    }
    if (raw === null || raw === undefined || raw === '' || raw === false) {
      out[id] = null;
      continue;
    }
    switch (def.type) {
      case 'text': {
        const s = String(raw).trim();
        if (s.length > CUSTOM_TEXT_MAX) errors[key] = `Up to ${CUSTOM_TEXT_MAX} characters`;
        else out[id] = s || null;
        break;
      }
      case 'number': {
        const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/,/g, '').trim());
        if (!Number.isFinite(n) || Math.abs(n) > 1e12) errors[key] = 'Enter a number';
        else out[id] = n;
        break;
      }
      case 'date': {
        const s = String(raw);
        const ok = /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
        if (!ok) errors[key] = 'Use a valid date';
        else out[id] = s;
        break;
      }
      case 'select': {
        const s = String(raw);
        if (!def.options.includes(s)) errors[key] = 'Choose one of the options';
        else out[id] = s;
        break;
      }
      case 'checkbox':
        if (raw !== true) errors[key] = 'Must be ticked or not';
        else out[id] = true;
        break;
    }
  }
  return { patch: out, errors };
}

export function applyCustomPatch(existing: CustomValues | undefined, patch: Record<string, CustomValue | null>): CustomValues {
  const next: CustomValues = { ...(existing ?? {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete next[k];
    else next[k] = v;
  }
  return next;
}

/** Text shown for a stored value (also used for CSV export). */
export function formatCustomValue(def: CustomFieldDef, v: CustomValue | undefined): string {
  if (v === undefined || v === null || v === '') return '';
  if (def.type === 'checkbox') return v ? 'Yes' : '';
  if (def.type === 'number') return typeof v === 'number' ? v.toLocaleString('en-GB', { maximumFractionDigits: 4 }) : String(v);
  if (def.type === 'date') return new Date(`${v}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return String(v);
}

/* ------------------------------------------------------------------ email templates */

export const templateSchema = z.object({
  name: text(80).min(1, 'Give the template a name'),
  subject: text(200).min(1, 'Add a subject line'),
  body: z.string().max(5000, 'Up to 5,000 characters').refine((s) => s.trim().length > 0, 'Write the message'),
});
export type TemplateInput = z.infer<typeof templateSchema>;
export const MAX_TEMPLATES = 100;

export const TEMPLATE_VARIABLES = [
  { key: 'contact.firstName', label: 'Contact first name' },
  { key: 'contact.name', label: 'Contact full name' },
  { key: 'contact.company', label: 'Company' },
  { key: 'contact.email', label: 'Contact email' },
  { key: 'deal.title', label: 'Deal title' },
  { key: 'deal.amount', label: 'Deal amount' },
  { key: 'me.firstName', label: 'Your first name' },
  { key: 'me.name', label: 'Your full name' },
  { key: 'workspace.name', label: 'Workspace name' },
] as const;
const KNOWN_VARS = new Set<string>(TEMPLATE_VARIABLES.map((v) => v.key));

/** Replaces {{ known.variable }} with its value ('' when missing). Unknown placeholders are left visible. */
export function renderTemplate(source: string, vars: Record<string, string | undefined>): string {
  return source.replace(/\{\{\s*([a-zA-Z]+\.[a-zA-Z]+)\s*\}\}/g, (m, key: string) => (KNOWN_VARS.has(key) ? (vars[key] ?? '') : m));
}

/** Longest mailto: link we hand to the browser; some mail apps truncate beyond ~2,000 characters. */
export const MAILTO_MAX = 1900;
export function mailtoHref(to: string, subject: string, body: string): string {
  const q = new URLSearchParams({ subject, body }).toString().replace(/\+/g, '%20');
  return `mailto:${encodeURIComponent(to).replace(/%40/g, '@')}?${q}`;
}

/* ------------------------------------------------------------------ automation rules */

export const MAX_RULES = 50;

export const ruleTriggerSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('lead.created'), source: text(60).optional() }),
  z.object({ type: z.literal('form.submitted') }),
  z.object({ type: z.literal('lead.status_changed'), status: z.enum(LEAD_STATUS_VALUES) }),
  z.object({ type: z.literal('deal.stage_entered'), stageId: z.string().min(1, 'Choose a stage') }),
  z.object({ type: z.literal('deal.won') }),
  z.object({ type: z.literal('deal.lost') }),
]);
export type RuleTrigger = z.infer<typeof ruleTriggerSchema>;

export const ruleActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('create_follow_up'),
    days: z.number().int().min(0, '0 or more days').max(365, 'Up to 365 days'),
    note: text(200).min(1, 'Describe the follow-up'),
  }),
  z.object({ type: z.literal('notify'), who: z.enum(['owner', 'managers']), message: text(200).min(1, 'Write the message') }),
  z.object({ type: z.literal('assign_round_robin'), userIds: z.array(z.string().min(1)).min(1, 'Choose at least one person').max(20) }),
]);
export type RuleAction = z.infer<typeof ruleActionSchema>;

export const ruleSchema = z
  .object({
    name: text(80).min(1, 'Name the rule'),
    enabled: z.boolean().default(true),
    trigger: ruleTriggerSchema,
    action: ruleActionSchema,
  })
  .superRefine((r, ctx) => {
    // Only for website enquiries: a lead someone adds by hand stays with the person they chose.
    if (r.action.type === 'assign_round_robin' && r.trigger.type !== 'form.submitted') {
      ctx.addIssue({ code: 'custom', path: ['action'], message: 'Sharing leads in turn only works for website form enquiries' });
    }
  });
export type RuleInput = z.infer<typeof ruleSchema>;

export interface AutomationRule extends RuleInput {
  id: string;
  runCount: number;
  lastRunAt?: string;
  /** Round-robin pointer: index of the next person to receive a lead. */
  rrNext: number;
  createdBy: string;
  createdAt: string;
}

export type AutomationEvent =
  | { type: 'lead.created'; source?: string }
  | { type: 'form.submitted' }
  | { type: 'lead.status_changed'; status: string }
  | { type: 'deal.stage_entered'; stageId: string }
  | { type: 'deal.won' }
  | { type: 'deal.lost' };

export function ruleMatches(t: RuleTrigger, e: AutomationEvent): boolean {
  if (t.type !== e.type) return false;
  switch (t.type) {
    case 'lead.created':
      return !t.source || t.source.toLowerCase() === ((e as { source?: string }).source ?? '').toLowerCase();
    case 'lead.status_changed':
      return t.status === (e as { status: string }).status;
    case 'deal.stage_entered':
      return t.stageId === (e as { stageId: string }).stageId;
    default:
      return true;
  }
}

/**
 * Enabled rules that match any of the events, assignment rules first (so later follow-ups
 * and notifications go to the new owner). Rule actions never fire further rules.
 */
export function rulesToRun<R extends RuleInput>(rules: readonly R[], events: readonly AutomationEvent[]): R[] {
  const hit = rules.filter((r) => r.enabled && events.some((e) => ruleMatches(r.trigger, e)));
  return [...hit.filter((r) => r.action.type === 'assign_round_robin'), ...hit.filter((r) => r.action.type !== 'assign_round_robin')];
}

/** Picks the next eligible person in round-robin order. Returns the user and the new pointer, or null. */
export function pickRoundRobin(userIds: readonly string[], pointer: number, eligible: (id: string) => boolean): { userId: string; next: number } | null {
  for (let i = 0; i < userIds.length; i++) {
    const idx = (pointer + i) % userIds.length;
    if (eligible(userIds[idx])) return { userId: userIds[idx], next: (idx + 1) % userIds.length };
  }
  return null;
}

export function describeTrigger(t: RuleTrigger, stageLabel?: (id: string) => string | undefined): string {
  switch (t.type) {
    case 'lead.created':
      return t.source ? `A new lead arrives from “${t.source}”` : 'A new lead is added';
    case 'form.submitted':
      return 'Someone fills in the website form';
    case 'lead.status_changed':
      return `A lead becomes ${t.status}`;
    case 'deal.stage_entered':
      return `A deal moves to ${stageLabel?.(t.stageId) ?? 'a stage that no longer exists'}`;
    case 'deal.won':
      return 'A deal is marked won';
    case 'deal.lost':
      return 'A deal is marked lost';
  }
}

export function describeAction(a: RuleAction, memberName?: (id: string) => string | undefined): string {
  switch (a.type) {
    case 'create_follow_up':
      return `Create a follow-up for the owner ${a.days === 0 ? 'in 1 hour' : `in ${a.days} day${a.days === 1 ? '' : 's'}`}: “${a.note}”`;
    case 'notify':
      return `Notify ${a.who === 'owner' ? 'the owner' : 'managers and owners'}: “${a.message}”`;
    case 'assign_round_robin':
      return `Share new leads in turn between ${a.userIds.map((id) => memberName?.(id) ?? 'a former member').join(', ')}`;
  }
}

/** Due time for an automated follow-up: N days from now (same time of day), or 1 hour for 0 days. */
export function automationDueAt(days: number, now = new Date()): string {
  return new Date(now.getTime() + (days === 0 ? 3_600_000 : days * 86_400_000)).toISOString();
}

/* ------------------------------------------------------------------ website lead form */

export const LEAD_FORM_SOURCE = 'Website form';

export const leadFormSettingsSchema = z.object({
  enabled: z.boolean(),
  ownerId: z.string().min(1, 'Choose who receives new enquiries'),
  title: text(80).min(1, 'Add a title'),
  intro: text(300).default(''),
  thankYou: text(300).min(1, 'Add a thank-you message'),
});
export type LeadFormSettingsInput = z.infer<typeof leadFormSettingsSchema>;
export interface LeadFormSettings extends LeadFormSettingsInput {
  /** Unguessable key in the public form link. Rotating it disables old links. */
  publicKey: string;
  updatedAt: string;
}
/** What a visitor sees: no internal ids. */
export interface PublicLeadForm {
  title: string;
  intro: string;
  thankYou: string;
}

export const publicSubmissionSchema = z.object({
  name: text(200).min(1, 'Please tell us your name'),
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(254),
  phone: text(40).optional(),
  company: text(200).optional(),
  message: text(2000).optional(),
  /** Honeypot: hidden from people; bots fill it. A filled value is accepted and silently dropped. */
  website: z.string().max(500).optional(),
});
export type PublicSubmission = z.infer<typeof publicSubmissionSchema>;

/* ------------------------------------------------------------------ lead scoring */

export type ScoreLabel = 'hot' | 'warm' | 'cold';
export interface LeadScore {
  score: number;
  label: ScoreLabel;
  reasons: { label: string; points: number }[];
}
export interface ScoreInput {
  status: string;
  email?: string | null;
  phone?: string | null;
  company?: string | null;
  source?: string | null;
  lastContactAt?: string | Date | null;
  createdAt: string | Date;
  noteCount: number;
  openFollowUps: number;
}

const DAY = 86_400_000;
const SOURCE_POINTS: Record<string, number> = { referral: 15, 'website form': 10, website: 10, partner: 10, event: 5 };

/**
 * 0–100 score from how complete and how active a lead is. Not stored: recency changes daily.
 * Converted and disqualified leads have no score.
 */
export function scoreLead(i: ScoreInput, now = new Date()): LeadScore | null {
  if (i.status === 'converted' || i.status === 'disqualified') return null;
  const reasons: { label: string; points: number }[] = [];
  const add = (points: number, label: string) => reasons.push({ label, points });

  if (i.status === 'qualified') add(30, 'Qualified');
  else if (i.status === 'contacted') add(15, 'Contacted');
  if (i.email) add(10, 'Has an email address');
  if (i.phone) add(10, 'Has a phone number');
  if (i.company) add(5, 'Company known');
  const src = SOURCE_POINTS[(i.source ?? '').toLowerCase()];
  if (src) add(src, `Came from ${i.source}`);

  const created = new Date(i.createdAt).getTime();
  const last = i.lastContactAt ? new Date(i.lastContactAt).getTime() : null;
  const sinceContact = last === null ? null : (now.getTime() - last) / DAY;
  if (sinceContact !== null && sinceContact <= 7) add(20, 'Contacted in the last 7 days');
  else if (sinceContact !== null && sinceContact <= 30) add(10, 'Contacted in the last 30 days');
  else if (sinceContact !== null && sinceContact > 60) add(-10, 'No contact for over 60 days');
  if (last === null && (now.getTime() - created) / DAY <= 2) add(10, 'New in the last 2 days');
  if (last === null && (now.getTime() - created) / DAY > 30) add(-15, 'Never contacted, added over 30 days ago');

  if (i.openFollowUps > 0) add(10, 'Follow-up scheduled');
  if (i.noteCount >= 3) add(10, `${i.noteCount} notes`);
  else if (i.noteCount >= 1) add(5, i.noteCount === 1 ? '1 note' : `${i.noteCount} notes`);

  const score = Math.max(0, Math.min(100, reasons.reduce((s, r) => s + r.points, 0)));
  return { score, label: score >= 60 ? 'hot' : score >= 35 ? 'warm' : 'cold', reasons };
}
