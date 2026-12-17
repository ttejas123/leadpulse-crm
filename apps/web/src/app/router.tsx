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
import {
  ActivitySettings,
  MembersSettings,
  NotificationsPage,
  PipelineSettings,
  PreferencesSettings,
  ProfileSettings,
  WorkspaceSettings,
} from '@/features/settings/SettingsPages';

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
            ],
          },
          { path: 'imports/new', element: <RequireCap cap="imports.run"><ImportWizard /></RequireCap> },
          { path: 'notifications', element: <NotificationsPage /> },
          { path: 'settings', element: <Navigate to="/app/settings/profile" replace /> },
          { path: 'settings/profile', element: <ProfileSettings /> },
          { path: 'settings/preferences', element: <PreferencesSettings /> },
          { path: 'settings/workspace', element: <WorkspaceSettings /> },
          { path: 'settings/members', element: <MembersSettings /> },
          { path: 'settings/pipelines', element: <RequireCap cap="pipelines.configure"><PipelineSettings /></RequireCap> },
          { path: 'settings/activity', element: <RequireCap cap="audit.view"><ActivitySettings /></RequireCap> },
          { path: '*', element: <NotFound /> },
        ],
      },
      { path: '/403', element: <Forbidden /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);
