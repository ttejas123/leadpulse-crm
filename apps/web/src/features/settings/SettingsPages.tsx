import { useEffect, useState, type FormEvent } from 'react';
import { NavLink, Link, useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ROLES, type Role } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { CURRENCIES, formatDateTime, relativeTime, TIMEZONES } from '@/lib/format';
import type { Member, Pipeline, Stage } from '@/lib/types';
import { PageHead } from '@/app/AppShell';
import { useDirtyGuard, usePageTitle } from '@/app/guards';
import { ROLE_LABEL, useAuthed, useMembers } from '@/app/session';
import { Avatar, Badge, Button, ConfirmDialog, Dialog, EmptyState, ErrorState, Input, Select, TableSkeleton, useToast } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { ThemeToggle } from '@/components/ThemeToggle';

function SettingsNav() {
  const { can } = useAuthed();
  const links = [
    { to: '/app/settings/profile', label: 'Profile', show: true },
    { to: '/app/settings/preferences', label: 'Preferences', show: true },
    { to: '/app/settings/workspace', label: 'Workspace', show: true },
    { to: '/app/settings/members', label: 'Team & roles', show: true },
    { to: '/app/settings/pipelines', label: 'Pipelines', show: can('pipelines.configure') },
    { to: '/app/settings/fields', label: 'Custom fields', show: can('workspace.configure') },
    { to: '/app/settings/templates', label: 'Email templates', show: can('templates.write') },
    { to: '/app/settings/automations', label: 'Automations', show: can('workspace.configure') },
    { to: '/app/settings/lead-form', label: 'Website form', show: can('workspace.configure') },
    { to: '/app/settings/activity', label: 'Activity', show: can('audit.view') },
  ];
  return (
    <nav className="settings-nav" aria-label="Settings">
      {links
        .filter((l) => l.show)
        .map((l) => (
          <NavLink key={l.to} to={l.to} className={({ isActive }) => (isActive ? 'active' : '')}>
            {l.label}
          </NavLink>
        ))}
    </nav>
  );
}

export function SettingsFrame({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  usePageTitle(title);
  return (
    <>
      <PageHead title="Settings" subtitle={subtitle} />
      <SettingsNav />
      <h2 className="sr-only">{title}</h2>
      {children}
    </>
  );
}

/* ================================================================= Profile */
export function ProfileSettings() {
  const { session, setSession, signOut } = useAuthed();
  const toast = useToast();
  const nav = useNavigate();
  const [name, setName] = useState(session.user.name);
  const [tz, setTz] = useState(session.user.timezone);
  const [error, setError] = useState('');
  const dirty = name !== session.user.name || tz !== session.user.timezone;
  useDirtyGuard(dirty);

  const save = useMutation({
    mutationFn: () => api.updateProfile({ name, timezone: tz }),
    onSuccess: (user) => {
      setSession({ ...session, user });
      toast('Profile saved');
    },
    onError: (e) => setError(e instanceof ApiError && e.fields?.name ? e.fields.name : errorMessage(e)),
  });

  return (
    <SettingsFrame title="Profile" subtitle="Your personal details and session.">
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <form
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return setError('Name is required');
            setError('');
            save.mutate();
          }}
          noValidate
        >
          <div className="row">
            <Avatar name={session.user.name} large />
            <div>
              <div style={{ fontWeight: 600 }}>{session.user.email}</div>
              <div className="xs muted">Email changes require re-verification and are handled by support during the pilot.</div>
            </div>
          </div>
          <Input label="Display name" required value={name} onChange={(e) => setName(e.target.value)} error={error} maxLength={120} />
          <Select label="Timezone" value={tz} onChange={(e) => setTz(e.target.value)} hint="Used to display due dates and activity times.">
            {[...new Set([tz, ...TIMEZONES])].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button type="submit" variant="primary" disabled={!dirty} loading={save.isPending}>
              Save profile
            </Button>
          </div>
        </form>
        <div className="stack">
          <section className="card stack">
            <h3 className="card-title">Password</h3>
            <p className="small muted" style={{ margin: 0 }}>
              We’ll email you a single-use link to choose a new password.
            </p>
            <Link to="/forgot-password" className="btn btn-sm" style={{ alignSelf: 'flex-start' }}>
              Send password reset link
            </Link>
          </section>
          <section className="card stack">
            <h3 className="card-title">Sessions</h3>
            <div className="row">
              <Icon name="shield" />
              <div className="grow">
                <div className="small" style={{ fontWeight: 600 }}>
                  This browser
                </div>
                <div className="xs muted">Current session</div>
              </div>
              <Badge tone="success">Active</Badge>
            </div>
            <Button
              variant="danger"
              size="sm"
              style={{ alignSelf: 'flex-start' }}
              onClick={async () => {
                await signOut();
                nav('/login');
              }}
            >
              Sign out
            </Button>
          </section>
        </div>
      </div>
    </SettingsFrame>
  );
}

/* ================================================================= Preferences */
const PREF_KEY = 'leadpulse.prefs';
export function readPrefs() {
  try {
    return { inApp: true, email: false, digest: false, reducedMotion: false, ...JSON.parse(localStorage.getItem(PREF_KEY) ?? '{}') };
  } catch {
    return { inApp: true, email: false, digest: false, reducedMotion: false };
  }
}

export function PreferencesSettings() {
  const toast = useToast();
  const [prefs, setPrefs] = useState(readPrefs);
  const set = (k: string, v: boolean) => {
    const next = { ...prefs, [k]: v };
    setPrefs(next);
    localStorage.setItem(PREF_KEY, JSON.stringify(next)); // UI preferences only — never credentials
    if (k === 'reducedMotion') document.documentElement.dataset.reducedMotion = String(v);
    toast('Preference saved');
  };
  const Row = ({ k, title, body, disabled }: { k: string; title: string; body: string; disabled?: boolean }) => (
    <label className="row between" style={{ padding: '16px 0', borderBottom: '1px solid var(--line)', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.6 : 1 }}>
      <span>
        <span style={{ display: 'block', fontWeight: 600 }}>{title}</span>
        <span className="small muted">{body}</span>
      </span>
      <input type="checkbox" className="toggle" checked={!!prefs[k as keyof typeof prefs]} disabled={disabled} onChange={(e) => set(k, e.target.checked)} />
    </label>
  );
  return (
    <SettingsFrame title="Preferences" subtitle="How LeadPulse notifies you and behaves on this device.">
      <div className="card" style={{ maxWidth: 720 }}>
        <h3 className="card-title">Appearance</h3>
        <div className="row between" style={{ padding: '16px 0', borderBottom: '1px solid var(--line)' }}>
          <span>
            <span style={{ display: 'block', fontWeight: 600 }}>Theme</span>
            <span className="small muted">Light, dark, or follow your device setting.</span>
          </span>
          <ThemeToggle />
        </div>
        <h3 className="card-title" style={{ marginTop: 32 }}>
          Notifications
        </h3>
        <Row k="inApp" title="In-app notifications" body="Assignments, overdue follow-ups and won deals." />
        <Row k="email" title="Email notifications" body="Available once a verified sender is configured for your workspace." disabled />
        <Row k="digest" title="Daily digest" body="A morning summary of today’s follow-ups (coming with email)." disabled />
        <h3 className="card-title" style={{ marginTop: 32 }}>
          Accessibility
        </h3>
        <Row k="reducedMotion" title="Reduce motion" body="Turn off animations and transitions. Your system setting is respected automatically." />
        <p className="xs muted" style={{ marginTop: 16, marginBottom: 0 }}>
          Dates use the en-GB format; locale selection arrives with additional translations.
        </p>
      </div>
    </SettingsFrame>
  );
}

/* ================================================================= Workspace */
export function WorkspaceSettings() {
  const { session, setSession, can } = useAuthed();
  const toast = useToast();
  const ws = session.workspace;
  const [form, setForm] = useState({ name: ws.name, slug: ws.slug, timezone: ws.timezone, defaultCurrency: ws.defaultCurrency });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [del, setDel] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const owner = can('workspace.update');
  const dirty = JSON.stringify(form) !== JSON.stringify({ name: ws.name, slug: ws.slug, timezone: ws.timezone, defaultCurrency: ws.defaultCurrency });
  useDirtyGuard(dirty && owner);

  const save = useMutation({
    mutationFn: () => api.updateWorkspace(form),
    onSuccess: (w) => {
      setSession({ ...session, workspace: w });
      toast('Workspace saved');
    },
    onError: (e) => {
      if (e instanceof ApiError && e.fields) setErrors(e.fields);
      else toast(errorMessage(e), 'error');
    },
  });

  return (
    <SettingsFrame title="Workspace" subtitle={owner ? 'Workspace-wide defaults.' : 'Only the workspace owner can change these settings.'}>
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <form
          className="card stack"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            setErrors({});
            save.mutate();
          }}
          noValidate
        >
          <fieldset disabled={!owner} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <Input label="Workspace name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={errors.name} />
            <Input label="Workspace URL" required value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} error={errors.slug} hint={`leadpulse.app/w/${form.slug}`} />
            <div className="grid-2" style={{ gap: 16 }}>
              <Select label="Timezone" value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })}>
                {[...new Set([form.timezone, ...TIMEZONES])].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </Select>
              <Select label="Default currency" value={form.defaultCurrency} onChange={(e) => setForm({ ...form, defaultCurrency: e.target.value })}>
                {[...new Set([form.defaultCurrency, ...CURRENCIES])].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </div>
          </fieldset>
          {owner && (
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button type="submit" variant="primary" disabled={!dirty} loading={save.isPending}>
                Save workspace
              </Button>
            </div>
          )}
        </form>
        {owner && (
          <section className="card stack" style={{ borderColor: 'var(--danger-line)' }}>
            <h3 className="card-title" style={{ color: 'var(--danger)' }}>
              Danger zone
            </h3>
            <p className="small muted" style={{ margin: 0 }}>
              Deleting the workspace schedules all its data for removal under the retention policy. It requires re-authentication and cannot be undone after the grace period.
            </p>
            <Button variant="danger" size="sm" style={{ alignSelf: 'flex-start' }} onClick={() => setDel(true)}>
              Delete workspace…
            </Button>
          </section>
        )}
      </div>
      <ConfirmDialog
        open={del}
        onClose={() => {
          setDel(false);
          setConfirmText('');
        }}
        title="Delete this workspace?"
        tone="danger"
        confirmLabel="Request deletion"
        onConfirm={() => {
          if (confirmText !== ws.slug) return;
          setDel(false);
          setConfirmText('');
          toast(api.mode === 'demo' ? 'Deletion is disabled in the demo workspace.' : 'Deletion requested. Check your email to re-authenticate.', 'error');
        }}
        body={
          <>
            Type <strong className="mono">{ws.slug}</strong> to confirm.
          </>
        }
      >
        <Input label="Workspace URL" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoComplete="off" />
      </ConfirmDialog>
    </SettingsFrame>
  );
}

/* ================================================================= Members */
export function MembersSettings() {
  const { session, can } = useAuthed();
  const { members, isLoading, isError, error, refetch } = useMembers();
  const qc = useQueryClient();
  const toast = useToast();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('rep');
  const [inviteErr, setInviteErr] = useState('');
  const [removing, setRemoving] = useState<Member | null>(null);
  const manage = can('members.manage');
  const invite = can('members.invite');
  const refresh = () => qc.invalidateQueries({ queryKey: ['members'] });

  const inviteMut = useMutation({
    mutationFn: () => api.inviteMember(email, role),
    onSuccess: () => {
      toast(`Invitation sent to ${email}`);
      setInviteOpen(false);
      setEmail('');
      refresh();
    },
    onError: (e) => setInviteErr(e instanceof ApiError && e.fields?.email ? e.fields.email : errorMessage(e)),
  });
  const roleMut = useMutation({
    mutationFn: ({ id, r }: { id: string; r: Role }) => api.updateMemberRole(id, r),
    onSuccess: (m) => {
      toast(`${m.name} is now ${ROLE_LABEL[m.role].toLowerCase()}`);
      refresh();
    },
    onError: (e) => {
      toast(errorMessage(e), 'error');
      refresh();
    },
  });
  const removeMut = useMutation({
    mutationFn: (id: string) => api.removeMember(id),
    onSuccess: () => {
      toast('Member removed');
      setRemoving(null);
      refresh();
    },
    onError: (e) => {
      toast(errorMessage(e), 'error');
      setRemoving(null);
    },
  });

  const accountsMut = useMutation({
    mutationFn: ({ id, on }: { id: string; on: boolean }) => api.setAccountsTeam(id, on),
    onSuccess: (m) => {
      toast(m.accountsTeam ? `${m.name} can now manage payments` : `${m.name} removed from the accounts team`);
      refresh();
      qc.invalidateQueries({ queryKey: ['payments-list'] });
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  const inviteRoles: Role[] = session.role === 'owner' ? ['manager', 'rep', 'viewer'] : ['rep', 'viewer'];

  return (
    <SettingsFrame title="Team & roles" subtitle="Who can access this workspace, and what they can do.">
      <div className="row between" style={{ marginBottom: 16 }}>
        <span className="small muted">{members.filter((m) => m.status === 'active').length} active members</span>
        {invite && (
          <Button variant="primary" icon="plus" onClick={() => setInviteOpen(true)}>
            Invite member
          </Button>
        )}
      </div>
      {isLoading ? (
        <TableSkeleton rows={4} />
      ) : isError ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Member</th>
                <th scope="col">Role</th>
                <th scope="col">
                  <span title="Can set up payment plans and record money received on won deals">Accounts team</span>
                </th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.id} style={{ opacity: m.status === 'deactivated' ? 0.5 : 1 }}>
                  <td>
                    <div className="row">
                      <Avatar name={m.name} />
                      <div>
                        <div className="cell-primary">
                          {m.name} {m.id === session.user.id && <span className="xs muted">(you)</span>}
                        </div>
                        <div className="xs muted">{m.email}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    {manage && m.id !== session.user.id && m.status !== 'deactivated' ? (
                      <select className="select" style={{ width: 180, minHeight: 34 }} aria-label={`Role for ${m.name}`} value={m.role} onChange={(e) => roleMut.mutate({ id: m.id, r: e.target.value as Role })}>
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABEL[r]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      ROLE_LABEL[m.role]
                    )}
                  </td>
                  <td>
                    {m.role === 'owner' || m.role === 'manager' ? (
                      <span className="xs muted">Included with role</span>
                    ) : manage && m.status !== 'deactivated' ? (
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={!!m.accountsTeam}
                          disabled={accountsMut.isPending}
                          onChange={(e) => accountsMut.mutate({ id: m.id, on: e.target.checked })}
                          aria-label={`${m.name} is on the accounts team`}
                        />
                        <span className="sm">{m.accountsTeam ? 'Yes' : 'No'}</span>
                      </label>
                    ) : m.accountsTeam ? (
                      <Badge tone="info">Yes</Badge>
                    ) : (
                      <span className="xs muted">—</span>
                    )}
                  </td>
                  <td>
                    <Badge tone={m.status === 'active' ? 'success' : m.status === 'invited' ? 'gold' : 'default'}>{m.status}</Badge>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {manage && m.id !== session.user.id && m.status !== 'deactivated' && (
                      <Button size="sm" variant="ghost" onClick={() => setRemoving(m)}>
                        {m.status === 'invited' ? 'Revoke invite' : 'Deactivate'}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="xs muted" style={{ marginTop: 16 }}>
        Roles are enforced by the server on every request. A workspace always keeps at least one owner. The accounts team collects money on won deals:
        they set up instalments and record payments received, and can see every won deal’s payments (a viewer on the accounts team still can’t edit leads or deals).
      </p>

      <Dialog
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        title="Invite a team member"
        footer={
          <>
            <Button variant="ghost" onClick={() => setInviteOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={inviteMut.isPending} onClick={() => (email.trim() ? inviteMut.mutate() : setInviteErr('Enter an email address'))}>
              Send invitation
            </Button>
          </>
        }
      >
        <Input label="Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} error={inviteErr} />
        <Select label="Role" value={role} onChange={(e) => setRole(e.target.value as Role)} hint="The invitation expires after 7 days.">
          {inviteRoles.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </Select>
      </Dialog>
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={removing?.status === 'invited' ? 'Revoke invitation?' : `Deactivate ${removing?.name}?`}
        tone="danger"
        confirmLabel={removing?.status === 'invited' ? 'Revoke' : 'Deactivate'}
        loading={removeMut.isPending}
        onConfirm={() => removing && removeMut.mutate(removing.id)}
        body={removing?.status === 'invited' ? 'The invitation link will stop working immediately.' : 'They lose access immediately. Their records stay in the workspace and can be reassigned.'}
      />
    </SettingsFrame>
  );
}

/* ================================================================= Pipelines */
export function PipelineSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['pipelines'], queryFn: () => api.listPipelines() });
  const [draft, setDraft] = useState<Pipeline | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (q.data && !draft) setDraft(structuredClone(q.data[0]));
  }, [q.data, draft]);
  const original = q.data?.find((p) => p.id === draft?.id);
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(original);
  useDirtyGuard(dirty);

  const save = useMutation({
    mutationFn: () => api.savePipeline(draft!),
    onSuccess: (p) => {
      toast('Pipeline saved');
      setError('');
      qc.invalidateQueries({ queryKey: ['pipelines'] });
      qc.invalidateQueries({ queryKey: ['board'] });
      setDraft(structuredClone(p));
    },
    onError: (e) => setError(e instanceof ApiError && e.fields ? Object.values(e.fields)[0] : errorMessage(e)),
  });

  const update = (i: number, patch: Partial<Stage>) => setDraft((d) => d && { ...d, stages: d.stages.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const moveStage = (i: number, dir: -1 | 1) =>
    setDraft((d) => {
      if (!d) return d;
      const st = [...d.stages];
      const j = i + dir;
      if (j < 0 || j >= st.length) return d;
      [st[i], st[j]] = [st[j], st[i]];
      return { ...d, stages: st };
    });

  return (
    <SettingsFrame title="Pipelines" subtitle="Name and order your stages, and mark which ones mean won or lost.">
      {q.isLoading || !draft ? (
        <TableSkeleton rows={5} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="card stack" style={{ maxWidth: 820 }}>
          {(q.data?.length ?? 0) > 1 && (
            <Select label="Pipeline" value={draft.id} onChange={(e) => setDraft(structuredClone(q.data!.find((p) => p.id === e.target.value)!))}>
              {q.data!.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}
          <Input label="Pipeline name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          {error && (
            <div className="alert alert-danger" role="alert">
              {error}
            </div>
          )}
          <ol className="stack-sm" style={{ listStyle: 'none', padding: 0, margin: 0 }} aria-label="Stages in order">
            {draft.stages.map((s, i) => (
              <li key={s.id || i} className="row" style={{ padding: 12, border: '1px solid var(--line)', borderRadius: 10, background: 'var(--surface-2)' }}>
                <span className="num muted xs" style={{ width: 20 }}>
                  {i + 1}
                </span>
                <input className="input grow" aria-label={`Stage ${i + 1} label`} value={s.label} onChange={(e) => update(i, { label: e.target.value })} maxLength={60} />
                <select className="select" style={{ width: 130 }} aria-label={`Stage ${i + 1} outcome`} value={s.outcome} onChange={(e) => update(i, { outcome: e.target.value as Stage['outcome'] })}>
                  <option value="open">Open</option>
                  <option value="won">Won</option>
                  <option value="lost">Lost</option>
                </select>
                <Button size="sm" variant="ghost" className="btn-icon" aria-label={`Move ${s.label} up`} disabled={i === 0} onClick={() => moveStage(i, -1)}>
                  ↑
                </Button>
                <Button size="sm" variant="ghost" className="btn-icon" aria-label={`Move ${s.label} down`} disabled={i === draft.stages.length - 1} onClick={() => moveStage(i, 1)}>
                  ↓
                </Button>
                <Button size="sm" variant="ghost" className="btn-icon" aria-label={`Delete ${s.label}`} onClick={() => setDraft({ ...draft, stages: draft.stages.filter((_, j) => j !== i) })}>
                  <Icon name="close" size={14} />
                </Button>
              </li>
            ))}
          </ol>
          <Button
            size="sm"
            icon="plus"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => setDraft({ ...draft, stages: [...draft.stages, { id: `s-${crypto.randomUUID().slice(0, 8)}`, label: 'New stage', position: draft.stages.length, outcome: 'open' }] })}
          >
            Add stage
          </Button>
          <p className="xs muted" style={{ margin: 0 }}>
            Stages that still contain deals can’t be deleted — move their deals first.
          </p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" disabled={!dirty} onClick={() => original && setDraft(structuredClone(original))}>
              Discard
            </Button>
            <Button variant="primary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
              Save pipeline
            </Button>
          </div>
        </div>
      )}
    </SettingsFrame>
  );
}

/* ================================================================= Activity */
export function ActivitySettings() {
  const { session } = useAuthed();
  const { members, byId } = useMembers();
  const [actorId, setActorId] = useState('');
  const q = useInfiniteQuery({
    queryKey: ['activity', actorId],
    queryFn: ({ pageParam }) => api.listActivity({ actorId: actorId || undefined, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (l) => l.pageInfo.nextCursor,
  });
  const rows = q.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <SettingsFrame title="Activity" subtitle="High-impact changes across the workspace. Secrets and sensitive values are never recorded.">
      <div className="row" style={{ marginBottom: 16 }}>
        <select className="select" style={{ width: 220 }} aria-label="Filter by member" value={actorId} onChange={(e) => setActorId(e.target.value)}>
          <option value="">All members</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </div>
      {q.isLoading ? (
        <TableSkeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState icon="activity" title="No activity" body="Nothing recorded for this filter yet." />
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Member</th>
                  <th scope="col">Action</th>
                  <th scope="col">Detail</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id}>
                    <td className="muted num" title={formatDateTime(a.at, session.user.timezone)}>
                      {relativeTime(a.at)}
                    </td>
                    <td>{byId(a.actorId)?.name ?? 'Former member'}</td>
                    <td>
                      <span className="mono">{a.action}</span>
                    </td>
                    <td>{a.link ? <Link to={a.link}>{a.summary}</Link> : a.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {q.hasNextPage && (
            <div className="row" style={{ justifyContent: 'center', marginTop: 16 }}>
              <Button onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>
                Load more
              </Button>
            </div>
          )}
        </>
      )}
    </SettingsFrame>
  );
}

/* ================================================================= Notifications */
export function NotificationsPage() {
  usePageTitle('Notifications');
  const qc = useQueryClient();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api.listNotifications() });
  const markAll = useMutation({ mutationFn: () => api.markAllNotificationsRead(), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const unread = (q.data ?? []).filter((n) => !n.readAt).length;

  async function open(id: string, link?: string) {
    await api.markNotificationRead(id);
    qc.invalidateQueries({ queryKey: ['notifications'] });
    if (link) nav(link); // the target page handles revoked/removed resources with a 404 state
  }

  return (
    <>
      <PageHead
        title="Notifications"
        subtitle={unread ? `${unread} unread` : 'You’re all caught up.'}
        actions={
          <>
            <Link to="/app/settings/preferences" className="btn btn-ghost">
              Preferences
            </Link>
            <Button disabled={!unread} loading={markAll.isPending} onClick={() => markAll.mutate()}>
              Mark all as read
            </Button>
          </>
        }
      />
      {q.isLoading ? (
        <TableSkeleton rows={4} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.length ? (
        <EmptyState icon="bell" title="No notifications" body="Assignments, overdue reminders and wins will appear here." />
      ) : (
        <div className="stack-sm" style={{ maxWidth: 820 }}>
          {q.data.map((n) => (
            <button
              key={n.id}
              className="card row"
              style={{ padding: '16px 20px', textAlign: 'left', cursor: 'pointer', borderColor: n.readAt ? undefined : 'var(--accent-line)', width: '100%', color: 'inherit' }}
              onClick={() => open(n.id, n.link)}
            >
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: n.readAt ? 'transparent' : 'var(--accent-text)', flexShrink: 0 }} aria-hidden="true" />
              <span className="grow">
                <span style={{ display: 'block', fontWeight: n.readAt ? 400 : 600 }}>{n.title}</span>
                <span className="xs muted">{relativeTime(n.createdAt)}</span>
              </span>
              <span className="sr-only">{n.readAt ? 'Read' : 'Unread'}</span>
              <Icon name="chevron" size={14} />
            </button>
          ))}
        </div>
      )}
    </>
  );
}
