import { useState, type ReactNode } from 'react';

/** Download rows as a CSV file (opens in Excel). */
export function downloadCsv(name: string, head: string[], rows: (string | number | null | undefined)[][]) {
  const esc = (v: string | number | null | undefined) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const blob = new Blob(['﻿' + [head, ...rows].map((r) => r.map(esc).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export const monthKey = (d: string | null) => (d ? d.slice(0, 7) : '0000-00');
export const monthLabel = (k: string) => (k === '0000-00' ? 'No date' : new Date(k + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }));
export const PAGE = 25;
export function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / PAGE));
  if (pages <= 1) return null;
  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'flex-end', margin: '8px 0', fontSize: 11.5, color: '#888' }}>
      <button className="btn sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>‹ Prev</button>
      <span>Page {page} of {pages} · {total} rows</span>
      <button className="btn sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next ›</button>
    </div>
  );
}
/** A month panel that opens and closes (the current month starts open). */
export function MonthPanel({ k, right, children }: { k: string; right: ReactNode; children: ReactNode }) {
  const cur = new Date().toISOString().slice(0, 7);
  const [open, setOpen] = useState(k === cur);
  return (
    <div className="panel" style={{ marginBottom: 10 }} data-month={k}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', cursor: 'pointer' }} onClick={() => setOpen(!open)}>
        <div style={{ fontSize: 13, fontWeight: 700 }}>{monthLabel(k)}{k === cur && <span className="badge yellow" style={{ marginLeft: 6 }}>Current</span>}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><span style={{ fontSize: 11, color: '#888' }}>{right}</span>
          <span style={{ fontSize: 11, color: '#888', display: 'inline-block', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .2s' }}>▶</span></div>
      </div>
      {open && <div style={{ padding: '0 16px 16px' }}>{children}</div>}
    </div>
  );
}
export const searchStyle = { padding: '8px 12px', border: '1px solid #D8D8D8', borderRadius: 8, fontSize: 12, width: 320, fontFamily: 'inherit' } as const;
