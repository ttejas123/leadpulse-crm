import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { contactRequestSchema, zodFieldErrors, type Role } from '@leadpulse/contracts';
import { Icon, type IconName } from '@/components/Icon';
import { FollowUpPreview, ImportPreviewArt, PipelinePreview } from '@/components/PipelinePreview';
import { Button, Input, Select, Textarea, useToast } from '@/components/ui';
import { usePageTitle } from '@/app/guards';
import { ROLE_LABEL, useSession } from '@/app/session';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';

function PageIntro({ eyebrow, title, lede }: { eyebrow: string; title: React.ReactNode; lede: string }) {
  return (
    <section className="hero" style={{ paddingBottom: 48 }}>
      <div className="container">
        <div className="hero-inner">
          <span className="eyebrow">{eyebrow}</span>
          <h1 className="display h-hero" style={{ fontSize: 'clamp(2.5rem, 6vw, 4.5rem)', maxWidth: 900 }}>
            {title}
          </h1>
          <p className="lede">{lede}</p>
        </div>
      </div>
    </section>
  );
}

/* ================================================================= Features */
const MODULES: { icon: IconName; title: string; points: string[] }[] = [
  {
    icon: 'leads',
    title: 'Contacts & leads',
    points: [
      'Searchable table with owner, source, status and last-contact filters',
      'New-lead drawer with duplicate-email warning',
      'Status flow: new → contacted → qualified → converted, or disqualified with a reason',
      'Managers can bulk-assign; reps manage their own book',
    ],
  },
  {
    icon: 'board',
    title: 'Deals board',
    points: [
      'Configurable, ordered stages with won and lost outcomes',
      'Drag-and-drop or keyboard moves; loss reason required',
      'Stage counts and values grouped by currency',
      'Stale moves rejected with 409 and an automatic refresh',
    ],
  },
  {
    icon: 'clock',
    title: 'Follow-ups',
    points: ['Today, upcoming and overdue queues', 'Complete, snooze or reschedule in one step', 'Assigned-user notifications, sent once per occurrence'],
  },
  {
    icon: 'upload',
    title: 'CSV import',
    points: ['Upload → map → preview → commit → monitor', 'Valid, duplicate and invalid rows explained', 'Downloadable row-level result file'],
  },
  {
    icon: 'dashboard',
    title: 'Dashboard',
    points: ['Open pipeline value by currency', 'Won deals and overdue follow-ups', 'Stage funnel and recent activity, filterable by owner and period'],
  },
  {
    icon: 'shield',
    title: 'Roles & audit',
    points: ['Owner, manager, rep and viewer roles enforced server-side', 'Invite, change role and deactivate — never remove the last owner', 'Activity log of high-impact changes'],
  },
];

export function Features() {
  usePageTitle('Features');
  return (
    <>
      <PageIntro eyebrow="Features" title={<>Built around how small teams <em>actually</em> sell.</>} lede="Each module below is the real product, shown with fictional data." />
      <section className="section-tight">
        <div className="container">
          <PipelinePreview />
        </div>
      </section>
      <section className="section">
        <div className="container grid-3" style={{ gap: 20 }}>
          {MODULES.map((m) => (
            <article key={m.title} className="feature-card">
              <div className="feature-icon">
                <Icon name={m.icon} size={20} />
              </div>
              <h3>{m.title}</h3>
              <ul className="check-list" style={{ marginTop: 16 }}>
                {m.points.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </section>
      <section className="section-tight">
        <div className="container grid-2" style={{ gap: 32 }}>
          <FollowUpPreview />
          <ImportPreviewArt />
        </div>
      </section>
      <section className="section-tight">
        <div className="container">
          <div className="cta-band">
            <div className="stack" style={{ alignItems: 'center' }}>
              <h2 className="display h-1">
                See it with your own <em>hands</em>.
              </h2>
              <div className="hero-ctas">
                <Link to="/demo" className="btn btn-primary btn-lg">
                  Open the interactive demo
                </Link>
                <Link to="/signup" className="btn btn-lg">
                  Create a workspace
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

/* ================================================================= Demo */
const DEMO_ROLES: { role: Role; who: string; blurb: string }[] = [
  { role: 'owner', who: 'Avery Lin', blurb: 'Everything: billing-free settings, pipelines, team and roles.' },
  { role: 'manager', who: 'Jordan Pike', blurb: 'The whole team’s board, reassignment and bulk actions.' },
  { role: 'rep', who: 'Sam Okafor', blurb: 'Only their own leads, deals and follow-ups.' },
  { role: 'viewer', who: 'Casey Moreau', blurb: 'Read-only dashboard and reports.' },
];

export function Demo() {
  usePageTitle('Interactive demo');
  const { setSession } = useSession();
  const nav = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState<Role | null>(null);

  async function enter(role: Role) {
    setBusy(role);
    try {
      const s = await api.signInDemo(role);
      setSession(s);
      nav('/app/dashboard');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageIntro
        eyebrow="Interactive demo"
        title={<>Step inside a <em>working</em> workspace.</>}
        lede="Choose a role to explore Northwind Studio — a fictional team with fictional clients. Everything runs in your browser; nothing is sent to a server."
      />
      <section className="section-tight" style={{ paddingTop: 0 }}>
        <div className="container">
          {api.mode !== 'demo' ? (
            <div className="alert alert-gold">The interactive demo is available when the app runs in demo mode. Create a workspace to try LeadPulse with your own data.</div>
          ) : (
            <div className="grid-4">
              {DEMO_ROLES.map((r) => (
                <div key={r.role} className="card card-gold stack" style={{ padding: 28 }}>
                  <span className="eyebrow" style={{ fontSize: 10 }}>
                    {ROLE_LABEL[r.role]}
                  </span>
                  <h2 className="display" style={{ fontSize: 30 }}>
                    {r.who}
                  </h2>
                  <p className="small muted" style={{ margin: 0, flex: 1 }}>
                    {r.blurb}
                  </p>
                  <Button variant={r.role === 'manager' ? 'primary' : 'secondary'} loading={busy === r.role} onClick={() => enter(r.role)}>
                    Enter as {r.who.split(' ')[0]}
                  </Button>
                </div>
              ))}
            </div>
          )}
          <p className="small muted" style={{ textAlign: 'center', marginTop: 32 }}>
            Try opening the board in two tabs and moving the same deal — the second move is rejected as a conflict.
          </p>
        </div>
      </section>
    </>
  );
}

/* ================================================================= Help */
const ARTICLES = [
  { cat: 'Getting started', q: 'Create a workspace and invite your team', a: 'Sign up, verify your email, then name your workspace and choose its timezone and default currency. Invite teammates from Settings → Team & roles, picking manager, rep or viewer.' },
  { cat: 'Getting started', q: 'Understand roles', a: 'Owners manage the workspace and team. Managers see every deal and can reassign. Reps work with records they own. Viewers see the dashboard only.' },
  { cat: 'Leads', q: 'Qualify and convert a lead', a: 'Move the lead to “qualified”, then choose “Convert to deal” on the lead page. Pick a stage, amount and currency. A lead can be converted once.' },
  { cat: 'Leads', q: 'Why was my new lead flagged as a duplicate?', a: 'Emails are unique within a workspace (case-insensitive). Search for the email to find the existing contact.' },
  { cat: 'Deals', q: 'Move a deal with the keyboard', a: 'Focus a card with Tab, press Space to pick it up, use ← and → to choose a stage, then Space to drop or Escape to cancel.' },
  { cat: 'Deals', q: 'What does “This deal was changed elsewhere” mean?', a: 'Someone moved or edited the deal after you loaded it. Your change was not applied; the board refreshes with the latest version so you can try again.' },
  { cat: 'Imports', q: 'Prepare a CSV for import', a: 'Use UTF-8, a header row and up to 5,000 rows (5 MB). Contact name is required; email, phone, company and source are optional.' },
  { cat: 'Imports', q: 'Will an import overwrite existing contacts?', a: 'No. Rows whose email already exists are reported as duplicates and skipped. Download the result file to review them.' },
  { cat: 'Follow-ups', q: 'Snooze versus reschedule', a: 'Snooze pushes a reminder back by a set amount. Reschedule sets an exact new time. Either creates a fresh reminder occurrence.' },
];

export function Help() {
  usePageTitle('Help centre');
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const results = ARTICLES.filter((a) => !term || (a.q + a.a + a.cat).toLowerCase().includes(term));
  const cats = [...new Set(results.map((r) => r.cat))];
  return (
    <>
      <PageIntro eyebrow="Help centre" title={<>How can we <em>help</em>?</>} lede="Short, practical answers about using LeadPulse." />
      <section className="section-tight" style={{ paddingTop: 0 }}>
        <div className="container" style={{ maxWidth: 820 }}>
          <div className="search" style={{ marginBottom: 40 }}>
            <Icon name="search" />
            <input className="input" style={{ minHeight: 52 }} type="search" placeholder="Search help articles" aria-label="Search help articles" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {results.length === 0 ? (
            <div className="state">
              <h3>No articles match “{q}”</h3>
              <p>
                Try another word, or <Link to="/contact">ask us directly</Link>.
              </p>
            </div>
          ) : (
            cats.map((c) => (
              <div key={c} style={{ marginBottom: 40 }}>
                <span className="eyebrow">{c}</span>
                <div className="faq" style={{ marginTop: 8 }}>
                  {results
                    .filter((r) => r.cat === c)
                    .map((r) => (
                      <details key={r.q}>
                        <summary>{r.q}</summary>
                        <p>{r.a}</p>
                      </details>
                    ))}
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </>
  );
}

/* ================================================================= Contact */
export function Contact() {
  usePageTitle('Contact');
  const [form, setForm] = useState({ name: '', email: '', topic: 'sales', message: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [serverError, setServerError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const parsed = contactRequestSchema.safeParse(form);
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    setErrors({});
    setBusy(true);
    setServerError('');
    try {
      await api.submitContact(parsed.data);
      setSent(true);
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <>
      <PageIntro eyebrow="Contact" title={<>We’d be glad to <em>hear</em> from you.</>} lede="Questions about LeadPulse, support for your workspace, or feedback on the product." />
      <section className="section-tight" style={{ paddingTop: 0 }}>
        <div className="container split" style={{ alignItems: 'start' }}>
          <div className="stack">
            <div className="card">
              <div className="card-title">Support</div>
              <p className="small muted">
                Signed in? Include your workspace name so we can find it quickly. Never send passwords or customer records by email.
              </p>
            </div>
            <div className="card">
              <div className="card-title">Privacy requests</div>
              <p className="small muted">
                Choose “Privacy” as the topic for access or deletion requests. See our <Link to="/privacy">privacy notice</Link>.
              </p>
            </div>
          </div>
          <div className="card card-gold" style={{ padding: 32 }}>
            {sent ? (
              <div className="stack" role="status">
                <div className="state-icon">
                  <Icon name="check" />
                </div>
                <h2 className="display h-2">Thank you — message received.</h2>
                <p className="muted">We’ll reply to {form.email} as soon as we can.</p>
                <Button
                  onClick={() => {
                    setSent(false);
                    setForm({ name: '', email: '', topic: 'sales', message: '' });
                  }}
                >
                  Send another message
                </Button>
              </div>
            ) : (
              <form className="stack" onSubmit={submit} noValidate>
                {serverError && <div className="alert alert-danger">{serverError}</div>}
                <div className="grid-2" style={{ gap: 16 }}>
                  <Input label="Name" required value={form.name} onChange={set('name')} error={errors.name} autoComplete="name" />
                  <Input label="Email" type="email" required value={form.email} onChange={set('email')} error={errors.email} autoComplete="email" />
                </div>
                <Select label="Topic" value={form.topic} onChange={set('topic')}>
                  <option value="sales">Product questions</option>
                  <option value="support">Workspace support</option>
                  <option value="feedback">Feedback</option>
                  <option value="privacy">Privacy</option>
                </Select>
                <Textarea label="Message" required rows={6} value={form.message} onChange={set('message')} error={errors.message} maxLength={4000} />
                <Button type="submit" variant="primary" loading={busy}>
                  Send message
                </Button>
              </form>
            )}
          </div>
        </div>
      </section>
    </>
  );
}

/* ================================================================= Legal */
function DraftNotice() {
  return (
    <div className="alert alert-warning" style={{ marginBottom: 32 }}>
      <strong>Development placeholder.</strong> This text has not been legally reviewed. Replace it with approved policy text and real contact details before launch (PRD §13.2).
    </div>
  );
}

export function Privacy() {
  usePageTitle('Privacy');
  return (
    <section className="section">
      <div className="container prose">
        <span className="eyebrow">Legal</span>
        <h1 className="display h-1" style={{ margin: '16px 0 32px' }}>
          Privacy notice
        </h1>
        <DraftNotice />
        <h2>What we collect</h2>
        <p>Account details (name, email), workspace settings, and the CRM records your team enters — contacts, leads, deals, notes and follow-ups.</p>
        <h2>How we use it</h2>
        <p>To provide the service, secure accounts, send the notifications you choose, and improve the product with sanitised, aggregate metrics.</p>
        <h2>Who can see your data</h2>
        <p>Members of your workspace, according to their role. Support access, where needed, is limited, logged and audited.</p>
        <h2>Retention and deletion</h2>
        <p>Workspace owners can request deletion. Data is removed according to a documented retention schedule, including backups.</p>
        <h2>Contact</h2>
        <p>
          Use the <Link to="/contact">contact form</Link> with the “Privacy” topic.
        </p>
      </div>
    </section>
  );
}

export function Terms() {
  usePageTitle('Terms');
  return (
    <section className="section">
      <div className="container prose">
        <span className="eyebrow">Legal</span>
        <h1 className="display h-1" style={{ margin: '16px 0 32px' }}>
          Terms of service
        </h1>
        <DraftNotice />
        <h2>Using LeadPulse</h2>
        <p>You are responsible for the accounts in your workspace and for having the right to store the contact data you import.</p>
        <h2>Acceptable use</h2>
        <p>No unlawful content, no attempts to access other workspaces, and no automated abuse of the service.</p>
        <h2>Availability</h2>
        <p>We aim for high availability but do not yet offer a contractual service level.</p>
        <h2>Changes</h2>
        <p>We will notify workspace owners of material changes to these terms in advance.</p>
      </div>
    </section>
  );
}
