import { useState } from 'react';
import { downloadCsv, stamp } from '../../lib/csv';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../lib/toast';
import { Buttons, Modal, fmtD } from '../rm/shared';

type FgItem = { id: string; code: string; name: string; uom: string; minQty: number | null; location: string; onHand: number; reserved: number; free: number; pendingQc: number; belowMin: boolean };
type Ledger = { batches: { id: string; batchNo: string; source: string; orderId: string | null; heatNo: string; qty: number; qcStatus: string; bin: string; madeOn: string | null }[]; movements: { id: string; at: string; type: string; qty: number; orderId: string | null; dispatchId: string | null; reason: string }[] };
const SOURCE: Record<string, string> = { in_house: 'Surplus from an order', job_work: 'Job work (vendor)', purchase: 'Purchased', opening: 'Opening stock', customer_return: 'Customer return', rework: 'Reworked' };
const MV: Record<string, string> = { opening: 'Opening', production_in: 'From production', customer_return: 'Customer return', dispatch_out: 'Dispatched', scrap: 'Scrap', adjustment: 'Correction', allocate: 'Reserved', deallocate: 'Released' };
const refresh = (qc: ReturnType<typeof useQueryClient>) => { for (const k of ['fg', 'fg-ledger', 'qc-queue', 'dispatch-ready']) void qc.invalidateQueries({ queryKey: [k] }); };

// Finished Goods — stock by Product Code (all customers): on hand, reserved for orders, free; batches and ledger;
// taking FG in (opening, job work, purchase, returns, surplus) and stock corrections.
export function FinishedGoods() {
  const { can } = useAuth();
  const list = useQuery({ queryKey: ['fg'], queryFn: () => api<FgItem[]>('/fg') });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<{ kind: 'add' | 'adjust' | 'ledger'; item: FgItem | null } | null>(null);
  const all = list.data ?? [];
  const ql = q.trim().toLowerCase();
  const rows = all.filter((x) => !ql || [x.code, x.name, x.location].some((v) => v.toLowerCase().includes(ql)));
  const sum = (k: 'onHand' | 'reserved' | 'free' | 'pendingQc') => all.reduce((n, x) => n + x[k], 0);
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div><div style={{ fontSize: 16, fontWeight: 700 }}>Finished Goods</div><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>Stock by Product Code across all customers. Reserved stock belongs to an order; free stock can be used at PO acceptance.</div></div>
        <div style={{ display: 'flex', gap: 6 }}><button className="btn sm" disabled={!all.length} onClick={() => downloadCsv(`fg-stock-${stamp()}.csv`, ['Product code', 'Name', 'Unit', 'On hand', 'Reserved', 'Free', 'Waiting QC release', 'Min', 'Below min', 'Location'], all.map((x) => [x.code, x.name, x.uom, x.onHand, x.reserved, x.free, x.pendingQc, x.minQty, x.belowMin ? 'Yes' : '', x.location]))}><i className="ti ti-download" /> Export</button>
        {can('fgtools') && <button className="btn primary sm" onClick={() => setOpen({ kind: 'add', item: null })}><i className="ti ti-plus" /> Take FG into stock</button>}</div>
      </div>
      <div className="g4" style={{ marginBottom: 14 }}>
        <div className="tile yellow" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>On hand</div><div className="tv" style={{ fontSize: 22 }}>{sum('onHand')}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Reserved for orders</div><div className="tv" style={{ fontSize: 22 }}>{sum('reserved')}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Free</div><div className="tv" style={{ fontSize: 22 }}>{sum('free')}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Waiting for QC</div><div className="tv" style={{ fontSize: 22 }}>{sum('pendingQc')}</div></div>
      </div>
      <input placeholder="Search Product Code, name, location..." value={q} onChange={(e) => setQ(e.target.value)} style={{ padding: '8px 12px', border: '1px solid #D8D8D8', borderRadius: 8, fontSize: 12, width: 300, marginBottom: 10, fontFamily: 'inherit' }} />
      {list.error && <div className="serr show" role="alert">{(list.error as Error).message}</div>}
      <div className="panel">
        <table className="tbl" id="fg-table">
          <thead><tr><th style={{ width: 150 }}>Product Code</th><th>Name</th><th style={{ width: 90 }}>On hand</th><th style={{ width: 90 }}>Reserved</th><th style={{ width: 90 }}>Free</th><th style={{ width: 90 }}>QC pending</th><th style={{ width: 200 }} /></tr></thead>
          <tbody>
            {list.isLoading && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
            {!list.isLoading && !rows.length && <tr><td colSpan={7} className="empty">No finished goods yet.</td></tr>}
            {rows.map((x) => (
              <tr key={x.id}><td className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{x.code}</td><td style={{ fontSize: 12 }}>{x.name}{x.location && <div style={{ fontSize: 10.5, color: '#888' }}>{x.location}</div>}</td>
                <td style={{ fontWeight: 700 }}>{x.onHand}</td><td>{x.reserved}</td><td style={{ fontWeight: 700, color: x.belowMin ? '#A32D2D' : '#27500A' }}>{x.free}</td><td style={{ color: '#888' }}>{x.pendingQc || '—'}</td>
                <td><div style={{ display: 'flex', gap: 5 }}><button className="btn sm" onClick={() => setOpen({ kind: 'ledger', item: x })}><i className="ti ti-list-details" /> Batches &amp; ledger</button>{can('fgtools') && <button className="btn sm" onClick={() => setOpen({ kind: 'adjust', item: x })}>Adjust</button>}</div></td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {open?.kind === 'add' && <AddFg onClose={() => setOpen(null)} />}
      {open?.kind === 'adjust' && open.item && <AdjustFg item={open.item} onClose={() => setOpen(null)} />}
      {open?.kind === 'ledger' && open.item && <FgLedger item={open.item} onClose={() => setOpen(null)} />}
    </div>
  );
}

function AddFg({ onClose }: { onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const products = useQuery({ queryKey: ['products'], queryFn: () => api<{ code: string; name: string }[]>('/products') });
  const [f, setF] = useState({ code: '', qty: '', source: 'opening', orderId: '', heatNo: '', vendorOrOperator: '', bin: '', reason: '' });
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const go = useMutation({
    mutationFn: () => api<{ batchId: string }>('/fg', { method: 'POST', body: f }),
    onSuccess: (r) => { refresh(qc); toast(f.source === 'opening' ? `${f.qty} of ${f.code} added to FG stock (batch ${r.batchId}).` : `Batch ${r.batchId} received — it goes into stock after FG QC.`); onClose(); },
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const needsReason = ['opening', 'customer_return', 'in_house'].includes(f.source);
  return (
    <Modal title="Take FG into stock" sub="Opening stock goes in at once; everything else waits for FG QC first." err={err?.msg} onClose={onClose}>
      <div className="fr2"><div className={'fg' + (err?.field === 'code' ? ' bad' : '')}><label>Product Code <span className="req">*</span></label><input aria-label="FG code" list="fg-codes" value={f.code} onChange={set('code')} /><datalist id="fg-codes">{(products.data ?? []).map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</datalist></div>
        <div className="fg"><label>Quantity <span className="req">*</span></label><input aria-label="FG qty" type="number" min="0" value={f.qty} onChange={set('qty')} /></div></div>
      <div className="fr2"><div className="fg"><label>Source</label><select aria-label="FG source" value={f.source} onChange={set('source')}>{Object.entries(SOURCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div className="fg"><label>Bin / location</label><input aria-label="FG bin" value={f.bin} onChange={set('bin')} /></div></div>
      {(f.source === 'in_house' || f.source === 'rework') && <div className="fg"><label>Order</label><input aria-label="FG order" placeholder="e.g. ORD-00012" value={f.orderId} onChange={set('orderId')} /></div>}
      {(f.source === 'job_work' || f.source === 'purchase') && <div className="fr2"><div className="fg"><label>Vendor</label><input aria-label="FG vendor" value={f.vendorOrOperator} onChange={set('vendorOrOperator')} /></div><div className="fg"><label>Heat number</label><input aria-label="FG heat" value={f.heatNo} onChange={set('heatNo')} /></div></div>}
      <div className={'fg' + (err?.field === 'reason' ? ' bad' : '')}><label>Reason / reference {needsReason && <span className="req">*</span>}</label><input aria-label="FG reason" placeholder={f.source === 'opening' ? 'e.g. Stock count before go-live' : ''} value={f.reason} onChange={set('reason')} /></div>
      <Buttons onClose={onClose} onOk={() => { setErr(null); if (!f.code.trim() || !(Number(f.qty) > 0)) { setErr({ msg: 'Enter the Product Code and a quantity above 0.' }); return; } if (needsReason && !f.reason.trim()) { setErr({ msg: 'Enter the reason / reference.', field: 'reason' }); return; } go.mutate(); }} ok="Take into stock" busy={go.isPending} />
    </Modal>
  );
}

function AdjustFg({ item, onClose }: { item: FgItem; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ qty: '', reason: '', scrap: false }); const [err, setErr] = useState('');
  const go = useMutation({ mutationFn: () => api(`/fg/${item.id}/adjust`, { method: 'POST', body: { qty: Number(f.qty), reason: f.reason, scrap: f.scrap } }), onSuccess: () => { refresh(qc); toast(`${item.code}: ${Number(f.qty) > 0 ? '+' : ''}${f.qty} recorded.`); onClose(); }, onError: (e) => setErr((e as Error).message) });
  return (
    <Modal title="FG stock correction" sub={`${item.code} · on hand ${item.onHand}, reserved ${item.reserved}`} err={err} onClose={onClose}>
      <div className="fr2"><div className="fg"><label>Quantity (+ add, − remove)</label><input aria-label="FG adjust qty" type="number" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></div>
        <div className="fg"><label>Reason <span className="req">*</span></label><input aria-label="FG adjust reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div></div>
      <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={f.scrap} onChange={(e) => setF({ ...f, scrap: e.target.checked })} /> This is scrap</label>
      <div style={{ fontSize: 10.5, color: '#888', marginTop: 4 }}>Reserved stock cannot be removed here — release the reservation first.</div>
      <Buttons onClose={onClose} onOk={() => { setErr(''); if (!Number(f.qty) || !f.reason.trim()) { setErr('Enter the quantity and the reason.'); return; } go.mutate(); }} ok="Record correction" busy={go.isPending} />
    </Modal>
  );
}

function FgLedger({ item, onClose }: { item: FgItem; onClose: () => void }) {
  const q = useQuery({ queryKey: ['fg-ledger', item.id], queryFn: () => api<Ledger>(`/fg/${item.id}/ledger`) });
  return (
    <Modal title={`${item.code} — batches & ledger`} sub={`on hand ${item.onHand} · reserved ${item.reserved} · free ${item.free}`} onClose={onClose} wide>
      <div style={{ maxHeight: '64vh', overflowY: 'auto' }}>
        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#888', marginBottom: 6 }}>Batches</div>
        <table className="tbl" style={{ fontSize: 12, marginBottom: 14 }}><thead><tr><th>Batch</th><th>Source</th><th>Order</th><th>Qty</th><th>QC</th><th>Bin</th></tr></thead>
          <tbody>{!q.data?.batches.length ? <tr><td colSpan={6} className="empty">No batches.</td></tr> : q.data.batches.map((b) => <tr key={b.id}><td className="mono">{b.batchNo}</td><td>{SOURCE[b.source] ?? b.source}</td><td className="mono">{b.orderId ?? '—'}</td><td>{b.qty}</td><td>{b.qcStatus}</td><td>{b.bin || '—'}</td></tr>)}</tbody></table>
        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#888', marginBottom: 6 }}>Movements (newest first)</div>
        <table className="tbl" style={{ fontSize: 12 }} id="fg-ledger"><thead><tr><th>When</th><th>Type</th><th>Qty</th><th>Order / dispatch</th><th>Reason</th></tr></thead>
          <tbody>{!q.data?.movements.length ? <tr><td colSpan={5} className="empty">No movements.</td></tr> : q.data.movements.map((m) => <tr key={m.id}><td>{fmtD(m.at)}</td><td>{MV[m.type] ?? m.type}</td><td style={{ fontWeight: 700, color: m.qty < 0 ? '#A32D2D' : '#27500A' }}>{m.qty > 0 ? '+' : ''}{m.qty}</td><td className="mono" style={{ fontSize: 11 }}>{m.dispatchId ?? m.orderId ?? '—'}</td><td>{m.reason}</td></tr>)}</tbody></table>
      </div>
    </Modal>
  );
}
