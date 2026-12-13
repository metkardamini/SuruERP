import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { type Po, type PoLine, fmtD } from './types';

// Pieces shared by the PO inbox and the PO detail screen.

export const BADGE: Record<string, { label: string; style: React.CSSProperties }> = {
  new: { label: 'New', style: { background: 'var(--accent-soft)', color: 'var(--accent-ink)', borderColor: 'var(--accent)' } },
  pending: { label: 'Pending', style: { background: '#F0F0F5', color: '#3A3A3C', borderColor: '#D8D8DC' } },
  discussing: { label: 'Discussing', style: { background: '#EDEDF2', color: '#534AB7', borderColor: '#D3D0F0' } },
  accepted: { label: 'Accepted (In Process)', style: { background: '#E6F1FB', color: '#185FA5', borderColor: '#B5D4F4' } },
  dispatched: { label: 'Dispatched', style: { background: '#EAF3DE', color: '#27500A', borderColor: '#C0DD97' } },
  short_closed: { label: 'Short-closed', style: { background: '#F2F2F7', color: '#555', borderColor: '#E5E5EA' } },
  discarded: { label: 'Discarded', style: { background: '#FCEBEB', color: '#791F1F', borderColor: '#F3C4C4' } },
};
/** What the inbox shows for a line: a pending line on a PO nobody has opened yet is "New" (original poItemDisplayStatus). */
export const displayStatus = (po: Po, l: PoLine) => (l.status === 'pending' && !po.viewed ? 'new' : l.status);
export function StatusBadge({ status }: { status: string }) {
  const b = BADGE[status];
  return <span className="badge" style={{ ...b?.style, border: '1px solid' }}>{b?.label ?? status}</span>;
}

/** Undo a discarded line (back to Pending). */
export function useUndo() {
  const toast = useToast(); const qc = useQueryClient();
  return useMutation({
    mutationFn: (l: PoLine) => api(`/po-lines/${l.id}/restore`, { method: 'POST', body: { version: l.version } }),
    onSuccess: () => toast('Line restored to Pending.'), onError: (e) => toast((e as Error).message, 'warn'),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['sale-orders'] }); void qc.invalidateQueries({ queryKey: ['sale-order'] }); },
  });
}

export function AskReason({ line, kind, onClose }: { line: PoLine; kind: 'discuss' | 'discard'; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [text, setText] = useState(''); const [err, setErr] = useState('');
  const go = useMutation({
    mutationFn: () => api(`/po-lines/${line.id}/${kind}`, { method: 'POST', body: kind === 'discuss' ? { note: text, version: line.version } : { reason: text, version: line.version } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['sale-orders'] }); void qc.invalidateQueries({ queryKey: ['sale-order'] });
      toast(kind === 'discuss' ? `${line.itemCode} marked for discussion.` : `${line.itemCode} discarded — it is kept under Discarded.`); onClose();
    },
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <div className="modal-bg open" role="dialog" aria-label={kind === 'discuss' ? 'Discussion required' : 'Discard line'}>
      <form className="modal" onSubmit={(e) => { e.preventDefault(); setErr(''); if (!text.trim()) { setErr(kind === 'discuss' ? 'Enter what needs to be discussed with the customer.' : 'Enter the reason for discarding.'); return; } go.mutate(); }}>
        <div className="mh"><span className="mt">{kind === 'discuss' ? 'Discussion required' : 'Discard line'} — {line.itemCode}</span><button type="button" className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err}</div>}
        <div className={'fg' + (err && !text.trim() ? ' bad' : '')}><label>{kind === 'discuss' ? 'What needs to be discussed with the customer?' : 'Reason for discarding'} <span className="req">*</span></label>
          <textarea aria-label="Reason" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={kind === 'discuss' ? 'e.g. Price differs from quotation; drawing revision unclear' : 'e.g. Duplicate of PO 4500123; customer cancelled'} /></div>
        {kind === 'discard' && <div style={{ fontSize: 11, color: '#888', marginBottom: 10 }}>A discarded line moves to Discarded (PO history) and can be brought back with Undo.</div>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className={'btn ' + (kind === 'discard' ? 'danger' : 'primary')} disabled={go.isPending}>{kind === 'discuss' ? 'Mark for discussion' : 'Discard line'}</button>
        </div>
      </form>
    </div>
  );
}

export function EditContact({ po, onClose }: { po: Po; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [c, setC] = useState({ name: po.contact?.name ?? '', phone: po.contact?.phone ?? '', email: po.contact?.email ?? '' });
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const go = useMutation({
    mutationFn: () => api(`/sale-orders/${po.id}/contact`, { method: 'PUT', body: { ...c, version: po.version } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['sale-orders'] }); void qc.invalidateQueries({ queryKey: ['sale-order'] }); toast('Contact saved.'); onClose(); },
    onError: (e) => setErr({ msg: (e as ApiError).message, field: (e as ApiError).field }),
  });
  const fg = (k: string) => 'fg' + (err?.field === k ? ' bad' : '');
  return (
    <div className="modal-bg open" role="dialog" aria-label="PO contact">
      <form className="modal" onSubmit={(e) => { e.preventDefault(); setErr(null); go.mutate(); }}>
        <div className="mh"><span className="mt">Contact for PO {po.poNo}</span><button type="button" className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err.msg}</div>}
        <div className="fr3">
          <div className={fg('name')}><label>Name</label><input aria-label="Contact name" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} /></div>
          <div className={fg('phone')}><label>Phone</label><input aria-label="Contact phone" value={c.phone} onChange={(e) => setC({ ...c, phone: e.target.value })} /></div>
          <div className={fg('email')}><label>Email</label><input aria-label="Contact email" value={c.email} onChange={(e) => setC({ ...c, email: e.target.value })} /></div>
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={go.isPending}>Save contact</button></div>
      </form>
    </div>
  );
}

type Diff = { previous: { poNo: string; poDate: string | null }; current: { poNo: string; poDate: string | null }; summary: { added: number; removed: number; changed: number; same: number };
  rows: { itemCode: string; description: string; kind: 'added' | 'removed' | 'changed' | 'same'; changes: { field: string; from: string; to: string }[]; oldStatus: string | null; oldOrderId: string | null }[] };
const KIND: Record<string, { label: string; bg: string; fg: string }> = { added: { label: 'New line', bg: '#EAF3DE', fg: '#27500A' }, removed: { label: 'Removed', bg: '#FCEBEB', fg: '#A32D2D' },
  changed: { label: 'Changed', bg: '#FFF3E0', fg: '#854F0B' }, same: { label: 'Same', bg: '#F2F2F7', fg: '#666' } };
/** Re-received PO compared with its earlier copy, line by line (matched by Product Code). */
export function PoDiff({ poId, onClose }: { poId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['po-diff', poId], queryFn: () => api<Diff>(`/sale-orders/${poId}/diff`) });
  const d = q.data;
  return (
    <div className="modal-bg open" role="dialog" aria-label="Compare PO">
      <div className="modal wide" style={{ maxWidth: 860 }}>
        <div className="mh"><div><span className="mt">Re-received PO {d?.current.poNo ?? ''}</span><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>{d ? `Compared with the copy received ${fmtD(d.previous.poDate)}` : 'Loading…'}</div></div><button className="xb" onClick={onClose}>✕</button></div>
        {q.error && <div className="serr show" role="alert">{(q.error as Error).message}</div>}
        {d && <>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>{(['changed', 'added', 'removed', 'same'] as const).map((k) => <span key={k} className="badge" style={{ background: KIND[k].bg, color: KIND[k].fg }}>{d.summary[k]} {KIND[k].label.toLowerCase()}</span>)}</div>
          <table className="tbl" id="po-diff"><thead><tr><th style={{ width: 100 }}>Change</th><th>Item</th><th>What changed</th><th style={{ width: 170 }}>Earlier line</th></tr></thead>
            <tbody>{d.rows.map((r, i) => (
              <tr key={i}><td><span className="badge" style={{ background: KIND[r.kind].bg, color: KIND[r.kind].fg }}>{KIND[r.kind].label}</span></td>
                <td style={{ fontSize: 12 }}><span className="mono" style={{ fontWeight: 700 }}>{r.itemCode}</span><div style={{ fontSize: 11, color: '#888' }}>{r.description}</div></td>
                <td style={{ fontSize: 12 }}>{r.changes.length ? r.changes.map((c) => <div key={c.field}>{c.field}: <s style={{ color: '#A32D2D' }}>{c.from}</s> → <strong style={{ color: '#27500A' }}>{c.to}</strong></div>) : r.kind === 'removed' ? 'Not in the new copy' : r.kind === 'added' ? 'Only in the new copy' : '—'}</td>
                <td style={{ fontSize: 11.5 }}>{r.oldStatus ? `${r.oldStatus}${r.oldOrderId ? ` · ${r.oldOrderId}` : ''}` : '—'}</td></tr>))}</tbody></table>
          {d.rows.some((r) => (r.kind === 'removed' || r.kind === 'changed') && r.oldOrderId) && <div style={{ background: '#FFF3E0', borderRadius: 8, padding: '8px 12px', fontSize: 12, marginTop: 10 }}>Some changed or removed lines already have an order. Review those orders (hold, cancel or adjust) — the new copy does not change them automatically.</div>}
        </>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
