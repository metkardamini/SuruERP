import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useAuth } from '../../auth/AuthContext';
import { type QueueRow, STATUS_LABEL, fmtD, stageState } from './types';
import { StageButtons } from './StageActions';
import { OrderWindow } from './ProductionDashboard';

// Production queue — what to work on next across every accepted order: express first, then due date.
// Production staff see only the stages assigned to them.
export function ProductionQueue() {
  const { me } = useAuth();
  const q = useQuery({ queryKey: ['production-queue'], queryFn: () => api<QueueRow[]>('/production-queue'), refetchInterval: 60_000 });
  const [openId, setOpenId] = useState<string | null>(null);
  const planner = ['admin', 'prodmgr', 'ppc'].includes(me?.staff.role ?? '');
  const rows = q.data ?? [];
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 700 }}>Production queue</div>
          <div style={{ fontSize: 12, color: '#888', marginTop: 2 }}>What to work on next, across every accepted order — sorted by express flag, then due date.{!planner && me?.staff.stages.length ? ` Your stages: ${me.staff.stages.join(', ')}.` : ''}</div>
        </div>
      </div>
      {q.error && <div className="serr show" role="alert">{(q.error as Error).message}</div>}
      <div className="panel">
        <table className="tbl" id="prodq-table">
          <thead><tr><th style={{ width: 30 }} /><th style={{ width: 36 }}>#</th><th>Item</th><th style={{ width: 90 }}>Qty</th><th style={{ width: 90 }}>Due</th><th style={{ width: 190 }}>Status</th><th style={{ width: 200 }}>Action</th></tr></thead>
          <tbody>
            {q.isLoading && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
            {!q.isLoading && !rows.length && <tr><td colSpan={7} className="empty">Nothing queued for production.</td></tr>}
            {rows.map((r, i) => {
              const late = !!(r.order.deliveryDate ?? r.order.dueDate) && new Date((r.order.deliveryDate ?? r.order.dueDate)!) < new Date();
              return (
                <tr key={r.stage.id}>
                  <td>{r.order.express && <i className="ti ti-bolt" title="Express" style={{ color: '#A32D2D' }} />}</td>
                  <td style={{ color: '#888', fontWeight: 600 }}>{i + 1}</td>
                  <td><div style={{ fontWeight: 700, fontSize: 12.5 }}><span className="mono">{r.order.itemCode}</span> · {r.order.description}</div>
                    <div style={{ fontSize: 11, color: '#888' }}><a href="#" onClick={(e) => { e.preventDefault(); setOpenId(r.order.id); }} className="mono" style={{ color: 'var(--info)' }}>{r.order.id}</a> · {r.order.customer} · stage {r.stage.seq}/{r.stageCount}: <strong style={{ color: '#1C1C1E' }}>{r.stage.name}</strong>{r.stage.vendor ? ` (${r.stage.vendor})` : ''}</div></td>
                  <td style={{ fontSize: 12.5, fontWeight: 600 }}>{r.stage.qtyIn} {r.order.unit}</td>
                  <td style={{ fontSize: 12, color: late ? '#A32D2D' : undefined }}>{fmtD(r.order.deliveryDate ?? r.order.dueDate)}</td>
                  <td style={{ fontSize: 12 }}>{r.order.status === 'on_hold' ? <span style={{ color: '#A32D2D' }}>On hold</span> : r.order.waitingOnRm ? <span style={{ color: '#854F0B' }}>Waiting on RM</span> : stageState(r.stage)}<div style={{ fontSize: 10.5, color: '#888' }}>{STATUS_LABEL[r.order.status]}</div></td>
                  <td><div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}><StageButtons stage={r.stage} order={r.order} canPlan={planner} /></div></td>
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
