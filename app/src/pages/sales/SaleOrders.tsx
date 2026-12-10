import { downloadCsv, stamp } from '../../lib/csv';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { AcceptLine } from './AcceptLine';
import { AddPo } from './AddPo';
import { type Po, type PoLine, ORDER_STATUS, fmtD } from './types';

type View = 'all' | 'pending' | 'accepted' | 'discussing' | 'history';
const BADGE: Record<string, { label: string; style: React.CSSProperties }> = {
  pending: { label: 'Pending', style: { background: '#FFF8E6', color: '#8A5A00', borderColor: '#F2D79B' } },
  discussing: { label: 'Discussing', style: { background: '#EEF4FF', color: '#2A55A6', borderColor: '#BFD3F5' } },
  accepted: { label: 'Accepted', style: { background: '#EAF3DE', color: '#27500A', borderColor: '#C0DD97' } },
  dispatched: { label: 'Dispatched', style: { background: '#F2F2F7', color: '#555', borderColor: '#E5E5EA' } },
  discarded: { label: 'Discarded', style: { background: '#FCEBEB', color: '#791F1F', borderColor: '#F3C4C4' } },
};
const ORDER = { pending: 0, discussing: 1, accepted: 2, dispatched: 3, discarded: 4 } as Record<string, number>;

// Sale Order Management — the PO inbox, one row per PO line, grouped by PO (same layout as the original).
export function SaleOrders() {
  const toast = useToast();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['sale-orders'], queryFn: () => api<Po[]>('/sale-orders') });
  const [view, setView] = useState<View>('all');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [accepting, setAccepting] = useState<{ po: Po; line: PoLine } | null>(null);
  const [asking, setAsking] = useState<{ line: PoLine; kind: 'discuss' | 'discard' } | null>(null);
  const [contactFor, setContactFor] = useState<Po | null>(null);
  const [diffFor, setDiffFor] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['sale-orders'] });
  const restore = useMutation({
    mutationFn: (l: PoLine) => api(`/po-lines/${l.id}/restore`, { method: 'POST' }),
    onSuccess: () => toast('Line restored to Pending.'), onError: (e) => toast((e as Error).message, 'warn'), onSettled: refresh,
  });

  const pos = list.data ?? [];
  const lines = pos.flatMap((po) => po.lines.map((line) => ({ po, line })));
  const count = (s: string) => lines.filter((x) => x.line.status === s).length;
  const rows = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return lines
      .filter(({ po, line }) => (view === 'history' ? line.status === 'discarded' : line.status !== 'discarded' && (view === 'all' || line.status === view)))
      .filter(({ po, line }) => !ql || [po.customer, po.poNo, line.itemCode, line.description, line.material].some((x) => (x ?? '').toLowerCase().includes(ql)))
      .sort((a, b) => (ORDER[a.line.status] ?? 9) - (ORDER[b.line.status] ?? 9) || (a.po.dueDate ?? '').localeCompare(b.po.dueDate ?? '') || a.po.id.localeCompare(b.po.id) || (a.line.lineNo ?? 0) - (b.line.lineNo ?? 0));
  }, [lines, view, q]);
  // Same PO + same status next to each other are drawn as one merged block, like the original.
  const groups: { po: Po; status: string; items: PoLine[] }[] = [];
  for (const r of rows) {
    const last = groups[groups.length - 1];
    if (last && last.po.id === r.po.id && last.status === r.line.status) last.items.push(r.line); else groups.push({ po: r.po, status: r.line.status, items: [r.line] });
  }
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const tile = (v: View, label: string, n: number) => (
    <div className={'tile' + (view === v ? ' yellow' : '')} role="button" aria-label={`${label} tile`} style={{ padding: '12px 14px', cursor: 'pointer' }} onClick={() => setView(view === v ? 'all' : v)}>
      <div className="tl" style={{ fontSize: 9 }}>{label}</div><div className="tv" style={{ fontSize: 22 }}>{n}</div>
    </div>
  );

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div style={{ fontSize: 16, fontWeight: 700 }}>PO inbox</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn" disabled title="PDF reading comes in a later build"><i className="ti ti-upload" /> Upload PDF <span className="soon">soon</span></button>
          <button className="btn" onClick={() => downloadCsv(`po-lines-${stamp()}.csv`, ['Customer', 'PO number', 'PO date', 'Due date', 'Re-received', 'Line', 'Item code', 'Description', 'Qty', 'Unit', 'Price', 'Delivery date', 'Status', 'Order', 'Dispatched'],
            (list.data ?? []).flatMap((p) => p.lines.map((l) => [p.customer, p.poNo, p.poDate, p.dueDate, p.isReReceived ? 'Yes' : '', l.lineNo, l.itemCode, l.description, l.qty, l.unit, l.price, l.deliveryDate, l.status, l.orderId, l.qtyDispatched])))}><i className="ti ti-download" /> Export</button>
          <button className="btn primary" onClick={() => setAdding(true)}><i className="ti ti-edit" /> Add manually</button>
        </div>
      </div>
      <div className="g4">
        {tile('all', 'Total POs', pos.length)}{tile('pending', 'Pending', count('pending'))}{tile('accepted', 'Accepted', count('accepted'))}{tile('discussing', 'Discussing', count('discussing'))}
      </div>
      {view !== 'all' && (
        <div style={{ background: 'var(--accent-soft)', border: '1px solid var(--accent)', borderRadius: 8, padding: '8px 14px', margin: '10px 0', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span>Showing only: {view === 'history' ? 'Discarded lines (PO history)' : BADGE[view]?.label}</span><button className="btn sm" onClick={() => setView('all')}>Show all</button>
        </div>
      )}
      <div className="panel" style={{ padding: '10px 14px', margin: '10px 0', display: 'flex', gap: 10, alignItems: 'center' }}>
        <input placeholder="Search by customer, PO number, item code, or description..." value={q} onChange={(e) => setQ(e.target.value)}
          style={{ flex: 1, boxSizing: 'border-box', padding: '8px 12px', border: '1px solid #E5E5EA', borderRadius: 7, fontSize: 12, fontFamily: 'inherit' }} />
        <button className="btn sm" onClick={() => setView(view === 'history' ? 'all' : 'history')}><i className="ti ti-history" /> {view === 'history' ? 'Back to inbox' : `Discarded (${count('discarded')})`}</button>
      </div>
      {list.error && <div className="serr show" role="alert">{(list.error as Error).message}</div>}
      <div className="panel" style={{ marginBottom: 10, overflowX: 'auto' }}>
        {list.isLoading ? <div className="empty">Loading…</div> : !groups.length ? <div className="empty" style={{ padding: 14 }}>No POs here.</div> : (
          <table className="tbl" id="inbox-table" style={{ minWidth: 1180, tableLayout: 'fixed' }}>
            <colgroup><col style={{ width: 112 }} /><col style={{ width: 250 }} /><col style={{ width: 118 }} /><col style={{ width: 130 }} /><col /><col style={{ width: 76 }} /><col style={{ width: 100 }} /><col style={{ width: 150 }} /><col style={{ width: 150 }} /></colgroup>
            <thead><tr><th>Status</th><th>Customer</th><th>PO number</th><th>Item code</th><th>Description</th><th style={{ textAlign: 'center' }}>Qty</th><th>Due</th><th>Production</th><th /></tr></thead>
            <tbody>
              {groups.map((g) => {
                const due = g.po.dueDate ? new Date(g.po.dueDate) : null; const days = due ? Math.round((due.getTime() - today.getTime()) / 86400000) : null;
                return g.items.map((it, idx) => (
                  <tr key={it.id} data-line={it.id}>
                    {idx === 0 && <>
                      <td rowSpan={g.items.length} style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}><span className="badge" style={{ ...BADGE[g.status]?.style, border: '1px solid' }}>{BADGE[g.status]?.label ?? g.status}</span></td>
                      <td rowSpan={g.items.length} style={{ verticalAlign: 'top' }}>
                        <div style={{ fontWeight: 700, fontSize: 13 }}>{g.po.customer} <span style={{ fontWeight: 400, color: 'var(--ink-faint)', fontSize: 11.5 }}>({g.po.lines.length} line item{g.po.lines.length !== 1 ? 's' : ''})</span>
                          {days != null && (days < 0 ? <span className="badge red" style={{ marginLeft: 6 }}>Overdue {-days}d</span> : <span className="badge" style={{ marginLeft: 6, background: '#fff', color: '#185FA5', borderColor: '#B5D4F4' }}>Due {days}d</span>)}
                          {g.po.isReReceived && <span className="badge" role="button" title="Compare with the earlier copy" onClick={() => setDiffFor(g.po.id)} style={{ marginLeft: 6, background: '#fff', color: '#6B2FA0', borderColor: '#D9B8F0', cursor: 'pointer' }}>Re-received · compare</span>}</div>
                        <div style={{ fontSize: 11, color: 'var(--ink-faint)', marginTop: 2 }}>{fmtD(g.po.poDate)} → {fmtD(g.po.dueDate)}</div>
                        <div style={{ fontSize: 11, color: 'var(--ink-soft)', marginTop: 3 }}>
                          {g.po.contact?.name ? <><i className="ti ti-user" style={{ color: 'var(--ink-faint)', fontSize: 11 }} /> {g.po.contact.name}{g.po.contact.phone ? ` · ${g.po.contact.phone}` : ''} · <a href="#" onClick={(e) => { e.preventDefault(); setContactFor(g.po); }} style={{ fontSize: 10.5, color: 'var(--info)', fontWeight: 600 }}>Edit</a></>
                            : <a href="#" onClick={(e) => { e.preventDefault(); setContactFor(g.po); }} style={{ fontSize: 10.5, color: 'var(--info)', fontWeight: 600 }}><i className="ti ti-user-plus" style={{ fontSize: 11 }} /> Add contact</a>}
                        </div>
                      </td>
                      <td rowSpan={g.items.length} style={{ verticalAlign: 'top' }}><span className="mono" style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink)' }}>{g.po.poNo}</span></td>
                    </>}
                    <td style={{ wordBreak: 'break-all' }}><span className="mono" style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ink)', background: '#F0F0F5', padding: '2px 7px', borderRadius: 5 }}>{it.itemCode || '—'}</span></td>
                    <td><div style={{ fontSize: 13 }}>{it.description || it.material || '—'}</div>
                      {it.status === 'discussing' && it.discussion && <div style={{ fontSize: 11, color: '#2A55A6', marginTop: 2 }}><i className="ti ti-message" /> {it.discussion}</div>}
                      {it.status === 'discarded' && it.discardReason && <div style={{ fontSize: 11, color: '#791F1F', marginTop: 2 }}>Discarded: {it.discardReason}</div>}</td>
                    <td style={{ textAlign: 'center', fontSize: 13, fontWeight: 600 }}>{it.qty} {it.unit}</td>
                    <td style={{ fontSize: 12.5 }}>{fmtD(it.deliveryDate ?? g.po.dueDate)}</td>
                    <td style={{ fontSize: 12 }}>{it.order ? <>
                      <div style={{ fontWeight: 600 }}>{ORDER_STATUS[it.order.status] ?? it.order.status}</div>
                      <div className="mono" style={{ fontSize: 10.5, color: '#888' }}>{it.order.id}{it.order.fgQty > 0 ? ` · ${it.order.fgQty} from FG` : ''}</div>
                      {it.order.rmShort && <div style={{ fontSize: 10.5, color: '#A32D2D' }}>RM short</div>}
                    </> : <span style={{ color: '#AEAEB2' }}>—</span>}</td>
                    <td>
                      {(it.status === 'pending' || it.status === 'discussing') && <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                        <button className="btn primary sm" onClick={() => setAccepting({ po: g.po, line: it })}>Accept</button>
                        {it.status === 'pending' && <button className="btn sm" onClick={() => setAsking({ line: it, kind: 'discuss' })}>Discuss</button>}
                        <button className="btn sm danger" onClick={() => setAsking({ line: it, kind: 'discard' })}>Discard</button>
                      </div>}
                      {it.status === 'discarded' && <button className="btn sm" disabled={restore.isPending} onClick={() => restore.mutate(it)}><i className="ti ti-arrow-back-up" /> Restore</button>}
                    </td>
                  </tr>
                ));
              })}
            </tbody>
          </table>
        )}
      </div>
      {adding && <AddPo onClose={() => setAdding(false)} />}
      {accepting && <AcceptLine po={accepting.po} line={accepting.line} onClose={() => setAccepting(null)} />}
      {asking && <AskReason line={asking.line} kind={asking.kind} onClose={() => setAsking(null)} />}
      {contactFor && <EditContact po={contactFor} onClose={() => setContactFor(null)} />}
      {diffFor && <PoDiff poId={diffFor} onClose={() => setDiffFor(null)} />}
    </div>
  );
}

function AskReason({ line, kind, onClose }: { line: PoLine; kind: 'discuss' | 'discard'; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [text, setText] = useState(''); const [err, setErr] = useState('');
  const go = useMutation({
    mutationFn: () => api(`/po-lines/${line.id}/${kind}`, { method: 'POST', body: kind === 'discuss' ? { note: text } : { reason: text } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['sale-orders'] }); toast(kind === 'discuss' ? `${line.itemCode} marked for discussion.` : `${line.itemCode} discarded — it is kept under Discarded.`); onClose(); },
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <div className="modal-bg open" role="dialog" aria-label={kind === 'discuss' ? 'Discussion required' : 'Discard line'}>
      <form className="modal" onSubmit={(e) => { e.preventDefault(); setErr(''); if (!text.trim()) { setErr(kind === 'discuss' ? 'Enter what needs to be discussed with the customer.' : 'Enter the reason for discarding.'); return; } go.mutate(); }}>
        <div className="mh"><span className="mt">{kind === 'discuss' ? 'Discussion required' : 'Discard line'} — {line.itemCode}</span><button type="button" className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err}</div>}
        <div className="fg"><label>{kind === 'discuss' ? 'What needs to be discussed with the customer?' : 'Reason for discarding'} <span className="req">*</span></label>
          <textarea aria-label="Reason" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={kind === 'discuss' ? 'e.g. Price differs from quotation; drawing revision unclear' : 'e.g. Duplicate of PO 4500123; customer cancelled'} /></div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className={'btn ' + (kind === 'discard' ? 'danger' : 'primary')} disabled={go.isPending}>{kind === 'discuss' ? 'Mark for discussion' : 'Discard line'}</button>
        </div>
      </form>
    </div>
  );
}

function EditContact({ po, onClose }: { po: Po; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [c, setC] = useState({ name: po.contact?.name ?? '', phone: po.contact?.phone ?? '', email: po.contact?.email ?? '' });
  const go = useMutation({
    mutationFn: () => api(`/sale-orders/${po.id}/contact`, { method: 'PUT', body: c }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['sale-orders'] }); toast('Contact saved.'); onClose(); },
    onError: (e) => toast((e as Error).message, 'warn'),
  });
  return (
    <div className="modal-bg open" role="dialog" aria-label="PO contact">
      <form className="modal" onSubmit={(e) => { e.preventDefault(); go.mutate(); }}>
        <div className="mh"><span className="mt">Contact for PO {po.poNo}</span><button type="button" className="xb" onClick={onClose}>✕</button></div>
        <div className="fr3">
          <div className="fg"><label>Name</label><input aria-label="Contact name" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} /></div>
          <div className="fg"><label>Phone</label><input aria-label="Contact phone" value={c.phone} onChange={(e) => setC({ ...c, phone: e.target.value })} /></div>
          <div className="fg"><label>Email</label><input aria-label="Contact email" value={c.email} onChange={(e) => setC({ ...c, email: e.target.value })} /></div>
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
function PoDiff({ poId, onClose }: { poId: string; onClose: () => void }) {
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
