import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { fmtD } from '../rm/shared';
import { MonthPanel, PAGE, Pager, downloadCsv, monthKey, searchStyle } from './shared';

type Counts = { pending: number; discussing: number; accepted: number; inProduction: number; partDispatched: number; delivered: number; discarded: number; closed: number };
type Po = { id: string; poNo: string; customer: string; poDate: string | null; dueDate: string | null; lines: number; counts: Counts; complete: boolean; completedOn: string | null };
type Delivery = { id: string; customer: string; dispatchedOn: string | null; invoiceNo: string; vehicleNo: string; status: string; lines: { orderId: string; itemCode: string; description: string; qty: number; unit: string }[] };
type Gone = { type: 'Discarded' | 'Cancelled'; ref: string; itemCode: string; description: string; customer: string; qty: number; unit: string; date: string | null; by: string; reason: string };
type H = { pos: Po[]; deliveries: Delivery[]; cancelled: Gone[] };

const statusText = (c: Counts) => [c.delivered && `${c.delivered} delivered`, c.partDispatched && `${c.partDispatched} part dispatched`, c.inProduction && `${c.inProduction} in production`, c.accepted && `${c.accepted} accepted`, c.discussing && `${c.discussing} in discussion`, c.pending && `${c.pending} pending`, c.discarded && `${c.discarded} discarded`, c.closed && `${c.closed} short-closed`].filter(Boolean).join(' · ') || '—';

// Sale Order History — every PO's eventual outcome: delivered, completed, cancelled, or discarded before acceptance.
export function SaleOrderHistory() {
  const q = useQuery({ queryKey: ['so-history'], queryFn: () => api<H>('/history/sale-orders') });
  const [s, setS] = useState(''); const [page, setPage] = useState(1);
  const sl = s.trim().toLowerCase();
  const pos = (q.data?.pos ?? []).filter((p) => !sl || p.customer.toLowerCase().includes(sl) || p.poNo.toLowerCase().includes(sl));
  const shown = pos.slice((page - 1) * PAGE, page * PAGE);
  const del = new Map<string, Delivery[]>();
  for (const d of q.data?.deliveries ?? []) del.set(monthKey(d.dispatchedOn), [...(del.get(monthKey(d.dispatchedOn)) ?? []), d]);
  const done = (q.data?.pos ?? []).filter((p) => p.complete);
  const green = { background: '#EAF3DE', color: '#27500A', borderColor: '#C0DD97' };
  const amber = { background: 'var(--accent-soft)', color: 'var(--accent-ink)', borderColor: 'var(--accent)' };
  return (
    <div>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 14 }}>Sale Order History</div>
      <div style={{ fontSize: 11, color: '#888', margin: '0 0 10px' }}>Every PO's eventual outcome — delivered, completed, cancelled, or discarded before acceptance.</div>
      {q.error && <div className="serr show" role="alert">{(q.error as Error).message}</div>}
      <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 8 }}>All POs</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <input placeholder="Search by customer or PO number..." value={s} onChange={(e) => { setS(e.target.value); setPage(1); }} style={{ ...searchStyle, width: 300 }} />
        <button className="btn sm" onClick={() => downloadCsv('all-pos.csv', ['Customer', 'PO number', 'PO date', 'Due date', 'Items', 'Status'], pos.map((p) => [p.customer, p.poNo, p.poDate, p.dueDate, p.lines, p.complete ? 'Completed' : statusText(p.counts)]))}><i className="ti ti-download" /> Export</button>
      </div>
      <div className="panel" style={{ marginBottom: 6 }}>
        <table className="tbl" id="ap-table"><thead><tr><th>Customer</th><th>PO number</th><th style={{ width: 70 }}>Items</th><th style={{ width: 95 }}>Accepted</th><th style={{ width: 70 }}>Disc.</th><th style={{ width: 280 }}>Status</th></tr></thead>
          <tbody>
            {q.isLoading && <tr><td colSpan={6} className="empty">Loading…</td></tr>}
            {!q.isLoading && !pos.length && <tr><td colSpan={6} className="empty">{q.data?.pos.length ? 'No POs match.' : 'No POs.'}</td></tr>}
            {shown.map((p) => {
              const c = p.counts;
              return <tr key={p.id}><td>{p.customer}</td><td className="mono">{p.poNo}</td><td>{p.lines}</td><td>{c.accepted + c.inProduction + c.partDispatched + c.delivered}</td><td>{c.discussing}</td>
                <td><span className="badge" style={p.complete ? green : c.pending + c.discussing > 0 ? amber : undefined}>{p.complete ? '✓ Completed' : statusText(c)}</span></td></tr>;
            })}
          </tbody></table>
      </div>
      <Pager page={page} total={pos.length} onPage={setPage} />
      <div style={{ fontSize: 14, fontWeight: 700, margin: '18px 0 8px' }}>Deliveries</div>
      {!del.size && <div className="empty" style={{ marginBottom: 10 }}>No deliveries yet.</div>}
      {[...del.keys()].sort().reverse().map((k) => {
        const ds = del.get(k)!;
        return (
          <MonthPanel key={k} k={k} right={`${ds.length} shipment${ds.length > 1 ? 's' : ''} · ${ds.reduce((n, d) => n + d.lines.reduce((m, l) => m + l.qty, 0), 0)} pcs`}>
            <table className="tbl" id={`deliveries-${k}`}><thead><tr><th style={{ width: 100 }}>Shipment</th><th style={{ width: 120 }}>Date</th><th>Customer</th><th>Orders / items</th><th style={{ width: 110 }}>Invoice</th><th style={{ width: 110 }}>Vehicle</th></tr></thead>
              <tbody>{ds.map((d) => <tr key={d.id} style={{ fontSize: 12 }}><td className="mono">{d.id}</td><td>{fmtD(d.dispatchedOn)}</td><td>{d.customer}</td>
                <td>{d.lines.map((l) => <div key={l.orderId}><span className="mono">{l.itemCode}</span> × {l.qty} {l.unit} <span style={{ color: '#888', fontSize: 10.5 }}>({l.orderId})</span></div>)}</td><td className="mono">{d.invoiceNo || '—'}</td><td>{d.vehicleNo || '—'}</td></tr>)}</tbody></table>
          </MonthPanel>
        );
      })}
      <div style={{ fontSize: 16, fontWeight: 700, margin: '24px 0 10px' }}>Completed POs</div>
      <div className="panel" style={{ overflowX: 'auto', marginBottom: 14 }}>
        <table className="tbl" id="completed-pos-table"><thead><tr><th>PO Number</th><th>Customer</th><th>Items</th><th>Due date</th><th>Completed</th></tr></thead>
          <tbody>{!done.length ? <tr><td colSpan={5} className="empty">No completed POs yet.</td></tr> : done.map((p) => <tr key={p.id}><td className="mono">{p.poNo}</td><td>{p.customer}</td><td>{p.lines}</td><td>{fmtD(p.dueDate)}</td>
            <td>{fmtD(p.completedOn)}{p.completedOn && p.dueDate && p.completedOn.slice(0, 10) > p.dueDate ? <span className="badge" style={{ marginLeft: 6, background: '#FCEBEB', color: '#A32D2D', borderColor: '#F7C1C1' }}>Late</span> : null}</td></tr>)}</tbody></table>
      </div>
      <div style={{ fontSize: 16, fontWeight: 700, margin: '24px 0 10px' }}>Cancelled &amp; Discarded</div>
      <div style={{ fontSize: 11, color: '#888', margin: '0 0 10px' }}>Line items discarded before acceptance, and orders cancelled after — both mean the same thing to the customer: this won't be fulfilled.</div>
      <div className="panel" style={{ overflowX: 'auto' }}>
        <table className="tbl" id="cancelled-table"><thead><tr><th style={{ width: 90 }}>Type</th><th>Order / PO</th><th>Item code</th><th>Description</th><th>Customer</th><th>Qty</th><th>Date</th><th>By</th><th>Reason</th></tr></thead>
          <tbody>{!q.data?.cancelled.length ? <tr><td colSpan={9} className="empty">Nothing cancelled or discarded yet.</td></tr> : q.data.cancelled.map((x, i) => (
            <tr key={x.type + x.ref + i} style={{ fontSize: 12 }}><td><span className="badge" style={x.type === 'Cancelled' ? { background: '#FCEBEB', color: '#A32D2D', borderColor: '#F7C1C1' } : undefined}>{x.type}</span></td>
              <td className="mono">{x.ref}</td><td className="mono">{x.itemCode}</td><td>{x.description}</td><td>{x.customer}</td><td>{x.qty} {x.unit}</td><td>{fmtD(x.date)}</td><td>{x.by || '—'}</td><td>{x.reason || '—'}</td></tr>))}</tbody></table>
      </div>
    </div>
  );
}
