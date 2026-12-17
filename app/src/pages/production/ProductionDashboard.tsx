import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../lib/toast';
import { type Order, type OrderDetail, STATUS_LABEL, STATUS_STYLE, fmtD, fmtDT, stageState } from './types';
import { StageButtons, StartProduction } from './StageActions';
import { CustomerLogo } from '../../components/CustomerLogo';

type Track = 'inhouse' | 'outsourced' | 'partial' | 'rework' | 'ready';
const ACTIVE = ['accepted', 'awaiting_rm', 'in_production', 'on_hold', 'awaiting_final_qc'];
const inTrack = (o: Order, t: Track) => {
  if (t === 'ready') return ['ready_for_dispatch', 'partially_dispatched'].includes(o.status);
  if (t === 'rework') return o.pendingRework > 0;
  if (t === 'partial') return o.waitingOnRm || o.status === 'awaiting_rm' || !!o.linkedFrom && ACTIVE.includes(o.status);
  if (!ACTIVE.includes(o.status)) return false;
  return t === 'outsourced' ? o.mfgType === 'outsourced' || o.stages.some((s) => s.type === 'outsourced' && s.status === 'In Progress') : o.mfgType !== 'outsourced';
};
const statusFilter = (o: Order, f: string) => !f || (f === 'pending' ? o.status === 'accepted' : f === 'inprogress' ? ['in_production', 'awaiting_final_qc'].includes(o.status)
  : f === 'ready' ? o.status === 'ready_for_dispatch' : f === 'dispatched' ? ['dispatched', 'partially_dispatched', 'closed'].includes(o.status)
    : f === 'delayed' ? o.atRisk : true);
// BR-DB-003 highlights; clicking one narrows the table to those orders (BR-DB-004 drill-down).
type Flag = 'risk' | 'hold' | 'rm' | 'vendor' | 'qc';
const FLAGS: { k: Flag; label: string; test: (o: Order) => boolean; tone: string }[] = [
  { k: 'risk', label: 'At risk', test: (o) => o.atRisk, tone: '#A32D2D' },
  { k: 'hold', label: 'On hold', test: (o) => o.status === 'on_hold', tone: '#791F1F' },
  { k: 'rm', label: 'Waiting on RM', test: (o) => ACTIVE.includes(o.status) && (o.waitingOnRm || o.status === 'awaiting_rm'), tone: '#854F0B' },
  { k: 'vendor', label: 'Vendor late', test: (o) => !!o.blocker?.reason.startsWith('Vendor late'), tone: '#854F0B' },
  { k: 'qc', label: 'Waiting for QC / rework', test: (o) => !!o.blocker && o.blocker.role.startsWith('QC'), tone: '#534AB7' },
];

// Production / Order dashboard — tracks, search and filters, one row per order (same layout as the original).
export function ProductionDashboard() {
  const list = useQuery({ queryKey: ['orders'], queryFn: () => api<Order[]>('/orders') });
  const [track, setTrack] = useState<Track>('inhouse');
  const [q, setQ] = useState(''); const [stageF, setStageF] = useState(''); const [statusF, setStatusF] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [flag, setFlag] = useState<Flag | null>(null);
  const all = list.data ?? [];
  const ql = q.trim().toLowerCase();
  const flagTest = FLAGS.find((f) => f.k === flag)?.test;
  const rows = all.filter((o) => (flagTest ? flagTest(o) : inTrack(o, track)) && statusFilter(o, statusF) && (!stageF || o.current?.name === stageF)
    && (!ql || [o.id, o.itemCode, o.description, o.customer, o.poNo, o.vendor ?? '', ...o.stages.map((s) => s.vendor ?? '')].some((x) => x.toLowerCase().includes(ql))));
  const stageNames = [...new Set(all.flatMap((o) => (o.current ? [o.current.name] : [])))].sort();
  const pill = (t: Track, label: React.ReactNode) => <button className={'ord-pill' + (track === t && !flag ? ' on' : '')} onClick={() => { setTrack(t); setFlag(null); }}>{label} ({all.filter((o) => inTrack(o, t)).length})</button>;
  const sel = { padding: '8px 10px', border: '1px solid #D8D8D8', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', minWidth: 150 } as const;
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div style={{ fontSize: 16, fontWeight: 700 }}>Production dashboard</div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 18 }}>
        <div style={{ display: 'inline-flex', border: '1px solid #E5E5EA', borderRadius: 8, overflow: 'hidden', background: '#fff' }}>
          {pill('inhouse', 'In-house')}{pill('outsourced', 'Outsourced')}{pill('partial', 'Partial / Waiting on RM')}{pill('rework', <><i className="ti ti-flask" /> Rework</>)}{pill('ready', 'Dispatch Ready')}
        </div>
      </div>
      <div aria-label="Highlights" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        {FLAGS.map((f) => { const n = all.filter(f.test).length; return (
          <button key={f.k} className="btn sm" aria-pressed={flag === f.k} onClick={() => setFlag(flag === f.k ? null : f.k)}
            style={{ borderColor: flag === f.k ? f.tone : undefined, background: flag === f.k ? '#FFF8F0' : undefined, opacity: n ? 1 : 0.55 }}>
            <span style={{ fontWeight: 700, color: n ? f.tone : '#888' }}>{n}</span>&nbsp;{f.label}</button>); })}
        {flag && <span style={{ fontSize: 11, color: '#888', alignSelf: 'center' }}>Showing every order that is {FLAGS.find((f) => f.k === flag)!.label.toLowerCase()} — click again to go back to the tabs.</span>}
      </div>
      <div className="panel" style={{ padding: '14px 16px', marginBottom: 14 }}>
        <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em', color: '#888', marginBottom: 8 }}>Search orders</div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <input placeholder="ID, Item, Description, Vendor..." value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, minWidth: 220, padding: '8px 12px', border: '1px solid #D8D8D8', borderRadius: 6, fontSize: 12, fontFamily: 'inherit' }} />
          <div><div style={{ fontSize: 9, fontWeight: 700, textTransform: 'uppercase', color: '#888', marginBottom: 4 }}>Current stage</div>
            <select aria-label="Stage filter" style={sel} value={stageF} onChange={(e) => setStageF(e.target.value)}><option value="">All Stages</option>{stageNames.map((n) => <option key={n}>{n}</option>)}</select></div>
          <div><div style={{ fontSize: 9, fontWeight: 700, textTransform: 'uppercase', color: '#888', marginBottom: 4 }}>Status</div>
            <select aria-label="Status filter" style={sel} value={statusF} onChange={(e) => setStatusF(e.target.value)}>
              <option value="">All Statuses</option><option value="pending">Pending</option><option value="inprogress">In progress</option><option value="ready">Ready to dispatch</option><option value="dispatched">Dispatched</option><option value="delayed">Delayed / at risk</option>
            </select></div>
          <button className="btn sm" onClick={() => { setQ(''); setStageF(''); setStatusF(''); }}><i className="ti ti-filter-off" /> Clear</button>
        </div>
      </div>
      {list.error && <div className="serr show" role="alert">{(list.error as Error).message}</div>}
      <div className="panel" style={{ overflowX: 'auto' }}>
        <table className="tbl" id="orders-table" style={{ minWidth: 1120 }}>
          <thead><tr><th>Order ID &amp; Contact</th><th>Item code</th><th>Description</th><th>Type</th><th>Current stage &amp; progress</th><th>Owner / Vendor</th><th>Qty bifurcation</th><th>Status</th><th>Next action</th></tr></thead>
          <tbody>
            {list.isLoading && <tr><td colSpan={9} className="empty">Loading…</td></tr>}
            {!list.isLoading && !rows.length && <tr><td colSpan={9} className="empty">{all.length ? 'No orders in this view.' : 'No orders yet. Accept PO items to create orders.'}</td></tr>}
            {rows.map((o) => {
              const late = o.atRisk;
              return (
                <tr key={o.id} style={{ cursor: 'pointer' }} onClick={() => setOpenId(o.id)}>
                  <td><div className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{o.id}{o.express && <span className="badge" style={{ marginLeft: 6, background: '#FCEBEB', color: '#A32D2D', fontSize: 9.5 }}>Express</span>}</div>
                    <div style={{ fontSize: 11, color: '#888', display: 'flex', alignItems: 'center', gap: 5, marginTop: 2 }}><CustomerLogo name={o.customer} size={18} />{o.customer} · PO {o.poNo}</div><div style={{ fontSize: 10.5, color: late ? '#A32D2D' : '#888' }}>Due {fmtD(o.deliveryDate ?? o.dueDate)}{late ? ' · at risk' : ''}</div></td>
                  <td className="mono" style={{ fontSize: 11.5, fontWeight: 700 }}>{o.itemCode}</td>
                  <td style={{ fontSize: 12 }}>{o.description}</td>
                  <td><span className="badge" style={{ fontSize: 10, ...(o.mfgType === 'outsourced' ? { background: '#FFF3E0', color: '#854F0B' } : o.mfgType === 'fg' ? { background: '#EAF3DE', color: '#27500A' } : { background: '#E1F5EE', color: '#0F6E56' }) }}>{o.mfgType === 'outsourced' ? 'Outsourced' : o.mfgType === 'fg' ? 'From FG' : o.partType === 'assembly' ? 'Assembly' : 'In-house'}</span></td>
                  <td style={{ fontSize: 12, minWidth: 150 }}>{o.current ? <><div style={{ fontWeight: 600 }}>{o.current.seq}/{o.stages.length} · {o.current.name}</div><div style={{ fontSize: 10.5, color: '#888' }}>{stageState(o.current)}{o.daysInStage ? ` · ${o.daysInStage}d` : ''}</div></> : o.stages.length ? 'All stages done' : '—'}
                    {o.progress.total > 0 && <div title={`${o.progress.done} of ${o.progress.total} stages done`} aria-label={`Progress ${o.progress.done} of ${o.progress.total}`} style={{ marginTop: 4, height: 5, borderRadius: 3, background: '#EDEDF0', overflow: 'hidden' }}><div style={{ width: `${o.progress.pct}%`, height: '100%', background: o.progress.pct === 100 ? '#639922' : 'var(--accent)' }} /></div>}</td>
                  <td style={{ fontSize: 12 }}>{o.current?.vendor ?? o.vendor ?? (o.current?.type === 'inhouse' ? 'Shop floor' : '—')}</td>
                  <td style={{ fontSize: 11.5 }}><div>Total {o.qty} {o.unit}</div>{o.fgQty > 0 && <div style={{ color: '#27500A' }}>FG {o.fgQty}</div>}{o.mfgQty > 0 && (o.waitingOnRm ? <div style={{ color: '#A32D2D' }}>Waiting {o.mfgQty}</div> : <div>{o.mfgType === 'outsourced' ? 'Out' : 'Make'} {o.mfgQty}</div>)}{o.qtyDispatched > 0 && <div style={{ color: '#888' }}>Sent {o.qtyDispatched}</div>}</td>
                  <td><span className="badge" style={{ ...STATUS_STYLE[o.status], fontSize: 10 }}>{STATUS_LABEL[o.status] ?? o.status}</span>{o.rmShort.length > 0 && !o.rmIssued && <div style={{ fontSize: 10, color: '#A32D2D', marginTop: 3 }}>RM short</div>}{o.pendingRework > 0 && <div style={{ fontSize: 10, color: '#854F0B', marginTop: 3 }}>Rework {o.pendingRework}</div>}</td>
                  <td style={{ fontSize: 11, minWidth: 170 }}>{o.blocker && ACTIVE.includes(o.status) ? <div className="next-action">
                    <div style={{ fontWeight: 600, color: o.blocker.blocked ? '#A32D2D' : '#1C1C1E' }}>{o.blocker.blocked && <i className="ti ti-alert-triangle" />} {o.blocker.reason}</div>
                    <div style={{ color: '#888' }}>{o.blocker.role} · {o.blocker.next}</div></div> : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {openId && <OrderWindow id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

export function OrderWindow({ id, onClose }: { id: string; onClose: () => void }) {
  const [fg, setFg] = useState<'allocate' | 'deallocate' | 'build' | null>(null);
  const { can, me } = useAuth();
  const toast = useToast(); const qc = useQueryClient();
  const d = useQuery({ queryKey: ['order', id], queryFn: () => api<OrderDetail>(`/orders/${id}`) });
  const [ask, setAsk] = useState<'hold' | 'cancel' | 'start' | null>(null);
  const planner = ['admin', 'prodmgr', 'ppc'].includes(me?.staff.role ?? '');
  const resume = useMutation({
    mutationFn: () => api<{ status: string }>(`/orders/${id}/resume`, { method: 'POST', body: {} }),
    onSuccess: (r) => { for (const k of ['orders', 'order', 'production-queue']) void qc.invalidateQueries({ queryKey: [k] }); toast(`${id} resumed (${STATUS_LABEL[r.status] ?? r.status}).`); },
    onError: (e) => toast((e as Error).message, 'warn'),
  });
  const o = d.data;
  return (
    <div className="modal-bg open" role="dialog" aria-label="Order detail">
      <div className="modal" style={{ maxWidth: 820 }}>
        <div className="mh"><div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>{o && <CustomerLogo name={o.customer} size={36} />}<div><span className="mt mono">{id}</span><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>{o ? `${o.customer} · PO ${o.poNo} · ${o.itemCode} · ${o.description}` : 'Loading…'}</div></div></div><button className="xb" onClick={onClose}>✕</button></div>
        {d.error && <div className="serr show" role="alert">{(d.error as Error).message}</div>}
        {o && (
          <div style={{ maxHeight: '68vh', overflowY: 'auto', paddingRight: 4 }}>
            <div className="g4" style={{ marginBottom: 12 }}>
              <div className="tile" style={{ padding: '10px 12px' }}><div className="tl" style={{ fontSize: 9 }}>Status</div><div style={{ fontSize: 13, fontWeight: 700, marginTop: 4 }}>{STATUS_LABEL[o.status] ?? o.status}</div></div>
              <div className="tile" style={{ padding: '10px 12px' }}><div className="tl" style={{ fontSize: 9 }}>Quantity</div><div style={{ fontSize: 13, fontWeight: 700, marginTop: 4 }}>{o.qty} {o.unit} <span style={{ fontWeight: 400, color: '#888' }}>(FG {o.fgQty} · make {o.mfgQty})</span></div></div>
              <div className="tile" style={{ padding: '10px 12px' }}><div className="tl" style={{ fontSize: 9 }}>Due</div><div style={{ fontSize: 13, fontWeight: 700, marginTop: 4 }}>{fmtD(o.deliveryDate ?? o.dueDate)}{o.express ? ' · Express' : ''}</div></div>
              <div className="tile" style={{ padding: '10px 12px' }}><div className="tl" style={{ fontSize: 9 }}>Batch</div><div className="mono" style={{ fontSize: 12, fontWeight: 700, marginTop: 4 }}>{o.batchId ?? '—'}</div></div>
            </div>
            {o.blocker && ACTIVE.includes(o.status) && o.status !== 'on_hold' && <div role="note" style={{ background: o.blocker.blocked ? '#FCEBEB' : '#F2F8EC', borderRadius: 8, padding: '8px 12px', fontSize: 12, marginBottom: 10 }}>
              <strong>{o.blocker.blocked ? 'Blocked' : 'Next'}:</strong> {o.blocker.reason} · <strong>Who:</strong> {o.blocker.role} · <strong>Next action:</strong> {o.blocker.next}</div>}
            {o.status === 'on_hold' && <div style={{ background: '#FCEBEB', borderRadius: 8, padding: '8px 12px', fontSize: 12, marginBottom: 10 }}><i className="ti ti-player-pause" /> On hold: {o.holdReason}</div>}
            {o.waitingOnRm && <div style={{ background: '#FFF3E0', borderRadius: 8, padding: '8px 12px', fontSize: 12, marginBottom: 10 }}>Waiting on raw material{o.linkedFrom ? ` — the balance of ${o.linkedFrom}` : ''}. Procurement confirms the RM before it can start.</div>}
            {o.rmShort.length > 0 && !o.rmIssued && <div style={{ background: '#FFF3E0', borderRadius: 8, padding: '8px 12px', fontSize: 12, marginBottom: 10 }}>RM check at acceptance: supports {o.rmSupported} of {o.mfgQty} — short {o.rmShort.map((x) => `${x.short} ${x.unit} of ${x.label}`).join(', ')}.</div>}
            {o.rmError && <div className="serr show">BOM problem: {o.rmError}</div>}
            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#888', margin: '6px 0 8px' }}>Stages</div>
            {!o.stages.length && <div className="empty">{o.mfgQty === 0 ? 'Fulfilled from finished goods — no manufacturing.' : 'No stages.'}</div>}
            {o.stages.map((s) => (
              <div key={s.id} className="ord-stage" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', borderRadius: 8, marginBottom: 6, background: s.status === 'Completed' ? '#F2F8EC' : s.status === 'In Progress' ? '#E6F1FB' : '#F8F8FA' }}>
                <span style={{ width: 24, height: 24, borderRadius: 6, background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, color: '#888' }}>{s.seq}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{s.name} {s.type === 'outsourced' && <span className="badge" style={{ fontSize: 9.5, background: '#FFF3E0', color: '#854F0B' }}>{s.vendor ?? 'Vendor'}</span>}{s.qcAfter && <span style={{ fontSize: 10, color: '#534AB7', marginLeft: 6 }}>QC after</span>}</div>
                  <div style={{ fontSize: 11, color: '#888' }}>{stageState(s)} · in {s.qtyIn}{s.status === 'Completed' ? ` · good ${s.qtyGood}${s.qtyRejected ? ` · rejected ${s.qtyRejected}` : ''}${s.qtyRework ? ` · rework ${s.qtyRework}` : ''}` : ''}{s.operator ? ` · operator ${s.operator}` : ''}{s.challanNo ? ` · challan ${s.challanNo}` : ''}{s.finishedAt ? ` · done ${fmtDT(s.finishedAt)}` : s.startedAt ? ` · started ${fmtDT(s.startedAt)}` : ''}</div>
                </div>
                <StageButtons stage={s} order={o} canPlan={planner} />
              </div>
            ))}
            {planner && ACTIVE.includes(o.status) && (
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', margin: '12px 0' }}>
                {!o.rmIssued && o.mfgQty > 0 && o.status !== 'on_hold' && !o.waitingOnRm && <button className="btn" onClick={() => setAsk('start')}><i className="ti ti-package-export" /> Start production (issue RM)</button>}
                {o.status === 'on_hold' ? <button className="btn" disabled={resume.isPending} onClick={() => resume.mutate()}><i className="ti ti-player-play" /> Resume</button> : <button className="btn" onClick={() => setAsk('hold')}><i className="ti ti-player-pause" /> Hold</button>}
                {can('poinbox') && <button className="btn danger" onClick={() => setAsk('cancel')}><i className="ti ti-x" /> Cancel order</button>}
              </div>
            )}
            {!['cancelled', 'dispatched', 'closed'].includes(o.status) && (can('poinbox') || can('fgtools') || (o.partType === 'assembly' && planner)) && (
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', margin: '0 0 12px' }}>
                {(can('poinbox') || can('fgtools')) && o.qtyDispatched < o.qty && <button className="btn" onClick={() => setFg('allocate')}><i className="ti ti-box" /> Reserve FG</button>}
                {(can('poinbox') || can('fgtools')) && o.fgQty > 0 && <button className="btn" onClick={() => setFg('deallocate')}>Release FG</button>}
                {o.partType === 'assembly' && planner && <button className="btn" onClick={() => setFg('build')}><i className="ti ti-puzzle" /> Build assemblies</button>}
              </div>
            )}
            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#888', margin: '14px 0 8px' }}>Activity</div>
            <div className="panel" style={{ padding: '6px 12px' }}>
              {!o.log.length && <div style={{ fontSize: 12, color: '#888', padding: 6 }}>No activity yet.</div>}
              {o.log.slice(0, 30).map((l, i) => <div key={i} style={{ fontSize: 11.5, padding: '5px 0', borderBottom: '1px solid #F2F2F7' }}><span style={{ color: '#888' }}>{fmtDT(l.at)}</span> · <strong>{l.stage || 'Order'}</strong> · {l.status}{l.notes ? ` — ${l.notes}` : ''}{l.by ? <span style={{ color: '#888' }}> · {l.by}</span> : null}</div>)}
            </div>
          </div>
        )}
        {ask === 'start' && o && <StartProduction orderId={o.id} itemCode={o.itemCode} onClose={() => setAsk(null)} />}
        {(ask === 'hold' || ask === 'cancel') && o && <HoldCancel order={o} kind={ask} onClose={() => setAsk(null)} />}
        {fg && o && <FgAction order={o} kind={fg} onClose={() => setFg(null)} />}
      </div>
    </div>
  );
}

function HoldCancel({ order, kind, onClose }: { order: OrderDetail; kind: 'hold' | 'cancel'; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [reason, setReason] = useState(''); const [err, setErr] = useState('');
  const impact = useQuery({ queryKey: ['impact', order.id], queryFn: () => api<{ fg_reserved: number; wip: { stage: string; status: string; qty_in: number }[]; dispatched: number; linked_orders: { id: string }[] }>(`/orders/${order.id}/cancel-impact`), enabled: kind === 'cancel' });
  const go = useMutation({
    mutationFn: () => api(`/orders/${order.id}/${kind}`, { method: 'POST', body: { reason } }),
    onSuccess: () => { for (const k of ['orders', 'order', 'production-queue', 'sale-orders']) void qc.invalidateQueries({ queryKey: [k] }); toast(kind === 'hold' ? `${order.id} put on hold.` : `${order.id} cancelled.`); onClose(); },
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <div className="modal-bg open" role="dialog" aria-label={kind === 'hold' ? 'Hold order' : 'Cancel order'}>
      <div className="modal">
        <div className="mh"><span className="mt">{kind === 'hold' ? 'Hold order' : 'Cancel order'} — {order.id}</span><button className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err}</div>}
        {kind === 'cancel' && impact.data && (
          <div style={{ background: '#FCEBEB', borderRadius: 8, padding: '8px 12px', fontSize: 12, marginBottom: 10 }}>
            This will: stop {impact.data.wip.length} stage{impact.data.wip.length === 1 ? '' : 's'} in progress or done{impact.data.fg_reserved ? `, release ${impact.data.fg_reserved} reserved finished goods` : ''}{impact.data.linked_orders.length ? `, cancel linked order${impact.data.linked_orders.length > 1 ? 's' : ''} ${impact.data.linked_orders.map((x) => x.id).join(', ')}` : ''}{impact.data.dispatched ? `; ${impact.data.dispatched} already dispatched stay dispatched` : ''}. The PO line goes back to Pending.
          </div>
        )}
        <div className="fg"><label>Reason <span className="req">*</span></label><input aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Back</button>
          <button className={'btn ' + (kind === 'cancel' ? 'danger' : 'primary')} disabled={go.isPending} onClick={() => { setErr(''); if (!reason.trim()) { setErr('Enter the reason.'); return; } go.mutate(); }}>{kind === 'hold' ? 'Put on hold' : 'Cancel order'}</button></div>
      </div>
    </div>
  );
}

// Reserve free FG stock for an order, release a reservation (both need a reason, BR-INV-006), or build assemblies from reserved components.
function FgAction({ order, kind, onClose }: { order: OrderDetail; kind: 'allocate' | 'deallocate' | 'build'; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ qty: '', reason: '' }); const [err, setErr] = useState('');
  const title = kind === 'allocate' ? 'Reserve finished goods' : kind === 'deallocate' ? 'Release reserved finished goods' : 'Build assemblies';
  const go = useMutation({
    mutationFn: () => api(`/fg-orders/${order.id}/${kind === 'build' ? 'build-assembly' : kind}`, { method: 'POST', body: kind === 'build' ? { qty: Number(f.qty), notes: f.reason } : { qty: Number(f.qty), reason: f.reason } }),
    onSuccess: () => { for (const k of ['orders', 'order', 'fg', 'fg-ledger', 'qc-queue', 'dispatch-ready']) void qc.invalidateQueries({ queryKey: [k] }); toast(kind === 'allocate' ? `${f.qty} reserved for ${order.id} — it goes through FG release QC before dispatch.` : kind === 'deallocate' ? `${f.qty} released back to free stock.` : `${f.qty} assemblies built for ${order.id}.`); onClose(); },
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <div className="modal-bg open" role="dialog" aria-label={title}>
      <div className="modal">
        <div className="mh"><span className="mt">{title} — {order.id}</span><button className="xb" onClick={onClose}>✕</button></div>
        <div style={{ fontSize: 11.5, color: '#888', marginBottom: 10 }}>{order.itemCode} · order {order.qty} {order.unit} · reserved FG {order.fgQty} · dispatched {order.qtyDispatched}</div>
        {err && <div className="serr show" role="alert">{err}</div>}
        <div className="fr2"><div className="fg"><label>Quantity <span className="req">*</span></label><input aria-label="FG action qty" type="number" min="1" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></div>
          <div className="fg"><label>{kind === 'build' ? 'Notes' : <>Reason <span className="req">*</span></>}</label><input aria-label="FG action reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div></div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Back</button>
          <button className="btn primary" disabled={go.isPending} onClick={() => { setErr(''); if (!(Number(f.qty) > 0)) { setErr('Enter a quantity above 0.'); return; } if (kind !== 'build' && !f.reason.trim()) { setErr('Enter the reason.'); return; } go.mutate(); }}>{kind === 'allocate' ? 'Reserve' : kind === 'deallocate' ? 'Release' : 'Build'}</button></div>
      </div>
    </div>
  );
}
