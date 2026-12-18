import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { loginSchema, signupSchema, workspaceSchema, zodFieldErrors, type Role } from '@leadpulse/contracts';
import { LogoMark, Icon } from '@/components/Icon';
import { Button, Input, Select, useToast } from '@/components/ui';
import { usePageTitle } from '@/app/guards';
import { ROLE_LABEL, useSession } from '@/app/session';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { CURRENCIES, TIMEZONES } from '@/lib/format';

/** Only allow same-origin app paths as post-login redirects. */
function safeNext(next: string | null) {
  return next && next.startsWith('/app') && !next.startsWith('//') ? next : '/app/dashboard';
}

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-shell">
      <aside className="auth-aside">
        <Link to="/" className="logo">
          <LogoMark />
          LeadPulse
        </Link>
        <div className="stack" style={{ maxWidth: 460 }}>
          <span className="eyebrow">CRM for small sales teams</span>
          <p className="display" style={{ fontSize: 32, margin: 0 }}>
            Leads, deals and follow-ups in one place.
          </p>
          <ul className="check-list" style={{ marginTop: 16 }}>
            <li>Clear ownership for every lead and deal</li>
            <li>Complete, tamper-evident stage history</li>
            <li>Follow-ups that never fall through</li>
          </ul>
        </div>
        <span className="xs muted">© {new Date().getFullYear()} LeadPulse</span>
      </aside>
      <main className="auth-main" id="main">
        <div className="auth-card fade-up">
          <Link to="/" className="logo mobile-only" style={{ marginBottom: 8 }}>
            <LogoMark />
            LeadPulse
          </Link>
          {children}
        </div>
      </main>
    </div>
  );
}

/* ================================================================= Login */
export function Login() {
  usePageTitle('Sign in');
  const [params] = useSearchParams();
  const nav = useNavigate();
  const { setSession } = useSession();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState<Role | null>(null);
  const next = safeNext(params.get('next'));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    setErrors({});
    setFormError('');
    setBusy(true);
    try {
      const s = await api.signIn(parsed.data.email, parsed.data.password);
      setSession(s);
      nav(next, { replace: true });
    } catch (err) {
      setFormError(err instanceof ApiError && err.status === 429 ? 'Too many attempts. Please wait a minute and try again.' : errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function demo(role: Role) {
    setDemoBusy(role);
    try {
      setSession(await api.signInDemo(role));
      nav(next, { replace: true });
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setDemoBusy(null);
    }
  }

  return (
    <AuthLayout>
      <div className="stack-sm">
        <span className="eyebrow">Welcome back</span>
        <h1>Sign in to LeadPulse</h1>
      </div>
      {params.get('reset') === '1' && <div className="alert alert-success">Your password has been updated. Sign in with your new password.</div>}
      {formError && (
        <div className="alert alert-danger" role="alert">
          {formError}
        </div>
      )}
      <form className="stack" onSubmit={submit} noValidate>
        <Input label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} error={errors.email} />
        <Input label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} error={errors.password} />
        <div className="row between">
          <span />
          <Link to="/forgot-password" className="small">
            Forgot password?
          </Link>
        </div>
        <Button type="submit" variant="primary" size="lg" loading={busy}>
          Sign in
        </Button>
      </form>
      {api.mode === 'demo' && (
        <>
          <div className="divider-text">or explore the demo</div>
          <div className="role-grid">
            {(['owner', 'manager', 'rep', 'viewer'] as Role[]).map((r) => (
              <button key={r} className="role-option" onClick={() => demo(r)} disabled={!!demoBusy} aria-busy={demoBusy === r}>
                <strong>{ROLE_LABEL[r]}</strong>
                <span>{demoBusy === r ? 'Opening…' : 'Fictional data'}</span>
              </button>
            ))}
          </div>
          <p className="xs muted" style={{ margin: 0 }}>
            Or sign in above with a demo email such as <span className="mono">jordan@northwind.example.com</span> (or <span className="mono">accounts@example.com</span> for the accounts team) and the password{' '}
            <span className="mono">LeadPulse-demo-2026</span>.
          </p>
        </>
      )}
      <p className="small muted" style={{ margin: 0 }}>
        New to LeadPulse? <Link to="/signup">Create a workspace</Link>
      </p>
    </AuthLayout>
  );
}

/* ================================================================= Signup */
export function Signup() {
  usePageTitle('Create your account');
  const [form, setForm] = useState({ name: '', email: '', password: '', acceptTerms: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const parsed = signupSchema.safeParse(form);
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    setErrors({});
    setFormError('');
    setBusy(true);
    try {
      await api.signUp(parsed.data);
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError && err.fields) setErrors(err.fields);
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <AuthLayout>
        <div className="state-icon">
          <Icon name="mail" size={22} />
        </div>
        <h1>Check your inbox</h1>
        <p className="muted">
          If <strong>{form.email}</strong> can be used for a new account, we’ve sent a verification link. It expires in 24 hours.
        </p>
        {api.mode === 'demo' && (
          <div className="alert alert-gold">
            Demo mode doesn’t send email. <Link to="/verify-email?token=demo-verification-token">Simulate the verification link</Link>.
          </div>
        )}
        <Link to="/login" className="btn">
          Back to sign in
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <div className="stack-sm">
        <span className="eyebrow">Get started</span>
        <h1>Create your account</h1>
        <p className="muted small" style={{ margin: 0 }}>
          You’ll set up your workspace next.
        </p>
      </div>
      {formError && <div className="alert alert-danger">{formError}</div>}
      <form className="stack" onSubmit={submit} noValidate>
        <Input label="Full name" required autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={errors.name} />
        <Input label="Work email" type="email" required autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} error={errors.email} />
        <Input
          label="Password"
          type="password"
          required
          autoComplete="new-password"
          hint="At least 12 characters, with a letter and a number."
          value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })}
          error={errors.password}
        />
        <label className="checkbox">
          <input type="checkbox" checked={form.acceptTerms} onChange={(e) => setForm({ ...form, acceptTerms: e.target.checked })} aria-invalid={errors.acceptTerms ? true : undefined} />
          <span>
            I agree to the <Link to="/terms">Terms</Link> and have read the <Link to="/privacy">Privacy notice</Link>.
          </span>
        </label>
        {errors.acceptTerms && <span className="field-error">{errors.acceptTerms}</span>}
        <Button type="submit" variant="primary" size="lg" loading={busy}>
          Create account
        </Button>
      </form>
      <p className="small muted" style={{ margin: 0 }}>
        Already have an account? <Link to="/login">Sign in</Link>
      </p>
    </AuthLayout>
  );
}

/* ================================================================= Verify */
export function VerifyEmail() {
  usePageTitle('Verify email');
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [state, setState] = useState<'pending' | 'ok' | 'error'>('pending');
  const [msg, setMsg] = useState('');
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    api
      .verifyEmail(token)
      .then(() => setState('ok'))
      .catch((e) => {
        setMsg(errorMessage(e));
        setState('error');
      });
  }, [token]);

  useEffect(() => {
    if (!cooldown) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  return (
    <AuthLayout>
      {state === 'pending' && <h1>Verifying…</h1>}
      {state === 'ok' && (
        <>
          <div className="state-icon">
            <Icon name="check" size={22} />
          </div>
          <h1>Email verified</h1>
          <p className="muted">Thank you. Let’s set up your workspace.</p>
          <Link to="/onboarding" className="btn btn-primary btn-lg">
            Continue to setup
          </Link>
        </>
      )}
      {state === 'error' && (
        <>
          <h1>Link not valid</h1>
          <div className="alert alert-danger">{msg}</div>
          <Button disabled={cooldown > 0} onClick={() => setCooldown(60)}>
            {cooldown > 0 ? `Resend available in ${cooldown}s` : 'Resend verification email'}
          </Button>
        </>
      )}
    </AuthLayout>
  );
}

/* ================================================================= Forgot / Reset */
export function ForgotPassword() {
  usePageTitle('Reset password');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return setError('Enter a valid email address');
    setError('');
    setBusy(true);
    try {
      await api.requestPasswordReset(email.trim());
    } finally {
      // Always show the same response — never reveal whether an account exists.
      setBusy(false);
      setSent(true);
    }
  }

  return (
    <AuthLayout>
      <div className="stack-sm">
        <span className="eyebrow">Account recovery</span>
        <h1>Reset your password</h1>
      </div>
      {sent ? (
        <>
          <div className="alert alert-success" role="status">
            If an account exists for that email, a reset link is on its way. It can be used once and expires in 30 minutes.
          </div>
          {api.mode === 'demo' && (
            <div className="alert alert-gold">
              Demo mode doesn’t send email. <Link to="/reset-password?token=demo-reset-token">Simulate the reset link</Link>.
            </div>
          )}
        </>
      ) : (
        <form className="stack" onSubmit={submit} noValidate>
          <Input label="Email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={error} />
          <Button type="submit" variant="primary" size="lg" loading={busy}>
            Send reset link
          </Button>
        </form>
      )}
      <Link to="/login" className="small">
        ← Back to sign in
      </Link>
    </AuthLayout>
  );
}

export function ResetPassword() {
  usePageTitle('Choose a new password');
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (pw.length < 12) errs.password = 'Use at least 12 characters';
    else if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) errs.password = 'Include a letter and a number';
    if (pw !== pw2) errs.confirm = 'Passwords do not match';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    setFormError('');
    try {
      await api.resetPassword(params.get('token') ?? '', pw);
      nav('/login?reset=1', { replace: true });
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      <h1>Choose a new password</h1>
      {formError && <div className="alert alert-danger">{formError}</div>}
      <form className="stack" onSubmit={submit} noValidate>
        <Input label="New password" type="password" autoComplete="new-password" required value={pw} onChange={(e) => setPw(e.target.value)} error={errors.password} hint="At least 12 characters, with a letter and a number." />
        <Input label="Confirm password" type="password" autoComplete="new-password" required value={pw2} onChange={(e) => setPw2(e.target.value)} error={errors.confirm} />
        <Button type="submit" variant="primary" size="lg" loading={busy}>
          Update password
        </Button>
      </form>
    </AuthLayout>
  );
}

/* ================================================================= Invite */
export function AcceptInvite() {
  usePageTitle('Accept invitation');
  const { token = '' } = useParams();
  const { setSession } = useSession();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function accept() {
    setBusy(true);
    setError('');
    try {
      setSession(await api.acceptInvite(token));
      nav('/app/dashboard', { replace: true });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      <span className="eyebrow">Invitation</span>
      <h1>Join your team on LeadPulse</h1>
      <p className="muted">Your role is set by the person who invited you and confirmed by the server when you accept. The invitation is tied to the email it was sent to.</p>
      {error && <div className="alert alert-danger">{error}</div>}
      <Button variant="primary" size="lg" loading={busy} onClick={accept}>
        Accept invitation
      </Button>
      <p className="small muted">
        Not you? <Link to="/login">Sign in with a different account</Link>
      </p>
    </AuthLayout>
  );
}

/* ================================================================= Onboarding */
export function Onboarding() {
  usePageTitle('Set up your workspace');
  const nav = useNavigate();
  const { setSession } = useSession();
  const toast = useToast();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [step, setStep] = useState<1 | 2>(1);
  const [form, setForm] = useState({ name: '', slug: '', timezone: TIMEZONES.includes(tz) ? tz : 'UTC', defaultCurrency: 'GBP' });
  const [slugTouched, setSlugTouched] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState('');

  const slugify = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);

  async function create(e: FormEvent) {
    e.preventDefault();
    const parsed = workspaceSchema.safeParse(form);
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    setErrors({});
    setBusy(true);
    try {
      setSession(await api.createWorkspace(parsed.data));
      setStep(2);
    } catch (err) {
      if (err instanceof ApiError && err.fields) setErrors(err.fields);
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function sendInvites() {
    const emails = invite
      .split(/[\s,;]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    setBusy(true);
    let ok = 0;
    for (const em of emails) {
      try {
        await api.inviteMember(em, 'rep');
        ok++;
      } catch (err) {
        toast(`${em}: ${errorMessage(err)}`, 'error');
      }
    }
    setBusy(false);
    if (ok) toast(`${ok} invitation${ok > 1 ? 's' : ''} sent`);
    nav('/app/dashboard');
  }

  return (
    <AuthLayout>
      <ol className="wizard-steps" style={{ marginBottom: 0 }}>
        <li className={step > 1 ? 'done' : ''} aria-current={step === 1 ? 'step' : undefined}>
          <span className="n">1</span>Workspace
        </li>
        <li aria-current={step === 2 ? 'step' : undefined}>
          <span className="n">2</span>Team
        </li>
      </ol>
      {step === 1 ? (
        <>
          <h1>Name your workspace</h1>
          <form className="stack" onSubmit={create} noValidate>
            <Input
              label="Workspace name"
              required
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value, slug: slugTouched ? f.slug : slugify(e.target.value) }))}
              error={errors.name}
              placeholder="e.g. Northwind Studio"
            />
            <Input
              label="Workspace URL"
              required
              value={form.slug}
              onChange={(e) => {
                setSlugTouched(true);
                setForm({ ...form, slug: e.target.value });
              }}
              error={errors.slug}
              hint={`leadpulse.app/w/${form.slug || 'your-team'}`}
            />
            <div className="grid-2" style={{ gap: 16 }}>
              <Select label="Timezone" value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })}>
                {TIMEZONES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </Select>
              <Select label="Default currency" value={form.defaultCurrency} onChange={(e) => setForm({ ...form, defaultCurrency: e.target.value })}>
                {CURRENCIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </div>
            <Button type="submit" variant="primary" size="lg" loading={busy}>
              Create workspace
            </Button>
          </form>
        </>
      ) : (
        <>
          <h1>Invite your team</h1>
          <p className="muted">Optional — you can do this later from Settings → Team & roles. Invitees join as sales reps; change roles any time.</p>
          <div className="field">
            <label className="label" htmlFor="invites">
              Email addresses
            </label>
            <textarea id="invites" className="textarea" placeholder="sam@yourcompany.com, riley@yourcompany.com" value={invite} onChange={(e) => setInvite(e.target.value)} />
          </div>
          <div className="row">
            <Button variant="primary" loading={busy} disabled={!invite.trim()} onClick={sendInvites}>
              Send invitations
            </Button>
            <Button variant="ghost" onClick={() => nav('/app/dashboard')}>
              Skip for now
            </Button>
          </div>
        </>
      )}
    </AuthLayout>
  );
}
