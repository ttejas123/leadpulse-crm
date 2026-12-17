import { Link } from 'react-router-dom';
import { Icon, type IconName } from '@/components/Icon';
import { FollowUpPreview, ImportPreviewArt, PipelinePreview } from '@/components/PipelinePreview';
import { usePageTitle } from '@/app/guards';

const FEATURES: { icon: IconName; title: string; body: string }[] = [
  { icon: 'leads', title: 'Lead directory', body: 'Search and filter every prospect by owner, source, status and last contact. Qualify, assign and convert in a couple of clicks.' },
  { icon: 'board', title: 'Kanban pipeline', body: 'Drag deals between your own ordered stages — or move them with the keyboard. Every move is recorded once, with who and when.' },
  { icon: 'upload', title: 'Considered CSV import', body: 'Map columns, preview valid, duplicate and invalid rows, then commit. Existing contacts are never silently overwritten.' },
  { icon: 'dashboard', title: 'Team reporting', body: 'Open pipeline by currency, won deals, overdue follow-ups and a stage funnel — each figure clicks through to the records behind it.' },
];

const USE_CASES = [
  { t: 'Boutique agencies', b: 'Keep every enquiry, proposal and retainer conversation in one shared, owned pipeline.' },
  { t: 'B2B sales teams', b: 'Managers see the whole board and reassign work; reps see their own book and nothing they shouldn’t.' },
  { t: 'Founder-led sales', b: 'A calm place to remember who to call next, without enterprise configuration overhead.' },
];

const FAQ = [
  { q: 'Who is LeadPulse for?', a: 'Small businesses, agencies and B2B sales teams who want a clear pipeline and reliable follow-ups without the weight of an enterprise CRM.' },
  { q: 'Can reps see each other’s deals?', a: 'Not by default. Permissions are enforced on the server: reps work with records they own, managers and owners see the team, and viewers see reports only.' },
  { q: 'How are different currencies handled?', a: 'Amounts are stored in exact minor units with an ISO currency code. Totals are always grouped by currency — we never add pounds to euros.' },
  { q: 'What happens if two people move the same deal?', a: 'Each deal carries a version. The second, stale move is rejected with a clear message and the board refreshes — no duplicate history, no silent overwrite.' },
  { q: 'Is the demo real data?', a: 'No. The demo uses fictional companies and people, and runs entirely in your browser. Nothing you do there touches a real workspace.' },
  { q: 'Is pricing available?', a: 'Plans have not been announced yet. Create a workspace to start, and we will contact you before anything changes.' },
];

export function Home() {
  usePageTitle('CRM for small sales teams');
  return (
    <>
      <section className="hero">
        <div className="container">
          <div className="hero-inner">
            <span className="eyebrow fade-up">CRM for small sales teams</span>
            <h1 className="display h-hero fade-up" style={{ maxWidth: 980, animationDelay: '60ms' }}>
              Track every lead and deal your team is working on.
            </h1>
            <p className="lede fade-up" style={{ animationDelay: '120ms' }}>
              LeadPulse gives your team one owned pipeline — leads, deals, follow-ups and history — so nothing slips between conversations and everyone knows who is responsible for what.
            </p>
            <div className="hero-ctas fade-up" style={{ animationDelay: '180ms' }}>
              <Link to="/signup" className="btn btn-primary btn-lg">
                Create your workspace <Icon name="arrow" size={16} />
              </Link>
              <Link to="/demo" className="btn btn-lg">
                Explore the demo
              </Link>
            </div>
            <span className="hero-note fade-up" style={{ animationDelay: '240ms' }}>
              The demo uses fictional companies and runs in your browser.
            </span>
          </div>
          <div className="fade-up" style={{ animationDelay: '300ms' }}>
            <PipelinePreview />
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="features-h">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">What’s inside</span>
            <h2 id="features-h" className="display h-1">
              Four instruments, <em>finely tuned</em>.
            </h2>
            <p className="lede">Everything a small team needs to move from first contact to signed deal — and nothing that gets in the way.</p>
          </div>
          <div className="grid-4" style={{ gap: 20 }}>
            {FEATURES.map((f) => (
              <article key={f.title} className="feature-card">
                <div className="feature-icon">
                  <Icon name={f.icon} size={20} />
                </div>
                <h3>{f.title}</h3>
                <p>{f.body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container stack-lg" style={{ gap: 120 }}>
          <div className="split">
            <div className="stack">
              <span className="eyebrow">Follow-ups</span>
              <h2 className="display h-1">
                The next call, <em>never</em> forgotten.
              </h2>
              <p className="lede">Schedule, snooze and complete reminders against any deal. Today, upcoming and overdue — one glance tells each rep where to spend the morning.</p>
              <ul className="check-list">
                <li>Reminders fire once per scheduled occurrence, even if a worker retries</li>
                <li>Times are shown in your workspace timezone</li>
                <li>Overdue counts surface on the dashboard and in navigation</li>
              </ul>
            </div>
            <FollowUpPreview />
          </div>
          <div className="split reverse">
            <div className="stack">
              <span className="eyebrow">Import</span>
              <h2 className="display h-1">
                Bring your list. <em>Keep</em> your data clean.
              </h2>
              <p className="lede">Upload a CSV, map its columns and see every row’s outcome before anything is written. Download a row-level error report afterwards.</p>
              <ul className="check-list">
                <li>Duplicate emails are flagged, never overwritten by default</li>
                <li>Invalid rows are explained, line by line</li>
                <li>Processing runs in the background with visible progress</li>
              </ul>
            </div>
            <ImportPreviewArt />
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="how-h">
        <div className="container">
          <div className="section-head center">
            <span className="eyebrow">How it works</span>
            <h2 id="how-h" className="display h-1">
              From first hello to <em>closed won</em>.
            </h2>
          </div>
          <div className="steps">
            <div className="step">
              <h3>Create your workspace</h3>
              <p>Name it, set your timezone and currency, and invite your team with the right role.</p>
            </div>
            <div className="step">
              <h3>Shape your pipeline</h3>
              <p>Name and order your stages, and mark which ones mean won or lost.</p>
            </div>
            <div className="step">
              <h3>Import and qualify</h3>
              <p>Bring in prospects from a CSV, qualify leads, and convert the promising ones to deals.</p>
            </div>
            <div className="step">
              <h3>Move and close</h3>
              <p>Work the board, keep follow-ups on time and record every outcome — with a reason when you lose.</p>
            </div>
          </div>
        </div>
      </section>

      <section className="section-tight">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">Made for</span>
            <h2 className="display h-1">Teams who sell on relationships.</h2>
          </div>
          <div className="grid-3">
            {USE_CASES.map((u) => (
              <div key={u.t} className="card" style={{ padding: 32 }}>
                <h3 className="display" style={{ fontSize: 26, marginBottom: 10 }}>
                  {u.t}
                </h3>
                <p className="muted small" style={{ margin: 0 }}>
                  {u.b}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="faq-h">
        <div className="container split" style={{ alignItems: 'start' }}>
          <div className="section-head" style={{ marginBottom: 0 }}>
            <span className="eyebrow">Questions</span>
            <h2 id="faq-h" className="display h-1">
              Asked, and <em>answered</em>.
            </h2>
            <p className="muted">
              Something else on your mind? <Link to="/contact">Write to us</Link>.
            </p>
          </div>
          <div className="faq">
            {FAQ.map((f) => (
              <details key={f.q}>
                <summary>{f.q}</summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="section-tight">
        <div className="container">
          <div className="cta-band">
            <div className="stack" style={{ alignItems: 'center', position: 'relative' }}>
              <span className="eyebrow">Begin</span>
              <h2 className="display h-1" style={{ maxWidth: 720 }}>
                Give your pipeline the <em>attention</em> it deserves.
              </h2>
              <p className="lede" style={{ textAlign: 'center' }}>
                Set up a workspace in minutes. Invite your team when you’re ready.
              </p>
              <div className="hero-ctas">
                <Link to="/signup" className="btn btn-primary btn-lg">
                  Create your workspace
                </Link>
                <Link to="/demo" className="btn btn-lg">
                  Try the demo first
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
