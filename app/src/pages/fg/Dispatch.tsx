import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileDrop, FileList } from '../../components/Files';
import type { FileRef } from '../../lib/api';
import { api } from '../../lib/api';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../lib/toast';
import { Buttons, Modal, fmtD } from '../rm/shared';

type Ready = { orderId: string; poNo: string; customerId: string | null; customer: string; itemCode: string; description: string; unit: string; qty: number; dispatched: number; released: number; onDraft: number; canShip: number; waitingRelease: number; dueDate: string | null };
type Disp = {
  id: string; customer: string; shipTo: string; status: string; dispatchedOn: string | null; invoiceNo: string; invoiceDate: string | null; vehicleNo: string; transporter: string; lrNo: string;
  documents: { name: string; path?: string; size?: number; type?: string; uploadedAt?: string; uploadedBy?: string }[]; channel: string; frozenAt: string | null; reverseReason: string | null; createdAt: string; version: number; lines: { id: string; orderId: string; itemCode: string; description: string; qty: number; unit: string }[];
};
const DS: Record<string, { t: string; s: React.CSSProperties }> = { draft: { t: 'Draft', s: { background: '#F2F2F7', color: '#555' } }, dispatched: { t: 'Dispatched', s: { background: '#E6F1FB', color: '#185FA5' } }, frozen: { t: 'Frozen', s: { background: '#EAF3DE', color: '#27500A' } }, cancelled: { t: 'Reversed', s: { background: '#FCEBEB', color: '#791F1F' } } };
const refresh = (qc: ReturnType<typeof useQueryClient>) => { for (const k of ['dispatch-ready', 'dispatches', 'fg', 'orders', 'sale-orders']) void qc.invalidateQueries({ queryKey: [k] }); };

// Dispatch — orders whose quantity passed final inspection → one shipment per customer → invoice → dispatched
// (FG goes out) → documents → frozen (read-only). A dispatched shipment can be reversed until it is frozen.
export function Dispatch() {
  const { me } = useAuth();
  const ready = useQuery({ queryKey: ['dispatch-ready'], queryFn: () => api<Ready[]>('/dispatches/ready') });
  const list = useQuery({ queryKey: ['dispatches'], queryFn: () => api<Disp[]>('/dispatches') });
  const [pick, setPick] = useState<Record<string, string>>({});
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<Disp | null>(null);
  const canEdit = ['admin', 'dispatch'].includes(me?.staff.role ?? '');
  const rows = ready.data ?? [];
  const chosen = rows.filter((r) => Number(pick[r.orderId] ?? 0) > 0);
  const customers = new Set(chosen.map((r) => r.customerId ?? r.customer));
  return (
    <div>
      <div style={{ marginBottom: 14 }}><div style={{ fontSize: 16, fontWeight: 700 }}>Dispatch</div><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>Only quantity that has passed final inspection can be shipped. One shipment goes to one customer and can carry several orders.</div></div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <div style={{ fontSize: 13, fontWeight: 700 }}>Ready to ship ({rows.filter((r) => r.canShip > 0).length})</div>
        {canEdit && <button className="btn dark sm" disabled={!chosen.length || customers.size > 1} title={customers.size > 1 ? 'One shipment goes to one customer' : ''} onClick={() => setCreating(true)}><i className="ti ti-truck-delivery" /> Create shipment ({chosen.length})</button>}
      </div>
      {customers.size > 1 && <div className="serr show">One shipment goes to one customer — choose orders of a single customer.</div>}
      <div className="panel" style={{ marginBottom: 18 }}>
        <table className="tbl" id="ready-table">
          <thead><tr><th style={{ width: 110 }}>Order</th><th>Item</th><th style={{ width: 160 }}>Customer</th><th style={{ width: 150 }}>Qty</th><th style={{ width: 110 }}>Can ship</th>{canEdit && <th style={{ width: 110 }}>Ship now</th>}</tr></thead>
          <tbody>
            {!rows.length && <tr><td colSpan={6} className="empty">{ready.isLoading ? 'Loading…' : 'Nothing ready for dispatch.'}</td></tr>}
            {rows.map((r) => (
              <tr key={r.orderId}><td className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{r.orderId}<div style={{ fontSize: 10, color: '#888', fontWeight: 400 }}>PO {r.poNo}</div></td><td style={{ fontSize: 12 }}><span className="mono">{r.itemCode}</span> · {r.description}</td><td style={{ fontSize: 12 }}>{r.customer}</td>
                <td style={{ fontSize: 11.5 }}>{r.qty} ordered · {r.dispatched} sent{r.onDraft > 0 && <div>{r.onDraft} on a draft shipment</div>}{r.waitingRelease > 0 && <div style={{ color: '#854F0B' }}>{r.waitingRelease} FG waiting for QC release</div>}</td>
                <td style={{ fontWeight: 700 }}>{r.canShip} {r.unit}</td>
                {canEdit && <td><input aria-label={`Ship ${r.orderId}`} type="number" min="0" max={r.canShip} disabled={r.canShip <= 0} value={pick[r.orderId] ?? ''} placeholder="0" onChange={(e) => setPick({ ...pick, [r.orderId]: e.target.value })} style={{ width: 80, padding: '5px 8px', border: '1px solid #D8D8D8', borderRadius: 6, fontSize: 12 }} /></td>}</tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>Shipments</div>
      {(ready.error || list.error) && <div className="serr show" role="alert">{((ready.error || list.error) as Error).message}</div>}
      <div className="panel">
        <table className="tbl" id="dispatch-table">
          <thead><tr><th style={{ width: 100 }}>Shipment</th><th style={{ width: 160 }}>Customer</th><th>Lines</th><th style={{ width: 120 }}>Invoice</th><th style={{ width: 100 }}>Status</th><th style={{ width: 90 }} /></tr></thead>
          <tbody>
            {!list.data?.length && <tr><td colSpan={6} className="empty">No shipments yet.</td></tr>}
            {list.data?.map((d) => (
              <tr key={d.id}><td className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{d.id}<div style={{ fontSize: 10, color: '#888', fontWeight: 400 }}>{fmtD(d.dispatchedOn ?? d.createdAt)}</div></td><td style={{ fontSize: 12 }}>{d.customer}</td>
                <td style={{ fontSize: 12 }}>{d.lines.map((l) => <div key={l.id}><span className="mono">{l.orderId}</span> · {l.itemCode} × {l.qty} {l.unit}</div>)}</td>
                <td style={{ fontSize: 12 }}>{d.invoiceNo || <span style={{ color: '#A32D2D' }}>—</span>}</td><td><span className="badge" style={{ ...DS[d.status]?.s, fontSize: 10 }}>{DS[d.status]?.t ?? d.status}</span></td>
                <td><button className="btn sm" onClick={() => setOpen(d)}>Open</button></td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {creating && <CreateShipment lines={chosen.map((r) => ({ orderId: r.orderId, qty: Number(pick[r.orderId]) }))} customer={chosen[0]?.customer ?? ''} onClose={(done) => { setCreating(false); if (done) setPick({}); }} />}
      {open && <ShipmentWindow d={list.data?.find((x) => x.id === open.id) ?? open} canEdit={canEdit} onClose={() => setOpen(null)} />}
    </div>
  );
}

function CreateShipment({ lines, customer, onClose }: { lines: { orderId: string; qty: number }[]; customer: string; onClose: (done: boolean) => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ shipTo: '', invoiceNo: '', invoiceDate: '', vehicleNo: '', transporter: '', lrNo: '' }); const [err, setErr] = useState('');
  const go = useMutation({ mutationFn: () => api<{ id: string }>('/dispatches', { method: 'POST', body: { ...f, lines } }), onSuccess: (r) => { refresh(qc); toast(`Draft shipment ${r.id} created for ${customer}.`); onClose(true); }, onError: (e) => setErr((e as Error).message) });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title="Create shipment" sub={`${customer} · ${lines.map((l) => `${l.orderId} × ${l.qty}`).join(', ')}`} err={err} onClose={() => onClose(false)}>
      <div className="fg"><label>Ship to</label><input aria-label="Ship to" placeholder="Leave empty for the customer's billing address" value={f.shipTo} onChange={set('shipTo')} /></div>
      <div className="fr2"><div className="fg"><label>Invoice no.</label><input aria-label="Invoice no" value={f.invoiceNo} onChange={set('invoiceNo')} /></div><div className="fg"><label>Invoice date</label><input aria-label="Invoice date" type="date" value={f.invoiceDate} onChange={set('invoiceDate')} /></div></div>
      <div className="fr3"><div className="fg"><label>Vehicle no.</label><input aria-label="Vehicle no" value={f.vehicleNo} onChange={set('vehicleNo')} /></div><div className="fg"><label>Transporter</label><input aria-label="Transporter" value={f.transporter} onChange={set('transporter')} /></div><div className="fg"><label>LR no.</label><input aria-label="LR no" value={f.lrNo} onChange={set('lrNo')} /></div></div>
      <Buttons onClose={() => onClose(false)} onOk={() => { setErr(''); go.mutate(); }} ok="Create draft" busy={go.isPending} />
    </Modal>
  );
}

function ShipmentWindow({ d, canEdit, onClose }: { d: Disp; canEdit: boolean; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ shipTo: d.shipTo, invoiceNo: d.invoiceNo, invoiceDate: d.invoiceDate ?? '', vehicleNo: d.vehicleNo, transporter: d.transporter, lrNo: d.lrNo });
  const [docs, setDocs] = useState(d.documents); const [channel, setChannel] = useState(d.channel ?? ''); const [doc, setDoc] = useState(''); const [reason, setReason] = useState(''); const [err, setErr] = useState('');
  const editable = canEdit && ['draft', 'dispatched'].includes(d.status);
  const save = useMutation({ mutationFn: () => api(`/dispatches/${d.id}`, { method: 'PUT', body: { ...f, documents: docs, channel, version: d.version } }), onSuccess: () => { refresh(qc); toast('Shipment details saved.'); }, onError: (e) => setErr((e as Error).message) });
  const act = useMutation({
    mutationFn: (a: 'confirm' | 'freeze' | 'reverse' | 'delete') => a === 'delete' ? api(`/dispatches/${d.id}`, { method: 'DELETE' }) : api(`/dispatches/${d.id}/${a}`, { method: 'POST', body: a === 'reverse' ? { reason } : {} }),
    onSuccess: (_r, a) => { refresh(qc); toast(a === 'confirm' ? `${d.id} dispatched — finished goods have left stock.` : a === 'freeze' ? `${d.id} frozen — read-only from now on.` : a === 'reverse' ? `${d.id} reversed — stock is back.` : `${d.id} deleted.`); onClose(); },
    onError: (e) => setErr((e as Error).message),
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title={`Shipment ${d.id}`} sub={`${d.customer} · ${DS[d.status]?.t ?? d.status}`} err={err} onClose={onClose} wide>
      <div style={{ maxHeight: '66vh', overflowY: 'auto' }}>
        <table className="tbl" style={{ fontSize: 12, marginBottom: 12 }}><thead><tr><th>Order</th><th>Item</th><th>Qty</th></tr></thead><tbody>{d.lines.map((l) => <tr key={l.id}><td className="mono">{l.orderId}</td><td><span className="mono">{l.itemCode}</span> · {l.description}</td><td>{l.qty} {l.unit}</td></tr>)}</tbody></table>
        <fieldset disabled={!editable} style={{ border: 'none', padding: 0, margin: 0 }}>
          <div className="fg"><label>Ship to</label><input aria-label="Ship to" value={f.shipTo} onChange={set('shipTo')} /></div>
          <div className="fr2"><div className="fg"><label>Invoice no.</label><input aria-label="Invoice no" value={f.invoiceNo} onChange={set('invoiceNo')} /></div><div className="fg"><label>Invoice date</label><input aria-label="Invoice date" type="date" value={f.invoiceDate} onChange={set('invoiceDate')} /></div></div>
          <div className="fr3"><div className="fg"><label>Vehicle no.</label><input aria-label="Vehicle no" value={f.vehicleNo} onChange={set('vehicleNo')} /></div><div className="fg"><label>Transporter</label><input aria-label="Transporter" value={f.transporter} onChange={set('transporter')} /></div><div className="fg"><label>LR no.</label><input aria-label="LR no" value={f.lrNo} onChange={set('lrNo')} /></div></div>
          <div className="fg"><label>Delivery channel</label><select aria-label="Delivery channel" disabled={!editable} value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">—</option><option value="own_vehicle">Own vehicle</option><option value="transporter">Transporter</option><option value="courier">Courier</option><option value="hand">Hand delivery</option><option value="customer_pickup">Customer pickup</option></select></div>
          <div className="fg"><label>Documents (invoice, delivery challan, test certificates…){d.status === 'draft' && <span className="req"> *</span>}</label>
            {d.status === 'draft' && !d.documents.length && <div className="doc-needed" style={{ fontSize: 11, color: '#854F0B', marginBottom: 4 }}>Upload and save the dispatch documents — they are needed to confirm the dispatch.</div>}
            <FileList files={docs.filter((x) => x.path) as FileRef[]} onRemove={editable ? (x) => setDocs(docs.filter((y) => y.path !== x.path)) : undefined} />
            {docs.filter((x) => !x.path).map((x, i) => <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, background: '#F8F8FA', borderRadius: 6, padding: '5px 10px', marginBottom: 4 }}><span><i className="ti ti-file" /> {x.name} <span style={{ color: '#888', fontSize: 10.5 }}>(name only)</span></span>{editable && <button type="button" onClick={() => setDocs(docs.filter((y) => y !== x))} style={{ background: 'none', border: 'none', color: '#A32D2D', cursor: 'pointer' }}>✕</button>}</div>)}
            {editable && <FileDrop kind="dispatch-doc" entity={d.id} label="Upload invoice, challan, test certificates" onUploaded={(x) => setDocs((cur) => [...cur, x])} />}
            {editable && docs.length !== d.documents.length && <div style={{ fontSize: 10.5, color: '#854F0B', marginTop: 4 }}>Save details to keep the document changes.</div>}
          </div>
        </fieldset>
        {d.reverseReason && <div style={{ fontSize: 12, color: '#791F1F' }}>Reversed: {d.reverseReason}</div>}
        {editable && d.status === 'dispatched' && <div className="fg" style={{ marginTop: 8 }}><label>Reason (only to reverse)</label><input aria-label="Reverse reason" value={reason} onChange={(e) => setReason(e.target.value)} /></div>}
      </div>
      {editable && (
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10, flexWrap: 'wrap' }}>
          {d.status === 'draft' && <button className="btn danger" disabled={act.isPending} onClick={() => act.mutate('delete')}>Delete draft</button>}
          {d.status === 'dispatched' && <button className="btn danger" disabled={act.isPending} onClick={() => { setErr(''); if (!reason.trim()) { setErr('Enter the reason for reversing this dispatch.'); return; } act.mutate('reverse'); }}>Reverse</button>}
          <button className="btn" disabled={save.isPending} onClick={() => save.mutate()}>Save details</button>
          {d.status === 'draft' && <button className="btn primary" disabled={act.isPending} onClick={() => { setErr(''); if (docs.length !== d.documents.length) { setErr('Save details first, so the documents are kept with the dispatch.'); return; } act.mutate('confirm'); }}><i className="ti ti-truck" /> Confirm dispatch</button>}
          {d.status === 'dispatched' && <button className="btn primary" disabled={act.isPending} onClick={() => act.mutate('freeze')}><i className="ti ti-lock" /> Freeze</button>}
        </div>
      )}
    </Modal>
  );
}
