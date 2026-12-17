import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../lib/toast';
import type { OrderDetail, OrderStage } from './types';

const refreshAll = (qc: ReturnType<typeof useQueryClient>) => {
  for (const k of ['orders', 'order', 'production-queue', 'sale-orders']) void qc.invalidateQueries({ queryKey: [k] });
};
type Err = { msg: string; field?: string } | null;
const errOf = (e: unknown): Err => { const ae = e as ApiError; return { msg: ae.message, field: ae.field }; };
/** Form-group class: marks the field the error is about (original markFieldError). */
const fgc = (err: Err, k: string) => 'fg' + (err?.field === k ? ' bad' : '');
type StageOrder = { id: string; status: string; itemCode: string; rmIssued: boolean; waitingOnRm?: boolean };

/** The button(s) for a stage's next step: Start, Update (complete), Send to vendor, Receive back.
 *  Every save carries the stage version that was loaded; if someone else moved the stage on meanwhile, the save is refused. */
export type StartBlock = { code: 'waiting_on_rm' | 'no_bom'; reason: string } | null;

export function StageButtons({ stage, order, canPlan, onDialog, startBlock }: { stage: OrderStage; order: StageOrder; canPlan: boolean; onDialog?: (open: boolean) => void; startBlock?: StartBlock }) {
  const toast = useToast(); const qc = useQueryClient(); const { can } = useAuth(); const nav = useNavigate();
  const [open, setOpen] = useState<'complete' | 'send' | 'receive' | 'start' | 'rm' | null>(null);
  const [shortMsg, setShortMsg] = useState('');
  const [lastOp, setLastOp] = useState<string | null>(null);
  // Lets the screen pause its background refresh while a window is open, so the row (and this window) stay put.
  useEffect(() => { onDialog?.(!!open); return () => { if (open) onDialog?.(false); }; }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = useMutation({
    mutationFn: ({ operatorId, version }: { operatorId: string | null; version: number }) => api(`/order-stages/${stage.id}/start`, { method: 'POST', body: { version, operatorId } }),
    onSuccess: () => { refreshAll(qc); setOpen(null); toast(`${stage.name} started for ${order.id}.`); },
    onError: (e) => {
      const ae = e as ApiError;
      if (ae.code === 'rm_shortfall') { setShortMsg(ae.message); setOpen('rm'); return; }
      if (open !== 'start') { if (ae.code === 'stale') refreshAll(qc); toast(ae.message, 'warn'); }
    },
  });
  // After the RM decision the first stage may have changed (Start partial cuts its quantity), so start with its new version.
  const startAfterRm = async () => {
    const d = await api<OrderDetail>(`/orders/${order.id}`);
    const fresh = d.stages.find((x) => x.id === stage.id);
    if (fresh && fresh.status === 'Pending') start.mutate({ operatorId: lastOp, version: fresh.version });
  };
  if (order.status === 'on_hold' || order.status === 'cancelled') return <span style={{ fontSize: 11, color: '#A32D2D' }}>{order.status === 'on_hold' ? 'On hold' : 'Cancelled'}</span>;
  // 15 Dec: an order that cannot start yet (waiting on RM, or no BOM) shows Start greyed out with the reason.
  if (startBlock && stage.status === 'Pending') return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxWidth: 230 }}>
      <button className="btn primary sm" disabled aria-label={`Start ${order.id} (blocked)`} title={startBlock.reason} style={{ alignSelf: 'flex-start' }}><i className="ti ti-player-play" /> Start</button>
      <span className="start-block" style={{ fontSize: 11, color: startBlock.code === 'no_bom' ? '#A32D2D' : '#854F0B' }}>{startBlock.reason}
        {startBlock.code === 'no_bom' && canPlan && <> <a href="#" onClick={(e) => { e.preventDefault(); nav('/products'); }} style={{ color: 'var(--info)' }}>Open Product data</a></>}</span>
    </div>
  );
  if (order.waitingOnRm || order.status === 'awaiting_rm') return <span style={{ fontSize: 11, color: '#854F0B' }}>Awaiting raw material</span>;
  if (stage.qcStatus === 'awaiting') return <span style={{ fontSize: 11, color: '#534AB7' }}>Waiting for QC</span>;
  const canSend = canPlan || can('procurement'), canReceive = canPlan || can('inward');
  return (
    <>
      {stage.type === 'inhouse' && stage.status === 'Pending' && <button className="btn primary sm" disabled={start.isPending || stage.qtyIn <= 0}
        onClick={() => (canPlan ? setOpen('start') : start.mutate({ operatorId: null, version: stage.version }))}><i className="ti ti-player-play" /> Start</button>}
      {stage.type === 'inhouse' && stage.status === 'In Progress' && <button className="btn primary sm" onClick={() => setOpen('complete')}><i className="ti ti-circle-check" /> Update</button>}
      {stage.type === 'outsourced' && stage.status === 'Pending' && canSend && <button className="btn sm" disabled={stage.qtyIn <= 0} onClick={() => setOpen('send')}><i className="ti ti-truck" /> Send to vendor</button>}
      {stage.type === 'outsourced' && stage.status === 'In Progress' && canReceive && <button className="btn sm" onClick={() => setOpen('receive')}><i className="ti ti-package-import" /> Receive back</button>}
      {open === 'start' && <StartStage stage={stage} orderId={order.id} busy={start.isPending} err={start.error && (start.error as ApiError).code !== 'rm_shortfall' ? errOf(start.error) : null}
        onClose={() => { if ((start.error as ApiError | null)?.code === 'stale') refreshAll(qc); start.reset(); setOpen(null); }} onStart={(op) => { setLastOp(op); start.mutate({ operatorId: op, version: stage.version }); }} />}
      {open === 'complete' && <CompleteStage stage={stage} orderId={order.id} onClose={() => setOpen(null)} />}
      {open === 'send' && <SendToVendor stage={stage} orderId={order.id} onClose={() => setOpen(null)} />}
      {open === 'receive' && <ReceiveBack stage={stage} orderId={order.id} onClose={() => setOpen(null)} />}
      {open === 'rm' && <StartProduction orderId={order.id} itemCode={order.itemCode} message={shortMsg} onClose={() => setOpen(null)} after={() => void startAfterRm()} />}
    </>
  );
}

function Shell({ title, sub, err, children, onClose }: { title: string; sub: string; err: Err | string; children: React.ReactNode; onClose: () => void }) {
  const msg = typeof err === 'string' ? err : err?.msg;
  const qc = useQueryClient();
  // After "someone else changed this stage" the window stays open with the message; closing it reloads the lists.
  const close = () => { if (msg?.startsWith('Someone else changed')) refreshAll(qc); onClose(); };
  return (
    <div className="modal-bg open" role="dialog" aria-label={title}>
      <div className="modal">
        <div className="mh"><div><span className="mt">{title}</span><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>{sub}</div></div><button className="xb" onClick={close}>✕</button></div>
        {msg && <div className="serr show" role="alert">{msg}</div>}
        {children}
      </div>
    </div>
  );
}

/** Planner starting a stage for the shop floor: who is doing the work (original "Select operator…"). */
function StartStage({ stage, orderId, busy, err, onClose, onStart }: { stage: OrderStage; orderId: string; busy: boolean; err: Err; onClose: () => void; onStart: (operatorId: string | null) => void }) {
  const ops = useQuery({ queryKey: ['operators', stage.name], queryFn: () => api<{ qualified: boolean; staff: { id: string; name: string }[] }>(`/production-queue/operators?stage=${encodeURIComponent(stage.name)}`) });
  const [op, setOp] = useState('');
  const [local, setLocal] = useState<Err>(null);
  const shown = local ?? err;
  const list = ops.data?.staff ?? [];
  return (
    <Shell title="Start stage" sub={`${orderId} · ${stage.name} · ${stage.qtyIn} to process`} err={shown} onClose={onClose}>
      <div className={fgc(shown, 'operatorId')}><label>Operator <span style={{ fontWeight: 400, color: '#888' }}>(optional)</span></label>
        <select aria-label="Operator" value={op} onChange={(e) => setOp(e.target.value)}>
          <option value="">{list.length ? 'Not specified' : 'No production staff — recorded under your name'}</option>
          {list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <div style={{ fontSize: 11, color: '#888', marginTop: 4 }}>{ops.isLoading ? 'Loading staff…' : ops.data?.qualified ? `${list.length} staff qualified for this stage` : list.length ? 'No staff specifically tagged for this stage — showing all production staff' : ''}</div>
      </div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || ops.isLoading} onClick={() => { setLocal(null); onStart(op || null); }}><i className="ti ti-player-play" /> Start</button></div>
    </Shell>
  );
}

export function CompleteStage({ stage, orderId, onClose }: { stage: OrderStage; orderId: string; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ good: String(stage.qtyIn), rejected: '0', rework: '0', reason: '', notes: '' });
  const [err, setErr] = useState<Err>(null);
  const n = (v: string) => Math.max(0, Number(v) || 0);
  const total = n(f.good) + n(f.rejected) + n(f.rework);
  const go = useMutation({
    mutationFn: () => api(`/order-stages/${stage.id}/complete`, { method: 'POST', body: { version: stage.version, good: f.good === '' ? '' : Number(f.good), rejected: n(f.rejected), rework: n(f.rework), reason: f.reason, notes: f.notes } }),
    onSuccess: () => { refreshAll(qc); toast(`${stage.name} completed: ${n(f.good)} good${n(f.rejected) ? `, ${n(f.rejected)} rejected` : ''}${n(f.rework) ? `, ${n(f.rework)} for rework` : ''}.`); onClose(); },
    onError: (e) => setErr(errOf(e)),
  });
  const submit = () => {
    setErr(null);
    if (f.good === '') return setErr({ msg: 'Enter the good quantity.', field: 'good' });
    if (total !== stage.qtyIn) return setErr({ msg: `Good + rejected + rework must equal the ${stage.qtyIn} that reached this stage (now ${total}).`, field: 'good' });
    if (n(f.rejected) > 0 && !f.reason.trim()) return setErr({ msg: 'Enter the reason for the rejected quantity.', field: 'reason' });
    go.mutate();
  };
  return (
    <Shell title="Update stage" sub={`${orderId} · ${stage.name} · ${stage.qtyIn} reached this stage`} err={err} onClose={onClose}>
      <div style={{ background: '#F8F8FA', borderRadius: 9, padding: '9px 12px', fontSize: 12, marginBottom: '.85rem' }}>Mark the stage completed with how many came out good. Rejected pieces are scrapped; rework waits for a QC decision.{stage.qcAfter && <><br /><strong>QC checkpoint after this stage</strong> — the good quantity waits for inspection.</>}</div>
      <div className="fr3">
        <div className={fgc(err, 'good')}><label>Good</label><input aria-label="Good qty" type="number" min="0" value={f.good} onChange={(e) => setF({ ...f, good: e.target.value })} /></div>
        <div className={fgc(err, 'rejected')}><label>Rejected</label><input aria-label="Rejected qty" type="number" min="0" value={f.rejected} onChange={(e) => setF({ ...f, rejected: e.target.value })} /></div>
        <div className={fgc(err, 'rework')}><label>Rework</label><input aria-label="Rework qty" type="number" min="0" value={f.rework} onChange={(e) => setF({ ...f, rework: e.target.value })} /></div>
      </div>
      <div style={{ fontSize: 11, color: total === stage.qtyIn ? '#3B6D11' : '#A32D2D', marginTop: -6, marginBottom: 10 }}>Total {total} of {stage.qtyIn}</div>
      {n(f.rejected) + n(f.rework) > 0 && <div className={fgc(err, 'reason')}><label>Reason {n(f.rejected) > 0 && <span className="req">*</span>}</label><input aria-label="Reason" placeholder="e.g. Dimension out of tolerance" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>}
      <div className="fg"><label>Notes</label><input aria-label="Notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={() => { if (err?.msg.startsWith('Someone else changed')) refreshAll(qc); onClose(); }}>Cancel</button><button className="btn primary" disabled={go.isPending} onClick={submit}><i className="ti ti-circle-check" /> Mark completed</button></div>
    </Shell>
  );
}

function SendToVendor({ stage, orderId, onClose }: { stage: OrderStage; orderId: string; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ challanNo: '', expectedReturn: stage.expectedReturn ?? '', notes: '' });
  const [err, setErr] = useState<Err>(null);
  const go = useMutation({
    mutationFn: () => api(`/order-stages/${stage.id}/send`, { method: 'POST', body: { ...f, version: stage.version } }),
    onSuccess: () => { refreshAll(qc); toast(`${stage.qtyIn} sent to ${stage.vendor} on challan ${f.challanNo}.`); onClose(); },
    onError: (e) => setErr(errOf(e)),
  });
  const submit = () => {
    setErr(null);
    if (!f.challanNo.trim()) return setErr({ msg: 'Enter the job-work challan number sent with the material.', field: 'challanNo' });
    if (!f.expectedReturn) return setErr({ msg: 'Enter expected return date.', field: 'expectedReturn' });
    go.mutate();
  };
  return (
    <Shell title="Send to vendor" sub={`${orderId} · ${stage.name} · ${stage.qtyIn} to ${stage.vendor ?? 'vendor'}`} err={err} onClose={onClose}>
      <div className="fr2">
        <div className={fgc(err, 'challanNo')}><label>Job-work challan no. <span className="req">*</span></label><input aria-label="Challan no" value={f.challanNo} onChange={(e) => setF({ ...f, challanNo: e.target.value })} /></div>
        <div className={fgc(err, 'expectedReturn')}><label>Expected return <span className="req">*</span></label><input aria-label="Expected return" type="date" value={f.expectedReturn} onChange={(e) => setF({ ...f, expectedReturn: e.target.value })} /></div>
      </div>
      <div className="fg"><label>Notes</label><input aria-label="Notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={() => { if (err?.msg.startsWith('Someone else changed')) refreshAll(qc); onClose(); }}>Cancel</button><button className="btn primary" disabled={go.isPending} onClick={submit}><i className="ti ti-truck" /> Send</button></div>
    </Shell>
  );
}

function ReceiveBack({ stage, orderId, onClose }: { stage: OrderStage; orderId: string; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ qty: String(stage.qtyIn), returnChallan: '', notes: '' });
  const [err, setErr] = useState<Err>(null);
  const go = useMutation({
    mutationFn: () => api(`/order-stages/${stage.id}/receive`, { method: 'POST', body: { ...f, version: stage.version } }),
    onSuccess: () => { refreshAll(qc); toast(`${f.qty} received back from ${stage.vendor} — waiting for QC.`); onClose(); },
    onError: (e) => setErr(errOf(e)),
  });
  return (
    <Shell title="Receive back from vendor" sub={`${orderId} · ${stage.name} · ${stage.qtyIn} sent on challan ${stage.challanNo ?? '—'}`} err={err} onClose={onClose}>
      <div className="fr2">
        <div className={fgc(err, 'qty')}><label>Quantity received <span className="req">*</span></label><input aria-label="Qty received" type="number" min="0" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></div>
        <div className="fg"><label>Vendor's challan no.</label><input aria-label="Return challan" value={f.returnChallan} onChange={(e) => setF({ ...f, returnChallan: e.target.value })} /></div>
      </div>
      <div style={{ fontSize: 11, color: '#888', marginBottom: 10 }}>Work coming back from a vendor is always inspected by QC before it moves on.</div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={() => { if (err?.msg.startsWith('Someone else changed')) refreshAll(qc); onClose(); }}>Cancel</button><button className="btn primary" disabled={go.isPending} onClick={() => { setErr(null); if (!(Number(f.qty) > 0)) { setErr({ msg: 'Enter the quantity received back.', field: 'qty' }); return; } go.mutate(); }}><i className="ti ti-package-import" /> Receive</button></div>
    </Shell>
  );
}

/** Production start when the raw material is short: Hold, Start partial (linked order for the rest) or Override. */
export function StartProduction({ orderId, itemCode, message, onClose, after }: { orderId: string; itemCode: string; message?: string; onClose: () => void; after?: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [mode, setMode] = useState<'hold' | 'partial' | 'override' | ''>('');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState(message ?? '');
  const go = useMutation({
    mutationFn: () => api<{ mode: string; linked_order?: string | null }>(`/orders/${orderId}/start`, { method: 'POST', body: { mode, reason } }),
    onSuccess: (r) => {
      refreshAll(qc);
      toast(r.mode === 'hold' ? `${orderId} put on hold until RM arrives.` : r.mode === 'partial' ? `Started partial — the rest moved to ${r.linked_order} (waiting on RM).` : 'Production started with the RM shortfall overridden.');
      onClose(); if (r.mode !== 'hold') after?.();
    },
    onError: (e) => { const ae = e as ApiError; if (ae.code === 'rm_shortfall') setMsg(ae.message); else setErr(ae.message); },
  });
  const probe = useMutation({ mutationFn: () => api(`/orders/${orderId}/start`, { method: 'POST', body: { mode: 'normal' } }), onSuccess: () => { refreshAll(qc); toast(`Raw material issued for ${orderId}.`); onClose(); after?.(); }, onError: (e) => { const ae = e as ApiError; if (ae.code === 'rm_shortfall') setMsg(ae.message); else setErr(ae.message); } });
  // Opened without a shortage message (from the order window): try a normal start first.
  useEffect(() => { if (!message) probe.mutate(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const card = (m: typeof mode, t: string, d: string) => <div role="radio" aria-checked={mode === m} onClick={() => setMode(m)} style={{ flex: 1, border: `2px solid ${mode === m ? 'var(--accent)' : '#E5E5EA'}`, background: mode === m ? 'var(--accent-soft)' : '#fff', borderRadius: 10, padding: 10, cursor: 'pointer' }}><div style={{ fontSize: 12, fontWeight: 700 }}>{t}</div><div style={{ fontSize: 10.5, color: '#888', marginTop: 2 }}>{d}</div></div>;
  return (
    <Shell title="Start production" sub={`${orderId} · ${itemCode}`} err={err} onClose={onClose}>
      {!msg ? <div className="empty">Checking raw material…</div> : <>
        <div style={{ background: '#FFF3E0', border: '1px solid #F5C89A', borderRadius: 8, padding: '9px 12px', fontSize: 12, marginBottom: 12 }}><i className="ti ti-alert-triangle" /> {msg}</div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          {card('hold', 'Hold order', 'Wait for RM; nothing is issued')}
          {card('partial', 'Start partial', 'Start what stock supports; the rest becomes a linked order')}
          {card('override', 'Override', 'Commit the full quantity; RM orders raised for the gap')}
        </div>
        {(mode === 'override' || mode === 'hold') && <div className="fg"><label>Reason <span className="req">*</span></label><input aria-label="Start reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={mode === 'hold' ? 'e.g. Waiting for EN8 bars from Bharat Steels' : 'e.g. Bars arriving tomorrow morning'} /></div>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!mode || go.isPending} onClick={() => { setErr(''); if ((mode === 'override' || mode === 'hold') && !reason.trim()) { setErr('Enter the reason.'); return; } go.mutate(); }}>Confirm</button></div>
      </>}
    </Shell>
  );
}
