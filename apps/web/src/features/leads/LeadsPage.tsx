import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { createLeadSchema, LEAD_FORM_SOURCE, LEAD_STATUSES, zodFieldErrors, type ScoreLabel } from '@leadpulse/contracts';
import { ScoreBadge } from './LeadScore';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { LEAD_SOURCES, relativeTime } from '@/lib/format';
import { exportLeads } from '@/lib/exports';
import { ExportMenu } from '@/components/ExportMenu';
import { CompanyLink } from '@/components/CompanyLink';
import type { Lead, LeadStatus } from '@/lib/types';
import { PageHead } from '@/app/AppShell';
import { useDirtyGuard, usePageTitle } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { Avatar, Badge, Button, Drawer, EmptyState, ErrorState, Input, SearchInput, Select, TableSkeleton, useToast } from '@/components/ui';

export const STATUS_TONE: Record<LeadStatus, 'default' | 'gold' | 'success' | 'warning' | 'danger' | 'info'> = {
  new: 'info',
  contacted: 'default',
  qualified: 'gold',
  converted: 'success',
  disqualified: 'danger',
};

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function LeadsPage() {
  usePageTitle('Contacts & leads');
  const { session, can } = useAuthed();
  const { byId, assignable } = useMembers();
  const toast = useToast();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const q = useDebounced(search);
  const ownerId = params.get('owner') ?? '';
  const status = (params.get('status') ?? '') as LeadStatus | '';
  const source = params.get('source') ?? '';
  const score = (params.get('score') ?? '') as ScoreLabel | '';
  const sort = params.get('sort') === 'score' ? 'score' : 'newest';
  const [drawer, setDrawer] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkOwner, setBulkOwner] = useState('');
  const [exporting, setExporting] = useState(false);
  const canBulk = can('leads.bulkAssign');

  useEffect(() => {
    const p = new URLSearchParams(params);
    if (q) p.set('q', q);
    else p.delete('q');
    setParams(p, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const setParam = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    setParams(p, { replace: true });
  };

  const list = useInfiniteQuery({
    queryKey: ['leads', { q, ownerId, status, source, score, sort }],
    queryFn: ({ pageParam, signal }) => {
      void signal;
      return api.listLeads({ q, ownerId, status, source, score, sort, cursor: pageParam });
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.pageInfo.nextCursor,
  });
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];
  const filtered = !!(q || ownerId || status || source || score);

  const bulk = useMutation({
    mutationFn: () => api.bulkAssignLeads([...selected], bulkOwner),
    onSuccess: () => {
      toast(`${selected.size} lead${selected.size > 1 ? 's' : ''} reassigned to ${byId(bulkOwner)?.name}`);
      setSelected(new Set());
      setBulkOwner('');
      qc.invalidateQueries({ queryKey: ['leads'] });
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <>
      <PageHead
        title="Contacts & leads"
        subtitle={session.role === 'rep' ? 'Leads assigned to you.' : 'Every prospect across the team.'}
        actions={
          <>
            <ExportMenu
              loading={exporting}
              disabled={rows.length === 0}
              title={filtered ? 'Download the leads matching your filters' : 'Download all your leads'}
              onExport={async (format) => {
                setExporting(true);
                try {
                  const n = await exportLeads({ q, ownerId, status, source, score, sort }, (id) => byId(id)?.name, format);
                  toast(`Exported ${n} lead${n === 1 ? '' : 's'}`);
                } catch (e) {
                  toast(errorMessage(e), 'error');
                } finally {
                  setExporting(false);
                }
              }}
            />
            {can('imports.run') && (
              <Link to="/app/imports/new" className="btn">
                Import CSV
              </Link>
            )}
            {can('leads.write') && (
              <Button variant="primary" icon="plus" onClick={() => setDrawer(true)}>
                New lead
              </Button>
            )}
          </>
        }
      />

      <div className="row-wrap" style={{ marginBottom: 20 }}>
        <div className="grow" style={{ minWidth: 220, maxWidth: 360 }}>
          <SearchInput label="Search leads" value={search} onChange={setSearch} placeholder="Search name, company or email" />
        </div>
        {session.role !== 'rep' && (
          <select className="select" style={{ width: 170 }} aria-label="Owner" value={ownerId} onChange={(e) => setParam('owner', e.target.value)}>
            <option value="">All owners</option>
            {assignable.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        )}
        <select className="select" style={{ width: 160 }} aria-label="Status" value={status} onChange={(e) => setParam('status', e.target.value)}>
          <option value="">All statuses</option>
          {LEAD_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s[0].toUpperCase() + s.slice(1)}
            </option>
          ))}
        </select>
        <select className="select" style={{ width: 150 }} aria-label="Source" value={source} onChange={(e) => setParam('source', e.target.value)}>
          <option value="">All sources</option>
          {[...LEAD_SOURCES, LEAD_FORM_SOURCE].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select className="select" style={{ width: 140 }} aria-label="Lead score" value={score} onChange={(e) => setParam('score', e.target.value)}>
          <option value="">Any score</option>
          <option value="hot">Hot</option>
          <option value="warm">Warm</option>
          <option value="cold">Cold</option>
        </select>
        <select className="select" style={{ width: 160 }} aria-label="Sort by" value={sort} onChange={(e) => setParam('sort', e.target.value === 'score' ? 'score' : '')}>
          <option value="newest">Newest first</option>
          <option value="score">Hottest first</option>
        </select>
        {filtered && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearch('');
              setParams({}, { replace: true });
            }}
          >
            Clear filters
          </Button>
        )}
      </div>

      {canBulk && selected.size > 0 && (
        <div className="alert alert-gold row-wrap" style={{ marginBottom: 16 }} role="region" aria-label="Bulk actions">
          <strong>{selected.size} selected</strong>
          <select className="select" style={{ width: 200, minHeight: 34 }} aria-label="Assign to" value={bulkOwner} onChange={(e) => setBulkOwner(e.target.value)}>
            <option value="">Assign to…</option>
            {assignable.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <Button size="sm" variant="primary" disabled={!bulkOwner} loading={bulk.isPending} onClick={() => bulk.mutate()}>
            Reassign
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      )}

      {list.isLoading ? (
        <TableSkeleton />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : rows.length === 0 ? (
        filtered ? (
          <EmptyState icon="search" title="No matching leads" body="Try a different search or clear the filters." />
        ) : (
          <EmptyState
            icon="leads"
            title="Your directory is empty"
            body="Add your first lead or import a CSV of prospects."
            action={
              can('leads.write') ? (
                <div className="row">
                  <Button variant="primary" onClick={() => setDrawer(true)}>
                    New lead
                  </Button>
                  <Link to="/app/imports/new" className="btn">
                    Import CSV
                  </Link>
                </div>
              ) : undefined
            }
          />
        )
      ) : (
        <>
          <div className="table-wrap has-mobile">
            <table className="table">
              <caption className="sr-only">Leads</caption>
              <thead>
                <tr>
                  {canBulk && (
                    <th scope="col" style={{ width: 40 }}>
                      <input
                        type="checkbox"
                        aria-label="Select all visible leads"
                        checked={rows.length > 0 && rows.every((r) => selected.has(r.id))}
                        onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
                        style={{ accentColor: 'var(--accent-text)' }}
                      />
                    </th>
                  )}
                  <th scope="col">Name</th>
                  <th scope="col">Score</th>
                  <th scope="col">Company</th>
                  <th scope="col">Email</th>
                  <th scope="col">Source</th>
                  <th scope="col">Owner</th>
                  <th scope="col">Last contact</th>
                  <th scope="col">Status</th>
                  <th scope="col">Next action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => {
                  const owner = byId(l.ownerId);
                  return (
                    <tr key={l.id}>
                      {canBulk && (
                        <td>
                          <input type="checkbox" aria-label={`Select ${l.name}`} checked={selected.has(l.id)} onChange={() => toggle(l.id)} style={{ accentColor: 'var(--accent-text)' }} />
                        </td>
                      )}
                      <td>
                        <Link to={`/app/leads/${l.id}`} className="cell-primary">
                          {l.name}
                        </Link>
                      </td>
                      <td>
                        <ScoreBadge score={l.score} />
                      </td>
                      <td>
                        <CompanyLink name={l.company} />
                      </td>
                      <td className="muted">{l.email ?? '—'}</td>
                      <td>{l.source ?? '—'}</td>
                      <td>
                        {owner ? (
                          <span className="row" style={{ gap: 8 }}>
                            <Avatar name={owner.name} />
                            {owner.name.split(' ')[0]}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="muted">{relativeTime(l.lastContactAt)}</td>
                      <td>
                        <Badge tone={STATUS_TONE[l.status]}>{l.status}</Badge>
                      </td>
                      <td className="muted" style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {l.nextAction ?? '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="mobile-cards">
            {rows.map((l) => (
              <Link key={l.id} to={`/app/leads/${l.id}`} className="card" style={{ padding: 16, color: 'inherit' }}>
                <div className="row between">
                  <strong>{l.name}</strong>
                  <span className="row" style={{ gap: 6 }}>
                    <ScoreBadge score={l.score} />
                    <Badge tone={STATUS_TONE[l.status]}>{l.status}</Badge>
                  </span>
                </div>
                <div className="small muted">{l.company ?? '—'}</div>
                <div className="xs muted" style={{ marginTop: 8 }}>
                  {byId(l.ownerId)?.name} · {relativeTime(l.lastContactAt)}
                </div>
              </Link>
            ))}
          </div>
          <div className="row" style={{ justifyContent: 'center', marginTop: 20 }}>
            {list.hasNextPage ? (
              <Button onClick={() => list.fetchNextPage()} loading={list.isFetchingNextPage}>
                Load more
              </Button>
            ) : (
              <span className="xs muted">
                Showing all {rows.length} lead{rows.length === 1 ? '' : 's'}
              </span>
            )}
          </div>
        </>
      )}

      <NewLeadDrawer open={drawer} onClose={() => setDrawer(false)} />
    </>
  );
}

function NewLeadDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { session, can } = useAuthed();
  const { assignable } = useMembers();
  const qc = useQueryClient();
  const toast = useToast();
  const empty = { name: '', email: '', phone: '', company: '', source: 'Website', ownerId: session.user.id, nextAction: '' };
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const dirty = open && JSON.stringify(form) !== JSON.stringify(empty);
  useDirtyGuard(dirty);

  useEffect(() => {
    if (open) {
      setForm(empty);
      setErrors({});
      setFormError('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const create = useMutation({
    mutationFn: (input: Parameters<typeof api.createLead>[0]) => api.createLead(input),
    onSuccess: (lead: Lead) => {
      toast(`Lead ${lead.name} added`);
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      setForm(empty);
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.fields) setErrors(e.fields);
      setFormError(errorMessage(e));
    },
  });

  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (create.isPending) return;
    const parsed = createLeadSchema.safeParse(form);
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    setErrors({});
    setFormError('');
    create.mutate(parsed.data);
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  function close() {
    if (dirty && !window.confirm('Discard this new lead?')) return;
    onClose();
  }

  return (
    <Drawer
      open={open}
      onClose={close}
      title="New lead"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" loading={create.isPending} onClick={() => submit()}>
            Create lead
          </Button>
        </>
      }
    >
      <form className="stack" onSubmit={submit} noValidate>
        {formError && <div className="alert alert-danger">{formError}</div>}
        <Input label="Contact name" required value={form.name} onChange={set('name')} error={errors.name} autoFocus />
        <Input label="Email" type="email" value={form.email} onChange={set('email')} error={errors.email} hint="Must be unique in this workspace." />
        <div className="grid-2" style={{ gap: 16 }}>
          <Input label="Phone" type="tel" value={form.phone} onChange={set('phone')} error={errors.phone} />
          <Input label="Company" value={form.company} onChange={set('company')} error={errors.company} />
        </div>
        <div className="grid-2" style={{ gap: 16 }}>
          <Select label="Source" value={form.source} onChange={set('source')}>
            {LEAD_SOURCES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
          <Select label="Owner" required value={form.ownerId} onChange={set('ownerId')} error={errors.ownerId} disabled={!can('leads.assign')}>
            {(can('leads.assign') ? assignable : assignable.filter((m) => m.id === session.user.id)).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </div>
        <Input label="Next action" value={form.nextAction} onChange={set('nextAction')} placeholder="e.g. Intro call on Thursday" />
        <button type="submit" hidden />
      </form>
    </Drawer>
  );
}
