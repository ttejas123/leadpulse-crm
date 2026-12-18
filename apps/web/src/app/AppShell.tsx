import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { canManagePayments, type Role } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { resetDemo } from '@/lib/demoApi';
import { Icon, LogoMark, type IconName } from '@/components/Icon';
import { Avatar, Badge, useToast } from '@/components/ui';
import { ThemeToggle } from '@/components/ThemeToggle';
import { CommandPalette } from '@/components/CommandPalette';
import { CurrencySwitcher } from '@/components/CurrencySwitcher';
import { useDisplayCurrency } from '@/lib/currency';
import { QuickNoteButton, QuickNoteProvider } from '@/features/shared/QuickNote';
import { ROLE_LABEL, useAuthed } from './session';

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  show: boolean;
  badge?: number;
}

const CRUMB_LABELS: Record<string, string> = {
  app: 'Workspace',
  dashboard: 'Dashboard',
  leads: 'Contacts & leads',
  pipelines: 'Deals board',
  deals: 'Deals',
  'follow-ups': 'Follow-ups',
  imports: 'Imports',
  new: 'New import',
  settings: 'Settings',
  profile: 'Profile',
  workspace: 'Workspace',
  members: 'Team & roles',
  activity: 'Activity',
  preferences: 'Preferences',
  notifications: 'Notifications',
  reports: 'Reports',
  work: 'Work reports',
  payments: 'Payments',
  queries: 'Client queries',
  notes: 'Notes',
  calendar: 'Calendar',
  targets: 'Targets',
  fields: 'Custom fields',
  templates: 'Email templates',
  automations: 'Automations',
  'lead-form': 'Website form',
  companies: 'Companies',
};

function Breadcrumbs() {
  const { pathname } = useLocation();
  const parts = pathname.split('/').filter(Boolean);
  const crumbs = parts.map((p, i) => ({ href: '/' + parts.slice(0, i + 1).join('/'), label: CRUMB_LABELS[p] ?? 'Detail' }));
  const visible = crumbs.filter((c) => c.href !== '/app' && !/^\/app\/(deals|pipelines)$/.test(c.href));
  return (
    <nav aria-label="Breadcrumb" className="crumbs">
      <Link to="/app/dashboard">Workspace</Link>
      {visible.map((c, i) => (
        <span key={c.href} className="row" style={{ gap: 8, minWidth: 0 }}>
          <Icon name="chevron" size={12} />
          {i === visible.length - 1 ? <span aria-current="page">{c.label}</span> : <Link to={c.href}>{c.label}</Link>}
        </span>
      ))}
    </nav>
  );
}

function useClickAway(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);
  return ref;
}

export function AppShell() {
  const { session, can, signOut, setSession } = useAuthed();
  const nav = useNavigate();
  const loc = useLocation();
  const toast = useToast();
  const qc = useQueryClient();
  const [drawer, setDrawer] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [wsOpen, setWsOpen] = useState(false);
  const { country: displayCountry } = useDisplayCurrency();
  const profileRef = useClickAway(profileOpen, () => setProfileOpen(false));
  const wsRef = useClickAway(wsOpen, () => setWsOpen(false));

  useEffect(() => setDrawer(false), [loc.pathname]);

  const notifications = useQuery({ queryKey: ['notifications'], queryFn: () => api.listNotifications(), refetchInterval: 30_000 });
  const unread = (notifications.data ?? []).filter((n) => !n.readAt).length;
  const pipelines = useQuery({ queryKey: ['pipelines'], queryFn: () => api.listPipelines(), enabled: session.role !== 'viewer' });
  const overdue = useQuery({
    queryKey: ['follow-ups', 'overdue'],
    queryFn: () => api.listFollowUps({ scope: 'overdue' }),
    enabled: session.role !== 'viewer',
  });

  const firstPipeline = pipelines.data?.[0]?.id;
  const crm = session.role !== 'viewer';
  const collects = canManagePayments({ role: session.role, accountsTeam: session.accountsTeam });
  const payments = useQuery({ queryKey: ['payments-list'], queryFn: () => api.listPayments('all'), enabled: collects, staleTime: 60_000 });
  const overduePayments = (payments.data ?? []).filter((r) => r.summary.state === 'overdue').length;
  const answersQueries = crm || collects;
  const queries = useQuery({ queryKey: ['client-queries', 'open'], queryFn: () => api.listClientQueries('open'), enabled: answersQueries, refetchInterval: 60_000 });

  const items: { label: string; items: NavItem[] }[] = [
    {
      label: 'Sell',
      items: [
        { to: '/app/dashboard', label: 'Dashboard', icon: 'dashboard', show: true },
        { to: '/app/leads', label: 'Contacts & leads', icon: 'leads', show: crm },
        { to: '/app/notes', label: 'Notes', icon: 'pen', show: crm },
        { to: '/app/companies', label: 'Companies', icon: 'building', show: crm },
        { to: firstPipeline ? `/app/pipelines/${firstPipeline}` : '/app/pipelines', label: 'Deals board', icon: 'board', show: crm },
        { to: '/app/follow-ups', label: 'Follow-ups', icon: 'clock', show: crm, badge: overdue.data?.length || undefined },
        { to: '/app/calendar', label: 'Calendar', icon: 'calendar', show: crm },
        { to: '/app/payments', label: 'Payments', icon: 'wallet', show: collects || session.role === 'rep', badge: overduePayments || undefined },
        { to: '/app/queries', label: 'Client queries', icon: 'chat', show: answersQueries, badge: queries.data?.length || undefined },
        { to: '/app/reports', label: 'Reports', icon: 'chart', show: can('reports.view') },
        { to: '/app/reports/work', label: 'Work reports', icon: 'activity', show: can('reports.view') },
        { to: '/app/targets', label: 'Targets', icon: 'target', show: can('reports.view') },
        { to: '/app/imports/new', label: 'Import CSV', icon: 'upload', show: can('imports.run') },
      ],
    },
    {
      label: 'Workspace',
      items: [
        { to: '/app/notifications', label: 'Notifications', icon: 'bell', show: true, badge: unread || undefined },
        { to: '/app/settings/pipelines', label: 'Pipelines', icon: 'list', show: can('pipelines.configure') },
        { to: '/app/settings/automations', label: 'Automations', icon: 'pulse', show: can('workspace.configure') },
        { to: '/app/settings/members', label: 'Team & roles', icon: 'users', show: true },
        { to: '/app/settings/activity', label: 'Activity log', icon: 'activity', show: can('audit.view') },
        { to: '/app/settings/workspace', label: 'Settings', icon: 'settings', show: true },
      ],
    },
  ];

  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => setSearchOpen(false), [loc.pathname]);
  const paletteLinks = items.flatMap((g) => g.items.filter((i) => i.show).map((i) => ({ label: i.label, to: i.to, icon: i.icon })));
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

  async function switchRole(role: Role) {
    const s = await api.signInDemo(role);
    setSession(s);
    setWsOpen(false);
    toast(`Now viewing as ${ROLE_LABEL[role]} (${s.user.name})`);
    nav('/app/dashboard');
  }

  return (
    <QuickNoteProvider key={session.user.id} userId={session.user.id} enabled={can('leads.write')}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      {api.mode === 'demo' && (
        <div className="demo-banner" role="note">
          <Icon name="sparkle" size={14} />
          <span>
            Demo workspace · fictional data stored only in this browser · signed in as <strong>{session.user.name}</strong> ({ROLE_LABEL[session.role]})
          </span>
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => {
              resetDemo();
              qc.invalidateQueries();
              toast('Demo data has been reset.');
            }}
          >
            Reset demo data
          </button>
        </div>
      )}
      <div className="app-shell">
        {drawer && <div className="overlay" style={{ zIndex: 110 }} onClick={() => setDrawer(false)} />}
        <aside className={`sidebar ${drawer ? 'open' : ''}`} aria-label="Workspace navigation">
          <Link to="/app/dashboard" className="logo" style={{ padding: '0 8px' }}>
            <LogoMark size={20} />
            LeadPulse
          </Link>

          <div style={{ position: 'relative' }} ref={wsRef}>
            <button className="ws-switcher" aria-haspopup="menu" aria-expanded={wsOpen} onClick={() => setWsOpen((v) => !v)}>
              <span className="ws-mark">{session.workspace.name[0]}</span>
              <span className="grow" style={{ minWidth: 0 }}>
                <span style={{ display: 'block', fontWeight: 600, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {session.workspace.name}
                </span>
                <span className="xs muted">{ROLE_LABEL[session.role]}</span>
              </span>
              <Icon name="chevron" size={14} style={{ transform: 'rotate(90deg)', color: 'var(--muted)' }} />
            </button>
            {wsOpen && (
              <div className="menu" role="menu" style={{ left: 0, right: 'auto', width: '100%' }}>
                <div className="side-label">Workspaces</div>
                <button className="menu-item" role="menuitem" onClick={() => setWsOpen(false)}>
                  <span className="ws-mark" style={{ width: 22, height: 22, fontSize: 13 }}>
                    {session.workspace.name[0]}
                  </span>
                  {session.workspace.name}
                  <Icon name="check" size={14} style={{ marginLeft: 'auto', color: 'var(--accent-text)' }} />
                </button>
                <button className="menu-item" role="menuitem" onClick={() => nav('/onboarding')}>
                  <Icon name="plus" size={14} /> Create workspace
                </button>
                {api.mode === 'demo' && (
                  <>
                    <div className="side-label">Demo: view as role</div>
                    {(['owner', 'manager', 'rep', 'viewer'] as Role[]).map((r) => (
                      <button key={r} className="menu-item" role="menuitem" onClick={() => switchRole(r)}>
                        {ROLE_LABEL[r]}
                        {session.role === r && <Icon name="check" size={14} style={{ marginLeft: 'auto', color: 'var(--accent-text)' }} />}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          {items.map((group) => (
            <nav key={group.label} className="side-nav" aria-label={group.label}>
              <div className="side-label">{group.label}</div>
              {group.items
                .filter((i) => i.show)
                .map((i) => (
                  <NavLink key={i.label} to={i.to} end={i.to === '/app/reports'} className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}>
                    <Icon name={i.icon} />
                    {i.label}
                    {i.badge ? (
                      <span className="pill" aria-label={`${i.badge} pending`}>
                        {i.badge}
                      </span>
                    ) : null}
                  </NavLink>
                ))}
            </nav>
          ))}

          <div className="sidebar-foot card" style={{ padding: 16 }}>
            <div className="eyebrow" style={{ fontSize: 10 }}>
              Tip
            </div>
            <p className="xs muted" style={{ margin: '8px 0 0' }}>
              On the board, focus a deal card and press <strong>Space</strong> to pick it up, then use the arrow keys to move it between stages.
            </p>
          </div>
        </aside>

        <div className="app-main">
          <header className="app-header">
            <button className="btn btn-ghost btn-icon mobile-only" aria-label="Open navigation" onClick={() => setDrawer(true)}>
              <Icon name="menu" />
            </button>
            <Breadcrumbs />
            <div className="grow" />
            <button type="button" className="search-trigger" onClick={() => setSearchOpen(true)} aria-label="Search" aria-keyshortcuts="Control+K Meta+K">
              <Icon name="search" size={15} />
              <span className="label-text">{crm ? 'Search leads, deals, companies…' : 'Jump to…'}</span>
              <kbd>{isMac ? '⌘K' : 'Ctrl K'}</kbd>
            </button>
            <QuickNoteButton />
            <ThemeToggle />
            <CurrencySwitcher />
            <Link to="/app/notifications" className="btn btn-ghost btn-icon" aria-label={`Notifications, ${unread} unread`} style={{ position: 'relative' }}>
              <Icon name="bell" />
              {unread > 0 && (
                <span style={{ position: 'absolute', top: 6, right: 6, width: 8, height: 8, borderRadius: '50%', background: 'var(--danger)' }} />
              )}
            </Link>
            <div style={{ position: 'relative' }} ref={profileRef}>
              <button className="btn btn-ghost" style={{ paddingLeft: 6 }} aria-haspopup="menu" aria-expanded={profileOpen} onClick={() => setProfileOpen((v) => !v)}>
                <Avatar name={session.user.name} />
                <span className="small" style={{ fontWeight: 500 }}>
                  {session.user.name.split(' ')[0]}
                </span>
              </button>
              {profileOpen && (
                <div className="menu" role="menu">
                  <div style={{ padding: '8px 12px 12px' }}>
                    <div style={{ fontWeight: 600 }}>{session.user.name}</div>
                    <div className="xs muted">{session.user.email}</div>
                    <div style={{ marginTop: 8 }}>
                      <Badge tone="gold">{ROLE_LABEL[session.role]}</Badge>
                    </div>
                  </div>
                  <hr className="hairline" />
                  <button className="menu-item" role="menuitem" onClick={() => (setProfileOpen(false), nav('/app/settings/profile'))}>
                    <Icon name="users" size={16} /> Profile
                  </button>
                  <button className="menu-item" role="menuitem" onClick={() => (setProfileOpen(false), nav('/app/settings/preferences'))}>
                    <Icon name="settings" size={16} /> Preferences
                  </button>
                  <button
                    className="menu-item"
                    role="menuitem"
                    onClick={async () => {
                      await signOut();
                      nav('/login');
                    }}
                  >
                    <Icon name="logout" size={16} /> Sign out
                  </button>
                </div>
              )}
            </div>
          </header>
          <main id="main" className="app-content" tabIndex={-1}>
            {/* Re-render the page when the display currency changes, so every amount updates at once. */}
            <Outlet key={displayCountry || 'as-entered'} />
          </main>
        </div>
      </div>
      <CommandPalette open={searchOpen} onClose={() => setSearchOpen(false)} links={paletteLinks} searchRecords={crm} />
    </QuickNoteProvider>
  );
}

export function PageHead({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="page-head fade-up">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="row-wrap">{actions}</div>}
    </div>
  );
}
