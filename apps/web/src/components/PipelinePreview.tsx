/** Static product preview for marketing pages. Fictional data, clearly labelled. */
type PreviewDeal = { t: string; s: string; a: string; o: string; d: string; hot?: boolean; won?: boolean };
const COLUMNS: { label: string; total: string; deals: PreviewDeal[] }[] = [
  {
    label: 'Discovery',
    total: '€54,800',
    deals: [
      { t: 'Meridian Yachts', s: 'Charter desk', a: '€42,000', o: 'SO', d: 'Feb 3' },
      { t: 'Ivorine Travel', s: 'Agency pipeline', a: '€12,800', o: 'JP', d: 'Feb 18' },
    ],
  },
  {
    label: 'Proposal',
    total: '£40,500',
    deals: [
      { t: 'Fjord Atelier', s: 'Showroom rollout', a: '£18,500', o: 'RN', d: 'Jan 9' },
      { t: 'Aurelia Interiors', s: 'Studio expansion', a: '£22,000', o: 'SO', d: 'Jan 16' },
    ],
  },
  {
    label: 'Negotiation',
    total: 'CHF 64,000',
    deals: [{ t: 'Ardent Watchworks', s: 'Boutique network', a: 'CHF 64,000', o: 'SO', d: 'Dec 31', hot: true }],
  },
  {
    label: 'Won',
    total: '£47,250',
    deals: [{ t: 'Silverline Concierge', s: 'Concierge desk', a: '£27,500', o: 'RN', d: 'Closed', won: true }],
  },
];

export function PipelinePreview() {
  return (
    <div className="preview-frame" role="img" aria-label="Preview of the LeadPulse deals board with four stages and fictional deals">
      <div className="preview-inner">
        <div className="preview-chrome">
          <i />
          <i />
          <i />
          <span style={{ marginLeft: 12 }}>Northwind Studio · New business</span>
          <span className="preview-label">Fictional demo data</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(180px, 1fr))', gap: 14, padding: 18, overflowX: 'auto' }}>
          {COLUMNS.map((c) => (
            <div key={c.label} className="column" style={{ minHeight: 260 }}>
              <div className="column-head">
                <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                  {c.label} <span className="count">{c.deals.length}</span>
                </span>
                <span className="xs muted num">{c.total}</span>
              </div>
              {c.deals.map((d) => (
                <div key={d.t} className="deal-card" style={{ cursor: 'default', borderColor: d.hot ? 'var(--accent-line)' : undefined }}>
                  <span className="title">{d.t}</span>
                  <span className="xs muted">{d.s}</span>
                  <span className="amount">{d.a}</span>
                  <span className="meta">
                    <span className="avatar" style={{ width: 22, height: 22, fontSize: 9 }}>
                      {d.o}
                    </span>
                    <span>{d.won ? <span style={{ color: 'var(--success)' }}>● Won</span> : d.d}</span>
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function FollowUpPreview() {
  const rows = [
    { n: 'Send revised commercial terms', d: 'Ardent Watchworks', w: 'Overdue · 2 days', tone: 'danger' },
    { n: 'Share charter-season timeline', d: 'Meridian Yachts', w: 'Today · 17:00', tone: 'gold' },
    { n: 'Legal redlines call', d: 'Willow & Stone', w: 'Thu · 10:30', tone: '' },
  ];
  return (
    <div className="preview-frame" style={{ marginTop: 0 }} role="img" aria-label="Preview of the follow-up queue with fictional reminders">
      <div className="preview-inner" style={{ padding: 22 }}>
        <div className="row between" style={{ marginBottom: 16 }}>
          <span className="card-title">Follow-ups</span>
          <span className="xs" style={{ color: 'var(--accent-text)' }}>Fictional</span>
        </div>
        <div className="stack-sm">
          {rows.map((r) => (
            <div key={r.n} className="row" style={{ padding: '14px 16px', border: '1px solid var(--line)', borderRadius: 12, background: 'var(--surface)' }}>
              <span style={{ width: 18, height: 18, borderRadius: '50%', border: '1px solid var(--accent-line)', flexShrink: 0 }} />
              <div className="grow">
                <div className="small" style={{ fontWeight: 600 }}>
                  {r.n}
                </div>
                <div className="xs muted">{r.d}</div>
              </div>
              <span className={`badge ${r.tone ? `badge-${r.tone}` : ''}`}>{r.w}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ImportPreviewArt() {
  const rows = [
    ['Ines Calloway', 'Quill House', 'valid'],
    ['Elena Marsh', 'Aurelia Interiors', 'duplicate'],
    ['—', 'No Name Ltd', 'invalid'],
    ['Paloma Reyes', 'Corso Travel', 'valid'],
  ];
  const tone: Record<string, string> = { valid: 'success', duplicate: 'warning', invalid: 'danger' };
  return (
    <div className="preview-frame" style={{ marginTop: 0 }} role="img" aria-label="Preview of CSV import validation with valid, duplicate and invalid rows">
      <div className="preview-inner" style={{ padding: 22 }}>
        <ol className="wizard-steps" style={{ marginBottom: 18 }}>
          <li className="done"><span className="n">1</span>Upload</li>
          <li className="done"><span className="n">2</span>Map</li>
          <li aria-current="step"><span className="n">3</span>Preview</li>
        </ol>
        <table className="table">
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td className="cell-primary">{r[0]}</td>
                <td className="muted">{r[1]}</td>
                <td style={{ textAlign: 'right' }}>
                  <span className={`badge badge-${tone[r[2]]}`}>{r[2]}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
