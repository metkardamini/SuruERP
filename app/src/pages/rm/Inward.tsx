import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Buttons, LOT_STATUS, type Lot, Modal, type RmItem, type RmOrder, fmtD } from './shared';
import { dmy, openDoc } from '../../lib/print';

const refresh = (qc: ReturnType<typeof useQueryClient>) => { for (const k of ['rm-orders', 'grn-lots', 'rm-items', 'qc-queue']) void qc.invalidateQueries({ queryKey: [k] }); };

// Inward & GRN — receive material against an RM order (or without one), record test certificates.
// Received material waits for QC inward inspection; only the accepted quantity becomes stock.
export function Inward() {
  const toast = useToast(); const qc = useQueryClient();
  const orders = useQuery({ queryKey: ['rm-orders'], queryFn: () => api<RmOrder[]>('/rm-orders') });
  const lots = useQuery({ queryKey: ['grn-lots'], queryFn: () => api<Lot[]>('/grn/lots') });
  const [grn, setGrn] = useState<{ order: RmOrder | null } | null>(null);
  const tc = useMutation({ mutationFn: (l: Lot) => api(`/grn/lots/${l.id}/tc`, { method: 'POST', body: {} }), onSuccess: () => { refresh(qc); toast('Test certificate recorded — the lot is ready for QC inspection.'); }, onError: (e) => toast((e as Error).message, 'warn') });
  const expected = (orders.data ?? []).filter((r) => ['ordered', 'partially_received'].includes(r.status));
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div><div style={{ fontSize: 16, fontWeight: 700 }}>Inward &amp; GRN</div><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>Received material waits for QC inward inspection; only the accepted quantity becomes stock.</div></div>
        <button className="btn sm" onClick={() => setGrn({ order: null })}><i className="ti ti-plus" /> GRN without RM order</button>
      </div>
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>Expected from suppliers ({expected.length})</div>
      <div className="panel" style={{ marginBottom: 16 }}>
        <table className="tbl" id="expected-table">
          <thead><tr><th style={{ width: 90 }}>RM order</th><th>Material</th><th style={{ width: 150 }}>Supplier</th><th style={{ width: 130 }}>Ordered / received</th><th style={{ width: 100 }}>Expected</th><th style={{ width: 120 }} /></tr></thead>
          <tbody>
            {!expected.length && <tr><td colSpan={6} className="empty">{orders.isLoading ? 'Loading…' : 'Nothing on order.'}</td></tr>}
            {expected.map((r) => (
              <tr key={r.id}><td className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{r.id}</td><td style={{ fontSize: 12 }}><span className="mono">{r.code}</span> · {r.grade || r.material}</td><td style={{ fontSize: 12 }}>{r.supplier}</td>
                <td style={{ fontSize: 12 }}>{r.qty} / <strong>{r.received}</strong> {r.unit}</td><td style={{ fontSize: 12, color: r.expectedDate && new Date(r.expectedDate) < new Date() ? '#A32D2D' : undefined }}>{fmtD(r.expectedDate)}</td>
                <td><button className="btn primary sm" onClick={() => setGrn({ order: r })}><i className="ti ti-truck-delivery" /> Post GRN</button></td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>GRN lots</div>
      {lots.error && <div className="serr show" role="alert">{(lots.error as Error).message}</div>}
      <div className="panel">
        <table className="tbl" id="lots-table">
          <thead><tr><th style={{ width: 100 }}>Lot</th><th>Material</th><th style={{ width: 110 }}>Heat / GRN</th><th style={{ width: 130 }}>Qty</th><th style={{ width: 120 }}>Status</th><th style={{ width: 150 }} /></tr></thead>
          <tbody>
            {!lots.data?.length && <tr><td colSpan={6} className="empty">No GRNs yet.</td></tr>}
            {lots.data?.map((l) => (
              <tr key={l.id}><td className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{l.id}<div style={{ fontSize: 10, color: '#888', fontWeight: 400 }}>{fmtD(l.receivedOn)}</div></td><td style={{ fontSize: 12 }}><span className="mono">{l.code}</span> · {l.name}{l.supplier ? <div style={{ fontSize: 11, color: '#888' }}>{l.supplier}{l.rmOrderId ? ` · ${l.rmOrderId}` : ''}</div> : null}</td>
                <td style={{ fontSize: 12 }}>{l.heatNo || '—'}<div style={{ fontSize: 10.5, color: '#888' }}>{l.grnRef || ''}</div></td>
                <td style={{ fontSize: 12 }}>{l.received} {l.unit}{l.accepted + l.rejected > 0 && <div style={{ fontSize: 10.5, color: '#888' }}>accepted {l.accepted} · rejected {l.rejected}</div>}</td>
                <td style={{ fontSize: 12 }}>{LOT_STATUS[l.status] ?? l.status}</td>
                <td><div style={{ display: 'flex', gap: 5 }}>{l.status === 'tc_pending' && <button className="btn sm" disabled={tc.isPending} onClick={() => tc.mutate(l)}>TC received</button>}<button className="btn sm" onClick={() => void grnSlip(l)}><i className="ti ti-printer" /> GRN</button></div></td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {grn && <PostGrn order={grn.order} onClose={() => setGrn(null)} />}
    </div>
  );
}

function PostGrn({ order, onClose }: { order: RmOrder | null; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const items = useQuery({ queryKey: ['rm-items'], queryFn: () => api<RmItem[]>('/rm-items') });
  const [f, setF] = useState({ rmStockId: order?.rmStockId ?? '', qty: order ? String(Math.max(order.qty - order.received, 0)) : '', heatNo: '', tcStatus: 'received', grnRef: '', location: '' });
  const [err, setErr] = useState('');
  const unit = order?.unit ?? items.data?.find((x) => x.id === f.rmStockId)?.uom ?? 'kg';
  const go = useMutation({
    mutationFn: () => api<{ lotId: string }>('/grn', { method: 'POST', body: { ...f, rmOrderId: order?.id ?? '', unit } }),
    onSuccess: (r) => { refresh(qc); toast(`GRN posted as lot ${r.lotId}${f.tcStatus === 'pending' ? ' — waiting for the test certificate' : ' — waiting for QC inward inspection'}.`); onClose(); },
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <Modal title="Post GRN" sub={order ? `${order.id} · ${order.code} · ${order.supplier} · ${order.qty - order.received} ${order.unit} still due` : 'Material received without an RM order'} err={err} onClose={onClose}>
      {!order && <div className="fg"><label>Raw material <span className="req">*</span></label><select aria-label="GRN material" value={f.rmStockId} onChange={(e) => setF({ ...f, rmStockId: e.target.value })}><option value="">Select RM item...</option>{(items.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}</select></div>}
      <div className="fr2"><div className="fg"><label>Quantity received ({unit}) <span className="req">*</span></label><input aria-label="GRN qty" type="number" min="0" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></div>
        <div className="fg"><label>Heat number</label><input aria-label="Heat no" value={f.heatNo} onChange={(e) => setF({ ...f, heatNo: e.target.value })} /></div></div>
      <div className="fr3"><div className="fg"><label>Test certificate</label><select aria-label="TC status" value={f.tcStatus} onChange={(e) => setF({ ...f, tcStatus: e.target.value })}><option value="received">Received</option><option value="pending">Pending</option><option value="not_required">Not required</option></select></div>
        <div className="fg"><label>GRN / challan ref</label><input aria-label="GRN ref" value={f.grnRef} onChange={(e) => setF({ ...f, grnRef: e.target.value })} /></div>
        <div className="fg"><label>Location</label><input aria-label="GRN location" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></div></div>
      <Buttons onClose={onClose} onOk={() => { setErr(''); if (!f.rmStockId) { setErr(order ? 'This RM order’s material is not in RM inventory — add the RM item first.' : 'Choose the raw material.'); return; } if (!(Number(f.qty) > 0)) { setErr('Enter the quantity received.'); return; } go.mutate(); }} ok="Post GRN" busy={go.isPending} />
    </Modal>
  );
}

/** Printable goods receipt note for a lot. */
function grnSlip(l: Lot) {
  return openDoc({
    title: 'GOODS RECEIPT NOTE', number: l.grnRef || l.id, leftHead: 'Receipt', rightHead: 'Supplier',
    left: [['Received on', dmy(l.receivedOn)], ['Lot', l.id], ['Against RM order', l.rmOrderId ?? '—'], ['Heat no.', l.heatNo], ['Test certificate', l.tcStatus === 'received' ? 'Received' : 'Pending']],
    right: [['Name', l.supplier]],
    table: { head: ['Material', 'Description', 'Received', 'Accepted', 'Rejected'], align: ['left', 'left', 'right', 'right', 'right'],
      rows: [[l.code, l.name, `${l.received} ${l.unit}`, l.accepted + l.rejected > 0 ? `${l.accepted} ${l.unit}` : 'Inspection pending', l.rejected ? `${l.rejected} ${l.unit}` : '—']] },
    signatures: ['Received by (Stores)', 'Inspected by (QC)'],
  });
}
