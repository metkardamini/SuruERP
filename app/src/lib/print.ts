import { api } from './api';

// Printable business documents (Job work PO, delivery challan, RM purchase order, GRN slip). They open in a
// new tab laid out for A4 with the company header from the Organization Profile; "Save as PDF" in the
// browser's print dialog gives the PDF to email or archive.
export type Company = { name: string; shortName: string; tagline: string; address: string; gst: string; pan: string; phone: string; email: string; brandColor: string };
export const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export const inr = (n: number | null | undefined) => (n == null || Number.isNaN(n) ? '—' : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const dmy = (d: string | null | undefined) => (d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');

export type DocSpec = {
  title: string; number: string;
  left: [string, string][]; right: [string, string][]; leftHead: string; rightHead: string;
  table: { head: string[]; rows: (string | number)[][]; align?: ('left' | 'right')[]; foot?: (string | number)[] };
  notes?: string[]; signatures?: string[];
};

export function docHtml(co: Company, d: DocSpec) {
  const al = (i: number) => (d.table.align?.[i] === 'right' ? 'right' : 'left');
  const kv = (rows: [string, string][]) => rows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><strong>${esc(v || '—')}</strong></div>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(d.title)} ${esc(d.number)}</title><style>
  @page{size:A4;margin:14mm}*{box-sizing:border-box}body{font-family:Inter,Segoe UI,Arial,sans-serif;color:#1C1C1E;font-size:12px;margin:0}
  .hd{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid ${esc(co.brandColor || '#0C9488')};padding-bottom:10px}
  .co{font-size:18px;font-weight:800}.sub{color:#555;font-size:11px;margin-top:3px;max-width:360px}.dt{text-align:right}.dt .t{font-size:20px;font-weight:800;letter-spacing:.5px}
  .dt .n{font-family:ui-monospace,Menlo,monospace;font-size:13px;margin-top:3px}.boxes{display:flex;gap:12px;margin:14px 0}.box{flex:1;background:#F4F4F6;border-radius:6px;padding:10px 12px}
  .box h4{margin:0 0 6px;font-size:10px;color:#888;letter-spacing:.6px;text-transform:uppercase}.kv{display:flex;justify-content:space-between;gap:10px;padding:2px 0}.kv span{color:#666}
  table{width:100%;border-collapse:collapse;margin-top:6px}th{background:#1C1C1E;color:#fff;font-size:11px;padding:7px 8px;text-align:left}td{border-bottom:1px solid #E5E5EA;padding:7px 8px}
  tfoot td{font-weight:800;border-top:2px solid #1C1C1E;border-bottom:none}.notes{margin-top:14px;font-size:11px;color:#444}.notes li{margin:3px 0}
  .sig{display:flex;gap:30px;margin-top:46px}.sig div{flex:1;border-top:1px solid #888;padding-top:5px;font-size:11px;color:#555;text-align:center}
  .bar{position:fixed;top:0;left:0;right:0;background:#FFF8E1;border-bottom:1px solid #F2D27A;padding:8px 14px;font-size:12px;display:flex;gap:10px;align-items:center}
  .bar button{padding:6px 12px;border:1px solid #1C1C1E;border-radius:6px;background:#1C1C1E;color:#fff;cursor:pointer;font-size:12px}.wrap{padding:16px 0}
  @media screen{body{background:#E9E9EE}.wrap{max-width:794px;margin:44px auto 20px;background:#fff;padding:28px;box-shadow:0 2px 12px rgba(0,0,0,.12)}}
  @media print{.bar{display:none}}</style></head><body>
  <div class="bar"><button onclick="window.print()">Print / Save as PDF</button><span>Use “Save as PDF” in the print dialog to email this document.</span></div>
  <div class="wrap"><div class="hd"><div><div class="co">${esc(co.name || 'Suru Industries')}</div><div class="sub">${esc(co.address)}${co.gst ? `<br>GSTIN ${esc(co.gst)}` : ''}${co.phone || co.email ? `<br>${esc([co.phone, co.email].filter(Boolean).join(' · '))}` : ''}</div></div>
  <div class="dt"><div class="t">${esc(d.title)}</div><div class="n">${esc(d.number)}</div></div></div>
  <div class="boxes"><div class="box"><h4>${esc(d.leftHead)}</h4>${kv(d.left)}</div><div class="box"><h4>${esc(d.rightHead)}</h4>${kv(d.right)}</div></div>
  <table><thead><tr>${d.table.head.map((h, i) => `<th style="text-align:${al(i)}">${esc(h)}</th>`).join('')}</tr></thead>
  <tbody>${d.table.rows.map((r) => `<tr>${r.map((c, i) => `<td style="text-align:${al(i)}">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
  ${d.table.foot ? `<tfoot><tr>${d.table.foot.map((c, i) => `<td style="text-align:${al(i)}">${esc(c)}</td>`).join('')}</tr></tfoot>` : ''}</table>
  ${d.notes?.length ? `<ul class="notes">${d.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
  <div class="sig">${(d.signatures ?? ['Prepared by', 'Authorised signatory']).map((s) => `<div>${esc(s)}</div>`).join('')}</div></div></body></html>`;
}

/** Opens the document in a new tab (print bar on top). Returns false if the browser blocked the tab. */
export async function openDoc(d: DocSpec): Promise<boolean> {
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.write('<p style="font-family:sans-serif;padding:20px">Preparing document…</p>');
  const co = await api<Company>('/company').catch(() => ({ name: 'Suru Industries', shortName: '', tagline: '', address: '', gst: '', pan: '', phone: '', email: '', brandColor: '#0C9488' }));
  w.document.open(); w.document.write(docHtml(co, d)); w.document.close();
  return true;
}
