import { useState } from 'react';
import { RmImport, RmMonth, exportRm } from './RmTools';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../lib/toast';
import { Buttons, LOT_STATUS, Modal, type OrderLite, type RmItem, fmtD, label } from './shared';

const refresh = (qc: ReturnType<typeof useQueryClient>) => { for (const k of ['rm-items', 'rm-ledger', 'rm-stock', 'rm-orders']) void qc.invalidateQueries({ queryKey: [k] }); };

// Raw Material Inventory — RM items with stock from the movement ledger, lots by heat number, and
// stock corrections, issue to an order, return from an order, and raising an RM order.
export function RawMaterial() {
  const { can } = useAuth();
  const list = useQuery({ queryKey: ['rm-items'], queryFn: () => api<RmItem[]>('/rm-items') });
  const [q, setQ] = useState(''); const [lowOnly, setLowOnly] = useState(false);
  const [open, setOpen] = useState<{ kind: 'edit' | 'ledger' | 'adjust' | 'issue' | 'return' | 'raise'; item: RmItem | null } | null>(null);
  const [tool, setTool] = useState<'import' | 'month' | null>(null);
  const all = list.data ?? [];
  const ql = q.trim().toLowerCase();
  const rows = all.filter((s) => (!lowOnly || s.belowMin) && (!ql || [s.code, s.name, s.grade, s.material, s.location].some((x) => x.toLowerCase().includes(ql))));
  const edit = can('rminv');
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div><div style={{ fontSize: 16, fontWeight: 700 }}>Raw Material Inventory</div><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>Stock is the sum of every receipt, issue, return and correction — by lot and heat number.</div></div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button className="btn sm" onClick={() => setTool('month')}><i className="ti ti-calendar-stats" /> Month view</button>
          <button className="btn sm" disabled={!rows.length} onClick={() => exportRm(rows)}><i className="ti ti-download" /> Export</button>
          {edit && <button className="btn sm" onClick={() => setTool('import')}><i className="ti ti-upload" /> Import</button>}
          {edit && <button className="btn primary sm" onClick={() => setOpen({ kind: 'edit', item: null })}><i className="ti ti-plus" /> Add RM item</button>}
        </div>
      </div>
      <div className="g3" style={{ marginBottom: 14 }}>
        <div className="tile yellow" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>RM items</div><div className="tv" style={{ fontSize: 22 }}>{all.length}</div></div>
        <div className="tile" role="button" aria-label="Below minimum tile" style={{ padding: '12px 14px', cursor: 'pointer', borderLeft: '3px solid #E24B4A' }} onClick={() => setLowOnly(!lowOnly)}><div className="tl" style={{ fontSize: 9 }}>Below minimum {lowOnly ? '(showing)' : ''}</div><div className="tv" style={{ fontSize: 22, color: '#A32D2D' }}>{all.filter((s) => s.belowMin).length}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Out of stock</div><div className="tv" style={{ fontSize: 22 }}>{all.filter((s) => s.onHand <= 0).length}</div></div>
      </div>
      <input placeholder="Search RM code, grade, name, location..." value={q} onChange={(e) => setQ(e.target.value)} style={{ padding: '8px 12px', border: '1px solid #D8D8D8', borderRadius: 8, fontSize: 12, width: 300, marginBottom: 10, fontFamily: 'inherit' }} />
      {list.error && <div className="serr show" role="alert">{(list.error as Error).message}</div>}
      <div className="panel" style={{ overflowX: 'auto' }}>
        <table className="tbl" id="rm-table" style={{ minWidth: 960 }}>
          <thead><tr><th style={{ width: 150 }}>RM code</th><th>Material</th><th style={{ width: 120 }}>On hand</th><th style={{ width: 110 }}>Min / max</th><th style={{ width: 110 }}>Location</th><th style={{ width: 320 }} /></tr></thead>
          <tbody>
            {list.isLoading && <tr><td colSpan={6} className="empty">Loading…</td></tr>}
            {!list.isLoading && !rows.length && <tr><td colSpan={6} className="empty">{all.length ? 'No RM items match.' : 'No RM items yet.'}</td></tr>}
            {rows.map((s) => (
              <tr key={s.id}>
                <td className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{s.code}</td>
                <td style={{ fontSize: 12 }}><div style={{ fontWeight: 600 }}>{s.name}</div><div style={{ color: '#888', fontSize: 11 }}>{label(s)}</div></td>
                <td style={{ fontWeight: 700, color: s.belowMin ? '#A32D2D' : undefined }}>{s.onHand} {s.uom}{s.belowMin && <div style={{ fontSize: 10, fontWeight: 600 }}>Below minimum</div>}</td>
                <td style={{ fontSize: 12, color: '#666' }}>{s.minQty ?? '—'} / {s.maxQty ?? '—'}</td>
                <td style={{ fontSize: 12 }}>{[s.location, s.rack].filter(Boolean).join(' · ') || '—'}</td>
                <td><div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  <button className="btn sm" onClick={() => setOpen({ kind: 'ledger', item: s })}><i className="ti ti-list-details" /> Lots &amp; ledger</button>
                  {(can('rminv') || can('prodqueue')) && <button className="btn sm" onClick={() => setOpen({ kind: 'issue', item: s })}>Issue</button>}
                  {(can('rminv') || can('prodqueue')) && <button className="btn sm" onClick={() => setOpen({ kind: 'return', item: s })}>Return</button>}
                  {edit && <button className="btn sm" onClick={() => setOpen({ kind: 'adjust', item: s })}>Adjust</button>}
                  <button className="btn sm" onClick={() => setOpen({ kind: 'raise', item: s })}>Raise order</button>
                  {edit && <button className="btn sm" aria-label={`Edit ${s.code}`} onClick={() => setOpen({ kind: 'edit', item: s })}><i className="ti ti-edit" /></button>}
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open?.kind === 'edit' && <ItemForm item={open.item} onClose={() => setOpen(null)} />}
      {open?.kind === 'ledger' && open.item && <Ledger item={open.item} onClose={() => setOpen(null)} />}
      {open?.kind === 'adjust' && open.item && <Adjust item={open.item} onClose={() => setOpen(null)} />}
      {(open?.kind === 'issue' || open?.kind === 'return') && open.item && <IssueReturn item={open.item} kind={open.kind} onClose={() => setOpen(null)} />}
      {open?.kind === 'raise' && open.item && <RaiseRmOrder item={open.item} onClose={() => setOpen(null)} />}
      {tool === 'import' && <RmImport onClose={() => setTool(null)} />}{tool === 'month' && <RmMonth onClose={() => setTool(null)} />}
    </div>
  );
}

type Form = { code: string; name: string; material: string; grade: string; shape: string; size: string; sizeUnit: string; standard: string; hsn: string; uom: string; minQty: string; maxQty: string; location: string; rack: string; rate: string; openingQty: string };
function ItemForm({ item, onClose }: { item: RmItem | null; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const s = (v: number | null) => (v == null ? '' : String(v));
  const [f, setF] = useState<Form>(item ? { ...item, minQty: s(item.minQty), maxQty: s(item.maxQty), rate: s(item.rate), openingQty: '' } : { code: '', name: '', material: '', grade: '', shape: 'Round', size: '', sizeUnit: 'mm', standard: '', hsn: '', uom: 'kg', minQty: '', maxQty: '', location: '', rack: '', rate: '', openingQty: '' });
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const go = useMutation({
    mutationFn: () => item ? api(`/rm-items/${item.id}`, { method: 'PUT', body: { ...f, version: item.version } }) : api<RmItem>('/rm-items', { method: 'POST', body: f }),
    onSuccess: () => { refresh(qc); toast(item ? 'RM item updated.' : `RM item ${f.code} added${Number(f.openingQty) > 0 ? ` with ${f.openingQty} ${f.uom} opening stock` : ''}.`); onClose(); },
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); },
  });
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const fg = (k: string) => 'fg' + (err?.field === k ? ' bad' : '');
  const inp = (k: keyof Form, l: string, req = false, type = 'text') => <div className={fg(k)}><label>{l}{req && <> <span className="req">*</span></>}</label><input aria-label={l} type={type} value={f[k]} onChange={set(k)} disabled={k === 'code' && !!item} /></div>;
  return (
    <Modal title={item ? `Edit ${item.code}` : 'Add RM item'} err={err?.msg} onClose={onClose} wide>
      <div className="fr2">{inp('code', 'RM code', true)}{inp('name', 'Name', true)}</div>
      <div className="fr3">{inp('material', 'Material')}{inp('grade', 'Grade')}<div className="fg"><label>Shape</label><select aria-label="Shape" value={f.shape} onChange={set('shape')}>{['Round', 'Hex', 'Square', 'Flat', 'Pipe', 'Sheet', 'Plate', 'Casting', 'Forging', 'Other'].map((x) => <option key={x}>{x}</option>)}</select></div></div>
      <div className="fr3">{inp('size', 'Size')}<div className="fg"><label>Size unit</label><select aria-label="Size unit" value={f.sizeUnit} onChange={set('sizeUnit')}>{['mm', 'inch'].map((x) => <option key={x}>{x}</option>)}</select></div>
        <div className="fg"><label>Stock unit <span className="req">*</span></label><select aria-label="Stock unit" value={f.uom} onChange={set('uom')} disabled={!!item}>{['kg', 'm', 'mm', 'Nos', 'L'].map((x) => <option key={x}>{x}</option>)}</select></div></div>
      <div className="fr3">{inp('minQty', 'Minimum stock', false, 'number')}{inp('maxQty', 'Maximum stock', false, 'number')}{inp('rate', 'Rate (₹ per unit)', false, 'number')}</div>
      <div className="fr3">{inp('location', 'Location')}{inp('rack', 'Rack')}{inp('hsn', 'HSN code')}</div>
      {!item && <div className="fg" style={{ maxWidth: 220 }}><label>Opening stock ({f.uom})</label><input aria-label="Opening stock" type="number" min="0" value={f.openingQty} onChange={set('openingQty')} /></div>}
      <Buttons onClose={onClose} onOk={() => { setErr(null); if (!f.code.trim() || !f.name.trim()) { setErr({ msg: 'RM code and name are required.' }); return; } go.mutate(); }} ok={item ? 'Save RM item' : 'Add RM item'} busy={go.isPending} />
    </Modal>
  );
}

function Ledger({ item, onClose }: { item: RmItem; onClose: () => void }) {
  const q = useQuery({ queryKey: ['rm-ledger', item.id], queryFn: () => api<{ lots: { id: string; receivedOn: string | null; heatNo: string; grnRef: string; status: string; received: number; accepted: number; onHand: number; unit: string }[]; movements: { id: string; at: string; type: string; qty: number; unit: string; lotId: string | null; orderId: string | null; reason: string }[] }>(`/rm-items/${item.id}/ledger`) });
  return (
    <Modal title={`${item.code} — lots & ledger`} sub={`${item.name} · on hand ${item.onHand} ${item.uom}`} onClose={onClose} wide>
      <div style={{ maxHeight: '64vh', overflowY: 'auto' }}>
        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#888', marginBottom: 6 }}>Lots (oldest first — issued first)</div>
        <table className="tbl" style={{ fontSize: 12, marginBottom: 14 }}><thead><tr><th>Lot</th><th>Received</th><th>Heat no.</th><th>GRN</th><th>Status</th><th>Accepted</th><th>On hand</th></tr></thead>
          <tbody>{!q.data?.lots.length ? <tr><td colSpan={7} className="empty">No GRN lots (opening stock has no lot).</td></tr> : q.data.lots.map((l) => <tr key={l.id}><td className="mono">{l.id}</td><td>{fmtD(l.receivedOn)}</td><td>{l.heatNo || '—'}</td><td>{l.grnRef || '—'}</td><td>{LOT_STATUS[l.status] ?? l.status}</td><td>{l.accepted}/{l.received}</td><td style={{ fontWeight: 700 }}>{l.onHand} {l.unit}</td></tr>)}</tbody></table>
        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#888', marginBottom: 6 }}>Movements (newest first)</div>
        <table className="tbl" style={{ fontSize: 12 }} id="rm-ledger"><thead><tr><th>When</th><th>Type</th><th>Qty</th><th>Order / lot</th><th>Reason</th></tr></thead>
          <tbody>{!q.data?.movements.length ? <tr><td colSpan={5} className="empty">No movements yet.</td></tr> : q.data.movements.map((m) => <tr key={m.id}><td>{fmtD(m.at)}</td><td style={{ textTransform: 'capitalize' }}>{m.type}</td><td style={{ fontWeight: 700, color: m.qty < 0 ? '#A32D2D' : '#27500A' }}>{m.qty > 0 ? '+' : ''}{m.qty} {m.unit ?? item.uom}</td><td className="mono" style={{ fontSize: 11 }}>{m.orderId ?? m.lotId ?? '—'}</td><td>{m.reason}</td></tr>)}</tbody></table>
      </div>
    </Modal>
  );
}

function Adjust({ item, onClose }: { item: RmItem; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ qty: '', reason: '', scrap: false }); const [err, setErr] = useState('');
  const go = useMutation({ mutationFn: () => api(`/rm-items/${item.id}/adjust`, { method: 'POST', body: { qty: Number(f.qty), reason: f.reason, scrap: f.scrap } }), onSuccess: () => { refresh(qc); toast(`${item.code}: ${Number(f.qty) > 0 ? '+' : ''}${f.qty} ${item.uom} recorded.`); onClose(); }, onError: (e) => setErr((e as Error).message) });
  return (
    <Modal title="Stock correction" sub={`${item.code} · on hand ${item.onHand} ${item.uom}`} err={err} onClose={onClose}>
      <div className="fr2"><div className="fg"><label>Quantity (+ add, − remove)</label><input aria-label="Adjust qty" type="number" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></div>
        <div className="fg"><label>Reason <span className="req">*</span></label><input aria-label="Adjust reason" placeholder="e.g. Physical count 10 Dec" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div></div>
      <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={f.scrap} onChange={(e) => setF({ ...f, scrap: e.target.checked })} /> This is scrap (damaged / unusable material)</label>
      <Buttons onClose={onClose} onOk={() => { setErr(''); if (!Number(f.qty)) { setErr('Enter the quantity to add (+) or remove (−).'); return; } if (!f.reason.trim()) { setErr('Enter the reason for the stock correction.'); return; } go.mutate(); }} ok="Record correction" busy={go.isPending} />
    </Modal>
  );
}

function IssueReturn({ item, kind, onClose }: { item: RmItem; kind: 'issue' | 'return'; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const orders = useQuery({ queryKey: ['orders'], queryFn: () => api<OrderLite[]>('/orders') });
  const [f, setF] = useState({ orderId: '', qty: '', reason: '' }); const [err, setErr] = useState('');
  const go = useMutation({ mutationFn: () => api(`/rm-items/${item.id}/${kind}`, { method: 'POST', body: f }), onSuccess: () => { refresh(qc); toast(kind === 'issue' ? `${f.qty} ${item.uom} of ${item.code} issued to ${f.orderId} (oldest lot first).` : `${f.qty} ${item.uom} returned from ${f.orderId}.`); onClose(); }, onError: (e) => setErr((e as Error).message) });
  const open = (orders.data ?? []).filter((o) => !['cancelled', 'closed', 'dispatched'].includes(o.status));
  return (
    <Modal title={kind === 'issue' ? 'Issue to order' : 'Return from order'} sub={`${item.code} · on hand ${item.onHand} ${item.uom}`} err={err} onClose={onClose}>
      <div className="fr2"><div className="fg"><label>Order <span className="req">*</span></label><select aria-label="Order" value={f.orderId} onChange={(e) => setF({ ...f, orderId: e.target.value })}><option value="">Select order...</option>{open.map((o) => <option key={o.id} value={o.id}>{o.id} · {o.itemCode}</option>)}</select></div>
        <div className="fg"><label>Quantity ({item.uom}) <span className="req">*</span></label><input aria-label="Move qty" type="number" min="0" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></div></div>
      {kind === 'return' && <div className="fg"><label>Reason</label><input aria-label="Return reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>}
      <Buttons onClose={onClose} onOk={() => { setErr(''); if (!f.orderId || !(Number(f.qty) > 0)) { setErr('Choose the order and a quantity above 0.'); return; } go.mutate(); }} ok={kind === 'issue' ? 'Issue' : 'Return'} busy={go.isPending} />
    </Modal>
  );
}

export function RaiseRmOrder({ item, onClose, linkedOrder }: { item: RmItem; onClose: () => void; linkedOrder?: string }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ qty: item.maxQty && item.maxQty > item.onHand ? String(item.maxQty - item.onHand) : '', expectedDate: '', note: '' }); const [err, setErr] = useState('');
  const go = useMutation({ mutationFn: () => api<{ id: string }>('/rm-orders', { method: 'POST', body: { rmStockId: item.id, ...f, linkedOrder: linkedOrder ?? '' } }), onSuccess: (r) => { refresh(qc); toast(`Draft RM order ${r.id} raised — Procurement chooses the supplier and places it.`); onClose(); }, onError: (e) => setErr((e as Error).message) });
  return (
    <Modal title="Raise RM order" sub={`${item.code} · ${label(item)} · on hand ${item.onHand} ${item.uom}`} err={err} onClose={onClose}>
      <div className="fr2"><div className="fg"><label>Quantity ({item.uom}) <span className="req">*</span></label><input aria-label="RM order qty" type="number" min="0" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></div>
        <div className="fg"><label>Needed by</label><input aria-label="Needed by" type="date" value={f.expectedDate} onChange={(e) => setF({ ...f, expectedDate: e.target.value })} /></div></div>
      <div className="fg"><label>Note</label><input aria-label="RM order note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
      <Buttons onClose={onClose} onOk={() => { setErr(''); if (!(Number(f.qty) > 0)) { setErr('Enter the quantity needed.'); return; } go.mutate(); }} ok="Raise draft order" busy={go.isPending} />
    </Modal>
  );
}
