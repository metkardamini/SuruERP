import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';

type Item = { orderId: string; itemCode: string; description: string; customer: string; unit: string; pending: number; status: string };
type Master = { id: string; name: string };
type Vendor = { id: string; name: string; active: boolean };

// Rework — pieces QC or production sent to rework, waiting for a decision: rework in-house, at a vendor, or scrap.
export function Rework() {
  const q = useQuery({ queryKey: ['qc-rework'], queryFn: () => api<Item[]>('/qc/rework') });
  const [open, setOpen] = useState<Item | null>(null);
  const rows = q.data ?? [];
  return (
    <div>
      <div style={{ marginBottom: 14 }}><div style={{ fontSize: 16, fontWeight: 700 }}>Rework</div><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>Pieces waiting for a rework decision. Reworking creates a linked rework order that goes through its own stages and QC.</div></div>
      {q.error && <div className="serr show" role="alert">{(q.error as Error).message}</div>}
      <div className="panel">
        <table className="tbl" id="rework-table">
          <thead><tr><th style={{ width: 120 }}>Order</th><th>Item</th><th style={{ width: 160 }}>Customer</th><th style={{ width: 110 }}>Waiting</th><th style={{ width: 120 }} /></tr></thead>
          <tbody>
            {q.isLoading && <tr><td colSpan={5} className="empty">Loading…</td></tr>}
            {!q.isLoading && !rows.length && <tr><td colSpan={5} className="empty">Nothing waiting for a rework decision.</td></tr>}
            {rows.map((r) => (
              <tr key={r.orderId}><td className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{r.orderId}</td><td style={{ fontSize: 12.5 }}><span className="mono">{r.itemCode}</span> · {r.description}</td><td style={{ fontSize: 12 }}>{r.customer}</td>
                <td><span className="badge amber">{r.pending} {r.unit}</span></td><td><button className="btn primary sm" onClick={() => setOpen(r)}>Decide</button></td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && <Decide item={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Decide({ item, onClose }: { item: Item; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const master = useQuery({ queryKey: ['stages'], queryFn: () => api<Master[]>('/stages') });
  const vendors = useQuery({ queryKey: ['suppliers'], queryFn: () => api<Vendor[]>('/suppliers') });
  const [action, setAction] = useState<'inhouse' | 'vendor' | 'scrap'>('inhouse');
  const [qty, setQty] = useState(String(item.pending));
  const [stages, setStages] = useState<Master[]>([]);
  const [pick, setPick] = useState('');
  const [vendorId, setVendorId] = useState(''); const [returnDate, setReturnDate] = useState(''); const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const go = useMutation({
    mutationFn: () => api<{ reworkOrder: string | null }>(`/qc/rework/${item.orderId}`, { method: 'POST', body: {
      qty: Number(qty), action: action === 'scrap' ? 'scrap' : 'rework', stages: action === 'inhouse' ? stages.map((s) => ({ stageId: s.id, stageName: s.name, qcAfter: true })) : [],
      vendorId: action === 'vendor' ? vendorId : '', returnDate: action === 'vendor' ? returnDate : null, reason,
    } }),
    onSuccess: (r) => { for (const k of ['qc-rework', 'orders', 'production-queue']) void qc.invalidateQueries({ queryKey: [k] }); toast(r.reworkOrder ? `Rework order ${r.reworkOrder} created for ${qty} ${item.unit}.` : `${qty} ${item.unit} scrapped.`); onClose(); },
    onError: (e) => setErr((e as Error).message),
  });
  const submit = () => {
    setErr('');
    const n = Number(qty);
    if (!(n > 0) || n > item.pending) return setErr(`Enter a quantity between 1 and ${item.pending}.`);
    if (action === 'inhouse' && !stages.length) return setErr('Add the rework stages.');
    if (action === 'vendor' && (!vendorId || !returnDate)) return setErr('Choose the vendor and the expected return date.');
    if (action === 'scrap' && !reason.trim()) return setErr('Enter the reason for scrapping.');
    go.mutate();
  };
  const card = (on: boolean) => ({ flex: 1, border: `2px solid ${on ? 'var(--accent)' : '#E5E5EA'}`, background: on ? 'var(--accent-soft)' : '#fff', borderRadius: 10, padding: 9, cursor: 'pointer', textAlign: 'center' as const, fontSize: 12, fontWeight: 700 });
  return (
    <div className="modal-bg open" role="dialog" aria-label="Rework decision">
      <div className="modal">
        <div className="mh"><div><span className="mt">Rework decision</span><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>{item.orderId} · {item.itemCode} · {item.pending} {item.unit} waiting</div></div><button className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err}</div>}
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <div role="radio" aria-checked={action === 'inhouse'} style={card(action === 'inhouse')} onClick={() => setAction('inhouse')}>Rework in-house</div>
          <div role="radio" aria-checked={action === 'vendor'} style={card(action === 'vendor')} onClick={() => setAction('vendor')}>Rework at vendor</div>
          <div role="radio" aria-checked={action === 'scrap'} style={card(action === 'scrap')} onClick={() => setAction('scrap')}>Scrap</div>
        </div>
        <div className="fg" style={{ maxWidth: 160 }}><label>Quantity</label><input aria-label="Rework qty" type="number" min="1" max={item.pending} value={qty} onChange={(e) => setQty(e.target.value)} /></div>
        {action === 'inhouse' && <div className="fg"><label>Rework stages (QC after each)</label>
          {stages.map((s, i) => <div key={i} style={{ display: 'flex', justifyContent: 'space-between', background: '#E6F1FB', borderRadius: 7, padding: '6px 10px', marginBottom: 4, fontSize: 12 }}><span>{i + 1}. {s.name}</span><button aria-label={`Remove ${s.name}`} onClick={() => setStages(stages.filter((_, j) => j !== i))} style={{ background: 'none', border: 'none', color: '#A32D2D', cursor: 'pointer' }}>✕</button></div>)}
          <div style={{ display: 'flex', gap: 8 }}><select aria-label="Rework stage" value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Add a stage...</option>{(master.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
            <button className="btn sm" disabled={!pick} onClick={() => { const m = master.data?.find((x) => x.id === pick); if (m) setStages([...stages, m]); setPick(''); }}>Add</button></div></div>}
        {action === 'vendor' && <div className="fr2">
          <div className="fg"><label>Vendor</label><select aria-label="Rework vendor" value={vendorId} onChange={(e) => setVendorId(e.target.value)}><option value="">Select vendor...</option>{(vendors.data ?? []).filter((v) => v.active).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></div>
          <div className="fg"><label>Expected return</label><input aria-label="Rework return date" type="date" value={returnDate} onChange={(e) => setReturnDate(e.target.value)} /></div></div>}
        <div className="fg"><label>Reason {action === 'scrap' && <span className="req">*</span>}</label><input aria-label="Rework reason" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button><button className={'btn ' + (action === 'scrap' ? 'danger' : 'primary')} disabled={go.isPending} onClick={submit}>{action === 'scrap' ? 'Scrap' : 'Create rework order'}</button></div>
      </div>
    </div>
  );
}
