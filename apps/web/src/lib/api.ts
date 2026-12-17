import type {
  CreateDealInput,
  CreateLeadInput,
  FollowUpInput,
  MoveDealInput,
  Page,
  Role,
  SignupInput,
  UpdateLeadInput,
} from '@leadpulse/contracts';
import type {
  ActivityEvent,
  AppNotification,
  ColumnMapping,
  DashboardData,
  Deal,
  FollowUp,
  ImportJob,
  ImportPreview,
  Lead,
  LeadStatus,
  Member,
  Note,
  Pipeline,
  Session,
  StageChange,
  Workspace,
} from './types';
import { createDemoApi } from './demoApi';
import { createHttpApi } from './httpApi';

export interface LeadFilters {
  q?: string;
  ownerId?: string;
  status?: LeadStatus | '';
  source?: string;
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
  addNote(subjectType: 'lead' | 'deal', subjectId: string, body: string): Promise<Note>;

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

  getDashboard(params: { ownerId?: string; periodDays: number }): Promise<DashboardData>;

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
