import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../../lib/toast';
import type { OrderStage } from './types';

const refreshAll = (qc: ReturnType<typeof useQueryClient>) => {
  for (const k of ['orders', 'order', 'production-queue', 'sale-orders']) void qc.invalidateQueries({ queryKey: [k] });
};

/** The button(s) for a stage's next step: Start, Update (complete), Send to vendor, Receive back. */
export function StageButtons({ stage, order, canPlan }: { stage: OrderStage; order: { id: string; status: string; itemCode: string; rmIssued: boolean }; canPlan: boolean }) {
  const toast = useToast(); const qc = useQueryClient();
  const [open, setOpen] = useState<'complete' | 'send' | 'receive' | 'start' | null>(null);
  const [shortMsg, setShortMsg] = useState('');
  const start = useMutation({
    mutationFn: () => api(`/order-stages/${stage.id}/start`, { method: 'POST' }),
    onSuccess: () => { refreshAll(qc); toast(`${stage.name} started for ${order.id}.`); },
    onError: (e) => { const ae = e as ApiError; if (ae.code === 'rm_shortfall') { setShortMsg(ae.message); setOpen('start'); } else toast(ae.message, 'warn'); },
  });
  if (order.status === 'on_hold' || order.status === 'cancelled') return <span style={{ fontSize: 11, color: '#A32D2D' }}>{order.status === 'on_hold' ? 'On hold' : 'Cancelled'}</span>;
  if (stage.qcStatus === 'awaiting') return <span style={{ fontSize: 11, color: '#534AB7' }}>Waiting for QC</span>;
  return (
    <>
      {stage.type === 'inhouse' && stage.status === 'Pending' && <button className="btn primary sm" disabled={start.isPending || stage.qtyIn <= 0} onClick={() => start.mutate()}><i className="ti ti-player-play" /> Start</button>}
      {stage.type === 'inhouse' && stage.status === 'In Progress' && <button className="btn primary sm" onClick={() => setOpen('complete')}><i className="ti ti-circle-check" /> Update</button>}
      {stage.type === 'outsourced' && stage.status === 'Pending' && canPlan && <button className="btn sm" disabled={stage.qtyIn <= 0} onClick={() => setOpen('send')}><i className="ti ti-truck" /> Send to vendor</button>}
      {stage.type === 'outsourced' && stage.status === 'In Progress' && canPlan && <button className="btn sm" onClick={() => setOpen('receive')}><i className="ti ti-package-import" /> Receive back</button>}
      {open === 'complete' && <CompleteStage stage={stage} orderId={order.id} onClose={() => setOpen(null)} />}
      {open === 'send' && <SendToVendor stage={stage} orderId={order.id} onClose={() => setOpen(null)} />}
      {open === 'receive' && <ReceiveBack stage={stage} orderId={order.id} onClose={() => setOpen(null)} />}
      {open === 'start' && <StartProduction orderId={order.id} itemCode={order.itemCode} message={shortMsg} onClose={() => setOpen(null)} after={() => start.mutate()} />}
    </>
  );
}

function Shell({ title, sub, err, children, onClose }: { title: string; sub: string; err: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="modal-bg open" role="dialog" aria-label={title}>
      <div className="modal">
        <div className="mh"><div><span className="mt">{title}</span><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>{sub}</div></div><button className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err}</div>}
        {children}
      </div>
    </div>
  );
}

export function CompleteStage({ stage, orderId, onClose }: { stage: OrderStage; orderId: string; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ good: String(stage.qtyIn), rejected: '0', rework: '0', reason: '', notes: '' });
  const [err, setErr] = useState('');
  const n = (v: string) => Math.max(0, Number(v) || 0);
  const total = n(f.good) + n(f.rejected) + n(f.rework);
  const go = useMutation({
    mutationFn: () => api(`/order-stages/${stage.id}/complete`, { method: 'POST', body: { good: n(f.good), rejected: n(f.rejected), rework: n(f.rework), reason: f.reason, notes: f.notes } }),
    onSuccess: () => { refreshAll(qc); toast(`${stage.name} completed: ${n(f.good)} good${n(f.rejected) ? `, ${n(f.rejected)} rejected` : ''}${n(f.rework) ? `, ${n(f.rework)} for rework` : ''}.`); onClose(); },
    onError: (e) => setErr((e as Error).message),
  });
  const submit = () => {
    setErr('');
    if (total !== stage.qtyIn) return setErr(`Good + rejected + rework must equal the ${stage.qtyIn} that reached this stage (now ${total}).`);
    if (n(f.rejected) > 0 && !f.reason.trim()) return setErr('Enter the reason for the rejected quantity.');
    go.mutate();
  };
  return (
    <Shell title="Update stage" sub={`${orderId} · ${stage.name} · ${stage.qtyIn} reached this stage`} err={err} onClose={onClose}>
      <div style={{ background: '#F8F8FA', borderRadius: 9, padding: '9px 12px', fontSize: 12, marginBottom: '.85rem' }}>Mark the stage completed with how many came out good. Rejected pieces are scrapped; rework waits for a QC decision.{stage.qcAfter && <><br /><strong>QC checkpoint after this stage</strong> — the good quantity waits for inspection.</>}</div>
      <div className="fr3">
        <div className="fg"><label>Good</label><input aria-label="Good qty" type="number" min="0" value={f.good} onChange={(e) => setF({ ...f, good: e.target.value })} /></div>
        <div className="fg"><label>Rejected</label><input aria-label="Rejected qty" type="number" min="0" value={f.rejected} onChange={(e) => setF({ ...f, rejected: e.target.value })} /></div>
        <div className="fg"><label>Rework</label><input aria-label="Rework qty" type="number" min="0" value={f.rework} onChange={(e) => setF({ ...f, rework: e.target.value })} /></div>
      </div>
      <div style={{ fontSize: 11, color: total === stage.qtyIn ? '#3B6D11' : '#A32D2D', marginTop: -6, marginBottom: 10 }}>Total {total} of {stage.qtyIn}</div>
      {n(f.rejected) + n(f.rework) > 0 && <div className="fg"><label>Reason {n(f.rejected) > 0 && <span className="req">*</span>}</label><input aria-label="Reason" placeholder="e.g. Dimension out of tolerance" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>}
      <div className="fg"><label>Notes</label><input aria-label="Notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={go.isPending} onClick={submit}><i className="ti ti-circle-check" /> Mark completed</button></div>
    </Shell>
  );
}

function SendToVendor({ stage, orderId, onClose }: { stage: OrderStage; orderId: string; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ challanNo: '', expectedReturn: stage.expectedReturn ?? '', notes: '' });
  const [err, setErr] = useState('');
  const go = useMutation({
    mutationFn: () => api(`/order-stages/${stage.id}/send`, { method: 'POST', body: f }),
    onSuccess: () => { refreshAll(qc); toast(`${stage.qtyIn} sent to ${stage.vendor} on challan ${f.challanNo}.`); onClose(); },
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <Shell title="Send to vendor" sub={`${orderId} · ${stage.name} · ${stage.qtyIn} to ${stage.vendor ?? 'vendor'}`} err={err} onClose={onClose}>
      <div className="fr2">
        <div className="fg"><label>Job-work challan no. <span className="req">*</span></label><input aria-label="Challan no" value={f.challanNo} onChange={(e) => setF({ ...f, challanNo: e.target.value })} /></div>
        <div className="fg"><label>Expected return <span className="req">*</span></label><input aria-label="Expected return" type="date" value={f.expectedReturn} onChange={(e) => setF({ ...f, expectedReturn: e.target.value })} /></div>
      </div>
      <div className="fg"><label>Notes</label><input aria-label="Notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={go.isPending} onClick={() => { setErr(''); if (!f.challanNo.trim()) { setErr('Enter the job-work challan number sent with the material.'); return; } go.mutate(); }}><i className="ti ti-truck" /> Send</button></div>
    </Shell>
  );
}

function ReceiveBack({ stage, orderId, onClose }: { stage: OrderStage; orderId: string; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ qty: String(stage.qtyIn), returnChallan: '', notes: '' });
  const [err, setErr] = useState('');
  const go = useMutation({
    mutationFn: () => api(`/order-stages/${stage.id}/receive`, { method: 'POST', body: f }),
    onSuccess: () => { refreshAll(qc); toast(`${f.qty} received back from ${stage.vendor} — waiting for QC.`); onClose(); },
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <Shell title="Receive back from vendor" sub={`${orderId} · ${stage.name} · ${stage.qtyIn} sent on challan ${stage.challanNo ?? '—'}`} err={err} onClose={onClose}>
      <div className="fr2">
        <div className="fg"><label>Quantity received <span className="req">*</span></label><input aria-label="Qty received" type="number" min="0" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></div>
        <div className="fg"><label>Vendor's challan no.</label><input aria-label="Return challan" value={f.returnChallan} onChange={(e) => setF({ ...f, returnChallan: e.target.value })} /></div>
      </div>
      <div style={{ fontSize: 11, color: '#888', marginBottom: 10 }}>Work coming back from a vendor is always inspected by QC before it moves on.</div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={go.isPending} onClick={() => go.mutate()}><i className="ti ti-package-import" /> Receive</button></div>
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
