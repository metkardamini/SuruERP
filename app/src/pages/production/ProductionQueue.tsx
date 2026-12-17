import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../lib/toast';
import { type QueueRow, fmtD, stageState } from './types';
import { StageButtons } from './StageActions';
import { OrderWindow } from './ProductionDashboard';

/** Due-date colour as in the original (dotColor): late red, within 14 days amber, else green. */
export const dueColor = (due: string | null) => {
  if (!due) return '#888';
  const days = Math.round((Date.parse(due) - Date.parse(new Date().toISOString().slice(0, 10))) / 86_400_000);
  return days < 0 ? '#A32D2D' : days <= 14 ? '#854F0B' : '#3B6D11';
};

// Production queue — the next stage of every order, per stage. Production staff see only the stages assigned to them.
// Order: the planners' own order where they set one, otherwise express first, then due date. Orders waiting on raw
// material are not listed until procurement confirms the RM (BR-MFG-016); they are on the dashboard.
export function ProductionQueue() {
  const { me } = useAuth(); const toast = useToast(); const qc = useQueryClient();
  const [dialogs, setDialogs] = useState(0);
  const onDialog = useCallback((open: boolean) => setDialogs((n) => Math.max(0, n + (open ? 1 : -1))), []);
  // No background refresh while a stage window is open: the row would vanish under the person working in it.
  const q = useQuery({ queryKey: ['production-queue'], queryFn: () => api<QueueRow[]>('/production-queue'), refetchInterval: dialogs ? false : 60_000, refetchOnWindowFocus: !dialogs });
  const [openId, setOpenId] = useState<string | null>(null);
  const [stageF, setStageF] = useState('');
  const planner = ['admin', 'prodmgr', 'ppc'].includes(me?.staff.role ?? '');
  const all = q.data ?? [];
  const stageNames = [...new Set(all.map((r) => r.stage.name))].sort();
  const rows = all.filter((r) => !stageF || r.stage.name === stageF);
  const refresh = () => { for (const k of ['production-queue', 'orders', 'order']) void qc.invalidateQueries({ queryKey: [k] }); };
  const move = useMutation({
    mutationFn: (orderIds: string[]) => api('/production-queue/priority', { method: 'POST', body: { orderIds } }),
    onSuccess: () => { refresh(); toast('Queue order saved.'); },
    onError: (e) => { toast((e as Error).message, 'warn'); refresh(); },
  });
  const resume = useMutation({
    mutationFn: (id: string) => api<{ status: string }>(`/orders/${id}/resume`, { method: 'POST', body: {} }),
    onSuccess: (_r, id) => { refresh(); toast(`${id} resumed.`); },
    onError: (e) => toast((e as Error).message, 'warn'),
  });
  // Moving a row swaps it with its neighbour in the visible list; the whole queue's order is saved.
  const shift = (i: number, dir: -1 | 1) => {
    const a = rows[i], b = rows[i + dir]; if (!a || !b) return;
    const ids = all.map((r) => r.order.id);
    const ia = ids.indexOf(a.order.id), ib = ids.indexOf(b.order.id);
    [ids[ia], ids[ib]] = [ids[ib], ids[ia]];
    move.mutate(ids);
  };
  const chip = (v: string, label: string, n: number) => <button key={v || 'all'} className={'ord-pill' + (stageF === v ? ' on' : '')} onClick={() => setStageF(v)}>{label} ({n})</button>;
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 700 }}>Production queue</div>
          <div style={{ fontSize: 12, color: '#888', marginTop: 2 }}>What to work on next{planner ? ' — use the arrows to set the order the shop floor sees' : ''}. Express first, then due date.{!planner && me?.staff.stages.length ? ` Your stages: ${me.staff.stages.join(', ')}.` : ''}</div>
        </div>
      </div>
      {stageNames.length > 0 && (
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 14 }}>
          <div aria-label="Stage filter" style={{ display: 'inline-flex', flexWrap: 'wrap', border: '1px solid #E5E5EA', borderRadius: 8, overflow: 'hidden', background: '#fff' }}>
            {chip('', planner ? 'All stages' : 'All my stages', all.length)}
            {stageNames.map((n) => chip(n, n, all.filter((r) => r.stage.name === n).length))}
          </div>
        </div>
      )}
      {q.error && <div className="serr show" role="alert">{(q.error as Error).message}</div>}
      <div className="panel">
        <table className="tbl" id="prodq-table">
          <thead><tr><th style={{ width: planner ? 54 : 10 }} /><th style={{ width: 36 }}>#</th><th>Item</th><th style={{ width: 90 }}>Qty</th><th style={{ width: 90 }}>Due</th><th style={{ width: 190 }}>Status</th><th style={{ width: 200 }}>Action</th></tr></thead>
          <tbody>
            {q.isLoading && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
            {!q.isLoading && !rows.length && <tr><td colSpan={7} className="empty">{all.length ? 'Nothing at this stage.' : 'Nothing queued for production — accepted orders with manufacturing left to do will show up here.'}</td></tr>}
            {rows.map((r, i) => {
              const held = r.order.status === 'on_hold';
              const due = r.order.deliveryDate ?? r.order.dueDate;
              return (
                <tr key={r.stage.id} className="pq-row" style={{ background: held ? '#FDF3F3' : r.order.express ? 'var(--accent-soft)' : undefined }}>
                  <td>{planner && <div style={{ display: 'flex', gap: 2 }}>
                    <button className="btn sm" aria-label={`Move ${r.order.id} up`} title="Move up" disabled={i === 0 || move.isPending} onClick={() => shift(i, -1)} style={{ padding: '2px 5px' }}><i className="ti ti-chevron-up" /></button>
                    <button className="btn sm" aria-label={`Move ${r.order.id} down`} title="Move down" disabled={i === rows.length - 1 || move.isPending} onClick={() => shift(i, 1)} style={{ padding: '2px 5px' }}><i className="ti ti-chevron-down" /></button></div>}</td>
                  <td><span className="badge dark" style={{ fontSize: 11 }}>{r.pos}</span></td>
                  <td><div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}><span className="mono" style={{ fontWeight: 700, fontSize: 12.5 }}>{r.order.itemCode}</span>{r.order.express && <span className="badge amber"><i className="ti ti-bolt" /> Express</span>}</div>
                    <div style={{ fontSize: 11, color: '#888' }}><a href="#" onClick={(e) => { e.preventDefault(); setOpenId(r.order.id); }} className="mono" style={{ color: 'var(--info)' }}>{r.order.id}</a> · {r.order.customer} · {r.order.description} · stage {r.stage.seq}/{r.stageCount}: <strong style={{ color: '#1C1C1E' }}>{r.stage.name}</strong>{r.stage.vendor ? ` (${r.stage.vendor})` : ''}</div></td>
                  <td style={{ fontSize: 12.5 }}><span style={{ fontWeight: 600 }}>{r.stage.qtyIn}</span> {r.order.unit}</td>
                  <td style={{ fontSize: 11, fontWeight: 600, color: dueColor(due) }}>{fmtD(due)}</td>
                  <td style={{ fontSize: 11 }}>{held ? <span style={{ color: '#A32D2D', fontWeight: 700 }}>On hold — {r.order.holdReason || 'no reason given'}</span>
                    : <>{stageState(r.stage)}{r.stage.operator ? <div style={{ color: '#888' }}>Operator: {r.stage.operator}</div> : null}{r.order.daysInStage ? <div style={{ color: '#888' }}>{r.order.daysInStage} day{r.order.daysInStage > 1 ? 's' : ''} at this stage</div> : null}</>}</td>
                  <td><div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {held ? (planner ? <button className="btn sm" disabled={resume.isPending} onClick={() => resume.mutate(r.order.id)} title="Resume this order to clear the hold">Resume</button> : <span style={{ fontSize: 11, color: '#A32D2D' }}>PPC must resume it</span>)
                      : <StageButtons stage={r.stage} order={r.order} canPlan={planner} onDialog={onDialog} startBlock={r.startBlock} />}
                  </div></td>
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
