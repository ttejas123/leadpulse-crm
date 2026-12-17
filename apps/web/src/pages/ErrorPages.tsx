import { Link, isRouteErrorResponse, useRouteError } from 'react-router-dom';
import { usePageTitle } from '@/app/guards';
import { useSession } from '@/app/session';

function ErrorShell({ code, title, body }: { code: string; title: string; body: string }) {
  const { session } = useSession();
  return (
    <main className="error-page" id="main">
      <div className="stack" style={{ alignItems: 'center', maxWidth: 520 }}>
        <div className="error-code" aria-hidden="true">
          {code}
        </div>
        <h1 className="display h-1">{title}</h1>
        <p className="muted">{body}</p>
        <div className="row">
          <Link to={session ? '/app/dashboard' : '/'} className="btn btn-primary">
            {session ? 'Back to dashboard' : 'Back to home'}
          </Link>
          {!session && (
            <Link to="/help" className="btn">
              Help centre
            </Link>
          )}
        </div>
      </div>
    </main>
  );
}

export function NotFound() {
  usePageTitle('Page not found');
  return <ErrorShell code="404" title="This page doesn’t exist" body="The link may be out of date, or the page may have moved." />;
}

export function Forbidden() {
  usePageTitle('No access');
  return <ErrorShell code="403" title="You don’t have access" body="Your role doesn’t include this area. Ask a workspace owner if you need it." />;
}

/** Route error boundary — never reveals stack traces to users. */
export function RouteError() {
  const err = useRouteError();
  if (isRouteErrorResponse(err) && err.status === 404) return <NotFound />;
  if (import.meta.env.DEV) console.error(err);
  return <ErrorShell code="500" title="Something went wrong" body="An unexpected error occurred. Please refresh the page; if it keeps happening, contact support." />;
}
