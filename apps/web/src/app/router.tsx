import { createBrowserRouter, Navigate, Outlet } from 'react-router-dom';
import { AppShell } from './AppShell';
import { RedirectIfAuthed, RequireAuth, RequireCap } from './guards';
import { MarketingLayout } from '@/pages/marketing/MarketingLayout';
import { Home } from '@/pages/marketing/Home';
import { Contact, Demo, Features, Help, Privacy, Terms } from '@/pages/marketing/Pages';
import { AcceptInvite, ForgotPassword, Login, Onboarding, ResetPassword, Signup, VerifyEmail } from '@/pages/auth/AuthPages';
import { Forbidden, NotFound, RouteError } from '@/pages/ErrorPages';
import { Dashboard } from '@/features/dashboard/Dashboard';
import { LeadsPage } from '@/features/leads/LeadsPage';
import { LeadDetail } from '@/features/leads/LeadDetail';
import { BoardPage, PipelineIndex } from '@/features/pipeline/BoardPage';
import { DealDetail } from '@/features/pipeline/DealDetail';
import { FollowUpsPage } from '@/features/followups/FollowUpsPage';
import { ImportWizard } from '@/features/imports/ImportWizard';
import { ReportsPage } from '@/features/reports/ReportsPage';
import { CalendarPage } from '@/features/calendar/CalendarPage';
import { TargetsPage } from '@/features/targets/TargetsPage';
import { CompaniesPage, CompanyDetail } from '@/features/companies/CompaniesPage';
import {
  ActivitySettings,
  MembersSettings,
  NotificationsPage,
  PipelineSettings,
  PreferencesSettings,
  ProfileSettings,
  WorkspaceSettings,
} from '@/features/settings/SettingsPages';
import { AutomationsSettings, CustomFieldsSettings, LeadFormSettingsPage, TemplatesSettings } from '@/features/settings/WorkspaceTools';
import { PublicForm } from '@/pages/PublicForm';
import { SharedReport } from '@/pages/SharedReport';
import { ClientPortal } from '@/pages/ClientPortal';
import { ClientQueriesPage } from '@/features/portal/ClientPortalPanel';
import { WorkReportPage } from '@/features/reports/WorkReportPage';
import { PaymentsPage } from '@/features/payments/PaymentsPage';
import { NotesPage } from '@/features/notes/NotesPage';

/** Viewers are report-only; CRM record screens are for reps, managers and owners. */
function CrmOnly() {
  return (
    <RequireCap cap="leads.write">
      <Outlet />
    </RequireCap>
  );
}

export const router = createBrowserRouter([
  {
    errorElement: <RouteError />,
    children: [
      {
        element: <MarketingLayout />,
        children: [
          { path: '/', element: <Home /> },
          { path: '/features', element: <Features /> },
          { path: '/demo', element: <Demo /> },
          { path: '/help', element: <Help /> },
          { path: '/contact', element: <Contact /> },
          { path: '/privacy', element: <Privacy /> },
          { path: '/terms', element: <Terms /> },
        ],
      },
      { path: '/login', element: <RedirectIfAuthed><Login /></RedirectIfAuthed> },
      { path: '/signup', element: <RedirectIfAuthed><Signup /></RedirectIfAuthed> },
      { path: '/verify-email', element: <VerifyEmail /> },
      { path: '/forgot-password', element: <ForgotPassword /> },
      { path: '/reset-password', element: <ResetPassword /> },
      { path: '/invite/:token', element: <AcceptInvite /> },
      { path: '/f/:key', element: <PublicForm /> },
      { path: '/r/:token', element: <SharedReport /> },
      { path: '/portal/:token', element: <ClientPortal /> },
      { path: '/onboarding', element: <Onboarding /> },
      {
        path: '/app',
        element: (
          <RequireAuth>
            <AppShell />
          </RequireAuth>
        ),
        children: [
          { index: true, element: <Navigate to="/app/dashboard" replace /> },
          { path: 'dashboard', element: <Dashboard /> },
          {
            element: <CrmOnly />,
            children: [
              { path: 'leads', element: <LeadsPage /> },
              { path: 'leads/:leadId', element: <LeadDetail /> },
              { path: 'pipelines', element: <PipelineIndex /> },
              { path: 'pipelines/:pipelineId', element: <BoardPage /> },
              { path: 'deals/:dealId', element: <DealDetail /> },
              { path: 'follow-ups', element: <FollowUpsPage /> },
              { path: 'calendar', element: <CalendarPage /> },
              { path: 'notes', element: <NotesPage /> },
              { path: 'companies', element: <CompaniesPage /> },
              { path: 'companies/:name', element: <CompanyDetail /> },
            ],
          },
          { path: 'reports', element: <RequireCap cap="reports.view"><ReportsPage /></RequireCap> },
          { path: 'reports/work', element: <RequireCap cap="reports.view"><WorkReportPage /></RequireCap> },
          { path: 'payments', element: <PaymentsPage /> },
          { path: 'queries', element: <ClientQueriesPage /> },
          { path: 'targets', element: <RequireCap cap="reports.view"><TargetsPage /></RequireCap> },
          { path: 'imports/new', element: <RequireCap cap="imports.run"><ImportWizard /></RequireCap> },
          { path: 'notifications', element: <NotificationsPage /> },
          { path: 'settings', element: <Navigate to="/app/settings/profile" replace /> },
          { path: 'settings/profile', element: <ProfileSettings /> },
          { path: 'settings/preferences', element: <PreferencesSettings /> },
          { path: 'settings/workspace', element: <WorkspaceSettings /> },
          { path: 'settings/members', element: <MembersSettings /> },
          { path: 'settings/pipelines', element: <RequireCap cap="pipelines.configure"><PipelineSettings /></RequireCap> },
          { path: 'settings/fields', element: <RequireCap cap="workspace.configure"><CustomFieldsSettings /></RequireCap> },
          { path: 'settings/templates', element: <RequireCap cap="templates.write"><TemplatesSettings /></RequireCap> },
          { path: 'settings/automations', element: <RequireCap cap="workspace.configure"><AutomationsSettings /></RequireCap> },
          { path: 'settings/lead-form', element: <RequireCap cap="workspace.configure"><LeadFormSettingsPage /></RequireCap> },
          { path: 'settings/activity', element: <RequireCap cap="audit.view"><ActivitySettings /></RequireCap> },
          { path: '*', element: <NotFound /> },
        ],
      },
      { path: '/403', element: <Forbidden /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);
