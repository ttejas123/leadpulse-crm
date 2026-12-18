import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { describeRange } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { Button, Skeleton } from '@/components/ui';
import { LogoMark } from '@/components/Icon';
import { PersonView, TeamView } from '@/features/reports/WorkReportPage';

/**
 * View-only work report opened from a share link (no sign-in). It shows a frozen copy taken
 * when the link was made, with no links into the app.
 */
export function SharedReport() {
  const { token = '' } = useParams();
  const q = useQuery({ queryKey: ['shared-report', token], queryFn: () => api.getSharedReport(token), retry: false });
  const [person, setPerson] = useState<string | null>(null);
  const d = q.data;

  useEffect(() => {
    document.title = d ? `Work report · ${describeRange(d.from, d.to)}` : 'Work report';
  }, [d]);

  // Share links are private: ask search engines not to index them (the API also sends X-Robots-Tag).
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  // A link made for one person opens straight on that person.
  const single = d && d.report.people.length === 1 ? d.report.people[0] : undefined;
  const selected = single ?? (person && d ? d.report.people.find((p) => p.userId === person) : undefined);

  return (
    <main className="shared-report-page">
      <header className="shared-report-head">
        <span className="row" style={{ gap: 8, fontWeight: 600 }}>
          <LogoMark size={18} /> LeadPulse
        </span>
        {d && (
          <Button size="sm" className="no-print" icon="file" onClick={() => window.print()}>
            Print / PDF
          </Button>
        )}
      </header>

      {q.isLoading ? (
        <div className="stack-lg">
          <Skeleton height={32} width="50%" />
          <Skeleton height={260} />
        </div>
      ) : q.isError || !d ? (
        <div className="card" style={{ maxWidth: 520, margin: '48px auto', textAlign: 'center' }}>
          <h1 className="display" style={{ fontSize: 24, margin: 0 }}>
            This link is not available
          </h1>
          <p className="muted" style={{ marginBottom: 0 }}>
            It may have expired or been switched off. Ask the person who shared it for a new link.
          </p>
        </div>
      ) : (
        <>
          <div className="page-head" style={{ marginBottom: 20 }}>
            <div>
              <h1>
                {d.workspaceName} · Work report
              </h1>
              <p>
                {describeRange(d.from, d.to)}
                {d.personName ? ` · ${d.personName}` : ' · whole team'}
              </p>
            </div>
          </div>
          <p className="xs muted" style={{ margin: '0 0 20px' }}>
            View-only copy made {formatDateTime(d.createdAt)}; it does not update. Link works until {formatDateTime(d.expiresAt)}.
            {!d.includeActivity && ' Activity details are not included.'}
          </p>
          {selected ? (
            <PersonView report={d.report} p={selected} showBack={!single} onBack={() => setPerson(null)} backLabel="Whole team" />
          ) : (
            <TeamView report={d.report} onPick={setPerson} fetching={false} />
          )}
          <p className="xs muted shared-report-foot">Shared from LeadPulse</p>
        </>
      )}
    </main>
  );
}
