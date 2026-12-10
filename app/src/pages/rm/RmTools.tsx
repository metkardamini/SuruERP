import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { downloadCsv, parseCsv, stamp } from '../../lib/csv';
import { useToast } from '../../lib/toast';
import { Modal, type RmItem } from './shared';

const COLS = ['code', 'name', 'material', 'grade', 'shape', 'size', 'sizeUnit', 'standard', 'hsn', 'uom', 'minQty', 'maxQty', 'location', 'rack', 'supplier', 'rate', 'openingQty'];

export const exportRm = (items: RmItem[]) => downloadCsv(`rm-stock-${stamp()}.csv`, ['RM code', 'Name', 'Material', 'Grade', 'Shape', 'Size', 'Unit', 'On hand', 'Min', 'Max', 'Below min', 'Location', 'Rack', 'Supplier', 'Rate'],
  items.map((i) => [i.code, i.name, i.material, i.grade, i.shape, i.size ? `${i.size} ${i.sizeUnit}` : '', i.uom, i.onHand, i.minQty, i.maxQty, i.belowMin ? 'Yes' : '', i.location, i.rack, i.supplier, i.rate]));

/** Import RM items (with opening stock) from a CSV. The server checks every row before creating anything. */
export function RmImport({ onClose }: { onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [rows, setRows] = useState<Record<string, string>[] | null>(null);
  const [name, setName] = useState('');
  const [result, setResult] = useState<{ valid: number; errors: { row: number; code: string; message: string }[] } | null>(null);
  const [err, setErr] = useState('');
  const send = useMutation({
    mutationFn: (dryRun: boolean) => api<{ valid?: number; errors?: { row: number; code: string; message: string }[]; created?: number }>('/rm-items/-/import', { method: 'POST', body: { rows, dryRun } }),
    onSuccess: (r, dry) => { if (dry) setResult({ valid: r.valid ?? 0, errors: r.errors ?? [] }); else { void qc.invalidateQueries({ queryKey: ['rm-items'] }); toast(`${r.created} RM items imported with their opening stock.`); onClose(); } },
    onError: async (e) => { setErr((e as ApiError).message); },
  });
  const check = async (f: File) => {
    setErr(''); setResult(null); setName(f.name);
    if (!/\.csv$/i.test(f.name)) { setErr('Choose a .csv file (in Excel: File → Save As → CSV UTF-8).'); return; }
    const parsed = parseCsv(await f.text());
    if (!parsed.length) { setErr('The file has no rows under the header.'); return; }
    const missing = ['code', 'name', 'uom'].filter((k) => !(k in parsed[0]));
    if (missing.length) { setErr(`Header is missing: ${missing.join(', ')}. Download the template to see the columns.`); return; }
    setRows(parsed);
  };
  const dry = async () => {
    setErr('');
    try { setResult(await api<{ valid: number; errors: { row: number; code: string; message: string }[] }>('/rm-items/-/import', { method: 'POST', body: { rows, dryRun: true } })); }
    catch (e) { setErr((e as ApiError).message); }
  };
  return (
    <Modal title="Import RM items" sub="Opening stock for go-live, or many new items at once" err={err} onClose={onClose} wide>
      <ol style={{ fontSize: 12, paddingLeft: 18, margin: '0 0 12px', lineHeight: 1.7 }}>
        <li><a href="#" onClick={(e) => { e.preventDefault(); downloadCsv('rm-import-template.csv', COLS, [['EN8-RD-40', 'EN8 round bar 40 mm', 'EN8', 'EN8', 'Round', '40', 'mm', 'BS 970', '7214', 'kg', '100', '500', 'Store A', 'R1', 'Demo Supplier 1', '78', '250']]); }}>Download the template</a> and fill one row per RM item. <span style={{ color: '#888' }}>uom: kg, m, mm, Nos or L. openingQty is today's stock.</span></li>
        <li>Save as CSV and choose it below. Every row is checked first; nothing is imported if any row has a problem.</li>
      </ol>
      <div className="uz" style={{ cursor: 'pointer', position: 'relative' }}>
        <input type="file" accept=".csv,text/csv" aria-label="RM import file" style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void check(f); e.target.value = ''; }} />
        <i className="ti ti-file-spreadsheet" /> {name ? `${name} · ${rows?.length ?? 0} rows` : 'Choose the CSV file'}
      </div>
      {result && (result.errors.length ? (
        <div style={{ marginTop: 10 }}><div style={{ fontSize: 12, fontWeight: 700, color: '#A32D2D', marginBottom: 6 }}>{result.errors.length} row{result.errors.length > 1 ? 's need' : ' needs'} fixing ({result.valid} OK):</div>
          <table className="tbl" id="import-errors" style={{ fontSize: 12 }}><thead><tr><th style={{ width: 60 }}>Row</th><th style={{ width: 140 }}>RM code</th><th>Problem</th></tr></thead>
            <tbody>{result.errors.slice(0, 50).map((x) => <tr key={x.row}><td>{x.row}</td><td className="mono">{x.code || '—'}</td><td>{x.message}</td></tr>)}</tbody></table></div>
      ) : <div style={{ marginTop: 10, background: '#EAF3DE', color: '#27500A', borderRadius: 8, padding: '8px 12px', fontSize: 12 }}>All {result.valid} rows are valid.</div>)}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={!rows || send.isPending} onClick={() => void dry()}>Check file</button>
        <button className="btn primary" disabled={!result || result.errors.length > 0 || send.isPending} onClick={() => send.mutate(false)}>Import {result?.valid ?? ''} items</button>
      </div>
    </Modal>
  );
}

type Month = { month: string; items: { id: string; code: string; name: string; grade: string; uom: string; opening: number; receipts: number; issues: number; other: number; closing: number }[] };
const r2 = (n: number) => Math.round(n * 100) / 100;
/** RM month view: opening, receipts, issues, returns/adjustments, closing. */
export function RmMonth({ onClose }: { onClose: () => void }) {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const q = useQuery({ queryKey: ['rm-month', month], queryFn: () => api<Month>(`/rm-items/-/monthly?month=${month}`) });
  const rows = (q.data?.items ?? []).filter((x) => x.opening || x.receipts || x.issues || x.other || x.closing);
  return (
    <Modal title="RM stock by month" sub="Opening + receipts − issues ± returns/adjustments = closing" onClose={onClose} wide>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <input aria-label="Month" type="month" value={month} onChange={(e) => setMonth(e.target.value || month)} style={{ padding: '6px 10px', border: '1px solid #D8D8D8', borderRadius: 6, fontFamily: 'inherit' }} />
        <div style={{ flex: 1 }} />
        <button className="btn sm" disabled={!rows.length} onClick={() => downloadCsv(`rm-month-${month}.csv`, ['RM code', 'Name', 'Grade', 'Unit', 'Opening', 'Receipts', 'Issues', 'Returns / adjustments', 'Closing'], rows.map((x) => [x.code, x.name, x.grade, x.uom, r2(x.opening), r2(x.receipts), r2(x.issues), r2(x.other), r2(x.closing)]))}><i className="ti ti-download" /> Export</button>
      </div>
      {q.error && <div className="serr show" role="alert">{(q.error as Error).message}</div>}
      <div style={{ maxHeight: '60vh', overflowY: 'auto' }}>
        <table className="tbl" id="rm-month" style={{ fontSize: 12 }}><thead><tr><th>RM code</th><th>Name</th><th style={{ textAlign: 'right' }}>Opening</th><th style={{ textAlign: 'right' }}>Receipts</th><th style={{ textAlign: 'right' }}>Issues</th><th style={{ textAlign: 'right' }}>Ret. / adj.</th><th style={{ textAlign: 'right' }}>Closing</th></tr></thead>
          <tbody>{!rows.length ? <tr><td colSpan={7} className="empty">{q.isLoading ? 'Loading…' : 'No stock or movements in this month.'}</td></tr> : rows.map((x) => (
            <tr key={x.id}><td className="mono" style={{ fontWeight: 700 }}>{x.code}</td><td>{x.name}</td><td style={{ textAlign: 'right' }}>{r2(x.opening)}</td><td style={{ textAlign: 'right', color: '#27500A' }}>{x.receipts ? `+${r2(x.receipts)}` : '—'}</td>
              <td style={{ textAlign: 'right', color: '#A32D2D' }}>{x.issues ? `−${r2(x.issues)}` : '—'}</td><td style={{ textAlign: 'right' }}>{x.other ? r2(x.other) : '—'}</td><td style={{ textAlign: 'right', fontWeight: 700 }}>{r2(x.closing)} {x.uom}</td></tr>))}</tbody></table>
      </div>
    </Modal>
  );
}
