import { useState } from 'react';
import { downloadCsv, stamp } from '../../lib/csv';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Buttons, Modal, RM_STATUS, type RmOrder, type Vendor, fmtD } from './shared';
import { JobWork } from './JobWork';
import { dmy, inr, openDoc } from '../../lib/print';

type Waiting = { orderId: string; itemCode: string; description: string; qty: number; unit: string; linkedFrom: string | null; detail: string };
const refresh = (qc: ReturnType<typeof useQueryClient>) => { for (const k of ['rm-orders', 'rm-items', 'rm-waiting', 'orders', 'production-queue']) void qc.invalidateQueries({ queryKey: [k] }); };

// Procurement — RM orders from draft to received, and orders waiting for raw material.
export function Procurement() {
  const toast = useToast(); const qc = useQueryClient();
  const list = useQuery({ queryKey: ['rm-orders'], queryFn: () => api<RmOrder[]>('/rm-orders') });
  const waiting = useQuery({ queryKey: ['rm-waiting'], queryFn: () => api<Waiting[]>('/rm-orders/-/waiting-orders') });
  const [tab, setTab] = useState<'open' | 'all' | 'waiting'>('open');
  const [sec, setSec] = useState<'rm' | 'jw'>('rm');
  const [edit, setEdit] = useState<RmOrder | null>(null); const [cancel, setCancel] = useState<RmOrder | null>(null);
  const place = useMutation({ mutationFn: (r: RmOrder) => api(`/rm-orders/${r.id}/place`, { method: 'POST' }), onSuccess: () => { refresh(qc); toast('RM order placed with the supplier.'); }, onError: (e) => toast((e as Error).message, 'warn') });
  const confirm = useMutation({ mutationFn: (w: Waiting) => api(`/rm-orders/-/confirm/${w.orderId}`, { method: 'POST' }), onSuccess: () => { refresh(qc); toast('RM confirmed — the order can start production.'); }, onError: (e) => toast((e as Error).message, 'warn') });
  const all = list.data ?? [];
  const rows = tab === 'open' ? all.filter((r) => ['draft', 'ordered', 'partially_received'].includes(r.status)) : all;
  const n = (s: string) => all.filter((r) => r.status === s).length;
  const pill = (t: typeof tab, l: string) => <button className={'ord-pill' + (tab === t ? ' on' : '')} onClick={() => setTab(t)}>{l}</button>;
  return (
    <div>
      <div style={{ marginBottom: 14 }}><div style={{ fontSize: 16, fontWeight: 700 }}>Procurement</div><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>Raw-material orders: drafts raised from RM inventory or production shortfalls → placed with a supplier → received at Inward.</div></div>
      <div style={{ display: 'inline-flex', border: '1px solid #E5E5EA', borderRadius: 8, overflow: 'hidden', background: '#fff', marginBottom: 14 }}>
        <button className={'ord-pill' + (sec === 'rm' ? ' on' : '')} onClick={() => setSec('rm')}>Raw material</button>
        <button className={'ord-pill' + (sec === 'jw' ? ' on' : '')} onClick={() => setSec('jw')}>Job work</button>
      </div>
      {sec === 'jw' ? <JobWork /> : <>
      <div className="g4" style={{ marginBottom: 14 }}>
        <div className="tile yellow" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Drafts to place</div><div className="tv" style={{ fontSize: 22 }}>{n('draft')}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>With suppliers</div><div className="tv" style={{ fontSize: 22 }}>{n('ordered') + n('partially_received')}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Received</div><div className="tv" style={{ fontSize: 22 }}>{n('received')}</div></div>
        <div className="tile" style={{ padding: '12px 14px', borderLeft: '3px solid #E24B4A' }}><div className="tl" style={{ fontSize: 9 }}>Orders waiting on RM</div><div className="tv" style={{ fontSize: 22, color: '#A32D2D' }}>{waiting.data?.length ?? 0}</div></div>
      </div>
      <div style={{ display: 'inline-flex', border: '1px solid #E5E5EA', borderRadius: 8, overflow: 'hidden', background: '#fff', marginBottom: 12 }}>{pill('open', 'Open RM orders')}{pill('all', 'All RM orders')}{pill('waiting', `Waiting on RM (${waiting.data?.length ?? 0})`)}</div>
      <button className="btn sm" style={{ float: 'right' }} disabled={!all.length} onClick={() => downloadCsv(`rm-orders-${stamp()}.csv`, ['RM order', 'Material', 'Grade', 'Size', 'Qty', 'Unit', 'Received', 'Supplier', 'Rate', 'Ordered on', 'Expected', 'Status', 'For order'], all.map((r) => [r.id, r.code, r.grade, r.size, r.qty, r.unit, r.received, r.supplier, r.price, r.orderedOn, r.expectedDate, r.status, r.linkedOrder]))}><i className="ti ti-download" /> Export</button>
      {(list.error || waiting.error) && <div className="serr show" role="alert">{((list.error || waiting.error) as Error).message}</div>}
      {tab !== 'waiting' ? (
        <div className="panel" style={{ overflowX: 'auto' }}>
          <table className="tbl" id="rmo-table" style={{ minWidth: 960 }}>
            <thead><tr><th style={{ width: 90 }}>RM order</th><th>Material</th><th style={{ width: 110 }}>Qty</th><th style={{ width: 150 }}>Supplier</th><th style={{ width: 100 }}>Expected</th><th style={{ width: 110 }}>Status</th><th style={{ width: 210 }} /></tr></thead>
            <tbody>
              {!rows.length && <tr><td colSpan={7} className="empty">{list.isLoading ? 'Loading…' : 'No RM orders here.'}</td></tr>}
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{r.id}</td>
                  <td style={{ fontSize: 12 }}><div className="mono" style={{ fontWeight: 600 }}>{r.code}</div><div style={{ color: '#888', fontSize: 11 }}>{[r.grade || r.material, r.size].filter(Boolean).join(' · ')}{r.linkedOrder ? ` · for ${r.linkedOrder}` : ''}{r.note ? ` · ${r.note}` : ''}</div></td>
                  <td style={{ fontWeight: 600 }}>{r.qty} {r.unit}{r.received > 0 && <div style={{ fontSize: 10.5, color: '#888', fontWeight: 400 }}>received {r.received}</div>}</td>
                  <td style={{ fontSize: 12 }}>{r.supplier || <span style={{ color: '#A32D2D' }}>Not chosen</span>}{r.price != null && <div style={{ fontSize: 10.5, color: '#888' }}>₹{r.price}/{r.unit}</div>}</td>
                  <td style={{ fontSize: 12 }}>{fmtD(r.expectedDate)}</td>
                  <td><span className="badge" style={{ ...RM_STATUS[r.status]?.style, fontSize: 10 }}>{RM_STATUS[r.status]?.text ?? r.status}</span></td>
                  <td><div style={{ display: 'flex', gap: 5 }}>
                    {r.status === 'draft' && <><button className="btn sm" onClick={() => setEdit(r)}><i className="ti ti-edit" /> Edit</button><button className="btn primary sm" disabled={place.isPending} onClick={() => place.mutate(r)}>Place order</button></>}
                    {r.status !== 'draft' && r.status !== 'cancelled' && <button className="btn sm" onClick={() => void rmPo(r)}><i className="ti ti-printer" /> PO</button>}
                    {['draft', 'ordered'].includes(r.status) && r.received === 0 && <button className="btn sm danger" onClick={() => setCancel(r)}>Cancel</button>}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="panel">
          <table className="tbl" id="waiting-table">
            <thead><tr><th style={{ width: 110 }}>Order</th><th>Item</th><th style={{ width: 100 }}>Qty</th><th>What is short</th><th style={{ width: 140 }} /></tr></thead>
            <tbody>
              {!waiting.data?.length && <tr><td colSpan={5} className="empty">No orders are waiting for raw material.</td></tr>}
              {waiting.data?.map((w) => (
                <tr key={w.orderId}><td className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{w.orderId}{w.linkedFrom && <div style={{ fontSize: 10, color: '#888', fontWeight: 400 }}>balance of {w.linkedFrom}</div>}</td><td style={{ fontSize: 12 }}><span className="mono">{w.itemCode}</span> · {w.description}</td>
                  <td style={{ fontWeight: 600 }}>{w.qty} {w.unit}</td><td style={{ fontSize: 12, color: '#854F0B' }}>{w.detail || '—'}</td>
                  <td><button className="btn primary sm" disabled={confirm.isPending} onClick={() => confirm.mutate(w)}>Confirm RM</button></td></tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 11, color: '#888', padding: '8px 14px' }}>Confirm once the GRN has passed inspection; the order then moves to the production queue.</div>
        </div>
      )}
      </>}
      {edit && <EditDraft order={edit} onClose={() => setEdit(null)} />}
      {cancel && <CancelRm order={cancel} onClose={() => setCancel(null)} />}
    </div>
  );
}

function EditDraft({ order, onClose }: { order: RmOrder; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const vendors = useQuery({ queryKey: ['suppliers'], queryFn: () => api<Vendor[]>('/suppliers') });
  const [f, setF] = useState({ supplierId: order.supplierId ?? order.suggestedSupplierId ?? '', qty: String(order.qty), price: order.price == null ? '' : String(order.price), expectedDate: order.expectedDate ?? '' });
  const [err, setErr] = useState('');
  const go = useMutation({ mutationFn: () => api(`/rm-orders/${order.id}`, { method: 'PUT', body: { ...f, version: order.version } }), onSuccess: () => { refresh(qc); toast(`${order.id} updated.`); onClose(); }, onError: (e) => setErr((e as Error).message) });
  return (
    <Modal title={`Edit draft ${order.id}`} sub={`${order.code} · ${order.grade || order.material}`} err={err} onClose={onClose}>
      <div className="fr2"><div className="fg"><label>Supplier <span className="req">*</span></label><select aria-label="Supplier" value={f.supplierId} onChange={(e) => setF({ ...f, supplierId: e.target.value })}><option value="">Select supplier...</option>{(vendors.data ?? []).filter((v) => v.active).map((v) => <option key={v.id} value={v.id}>{v.name}{v.id === order.suggestedSupplierId ? ' (suggested)' : ''}</option>)}</select></div>
        <div className="fg"><label>Quantity ({order.unit}) <span className="req">*</span></label><input aria-label="Draft qty" type="number" min="0" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></div></div>
      <div className="fr2"><div className="fg"><label>Rate (₹ per {order.unit})</label><input aria-label="Rate" type="number" min="0" step="0.01" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></div>
        <div className="fg"><label>Expected delivery</label><input aria-label="Expected delivery" type="date" value={f.expectedDate} onChange={(e) => setF({ ...f, expectedDate: e.target.value })} /></div></div>
      <Buttons onClose={onClose} onOk={() => { setErr(''); if (!f.supplierId || !(Number(f.qty) > 0)) { setErr('Choose the supplier and a quantity above 0.'); return; } go.mutate(); }} ok="Save draft" busy={go.isPending} />
    </Modal>
  );
}

function CancelRm({ order, onClose }: { order: RmOrder; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [reason, setReason] = useState(''); const [err, setErr] = useState('');
  const go = useMutation({ mutationFn: () => api(`/rm-orders/${order.id}/cancel`, { method: 'POST', body: { reason } }), onSuccess: () => { refresh(qc); toast(`${order.id} cancelled.`); onClose(); }, onError: (e) => setErr((e as Error).message) });
  return (
    <Modal title={`Cancel ${order.id}`} err={err} onClose={onClose}>
      <div className="fg"><label>Reason <span className="req">*</span></label><input aria-label="Cancel reason" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
      <Buttons onClose={onClose} onOk={() => { setErr(''); if (!reason.trim()) { setErr('Enter the reason.'); return; } go.mutate(); }} ok="Cancel RM order" busy={go.isPending} danger />
    </Modal>
  );
}

/** Printable purchase order for an RM order that has been placed. */
function rmPo(r: RmOrder) {
  const amount = r.price != null ? r.price * r.qty : null;
  return openDoc({
    title: 'PURCHASE ORDER', number: r.id, leftHead: 'Order details', rightHead: 'Supplier',
    left: [['PO date', dmy(r.orderedOn)], ['Delivery by', dmy(r.expectedDate)], ...(r.linkedOrder ? [['For order', r.linkedOrder] as [string, string]] : [])],
    right: [['Name', r.supplier]],
    table: { head: ['Material', 'Grade / size', 'Qty', 'Rate', 'Amount'], align: ['left', 'left', 'right', 'right', 'right'],
      rows: [[r.code, [r.grade || r.material, r.size].filter(Boolean).join(' · '), `${r.qty} ${r.unit}`, r.price != null ? `${inr(r.price)}/${r.unit}` : '—', inr(amount)]],
      foot: ['', '', '', 'Total', inr(amount)] },
    notes: ['Supply with mill test certificate (TC) and heat number for every lot.', 'Material is inspected on receipt; non-conforming material will be returned.', 'Quote this PO number on your invoice and delivery challan. GST as applicable.'],
  });
}
