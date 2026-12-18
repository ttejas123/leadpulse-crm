import type {
  CreateDealInput,
  CreateLeadInput,
  FollowUpInput,
  MoveDealInput,
  Page,
  Role,
  SetTargetInput,
  SignupInput,
  UpdateLeadInput,
  CustomFieldInput,
  CustomValue,
  LeadFormSettingsInput,
  PublicSubmission,
  RuleInput,
  ScoreLabel,
  TemplateInput,
  NoteKind,
  SharedWorkReport,
  WorkReport,
  WorkSchedule,
  WorkShare,
  WorkShareInput,
  Installment,
  PaymentListFilter,
  PaymentPlanInput,
  PaymentRow,
  PaymentSummary,
  ReceivePaymentInput,
  ClientPortalView,
  ClientQueryInput,
  PortalLink,
  PortalLinkInput,
  PortalMessage,
  PortalQueryFilter,
  PortalQueryRow,
  TeamReplyInput,
  NoteListQuery,
  ShareNoteInput,
} from '@leadpulse/contracts';

export interface ClientPortalAdmin {
  contactId: string;
  clientName: string;
  company?: string;
  /** Active links only (not expired or switched off). */
  links: PortalLink[];
  messages: PortalMessage[];
  /** What the client sees right now (same builder as the public page). */
  preview: ClientPortalView;
}

export interface DealPayments {
  installments: Installment[];
  summary: PaymentSummary;
  /** The caller can change the plan and record receipts. */
  canManage: boolean;
  dealStatus: 'open' | 'won' | 'lost';
}
import type {
  ActivityEvent,
  AppNotification,
  Attachment,
  AutomationRule,
  CustomFieldDef,
  EmailTemplate,
  LeadFormSettings,
  PublicLeadForm,
  CalendarData,
  ColumnMapping,
  CompanyDetail,
  CompanySummary,
  DashboardData,
  Deal,
  FollowUp,
  ImportJob,
  ImportPreview,
  Lead,
  LeadStatus,
  Member,
  Note,
  NoteRow,
  Pipeline,
  ReportsData,
  SearchResults,
  Session,
  StageChange,
  TargetsData,
  Workspace,
} from './types';
import { createDemoApi } from './demoApi';
import { createHttpApi } from './httpApi';

export interface LeadFilters {
  q?: string;
  ownerId?: string;
  status?: LeadStatus | '';
  source?: string;
  /** Only leads with this score label. */
  score?: ScoreLabel | '';
  /** 'score' = highest score first. Default newest first. */
  sort?: 'newest' | 'score';
  cursor?: string | null;
  limit?: number;
}

export type FollowUpScope = 'today' | 'upcoming' | 'overdue' | 'done';
export type FollowUpAction =
  | { type: 'complete' }
  | { type: 'snooze'; minutes: number }
  | { type: 'reschedule'; dueAt: string };

export interface ConvertLeadInput {
  title: string;
  pipelineId: string;
  stageId: string;
  amountMinor: number;
  currency: string;
  expectedCloseDate?: string;
}

export interface DealPatch {
  title?: string;
  amountMinor?: number;
  currency?: string;
  expectedCloseDate?: string | null;
  ownerId?: string;
  custom?: Record<string, CustomValue | null>;
  version: number;
}

/**
 * The single typed contract the UI depends on. Two implementations exist:
 *  - demo: in-browser synthetic data store that enforces the same rules (roles, versions, transitions)
 *  - http: the real NestJS API under /api/v1
 */
export interface CrmApi {
  mode: 'demo' | 'api';

  getSession(): Promise<Session | null>;
  signIn(email: string, password: string): Promise<Session>;
  signInDemo(role: Role): Promise<Session>;
  signUp(input: SignupInput): Promise<{ verificationRequired: boolean }>;
  requestPasswordReset(email: string): Promise<void>;
  resetPassword(token: string, password: string): Promise<void>;
  verifyEmail(token: string): Promise<void>;
  acceptInvite(token: string): Promise<Session>;
  createWorkspace(input: { name: string; slug: string; timezone: string; defaultCurrency: string }): Promise<Session>;
  signOut(): Promise<void>;

  listMembers(): Promise<Member[]>;
  inviteMember(email: string, role: Role): Promise<Member>;
  updateMemberRole(userId: string, role: Role): Promise<Member>;
  removeMember(userId: string): Promise<void>;
  updateWorkspace(patch: Partial<Omit<Workspace, 'id'>>): Promise<Workspace>;
  updateProfile(patch: { name?: string; timezone?: string }): Promise<Session['user']>;

  listLeads(filters: LeadFilters): Promise<Page<Lead>>;
  getLead(id: string): Promise<Lead>;
  createLead(input: CreateLeadInput): Promise<Lead>;
  updateLead(id: string, input: UpdateLeadInput): Promise<Lead>;
  bulkAssignLeads(ids: string[], ownerId: string): Promise<void>;
  convertLead(id: string, input: ConvertLeadInput): Promise<Deal>;
  listNotes(subjectType: 'lead' | 'deal', subjectId: string): Promise<Note[]>;
  /** Every note the caller can see, newest first, with its client (the Notes page). */
  listAllNotes(query: NoteListQuery): Promise<Page<NoteRow>>;
  /** Sends an (edited) copy of a note to the client's portal; marks the note as shared. */
  shareNoteWithClient(noteId: string, input: ShareNoteInput): Promise<{ note: Note; contactId: string; hasPortalLink: boolean }>;
  /** `mentions`: user ids tagged with @Name. Each must be able to open the record; each gets a notification. */
  /** `extra` marks notes taken during a call or a meeting (quick notes), with an optional duration. */
  addNote(subjectType: 'lead' | 'deal', subjectId: string, body: string, mentions?: string[], extra?: { kind?: NoteKind; durationMinutes?: number }): Promise<Note>;
  /** Records an email written from a template as a note (and, for leads, as the last contact time). */
  logEmail(subjectType: 'lead' | 'deal', subjectId: string, email: { to: string; subject: string }): Promise<Note>;

  listCustomFields(): Promise<CustomFieldDef[]>;
  createCustomField(input: CustomFieldInput): Promise<CustomFieldDef>;
  updateCustomField(id: string, input: { label: string; options: string[] }): Promise<CustomFieldDef>;
  /** Removes the field; stored values stay hidden in records until the field is re-created. */
  deleteCustomField(id: string): Promise<void>;
  moveCustomField(id: string, direction: -1 | 1): Promise<void>;

  listTemplates(): Promise<EmailTemplate[]>;
  saveTemplate(id: string | null, input: TemplateInput): Promise<EmailTemplate>;
  deleteTemplate(id: string): Promise<void>;

  listRules(): Promise<AutomationRule[]>;
  saveRule(id: string | null, input: RuleInput): Promise<AutomationRule>;
  deleteRule(id: string): Promise<void>;

  getLeadForm(): Promise<LeadFormSettings>;
  saveLeadForm(input: LeadFormSettingsInput): Promise<LeadFormSettings>;
  /** New public link; the old one stops working. */
  rotateLeadFormKey(): Promise<LeadFormSettings>;
  /** Public (no sign-in). 404 when the link is wrong or the form is switched off. */
  getPublicForm(key: string): Promise<PublicLeadForm>;
  submitPublicForm(key: string, input: PublicSubmission): Promise<void>;

  listPipelines(): Promise<Pipeline[]>;
  savePipeline(pipeline: Pipeline): Promise<Pipeline>;
  getBoard(pipelineId: string, filters: { ownerId?: string }): Promise<{ pipeline: Pipeline; deals: Deal[] }>;
  getDeal(id: string): Promise<Deal>;
  createDeal(input: CreateDealInput): Promise<Deal>;
  updateDeal(id: string, patch: DealPatch): Promise<Deal>;
  moveDeal(id: string, input: MoveDealInput): Promise<Deal>;
  getDealHistory(id: string): Promise<StageChange[]>;

  listFollowUps(params: { scope: FollowUpScope; dealId?: string; leadId?: string }): Promise<FollowUp[]>;
  createFollowUp(subject: { dealId?: string; leadId?: string }, input: FollowUpInput): Promise<FollowUp>;
  updateFollowUp(id: string, action: FollowUpAction): Promise<FollowUp>;

  /** Follow-ups due in [from, to) and open deals expected to close between those dates. Range ≤ 62 days. */
  getCalendar(params: { from: string; to: string; ownerId?: string }): Promise<CalendarData>;

  /** Monthly targets with progress. Reps get their own row (plus team totals); others get everyone. */
  getTargets(month: string): Promise<TargetsData>;
  /** Owners/managers only. amountMinor null or 0 removes the target. */
  setTarget(input: SetTargetInput): Promise<void>;

  listAttachments(subjectType: 'lead' | 'deal', subjectId: string): Promise<Attachment[]>;
  uploadAttachment(subjectType: 'lead' | 'deal', subjectId: string, file: File): Promise<Attachment>;
  /** Starts a browser download of the file. */
  downloadAttachment(attachment: Attachment): Promise<void>;
  /** The uploader, or an owner/manager. */
  deleteAttachment(id: string): Promise<void>;

  listCompanies(q?: string): Promise<CompanySummary[]>;
  /** By company name (case-insensitive). 404 when the caller can see nothing for that company. */
  getCompany(name: string): Promise<CompanyDetail>;

  getDashboard(params: { ownerId?: string; periodDays: number }): Promise<DashboardData>;
  getReports(params: { currency?: string; months: number; ownerId?: string }): Promise<ReportsData>;
  /** What each person did between two calendar days (workspace timezone). Reps get only themselves. */
  getWorkReport(params: { from: string; to: string; userId?: string }): Promise<WorkReport>;
  getWorkSchedule(): Promise<WorkSchedule>;
  saveWorkSchedule(schedule: WorkSchedule): Promise<WorkSchedule>;
  /** View-only links to a frozen copy of a work report (owners and managers). */
  listWorkShares(): Promise<WorkShare[]>;
  createWorkShare(input: WorkShareInput): Promise<WorkShare>;
  revokeWorkShare(id: string): Promise<void>;
  /** Public: no sign-in. 404 when the link is unknown, switched off or expired. */
  getSharedReport(token: string): Promise<SharedWorkReport>;

  /** Payments on a won deal. Visible to its owner and to anyone who can manage payments. */
  getDealPayments(dealId: string): Promise<DealPayments>;
  /** Replaces the instalments still due (received ones are kept). */
  saveDealPaymentPlan(dealId: string, input: PaymentPlanInput): Promise<DealPayments>;
  receivePayment(installmentId: string, input: ReceivePaymentInput): Promise<DealPayments>;
  /** Puts a received instalment back to due (a mistake was made). */
  undoPayment(installmentId: string): Promise<DealPayments>;
  /** Won deals with their payment state (owners, managers and the accounts team see all; reps their own). */
  listPayments(filter: PaymentListFilter): Promise<PaymentRow[]>;
  /** Owner only. */
  setAccountsTeam(userId: string, accountsTeam: boolean): Promise<Member>;

  /** Client portal for one client (contact): their links and the conversation. */
  getClientPortal(contactId: string): Promise<ClientPortalAdmin>;
  createPortalLink(contactId: string, input: PortalLinkInput): Promise<PortalLink>;
  revokePortalLink(id: string): Promise<void>;
  /** Team reply in the client's conversation (optionally marks their open questions answered). */
  replyToClient(contactId: string, input: TeamReplyInput): Promise<ClientPortalAdmin>;
  setQueryResolved(messageId: string, resolved: boolean): Promise<ClientPortalAdmin>;
  /** Client questions the caller can answer. */
  listClientQueries(filter: PortalQueryFilter): Promise<PortalQueryRow[]>;
  /** Public (no sign-in): what the client sees. 404 when the link is unknown, switched off or expired. */
  openPortal(token: string): Promise<ClientPortalView>;
  /** Public: the client asks a question. */
  askFromPortal(token: string, input: ClientQueryInput): Promise<ClientPortalView>;

  /** Quick search across leads and deals the caller can see (max 6 of each). */
  search(q: string): Promise<SearchResults>;

  previewImport(fileName: string, csvText: string, mapping: ColumnMapping): Promise<ImportPreview>;
  commitImport(previewId: string): Promise<ImportJob>;
  getImport(id: string): Promise<ImportJob>;

  listActivity(params: { actorId?: string; cursor?: string | null }): Promise<Page<ActivityEvent>>;
  listNotifications(): Promise<AppNotification[]>;
  markNotificationRead(id: string): Promise<void>;
  markAllNotificationsRead(): Promise<void>;

  submitContact(input: { name: string; email: string; topic: string; message: string }): Promise<void>;
}

const mode = (import.meta.env.VITE_DATA_MODE ?? 'demo') as 'demo' | 'api';

export const api: CrmApi =
  mode === 'api' ? createHttpApi(import.meta.env.VITE_API_BASE_URL ?? '/api/v1') : createDemoApi();
