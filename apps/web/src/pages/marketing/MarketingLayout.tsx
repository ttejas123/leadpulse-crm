import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { Icon, LogoMark } from '@/components/Icon';
import { ThemeToggle } from '@/components/ThemeToggle';
import { useSession } from '@/app/session';

const NAV = [
  { to: '/features', label: 'Features' },
  { to: '/demo', label: 'Demo' },
  { to: '/help', label: 'Help' },
  { to: '/contact', label: 'Contact' },
];

export function MarketingLayout() {
  const [open, setOpen] = useState(false);
  const { session } = useSession();
  const loc = useLocation();
  useEffect(() => {
    setOpen(false);
    window.scrollTo(0, 0);
  }, [loc.pathname]);

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header">
        <div className="container">
          <Link to="/" className="logo" aria-label="LeadPulse home">
            <LogoMark />
            LeadPulse
          </Link>
          <nav className="nav" aria-label="Main">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'active' : '')}>
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="nav-actions">
            <ThemeToggle />
            {session ? (
              <Link to="/app" className="btn btn-primary">
                Open workspace
              </Link>
            ) : (
              <>
                <Link to="/login" className="btn btn-ghost">
                  Sign in
                </Link>
                <Link to="/signup" className="btn btn-primary">
                  Get started
                </Link>
              </>
            )}
          </div>
          <button className="btn btn-ghost btn-icon menu-toggle" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} aria-controls="mobile-nav" onClick={() => setOpen((v) => !v)}>
            <Icon name={open ? 'close' : 'menu'} />
          </button>
        </div>
        <nav id="mobile-nav" className={`mobile-nav ${open ? 'open' : ''}`} aria-label="Mobile">
          {NAV.map((n) => (
            <Link key={n.to} to={n.to}>
              {n.label}
            </Link>
          ))}
          <Link to={session ? '/app' : '/login'}>{session ? 'Open workspace' : 'Sign in'}</Link>
          {!session && (
            <Link to="/signup" className="btn btn-primary" style={{ marginTop: 12, borderBottom: 0 }}>
              Get started
            </Link>
          )}
        </nav>
      </header>

      <main id="main">
        <Outlet />
      </main>

      <footer className="site-footer">
        <div className="container">
          <div className="footer-grid">
            <div className="stack" style={{ maxWidth: 320 }}>
              <Link to="/" className="logo">
                <LogoMark />
                LeadPulse
              </Link>
              <p className="small muted" style={{ margin: 0 }}>
                A calm, precise CRM for small sales teams — prospects, deals and follow-ups with clear ownership and complete history.
              </p>
            </div>
            <div>
              <h4>Product</h4>
              <ul>
                <li><Link to="/features">Features</Link></li>
                <li><Link to="/demo">Interactive demo</Link></li>
                <li><Link to="/signup">Create a workspace</Link></li>
              </ul>
            </div>
            <div>
              <h4>Support</h4>
              <ul>
                <li><Link to="/help">Help centre</Link></li>
                <li><Link to="/contact">Contact</Link></li>
                <li><Link to="/login">Sign in</Link></li>
              </ul>
            </div>
            <div>
              <h4>Legal</h4>
              <ul>
                <li><Link to="/privacy">Privacy</Link></li>
                <li><Link to="/terms">Terms</Link></li>
              </ul>
            </div>
          </div>
          <div className="footer-base">
            <span>© {new Date().getFullYear()} LeadPulse. All rights reserved.</span>
            <span>Demo content uses fictional companies and people.</span>
          </div>
        </div>
      </footer>
    </>
  );
}
