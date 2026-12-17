import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { can as canRole, type Capability, type Role } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import type { Member, Session } from '@/lib/types';

interface SessionCtx {
  session: Session | null;
  loading: boolean;
  setSession: (s: Session | null) => void;
  signOut: () => Promise<void>;
  can: (cap: Capability) => boolean;
}

const Ctx = createContext<SessionCtx | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [session, setSessionState] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    api
      .getSession()
      .then((s) => alive && setSessionState(s))
      .catch(() => alive && setSessionState(null))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  // Keep tabs in sync (demo store is shared via localStorage).
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== 'leadpulse.demo.v1') return;
      api.getSession().then((s) => {
        setSessionState((prev) => {
          if (prev?.user.id !== s?.user.id) qc.clear();
          return s;
        });
      });
      qc.invalidateQueries();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [qc]);

  const setSession = useCallback(
    (s: Session | null) => {
      // Reset all tenant-scoped cached data on identity/workspace change.
      qc.cancelQueries();
      qc.clear();
      setSessionState(s);
    },
    [qc],
  );

  const signOut = useCallback(async () => {
    await api.signOut().catch(() => {});
    setSession(null);
  }, [setSession]);

  const can = useCallback((cap: Capability) => (session ? canRole(session.role, cap) : false), [session]);

  return <Ctx.Provider value={{ session, loading, setSession, signOut, can }}>{children}</Ctx.Provider>;
}

export function useSession() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useSession outside SessionProvider');
  return ctx;
}

/** Only for use inside the authenticated shell. */
export function useAuthed() {
  const ctx = useSession();
  if (!ctx.session) throw new Error('useAuthed outside authenticated route');
  return { ...ctx, session: ctx.session };
}

export function useMembers() {
  const { session } = useSession();
  const q = useQuery({ queryKey: ['members', session?.workspace.id], queryFn: () => api.listMembers(), enabled: !!session, staleTime: 60_000 });
  const members = q.data ?? [];
  const byId = (id?: string) => members.find((m) => m.id === id);
  const assignable = members.filter((m: Member) => m.status === 'active' && m.role !== 'viewer');
  return { ...q, members, byId, assignable };
}

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Workspace owner',
  manager: 'Sales manager',
  rep: 'Sales rep',
  viewer: 'Read-only viewer',
};
