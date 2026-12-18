import { useEffect, type ReactNode } from 'react';
import { Navigate, useLocation, useBlocker } from 'react-router-dom';
import type { Capability } from '@leadpulse/contracts';
import { useSession } from './session';
import { LogoMark } from '@/components/Icon';

export function FullPageLoader() {
  return (
    <div className="error-page" aria-busy="true">
      <div className="stack" style={{ alignItems: 'center' }}>
        <LogoMark size={32} />
        <span className="eyebrow">Loading your workspace</span>
      </div>
    </div>
  );
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { session, loading } = useSession();
  const loc = useLocation();
  if (loading) return <FullPageLoader />;
  if (!session) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <>{children}</>;
}

/** Display-level guard only — the API independently enforces every capability. */
export function RequireCap({ cap, children }: { cap: Capability; children: ReactNode }) {
  const { can } = useSession();
  if (!can(cap)) return <Navigate to="/403" replace />;
  return <>{children}</>;
}

/** Signed-in users skip public auth pages and land in their workspace. */
export function RedirectIfAuthed({ children }: { children: ReactNode }) {
  const { session, loading } = useSession();
  if (loading) return <FullPageLoader />;
  if (session) return <Navigate to="/app" replace />;
  return <>{children}</>;
}

/** Warn before leaving a form with unsaved changes (route change and tab close). */
export function useDirtyGuard(dirty: boolean) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state === 'blocked') {
      if (window.confirm('You have unsaved changes. Leave without saving?')) blocker.proceed();
      else blocker.reset();
    }
  }, [blocker]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);
}

export function usePageTitle(title: string) {
  useEffect(() => {
    const prev = document.title;
    document.title = `${title} · LeadPulse`;
    return () => {
      document.title = prev;
    };
  }, [title]);
}
