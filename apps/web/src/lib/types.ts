import type {
  AutomationRule,
  CustomFieldDef,
  CustomValues,
  FollowUpStatus,
  ImportStatus,
  LeadFormSettings,
  LeadScore,
  LeadStatus,
  PublicLeadForm,
  Role,
  StageOutcome,
} from '@leadpulse/contracts';

export type { Role, LeadStatus, StageOutcome, FollowUpStatus, ImportStatus, AutomationRule, CustomFieldDef, CustomValues, LeadFormSettings, LeadScore, PublicLeadForm };

export interface EmailTemplate {
  id: string;
  name: string;
  subject: string;
  body: string;
  createdBy: string;
  updatedAt: string;
}

export interface Member {
  id: string;
  name: string;
  email: string;
  role: Role;
  status: 'active' | 'invited' | 'deactivated';
  /** Can record payment plans and receipts on won deals (set by the owner). */
  accountsTeam?: boolean;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  defaultCurrency: string;
}

export interface Session {
  user: { id: string; name: string; email: string; timezone: string };
  workspace: Workspace;
  role: Role;
  mode: 'demo' | 'api';
  /** On the accounts team: can manage payments and sees every won deal's payments. */
  accountsTeam?: boolean;
}

export interface Lead {
  id: string;
  contactId: string;
  name: string;
  email?: string;
  phone?: string;
  company?: string;
  source?: string;
  ownerId: string;
  status: LeadStatus;
  disqualifyReason?: string;
  nextAction?: string;
  lastContactAt?: string;
  convertedDealId?: string;
  createdAt: string;
  version: number;
  /** Values for the workspace's custom lead fields, keyed by field id. */
  custom?: CustomValues;
  /** Computed on read; null for converted/disqualified leads. */
  score?: LeadScore | null;
}

export interface Note {
  id: string;
  subjectType: 'lead' | 'deal';
  subjectId: string;
  authorId: string;
  body: string;
  createdAt: string;
  /** Users tagged with @Name in the body. */
  mentions?: string[];
  /** Set for notes taken during a call or a meeting (absent = plain note). */
  kind?: 'note' | 'call' | 'meeting';
  durationMinutes?: number | null;
  /** When (a copy of) this note was sent to the client's portal. */
  sharedAt?: string;
}

/** A note with the client it belongs to, for the Notes page. */
export interface NoteRow {
  note: Note;
  contactId: string;
  clientName: string;
  company?: string;
  /** The deal title for deal notes; the client's name for lead notes. */
  subjectLabel: string;
  link: string;
}

export interface Stage {
  id: string;
  label: string;
  position: number;
  outcome: StageOutcome;
}

export interface Pipeline {
  id: string;
  name: string;
  stages: Stage[];
}

export interface Deal {
  id: string;
  title: string;
  contactId: string;
  contactName: string;
  company?: string;
  leadId?: string;
  pipelineId: string;
  stageId: string;
  ownerId: string;
  amountMinor: number;
  currency: string;
  expectedCloseDate?: string;
  status: 'open' | 'won' | 'lost';
  lossReason?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  /** When the deal was marked won or lost; absent while open. */
  closedAt?: string;
  custom?: CustomValues;
}

export interface StageChange {
  id: string;
  dealId: string;
  fromStageId?: string;
  toStageId: string;
  actorId: string;
  dealVersion: number;
  changedAt: string;
}

export interface FollowUp {
  id: string;
  dealId?: string;
  leadId?: string;
  subjectLabel: string;
  assigneeId: string;
  dueAt: string;
  status: FollowUpStatus;
  note?: string;
  occurrence: number;
  completedAt?: string;
}

export interface ActivityEvent {
  id: string;
  actorId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  summary: string;
  link?: string;
  at: string;
}

export interface AppNotification {
  id: string;
  title: string;
  link?: string;
  readAt?: string;
  createdAt: string;
}

export interface DashboardData {
  openByCurrency: Record<string, number>;
  openCount: number;
  wonByCurrency: Record<string, number>;
  wonCount: number;
  overdueFollowUps: number;
  stageFunnel: { stageId: string; label: string; count: number; byCurrency: Record<string, number> }[];
  recent: ActivityEvent[];
  generatedAt: string;
}

/**
 * Sales reports. Every money figure is for ONE currency (`currency`): amounts in different
 * currencies are never added together. Counts and rates are also limited to that currency's deals.
 */
export interface ReportsData {
  currency: string;
  /** Currencies that appear on deals the caller can report on. */
  currencies: string[];
  months: number;
  /** Closed deals per calendar month (UTC), oldest first; always `months` entries. */
  monthly: { month: string; wonMinor: number; wonCount: number; lostCount: number }[];
  wonCount: number;
  lostCount: number;
  wonMinor: number;
  /** won / (won + lost) for deals closed in the period; null when nothing closed. */
  winRate: number | null;
  avgWonMinor: number | null;
  avgDaysToClose: number | null;
  byOwner: { ownerId: string; name: string; wonMinor: number; wonCount: number; openMinor: number; openCount: number }[];
  lossReasons: { reason: string; count: number }[];
  /** Open deals by expected close month: the current month and the next two. */
  forecast: { month: string; amountMinor: number; count: number }[];
  /** Open deals whose expected close date has already passed. */
  overdueClose: { amountMinor: number; count: number };
  generatedAt: string;
}

/**
 * A company is derived from the company name on contacts (case and surrounding spaces ignored),
 * aggregated over the leads and deals the caller can see. There is no separate company record yet.
 */
export interface CompanySummary {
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

export interface CompanyDetail {
  summary: CompanySummary;
  leads: Lead[];
  deals: Deal[];
}

/** Calendar window: follow-ups due in the range, and open deals expected to close in it. */
export interface CalendarData {
  followUps: FollowUp[];
  closings: { id: string; title: string; company?: string; expectedCloseDate: string; amountMinor: number; currency: string; ownerId: string }[];
}

export interface TargetRow {
  userId: string;
  name: string;
  /** null when no target is set for the month. */
  targetMinor: number | null;
  /** Currency of the target (workspace default when none is set). Achieved counts only won deals in it. */
  currency: string;
  achievedMinor: number;
  wonCount: number;
  /** Deals won this month in other currencies: shown, but never added to progress. */
  otherCurrencyWins: number;
}

export interface TargetsData {
  month: string;
  /** Workspace default currency; the team total covers rows in this currency only. */
  currency: string;
  /** Share of the month elapsed (0–1) in the workspace timezone: 1 for past months, 0 for future ones. */
  elapsed: number;
  rows: TargetRow[];
  team: { targetMinor: number; achievedMinor: number; members: number };
}

export interface Attachment {
  id: string;
  subjectType: 'lead' | 'deal';
  subjectId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
}

export interface SearchResults {
  leads: { id: string; name: string; company?: string; status: LeadStatus }[];
  deals: { id: string; title: string; company?: string; status: Deal['status']; amountMinor: number; currency: string }[];
}

export interface ImportPreviewRow {
  rowNumber: number;
  values: Record<string, string>;
  status: 'valid' | 'duplicate' | 'invalid';
  error?: string;
}

export interface ImportPreview {
  id: string;
  fileName: string;
  rows: ImportPreviewRow[];
  counts: { valid: number; duplicate: number; invalid: number };
}

export interface ImportJob {
  id: string;
  fileName: string;
  status: ImportStatus;
  rowCount: number;
  processedCount: number;
  importedCount: number;
  errorCount: number;
  skippedCount: number;
  rows: (ImportPreviewRow & { outcome: 'imported' | 'skipped' | 'failed' | 'pending' })[];
}

export type ImportField = 'name' | 'email' | 'phone' | 'company' | 'source';
export type ColumnMapping = Partial<Record<ImportField, string>>;
