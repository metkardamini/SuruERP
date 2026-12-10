import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileDrop, FileList } from '../../components/Files';
import { api } from '../../lib/api';
import type { FileRef } from '../../lib/api';
import { useToast } from '../../lib/toast';

type QueueItem = {
  checkpoint: 'stage' | 'outsourced_return' | 'final' | 'fg_release' | 'rm_lot' | 'fg_batch'; subjectId: string; title: string; orderId: string | null; itemCode: string; description: string;
  customer: string | null; qty: number; unit: string; vendor: string | null; heatNo?: string; grnRef?: string; tcPending?: boolean; since: string | null; canRework: boolean;
};
type History = { id: string; at: string; checkpoint: string; orderId: string | null; rmLotId: string | null; inspected: number; passed: number; failed: number; result: string; reason: string; disposition: string | null; inspector: string };
const KIND: Record<string, { label: string; style: React.CSSProperties }> = {
  stage: { label: 'Stage QC', style: { background: '#E6F1FB', color: '#185FA5' } }, outsourced_return: { label: 'Vendor return', style: { background: '#FFF3E0', color: '#854F0B' } },
  final: { label: 'Final', style: { background: '#EEEDFE', color: '#534AB7' } }, fg_release: { label: 'FG release', style: { background: '#EEEDFE', color: '#534AB7' } }, rm_lot: { label: 'Inward RM', style: { background: '#E1F5EE', color: '#0F6E56' } }, fg_batch: { label: 'FG batch', style: { background: '#EAF3DE', color: '#27500A' } },
};
const fmt = (d: string | null) => (d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');

// QC Dashboard — everything waiting for inspection, one Inspect window for every checkpoint, and history.
export function QcDashboard() {
  const queue = useQuery({ queryKey: ['qc-queue'], queryFn: () => api<QueueItem[]>('/qc/queue'), refetchInterval: 60_000 });
  const hist = useQuery({ queryKey: ['qc-history'], queryFn: () => api<History[]>('/qc/history') });
  const [tab, setTab] = useState<'queue' | 'history'>('queue');
  const [kind, setKind] = useState<string>('');
  const [open, setOpen] = useState<QueueItem | null>(null);
  const items = queue.data ?? [];
  const rows = items.filter((x) => !kind || x.checkpoint === kind || (kind === 'stage' && x.checkpoint === 'outsourced_return') || (kind === 'final' && x.checkpoint === 'fg_release'));
  const n = (k: string[]) => items.filter((x) => k.includes(x.checkpoint)).length;
  const tile = (k: string, label: string, cnt: number) => (
    <div className={'tile' + (kind === k ? ' yellow' : '')} role="button" aria-label={`${label} tile`} style={{ padding: '12px 14px', cursor: 'pointer' }} onClick={() => { setTab('queue'); setKind(kind === k ? '' : k); }}>
      <div className="tl" style={{ fontSize: 9 }}>{label}</div><div className="tv" style={{ fontSize: 22 }}>{cnt}</div></div>
  );
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div><div style={{ fontSize: 16, fontWeight: 700 }}>QC Dashboard</div><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>Stage checkpoints, vendor returns, final inspection and inward material — oldest first.</div></div>
        <div style={{ display: 'inline-flex', border: '1px solid #E5E5EA', borderRadius: 8, overflow: 'hidden', background: '#fff' }}>
          <button className={'ord-pill' + (tab === 'queue' ? ' on' : '')} onClick={() => setTab('queue')}>Waiting ({items.length})</button>
          <button className={'ord-pill' + (tab === 'history' ? ' on' : '')} onClick={() => setTab('history')}>Inspection history</button>
        </div>
      </div>
      <div className="g4" style={{ marginBottom: 14 }}>
        {tile('stage', 'Stage / vendor return', n(['stage', 'outsourced_return']))}{tile('final', 'Final inspection', n(['final', 'fg_release']))}{tile('rm_lot', 'Inward RM', n(['rm_lot']))}{tile('fg_batch', 'FG batches', n(['fg_batch']))}
      </div>
      {(queue.error || hist.error) && <div className="serr show" role="alert">{((queue.error || hist.error) as Error).message}</div>}
      {tab === 'queue' ? (
        <div className="panel">
          <table className="tbl" id="qc-table">
            <thead><tr><th style={{ width: 110 }}>Checkpoint</th><th>Item</th><th style={{ width: 130 }}>Order / lot</th><th style={{ width: 90 }}>Qty</th><th style={{ width: 120 }}>Since</th><th style={{ width: 110 }} /></tr></thead>
            <tbody>
              {queue.isLoading && <tr><td colSpan={6} className="empty">Loading…</td></tr>}
              {!queue.isLoading && !rows.length && <tr><td colSpan={6} className="empty">Nothing waiting for inspection.</td></tr>}
              {rows.map((x) => (
                <tr key={x.checkpoint + x.subjectId}>
                  <td><span className="badge" style={{ ...KIND[x.checkpoint].style, fontSize: 10 }}>{KIND[x.checkpoint].label}</span></td>
                  <td><div style={{ fontWeight: 700, fontSize: 12.5 }}><span className="mono">{x.itemCode}</span>{x.description ? ` · ${x.description}` : ''}</div>
                    <div style={{ fontSize: 11, color: '#888' }}>{x.title}{x.customer ? ` · ${x.customer}` : ''}{x.vendor ? ` · ${x.vendor}` : ''}{x.heatNo ? ` · heat ${x.heatNo}` : ''}{x.tcPending ? ' · TC pending' : ''}</div></td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{x.orderId ?? x.subjectId}</td>
                  <td style={{ fontWeight: 600 }}>{x.qty} {x.unit}</td>
                  <td style={{ fontSize: 11.5, color: '#888' }}>{fmt(x.since)}</td>
                  <td><button className="btn primary sm" onClick={() => setOpen(x)}><i className="ti ti-clipboard-check" /> Inspect</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="panel">
          <table className="tbl" id="qc-history">
            <thead><tr><th style={{ width: 120 }}>When</th><th>Checkpoint</th><th style={{ width: 120 }}>Order / lot</th><th style={{ width: 130 }}>Result</th><th>Reason</th><th style={{ width: 120 }}>Inspector</th></tr></thead>
            <tbody>
              {!hist.data?.length && <tr><td colSpan={6} className="empty">No inspections yet.</td></tr>}
              {hist.data?.map((h) => (
                <tr key={h.id}><td style={{ fontSize: 11.5 }}>{fmt(h.at)}</td><td style={{ fontSize: 12 }}>{h.checkpoint}</td><td className="mono" style={{ fontSize: 11.5 }}>{h.orderId ?? h.rmLotId ?? '—'}</td>
                  <td style={{ fontSize: 12 }}><span style={{ color: h.result === 'pass' ? '#27500A' : h.result === 'fail' ? '#A32D2D' : '#854F0B', fontWeight: 600 }}>{h.passed}/{h.inspected} passed</span>{h.failed > 0 && <div style={{ fontSize: 10.5, color: '#888' }}>{h.failed} {h.disposition ?? 'failed'}</div>}</td>
                  <td style={{ fontSize: 12 }}>{h.reason || '—'}</td><td style={{ fontSize: 12 }}>{h.inspector || '—'}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <Inspect item={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Inspect({ item, onClose }: { item: QueueItem; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ passed: String(item.tcPending ? 0 : item.qty), failed: '0', reason: '', notes: '', disposition: 'scrap' as 'scrap' | 'rework', bin: '', replace: false });
  const [photos, setPhotos] = useState<FileRef[]>([]);
  const [err, setErr] = useState('');
  const num = (v: string) => Math.max(0, Number(v) || 0);
  const total = num(f.passed) + num(f.failed);
  const go = useMutation({
    mutationFn: () => api('/qc/inspect', { method: 'POST', body: { checkpoint: item.checkpoint, subjectId: item.subjectId, passed: num(f.passed), failed: num(f.failed), reason: f.reason, notes: f.notes, photos, replace: f.replace && f.disposition === 'scrap', disposition: f.disposition, bin: f.bin } }),
    onSuccess: () => {
      for (const k of ['qc-queue', 'qc-history', 'orders', 'order', 'production-queue', 'qc-rework', 'sale-orders']) void qc.invalidateQueries({ queryKey: [k] });
      toast(`${item.title}: ${num(f.passed)} passed${num(f.failed) ? `, ${num(f.failed)} ${item.canRework ? f.disposition === 'rework' ? 'to rework' : 'scrapped' : 'rejected'}` : ''}.`); onClose();
    },
    onError: (e) => setErr((e as Error).message),
  });
  const submit = () => {
    setErr('');
    if (total !== item.qty) return setErr(`Passed + failed must equal the ${item.qty} ${item.unit} sent for inspection (now ${total}).`);
    if (num(f.failed) > 0 && !f.reason.trim()) return setErr('Enter the failure reason.');
    go.mutate();
  };
  const card = (on: boolean) => ({ flex: 1, border: `2px solid ${on ? 'var(--accent)' : '#E5E5EA'}`, background: on ? 'var(--accent-soft)' : '#fff', borderRadius: 10, padding: 8, cursor: 'pointer', textAlign: 'center' as const, fontSize: 12, fontWeight: 700 });
  return (
    <div className="modal-bg open" role="dialog" aria-label="Inspection">
      <div className="modal">
        <div className="mh"><div><span className="mt">{item.title}</span><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}><span className="mono">{item.itemCode}</span> · {item.orderId ?? item.subjectId} · {item.qty} {item.unit}{item.vendor ? ` · ${item.vendor}` : ''}</div></div><button className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err}</div>}
        {item.tcPending && <div style={{ background: '#FFF3E0', borderRadius: 8, padding: '8px 12px', fontSize: 12, marginBottom: 10 }}>The test certificate is still pending: this material can only be rejected now, not accepted.</div>}
        <div className="fr2">
          <div className="fg"><label>{item.checkpoint === 'rm_lot' ? 'Accepted' : 'Passed'}</label><input aria-label="Passed qty" type="number" min="0" value={f.passed} onChange={(e) => setF({ ...f, passed: e.target.value })} /></div>
          <div className="fg"><label>{item.checkpoint === 'rm_lot' ? 'Rejected' : 'Failed'}</label><input aria-label="Failed qty" type="number" min="0" value={f.failed} onChange={(e) => setF({ ...f, failed: e.target.value })} /></div>
        </div>
        <div style={{ fontSize: 11, color: total === item.qty ? '#3B6D11' : '#A32D2D', marginTop: -6, marginBottom: 10 }}>Total {total} of {item.qty}</div>
        {num(f.failed) > 0 && <>
          <div className="fg"><label>Failure reason <span className="req">*</span></label><input aria-label="Failure reason" placeholder="e.g. Surface finish, OD oversize" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
          {item.canRework && <div className="fg"><label>What happens to the failed pieces?</label>
            <div style={{ display: 'flex', gap: 8 }}><div role="radio" aria-checked={f.disposition === 'scrap'} style={card(f.disposition === 'scrap')} onClick={() => setF({ ...f, disposition: 'scrap' })}>Scrap</div><div role="radio" aria-checked={f.disposition === 'rework'} style={card(f.disposition === 'rework')} onClick={() => setF({ ...f, disposition: 'rework' })}>Rework</div></div>
            <div style={{ fontSize: 10.5, color: '#888', marginTop: 4 }}>Rework pieces wait in Rework for a decision (rework stages, vendor, or scrap).</div></div>}
          {item.canRework && f.disposition === 'scrap' && <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, marginBottom: 10, cursor: 'pointer' }}><input type="checkbox" aria-label="Order replacement" checked={f.replace} onChange={(e) => setF({ ...f, replace: e.target.checked })} /> Make replacements — create a linked order for the scrapped quantity</label>}
          <div className="fg"><label>Photos of the defect</label>
            <FileList files={photos} onRemove={(x) => setPhotos(photos.filter((y) => y.path !== x.path))} />
            <FileDrop kind="qc-photo" entity={item.orderId ?? item.subjectId} accept="image/*" label="Add photos" onUploaded={(x) => setPhotos((cur) => [...cur, x])} /></div>
        </>}
        {item.checkpoint === 'final' && <div className="fg"><label>FG bin / location</label><input aria-label="Bin" placeholder="e.g. R1-B2" value={f.bin} onChange={(e) => setF({ ...f, bin: e.target.value })} /></div>}
        <div className="fg"><label>Notes</label><input aria-label="Notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={go.isPending} onClick={submit}><i className="ti ti-check" /> Save result</button></div>
      </div>
    </div>
  );
}
