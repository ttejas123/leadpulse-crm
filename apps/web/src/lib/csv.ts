export { parseCsv } from '@leadpulse/contracts';

/** Quote a value for CSV output and neutralise spreadsheet formula injection. */
export function csvCell(value: string | number | undefined): string {
  let v = value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function downloadCsv(fileName: string, rows: (string | number | undefined)[][]) {
  // Leading BOM so Excel opens the file as UTF-8 (currency symbols and accented names stay intact).
  const blob = new Blob(['\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const SAMPLE_CSV = `Full name,Email,Company,Phone,Lead source
Ines Calloway,ines@quillhouse.example.com,Quill House,+44 20 7946 0199,Website
Bastian Roe,bastian@aldercrest.example.com,Aldercrest Hotels,,Event
Elena Marsh,elena@aurelia.example.com,Aurelia Interiors,,Referral
,missing-name@example.com,No Name Ltd,,Website
Wren Ashby,not-an-email,Ashby Florals,,Outbound
Paloma Reyes,paloma@corsotravel.example.com,Corso Travel,+34 910 000 111,Partner
Paloma Reyes,paloma@corsotravel.example.com,Corso Travel,,Partner
`;
