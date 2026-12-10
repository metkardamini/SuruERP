import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { fmtD } from '../rm/shared';
import type { Insp } from './InspectionHistory';
import { MonthPanel, downloadCsv, monthKey } from './shared';

// Failure Insights — a month-by-month retrospective of everything that failed QC and why.
export function FailureInsights() {
  const q = useQuery({ queryKey: ['qc-history'], queryFn: () => api<Insp[]>('/qc/history') });
  const [reason, setReason] = useState('');
  const fails = (q.data ?? []).filter((x) => x.failed > 0);
  const why = (x: Insp) => x.reason || 'Unspecified';
  const reasons = [...new Set(fails.map(why))].sort();
  const rows = fails.filter((x) => !reason || why(x) === reason);
  const months = new Map<string, Insp[]>();
  for (const x of rows) months.set(monthKey(x.at), [...(months.get(monthKey(x.at)) ?? []), x]);
  return (
    <div>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 14 }}>Failure Insights</div>
      <div style={{ fontSize: 11, color: '#888', marginBottom: 14 }}>A month-by-month retrospective of everything that failed QC and why — use this to spot patterns over time.</div>
      <div style={{ marginBottom: 14, display: 'flex', gap: 8 }}>
        <select aria-label="Failure reason" value={reason} onChange={(e) => setReason(e.target.value)} style={{ padding: '7px 10px', border: '1px solid #D8D8D8', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', minWidth: 200 }}>
          <option value="">All reasons</option>{reasons.map((r) => <option key={r} value={r}>{r}</option>)}</select>
        {rows.length > 0 && <button className="btn sm" onClick={() => downloadCsv('failure-insights.csv', ['ID', 'Date', 'Order / lot', 'Customer', 'Item code', 'Checkpoint', 'Vendor', 'Reason', 'Disposition', 'Failed qty', 'Notes'],
          rows.map((x) => [x.id, x.at?.slice(0, 10), x.orderId ?? x.rmLotId ?? x.fgBatchId, x.customer, x.item, x.checkpoint, x.vendor, why(x), x.disposition, x.failed, x.notes]))}><i className="ti ti-download" /> Export</button>}
      </div>
      {q.error && <div className="serr show" role="alert">{(q.error as Error).message}</div>}
      {!q.isLoading && !fails.length && <div className="empty">No QC failures recorded yet.</div>}
      {fails.length > 0 && !rows.length && <div className="empty">No QC failures match this reason.</div>}
      {[...months.keys()].sort().reverse().map((k) => {
        const recs = months.get(k)!; const total = recs.reduce((n, x) => n + x.failed, 0);
        const by = new Map<string, number>(); for (const x of recs) by.set(why(x), (by.get(why(x)) ?? 0) + x.failed);
        return (
          <MonthPanel key={k} k={k} right={`${recs.length} failure${recs.length > 1 ? 's' : ''} · ${total} pcs`}>
            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#888', margin: '10px 0 8px' }}>By reason</div>
            {[...by.entries()].sort((a, b) => b[1] - a[1]).map(([r, n]) => (
              <div key={r} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid #F5F5F7', fontSize: 12 }}>
                <span>{r}</span><span style={{ display: 'flex', gap: 10, alignItems: 'center', color: '#888' }}><span style={{ display: 'inline-block', height: 6, width: Math.max(4, Math.round((n / total) * 160)), background: 'var(--accent)', borderRadius: 3 }} />{n} pcs ({Math.round((n / total) * 100)}%)</span></div>
            ))}
            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#888', margin: '16px 0 8px' }}>All failures this month</div>
            <table className="tbl failure-table"><thead><tr><th style={{ width: 90 }}>ID</th><th style={{ width: 110 }}>Order</th><th>Customer</th><th>Item code</th><th>Checkpoint</th><th>Vendor</th><th>Reason</th><th>Notes</th><th style={{ width: 60 }}>Qty</th><th style={{ width: 90 }}>Date</th></tr></thead>
              <tbody>{recs.map((x) => <tr key={x.id} style={{ fontSize: 11 }}><td className="mono">{x.id}</td><td className="mono">{x.orderId ?? x.rmLotId ?? x.fgBatchId ?? '—'}</td><td>{x.customer || '—'}</td><td className="mono">{x.item || '—'}</td><td>{x.checkpoint}</td><td>{x.vendor || '—'}</td><td>{why(x)}{x.disposition && <span style={{ color: '#888' }}> → {x.disposition}</span>}</td><td>{x.notes || '—'}</td><td>{x.failed} {x.unit}</td><td>{fmtD(x.at)}</td></tr>)}</tbody></table>
          </MonthPanel>
        );
      })}
    </div>
  );
}
