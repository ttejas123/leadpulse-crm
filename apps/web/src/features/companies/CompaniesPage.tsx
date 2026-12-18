import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { formatDate, formatMoney, moneyLines, relativeTime } from '@/lib/format';
import type { CompanySummary } from '@/lib/types';
import { PageHead } from '@/app/AppShell';
import { usePageTitle } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { Avatar, Badge, EmptyState, ErrorState, SearchInput, Skeleton, TableSkeleton } from '@/components/ui';
import { CompanyLink, companyHref } from '@/components/CompanyLink';
import { STATUS_TONE } from '../leads/LeadsPage';


function Money({ byCurrency }: { byCurrency: Record<string, number> }) {
  const lines = moneyLines(byCurrency);
  if (!lines.length) return <span className="muted">—</span>;
  return (
    <span className="num" style={{ display: 'inline-flex', flexDirection: 'column' }}>
      {lines.map((l) => (
        <span key={l}>{l}</span>
      ))}
    </span>
  );
}

function Owners({ ids }: { ids: string[] }) {
  const { byId } = useMembers();
  const people = ids.map((id) => byId(id)).filter(Boolean);
  return (
    <span className="row" style={{ gap: 0 }}>
      {people.slice(0, 3).map((m, i) => (
        <span key={m!.id} title={m!.name} style={{ marginLeft: i ? -6 : 0, borderRadius: '50%', boxShadow: '0 0 0 2px var(--surface)' }}>
          <Avatar name={m!.name} />
        </span>
      ))}
      {people.length > 3 && <span className="xs muted" style={{ marginLeft: 6 }}>+{people.length - 3}</span>}
    </span>
  );
}

export function CompaniesPage() {
  usePageTitle('Companies');
  const { session } = useAuthed();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [q, setQ] = useState(search);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      const p = new URLSearchParams(params);
      if (search.trim()) p.set('q', search.trim());
      else p.delete('q');
      setParams(p, { replace: true });
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const list = useQuery({ queryKey: ['companies', q], queryFn: () => api.listCompanies(q || undefined), placeholderData: keepPreviousData });
  const rows = list.data ?? [];

  return (
    <>
      <PageHead
        title="Companies"
        subtitle={session.role === 'rep' ? 'Companies you are working with.' : 'Every company your team is working with.'}
      />
      <div className="row-wrap" style={{ marginBottom: 20 }}>
        <div style={{ width: 'min(360px, 100%)' }}>
          <SearchInput label="Search companies" placeholder="Search companies…" value={search} onChange={setSearch} />
        </div>
        {list.data && (
          <span className="small muted">
            {rows.length} compan{rows.length === 1 ? 'y' : 'ies'}
          </span>
        )}
      </div>

      {list.isLoading ? (
        <TableSkeleton rows={6} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : rows.length === 0 ? (
        q ? (
          <EmptyState icon="search" title="No matching companies" body="Try a different name." />
        ) : (
          <EmptyState icon="building" title="No companies yet" body="Companies appear here when you add a company name to a lead or deal." />
        )
      ) : (
        <>
          <div className="table-wrap has-mobile">
            <table className="table">
              <thead>
                <tr>
                  <th>Company</th>
                  <th style={{ textAlign: 'right' }}>Contacts</th>
                  <th style={{ textAlign: 'right' }}>Leads</th>
                  <th style={{ textAlign: 'right' }}>Open deals</th>
                  <th>Open pipeline</th>
                  <th>Won</th>
                  <th>Last contact</th>
                  <th>Owners</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.name}>
                    <td>
                      <CompanyLink name={c.name} className="cell-primary" />
                    </td>
                    <td className="num" style={{ textAlign: 'right' }}>
                      {c.contacts}
                    </td>
                    <td className="num" style={{ textAlign: 'right' }}>
                      {c.leads}
                    </td>
                    <td className="num" style={{ textAlign: 'right' }}>
                      {c.openDeals}
                    </td>
                    <td>
                      <Money byCurrency={c.openByCurrency} />
                    </td>
                    <td>
                      <Money byCurrency={c.wonByCurrency} />
                    </td>
                    <td className="small muted">{c.lastContactAt ? relativeTime(c.lastContactAt) : '—'}</td>
                    <td>
                      <Owners ids={c.ownerIds} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mobile-cards">
            {rows.map((c) => (
              <MobileCompanyCard key={c.name} c={c} />
            ))}
          </div>
        </>
      )}
    </>
  );
}

function MobileCompanyCard({ c }: { c: CompanySummary }) {
  return (
    <Link to={companyHref(c.name)} className="card" style={{ color: 'inherit', textDecoration: 'none' }}>
      <div className="row between">
        <strong>{c.name}</strong>
        <Owners ids={c.ownerIds} />
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        {c.contacts} contact{c.contacts === 1 ? '' : 's'} · {c.openDeals} open deal{c.openDeals === 1 ? '' : 's'}
        {moneyLines(c.openByCurrency).length ? ` · ${moneyLines(c.openByCurrency).join(', ')}` : ''}
      </div>
    </Link>
  );
}

export function CompanyDetail() {
  const { name = '' } = useParams();
  const { session } = useAuthed();
  const { byId } = useMembers();
  usePageTitle(name || 'Company');
  const q = useQuery({ queryKey: ['companies', 'detail', name.toLowerCase()], queryFn: () => api.getCompany(name) });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) {
    return (
      <div className="stack-lg">
        <Skeleton height={32} width="40%" />
        <div className="grid-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="kpi">
              <Skeleton height={12} width="50%" />
              <Skeleton height={26} width="70%" />
            </div>
          ))}
        </div>
        <TableSkeleton rows={4} />
      </div>
    );
  }

  const { summary: c, leads, deals } = q.data;
  const open = deals.filter((d) => d.status === 'open');
  const closed = deals.filter((d) => d.status !== 'open');

  return (
    <>
      <PageHead
        title={c.name}
        subtitle={`${c.contacts} contact${c.contacts === 1 ? '' : 's'} · ${session.role === 'rep' ? 'your leads and deals only' : 'all leads and deals for this company'}`}
        actions={<Owners ids={c.ownerIds} />}
      />

      <div className="stack-lg">
        <div className="grid-4">
          <Tile label="Open pipeline" lines={moneyLines(c.openByCurrency)} sub={`${c.openDeals} open deal${c.openDeals === 1 ? '' : 's'}`} />
          <Tile label="Won" lines={moneyLines(c.wonByCurrency)} sub={`${c.wonDeals} deal${c.wonDeals === 1 ? '' : 's'} won`} />
          <Tile label="Leads" lines={[String(c.leads)]} sub={`${leads.filter((l) => l.status === 'converted').length} converted`} />
          <Tile label="Last contact" lines={[c.lastContactAt ? relativeTime(c.lastContactAt) : '—']} sub={c.lastContactAt ? formatDate(c.lastContactAt, session.user.timezone) : 'No contact logged'} />
        </div>

        <section aria-labelledby="co-deals-h">
          <h2 id="co-deals-h" className="card-title" style={{ marginBottom: 12 }}>
            Deals
          </h2>
          {deals.length === 0 ? (
            <p className="small muted">No deals with this company yet.</p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Deal</th>
                    <th>Contact</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Amount</th>
                    <th>{open.length ? 'Expected close' : 'Closed'}</th>
                    <th>Owner</th>
                  </tr>
                </thead>
                <tbody>
                  {[...open, ...closed].map((d) => (
                    <tr key={d.id}>
                      <td>
                        <Link to={`/app/deals/${d.id}`} className="cell-primary">
                          {d.title}
                        </Link>
                      </td>
                      <td className="small">{d.contactName}</td>
                      <td>
                        <Badge tone={d.status === 'won' ? 'success' : d.status === 'lost' ? 'danger' : 'gold'}>{d.status}</Badge>
                      </td>
                      <td className="num" style={{ textAlign: 'right' }}>
                        {formatMoney(d.amountMinor, d.currency)}
                      </td>
                      <td className="small muted">{d.status === 'open' ? formatDate(d.expectedCloseDate) : formatDate(d.closedAt ?? d.updatedAt, session.user.timezone)}</td>
                      <td className="small">{byId(d.ownerId)?.name ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section aria-labelledby="co-leads-h">
          <h2 id="co-leads-h" className="card-title" style={{ marginBottom: 12 }}>
            People and leads
          </h2>
          {leads.length === 0 ? (
            <p className="small muted">No leads for this company.</p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Email</th>
                    <th>Phone</th>
                    <th>Status</th>
                    <th>Owner</th>
                    <th>Last contact</th>
                  </tr>
                </thead>
                <tbody>
                  {leads.map((l) => (
                    <tr key={l.id}>
                      <td>
                        <Link to={`/app/leads/${l.id}`} className="cell-primary">
                          {l.name}
                        </Link>
                      </td>
                      <td className="small">{l.email ? <a href={`mailto:${l.email}`}>{l.email}</a> : '—'}</td>
                      <td className="small num">{l.phone ?? '—'}</td>
                      <td>
                        <Badge tone={STATUS_TONE[l.status]}>{l.status}</Badge>
                      </td>
                      <td className="small">{byId(l.ownerId)?.name ?? '—'}</td>
                      <td className="small muted">{l.lastContactAt ? relativeTime(l.lastContactAt) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

function Tile({ label, lines, sub }: { label: string; lines: string[]; sub: string }) {
  return (
    <div className="kpi">
      <span className="card-title">{label}</span>
      {lines.length ? (
        lines.map((l, i) => (
          <span key={l} className="kpi-value" style={i ? { fontSize: '1.125rem' } : undefined}>
            {l}
          </span>
        ))
      ) : (
        <span className="kpi-value">—</span>
      )}
      <span className="kpi-sub">{sub}</span>
    </div>
  );
}
