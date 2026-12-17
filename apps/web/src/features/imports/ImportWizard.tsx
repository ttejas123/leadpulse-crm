import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { downloadCsv, parseCsv, SAMPLE_CSV } from '@/lib/csv';
import type { ColumnMapping, ImportField, ImportPreview } from '@/lib/types';
import { PageHead } from '@/app/AppShell';
import { usePageTitle } from '@/app/guards';
import { Badge, Button, ErrorState, Tabs, useToast } from '@/components/ui';
import { Icon } from '@/components/Icon';

const MAX_BYTES = 5 * 1024 * 1024;
const FIELDS: { id: ImportField; label: string; required?: boolean; guesses: string[] }[] = [
  { id: 'name', label: 'Contact name', required: true, guesses: ['name', 'full name', 'contact', 'contact name'] },
  { id: 'email', label: 'Email', guesses: ['email', 'e-mail', 'email address'] },
  { id: 'company', label: 'Company', guesses: ['company', 'organisation', 'organization', 'account'] },
  { id: 'phone', label: 'Phone', guesses: ['phone', 'telephone', 'mobile'] },
  { id: 'source', label: 'Source', guesses: ['source', 'lead source', 'channel'] },
];
type Step = 'upload' | 'map' | 'preview' | 'progress';
const STEPS: { id: Step; label: string }[] = [
  { id: 'upload', label: 'Upload' },
  { id: 'map', label: 'Map columns' },
  { id: 'preview', label: 'Preview' },
  { id: 'progress', label: 'Import' },
];

export function ImportWizard() {
  usePageTitle('Import CSV');
  const toast = useToast();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>('upload');
  const [file, setFile] = useState<{ name: string; text: string; size: number } | null>(null);
  const [fileError, setFileError] = useState('');
  const [over, setOver] = useState(false);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rowCount, setRowCount] = useState(0);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [filter, setFilter] = useState<'all' | 'valid' | 'duplicate' | 'invalid'>('all');
  const [jobId, setJobId] = useState<string | null>(null);

  function accept(name: string, text: string, size: number) {
    setFileError('');
    if (!/\.csv$/i.test(name)) return setFileError('Choose a .csv file.');
    if (size > MAX_BYTES) return setFileError('This file is larger than 5 MB. Split it into smaller files.');
    const table = parseCsv(text);
    const head = (table[0] ?? []).map((h) => h.trim());
    const body = table.slice(1).filter((r) => r.some((c) => c.trim()));
    if (!head.length || !body.length) return setFileError('The file needs a header row and at least one data row.');
    if (body.length > 5000) return setFileError('Imports are limited to 5,000 rows per file.');
    setFile({ name, text, size });
    setHeaders(head);
    setRowCount(body.length);
    const auto: ColumnMapping = {};
    for (const f of FIELDS) {
      const match = head.find((h) => f.guesses.includes(h.toLowerCase()));
      if (match) auto[f.id] = match;
    }
    setMapping(auto);
    setStep('map');
  }

  async function readFile(f: File) {
    if (f.size > MAX_BYTES) return setFileError('This file is larger than 5 MB. Split it into smaller files.');
    accept(f.name, await f.text(), f.size);
  }

  const previewMut = useMutation({
    mutationFn: () => api.previewImport(file!.name, file!.text, mapping),
    onSuccess: (p) => {
      setPreview(p);
      setFilter('all');
      setStep('preview');
    },
    onError: (e) => toast(e instanceof ApiError && e.fields ? Object.values(e.fields)[0] : errorMessage(e), 'error'),
  });

  const commit = useMutation({
    mutationFn: () => api.commitImport(preview!.id),
    onSuccess: (job) => {
      setJobId(job.id);
      setStep('progress');
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  const job = useQuery({
    queryKey: ['import', jobId],
    queryFn: () => api.getImport(jobId!),
    enabled: !!jobId,
    refetchInterval: (q) => (q.state.data && ['completed', 'partial', 'failed'].includes(q.state.data.status) ? false : 700),
  });

  const finished = job.data && ['completed', 'partial', 'failed'].includes(job.data.status);
  useEffect(() => {
    if (finished) {
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['notifications'] });
    }
  }, [finished, qc]);

  function reset() {
    setStep('upload');
    setFile(null);
    setPreview(null);
    setJobId(null);
    setMapping({});
  }

  const stepIdx = STEPS.findIndex((s) => s.id === step);
  const visibleRows = preview?.rows.filter((r) => filter === 'all' || r.status === filter) ?? [];
  const usedCols = Object.values(mapping).filter(Boolean);

  return (
    <>
      <PageHead title="Import contacts" subtitle="Bring prospects in from a spreadsheet. Nothing is written until you confirm, and existing contacts are never overwritten." />
      <ol className="wizard-steps" aria-label="Import steps">
        {STEPS.map((s, i) => (
          <li key={s.id} className={i < stepIdx ? 'done' : ''} aria-current={i === stepIdx ? 'step' : undefined}>
            <span className="n">{i < stepIdx ? '✓' : i + 1}</span>
            {s.label}
          </li>
        ))}
      </ol>

      {step === 'upload' && (
        <div className="stack">
          <div
            className={`dropzone ${over ? 'over' : ''}`}
            role="button"
            tabIndex={0}
            aria-describedby="drop-help"
            onClick={() => inputRef.current?.click()}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), inputRef.current?.click())}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              const f = e.dataTransfer.files[0];
              if (f) readFile(f);
            }}
          >
            <div className="state-icon">
              <Icon name="upload" size={22} />
            </div>
            <h2 className="display h-2">Drop a CSV file here</h2>
            <p id="drop-help" className="muted small" style={{ margin: 0 }}>
              or click to choose · UTF-8 · header row required · up to 5 MB and 5,000 rows
            </p>
            <input
              ref={inputRef}
              type="file"
              accept=".csv,text/csv"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) readFile(f);
                e.target.value = '';
              }}
            />
          </div>
          {fileError && (
            <div className="alert alert-danger" role="alert">
              {fileError}
            </div>
          )}
          <div className="row-wrap">
            <Button variant="ghost" size="sm" icon="file" onClick={() => accept('sample-prospects.csv', SAMPLE_CSV, SAMPLE_CSV.length)}>
              Use the sample file
            </Button>
            <Button variant="ghost" size="sm" icon="download" onClick={() => downloadCsv('leadpulse-template.csv', [['Full name', 'Email', 'Company', 'Phone', 'Lead source']])}>
              Download a template
            </Button>
          </div>
        </div>
      )}

      {step === 'map' && file && (
        <div className="card stack" style={{ maxWidth: 760 }}>
          <div className="row between">
            <div>
              <div style={{ fontWeight: 600 }}>{file.name}</div>
              <div className="xs muted">
                {rowCount} rows · {(file.size / 1024).toFixed(1)} KB · {headers.length} columns
              </div>
            </div>
            <Button size="sm" variant="ghost" onClick={reset}>
              Choose another file
            </Button>
          </div>
          <hr className="hairline" />
          <table className="table">
            <thead>
              <tr>
                <th scope="col">LeadPulse field</th>
                <th scope="col">Column in your file</th>
              </tr>
            </thead>
            <tbody>
              {FIELDS.map((f) => (
                <tr key={f.id}>
                  <td>
                    {f.label}
                    {f.required && <span style={{ color: 'var(--accent-text)' }}> *</span>}
                  </td>
                  <td>
                    <select
                      className="select"
                      aria-label={`Column for ${f.label}`}
                      value={mapping[f.id] ?? ''}
                      onChange={(e) => setMapping((m) => ({ ...m, [f.id]: e.target.value || undefined }))}
                    >
                      <option value="">— Don’t import —</option>
                      {headers.map((h) => (
                        <option key={h} value={h} disabled={usedCols.includes(h) && mapping[f.id] !== h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="alert">
            <strong>Duplicates:</strong> rows whose email matches an existing contact are skipped — existing records are not changed.
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={reset}>
              Back
            </Button>
            <Button variant="primary" disabled={!mapping.name} loading={previewMut.isPending} onClick={() => previewMut.mutate()}>
              Validate & preview
            </Button>
          </div>
        </div>
      )}

      {step === 'preview' && preview && (
        <div className="stack">
          <div className="grid-3">
            <Stat label="Will be imported" value={preview.counts.valid} tone="success" />
            <Stat label="Duplicates (skipped)" value={preview.counts.duplicate} tone="warning" />
            <Stat label="Invalid (skipped)" value={preview.counts.invalid} tone="danger" />
          </div>
          <Tabs
            label="Filter preview rows"
            value={filter}
            onChange={setFilter}
            tabs={[
              { id: 'all', label: 'All', count: preview.rows.length },
              { id: 'valid', label: 'Valid', count: preview.counts.valid },
              { id: 'duplicate', label: 'Duplicates', count: preview.counts.duplicate },
              { id: 'invalid', label: 'Invalid', count: preview.counts.invalid },
            ]}
          />
          <div className="table-wrap" style={{ maxHeight: 420, overflowY: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  <th scope="col">Name</th>
                  <th scope="col">Email</th>
                  <th scope="col">Company</th>
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((r) => (
                  <tr key={r.rowNumber}>
                    <td className="num muted">{r.rowNumber}</td>
                    <td className="cell-primary">{r.values.name || <span className="muted">—</span>}</td>
                    <td className="muted">{r.values.email || '—'}</td>
                    <td>{r.values.company || '—'}</td>
                    <td>
                      <div className="stack-sm" style={{ gap: 4 }}>
                        <Badge tone={r.status === 'valid' ? 'success' : r.status === 'duplicate' ? 'warning' : 'danger'}>{r.status}</Badge>
                        {r.error && <span className="xs muted">{r.error}</span>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => setStep('map')}>
              Back to mapping
            </Button>
            <Button variant="primary" disabled={preview.counts.valid === 0} loading={commit.isPending} onClick={() => commit.mutate()}>
              Import {preview.counts.valid} contact{preview.counts.valid === 1 ? '' : 's'}
            </Button>
          </div>
        </div>
      )}

      {step === 'progress' && (
        <div className="card card-gold stack" style={{ maxWidth: 720 }}>
          {job.isError ? (
            <ErrorState error={job.error} onRetry={() => job.refetch()} />
          ) : (
            <>
              <div className="row between">
                <h2 className="display h-2">{finished ? (job.data!.status === 'completed' ? 'Import complete' : job.data!.status === 'partial' ? 'Import finished with skipped rows' : 'Import failed') : 'Importing…'}</h2>
                <Badge tone={finished ? (job.data!.status === 'failed' ? 'danger' : job.data!.status === 'partial' ? 'warning' : 'success') : 'gold'}>{job.data?.status ?? 'queued'}</Badge>
              </div>
              <div
                className="progress"
                role="progressbar"
                aria-label="Import progress"
                aria-valuemin={0}
                aria-valuemax={job.data?.rowCount ?? 1}
                aria-valuenow={job.data?.processedCount ?? 0}
              >
                <div style={{ width: `${job.data ? (job.data.processedCount / Math.max(1, job.data.rowCount)) * 100 : 2}%` }} />
              </div>
              <div className="xs muted" aria-live="polite">
                {job.data ? `${job.data.processedCount} of ${job.data.rowCount} rows processed` : 'Queued…'}
              </div>
              {job.data && (
                <div className="grid-3">
                  <Stat label="Imported" value={job.data.importedCount} tone="success" />
                  <Stat label="Skipped" value={job.data.skippedCount} tone="warning" />
                  <Stat label="Failed" value={job.data.errorCount} tone="danger" />
                </div>
              )}
              {finished && (
                <div className="row-wrap">
                  <Button
                    icon="download"
                    onClick={() =>
                      downloadCsv(`${job.data!.fileName.replace(/\.csv$/i, '')}-results.csv`, [
                        ['Row', 'Name', 'Email', 'Company', 'Outcome', 'Reason'],
                        ...job.data!.rows.map((r) => [r.rowNumber, r.values.name, r.values.email, r.values.company, r.outcome, r.error ?? '']),
                      ])
                    }
                  >
                    Download row results
                  </Button>
                  <Link to="/app/leads?status=new" className="btn btn-primary">
                    View imported leads
                  </Link>
                  <Button variant="ghost" onClick={reset}>
                    Import another file
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: 'success' | 'warning' | 'danger' }) {
  return (
    <div className="kpi">
      <span className="card-title">{label}</span>
      <span className="kpi-value" style={{ color: `var(--${tone})` }}>
        {value}
      </span>
    </div>
  );
}
