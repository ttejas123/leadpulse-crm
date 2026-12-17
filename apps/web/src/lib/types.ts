import type { FollowUpStatus, ImportStatus, LeadStatus, Role, StageOutcome } from '@leadpulse/contracts';

export type { Role, LeadStatus, StageOutcome, FollowUpStatus, ImportStatus };

export interface Member {
  id: string;
  name: string;
  email: string;
  role: Role;
  status: 'active' | 'invited' | 'deactivated';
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
}

export interface Note {
  id: string;
  subjectType: 'lead' | 'deal';
  subjectId: string;
  authorId: string;
  body: string;
  createdAt: string;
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
