import { api, type LeadFilters } from './api';
import { downloadCsv } from './csv';
import { downloadXlsx, XlsxDate, type XlsxCell } from './xlsx';
import { WORK_METRICS, type WorkReport } from '@leadpulse/contracts';
import type { CustomFieldDef, CustomValues, Deal, Lead, Member } from './types';

export type ExportFormat = 'xlsx' | 'csv';

const MAX_ROWS = 10_000;
const stamp = () => new Date().toISOString().slice(0, 10);

/** Minor units to major units (2-decimal currencies, see PRD D7). */
const major = (minor: number) => Math.round(minor) / 100;

/**
 * Cells are built once in a neutral form, then written per format:
 * Excel gets real numbers and dates; CSV gets plain text (numbers to 2 decimals for amounts).
 */
type Cell = string | number | boolean | { date: string } | null | undefined;
const asDate = (iso?: string | null): Cell => (iso ? { date: iso.slice(0, 10) } : '');

function write(format: ExportFormat, base: string, sheet: string, rows: Cell[][], moneyCols: Set<number>) {
  const file = `leadpulse-${base}-${stamp()}.${format}`;
  if (format === 'xlsx') {
    const out: XlsxCell[][] = rows.map((r) => r.map((v) => (v && typeof v === 'object' ? new XlsxDate(v.date) : v)));
    downloadXlsx(file, sheet, out);
    return;
  }
  downloadCsv(
    file,
    rows.map((r, ri) =>
      r.map((v, ci) => {
        if (v === null || v === undefined) return '';
        if (typeof v === 'object') return v.date;
        if (typeof v === 'boolean') return v ? 'Yes' : '';
        if (typeof v === 'number' && ri > 0 && moneyCols.has(ci)) return v.toFixed(2);
        return v;
      }),
    ),
  );
}

/** Custom field definitions for one record type; an export still works if they cannot be loaded. */
async function fieldsFor(entity: 'lead' | 'deal'): Promise<CustomFieldDef[]> {
  try {
    return (await api.listCustomFields()).filter((f) => f.entity === entity).sort((a, b) => a.position - b.position);
  } catch {
    return [];
  }
}

function customCells(defs: CustomFieldDef[], values?: CustomValues): Cell[] {
  return defs.map((d) => {
    const v = values?.[d.id];
    if (v === undefined || v === '') return '';
    if (d.type === 'date' && typeof v === 'string') return asDate(v);
    if (d.type === 'checkbox') return Boolean(v);
    return v;
  });
}

/**
 * Exports the leads matching the current filters. Pages through the same list endpoint the table
 * uses, so the server's visibility rules apply: a rep only ever exports their own leads.
 */
export async function exportLeads(filters: Omit<LeadFilters, 'cursor' | 'limit'>, memberName: (id: string) => string | undefined, format: ExportFormat = 'csv') {
  const all: Lead[] = [];
  let cursor: string | null = null;
  do {
    const page = await api.listLeads({ ...filters, cursor, limit: 200 });
    all.push(...page.data);
    cursor = page.pageInfo.nextCursor;
  } while (cursor && all.length < MAX_ROWS);
  const defs = await fieldsFor('lead');

  write(
    format,
    'leads',
    'Leads',
    [
      ['Name', 'Email', 'Phone', 'Company', 'Source', 'Status', 'Score', 'Owner', 'Next action', 'Last contact', 'Created', ...defs.map((d) => d.label)],
      ...all.map((l): Cell[] => [
        l.name,
        l.email,
        l.phone,
        l.company,
        l.source,
        l.status,
        l.score?.score ?? '',
        memberName(l.ownerId) ?? '',
        l.nextAction,
        asDate(l.lastContactAt),
        asDate(l.createdAt),
        ...customCells(defs, l.custom),
      ]),
    ],
    new Set(),
  );
  return all.length;
}

/** Exports a work report: one row per person, with won value in a column per currency. */
export function exportWorkReport(report: WorkReport, format: ExportFormat) {
  const currencies = [...new Set(report.people.flatMap((p) => Object.keys(p.wonByCurrency)))].sort();
  const header: Cell[] = ['Person', 'Role', 'From', 'To', 'Total actions', 'Active days', ...WORK_METRICS.map((m) => m.label), ...currencies.map((c) => `Won value (${c})`)];
  const rows: Cell[][] = report.people.map((p) => [
    p.name,
    p.role,
    asDate(report.from),
    asDate(report.to),
    p.actions,
    p.activeDays,
    ...WORK_METRICS.map((m) => p.metrics[m.key]),
    ...currencies.map((c) => (p.wonByCurrency[c] ? major(p.wonByCurrency[c]) : 0)),
  ]);
  const moneyCols = new Set(currencies.map((_, i) => 6 + WORK_METRICS.length + i));
  write(format, `work-report-${report.from}-to-${report.to}`, 'Work report', [header, ...rows], moneyCols);
  return rows.length;
}

/** Exports the deals the user can see in one pipeline (optionally one owner's), using the board endpoint. */
export async function exportDeals(pipelineId: string, ownerId: string | undefined, members: Member[], format: ExportFormat = 'csv') {
  const [{ pipeline, deals }, defs] = await Promise.all([api.getBoard(pipelineId, { ownerId }), fieldsFor('deal')]);
  const stage = (d: Deal) => pipeline.stages.find((s) => s.id === d.stageId)?.label ?? '';
  const owner = (id: string) => members.find((m) => m.id === id)?.name ?? '';
  const ordered = [...deals].sort((a, b) => {
    const pa = pipeline.stages.find((s) => s.id === a.stageId)?.position ?? 0;
    const pb = pipeline.stages.find((s) => s.id === b.stageId)?.position ?? 0;
    return pa - pb || a.title.localeCompare(b.title);
  });

  write(
    format,
    'deals',
    'Deals',
    [
      ['Deal', 'Company', 'Contact', 'Stage', 'Status', 'Amount', 'Currency', 'Owner', 'Expected close', 'Closed', 'Loss reason', 'Created', ...defs.map((d) => d.label)],
      ...ordered.map((d): Cell[] => [
        d.title,
        d.company,
        d.contactName,
        stage(d),
        d.status,
        major(d.amountMinor),
        d.currency,
        owner(d.ownerId),
        asDate(d.expectedCloseDate),
        asDate(d.closedAt),
        d.lossReason,
        asDate(d.createdAt),
        ...customCells(defs, d.custom),
      ]),
    ],
    new Set([5]),
  );
  return ordered.length;
}
