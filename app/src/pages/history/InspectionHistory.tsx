import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { fmtD } from '../rm/shared';
import type { FileRef } from '../../lib/api';
import { FileList } from '../../components/Files';
import { PAGE, Pager, downloadCsv, searchStyle } from './shared';

export type Insp = { id: string; at: string; checkpoint: string; type: string; orderId: string | null; rmLotId: string | null; fgBatchId: string | null; item: string; description: string;
  customer: string; stage: string; vendor: string; heatNo: string; unit: string; inspected: number; passed: number; failed: number; result: string; reason: string; notes: string; disposition: string | null; photos: FileRef[]; inspector: string };

// Inspection History — every inspection across Inward RM, Stage QC, Outsourced returns, Final and FG — passed and failed.
export function InspectionHistory() {
  const q = useQuery({ queryKey: ['qc-history'], queryFn: () => api<Insp[]>('/qc/history') });
  const [s, setS] = useState(''); const [f, setF] = useState<'all' | 'pass' | 'fail'>('all'); const [page, setPage] = useState(1);
  const sl = s.trim().toLowerCase();
  const rows = (q.data ?? []).filter((x) => (f === 'all' || (f === 'fail' ? x.failed > 0 : x.failed === 0)) && (!sl || [x.item, x.description, x.orderId ?? '', x.rmLotId ?? '', x.checkpoint, x.customer, x.type].some((v) => v.toLowerCase().includes(sl))));
  const shown = rows.slice((page - 1) * PAGE, page * PAGE);
  const result = (x: Insp) => (x.failed === 0 ? 'Passed' : x.passed === 0 ? 'Failed' : `${x.passed} ok / ${x.failed} failed`);
  return (
    <div>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Inspection History</div>
      <div style={{ fontSize: 12, color: '#888', marginBottom: 14 }}>Every inspection recorded across Inward RM, Stage QC, Final Inspection, and Outsourced return checks — passed and failed alike.</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <input placeholder="Search part, item code, order, checkpoint..." value={s} onChange={(e) => { setS(e.target.value); setPage(1); }} style={searchStyle} />
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <div className="vt-wrap">{(['all', 'pass', 'fail'] as const).map((k) => <div key={k} className={'vt' + (f === k ? ' on' : '')} onClick={() => { setF(k); setPage(1); }}>{k === 'all' ? 'All' : k === 'pass' ? 'Passed' : 'Failed'}</div>)}</div>
          <button className="btn sm" onClick={() => downloadCsv('inspection-history.csv', ['ID', 'Date', 'Type', 'Part', 'Description', 'Order / lot', 'Customer', 'Checkpoint', 'Inspected', 'Passed', 'Failed', 'Reason', 'Inspector', 'Notes'],
            rows.map((x) => [x.id, x.at?.slice(0, 10), x.type, x.item, x.description, x.orderId ?? x.rmLotId ?? x.fgBatchId, x.customer, x.checkpoint, x.inspected, x.passed, x.failed, x.reason, x.inspector, x.notes]))}><i className="ti ti-download" /> Export</button>
        </div>
      </div>
      {q.error && <div className="serr show" role="alert">{(q.error as Error).message}</div>}
      <div className="panel">
        <table className="tbl" id="insp-history"><thead><tr><th style={{ width: 125 }}>Type</th><th>Part / item</th><th>Order / source</th><th style={{ width: 150 }}>Checkpoint</th><th style={{ width: 110 }}>Result</th><th style={{ width: 100 }}>Date</th><th>Notes</th></tr></thead>
          <tbody>
            {q.isLoading && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
            {!q.isLoading && !rows.length && <tr><td colSpan={7} className="empty">{q.data?.length ? 'No inspections match.' : 'No QC history yet.'}</td></tr>}
            {shown.map((x) => (
              <tr key={x.id}><td style={{ fontSize: 11.5 }}>{x.type}</td><td><div className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{x.item || '—'}</div><div style={{ fontSize: 10.5, color: '#888' }}>{x.description}</div></td>
                <td style={{ fontSize: 11.5 }}><span className="mono">{x.orderId ?? x.rmLotId ?? x.fgBatchId ?? '—'}</span>{x.customer && <div style={{ fontSize: 10.5, color: '#888' }}>{x.customer}</div>}{x.heatNo && <div style={{ fontSize: 10.5, color: '#888' }}>Heat {x.heatNo}</div>}</td>
                <td style={{ fontSize: 11.5 }}>{x.checkpoint}</td>
                <td><span className="badge" style={x.failed === 0 ? { background: '#EAF3DE', color: '#27500A', borderColor: '#C0DD97' } : { background: '#FCEBEB', color: '#A32D2D', borderColor: '#F7C1C1' }}>{result(x)}</span></td>
                <td style={{ fontSize: 11.5 }}>{fmtD(x.at)}</td>
                <td style={{ fontSize: 11.5 }}>{[x.reason, x.disposition && `→ ${x.disposition}`, x.notes, x.inspector && `by ${x.inspector}`].filter(Boolean).join(' · ') || '—'}{x.photos?.length > 0 && <FileList files={x.photos} compact />}</td></tr>
            ))}
          </tbody></table>
      </div>
      <Pager page={page} total={rows.length} onPage={setPage} />
    </div>
  );
}
