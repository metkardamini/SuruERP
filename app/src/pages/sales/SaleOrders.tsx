import { downloadCsv, stamp } from '../../lib/csv';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { AcceptLine } from './AcceptLine';
import { UploadPo } from './UploadPo';
import { AddPo } from './AddPo';
import { EmailInbox, useEmailInbox } from './EmailInbox';
import { AskReason, EditContact, PoDiff, StatusBadge, displayStatus, useUndo } from './PoDialogs';
import { type Po, type PoLine, ORDER_STATUS, fmtD } from './types';
import { CustomerLogo } from '../../components/CustomerLogo';

type View = 'all' | 'pending' | 'accepted' | 'discussing' | 'history';
type Pair = { po: Po; line: PoLine; status: string };
// Same order as the original inbox: New → Pending → Discussing → Accepted.
const ORDER: Record<string, number> = { new: 0, pending: 1, discussing: 2, accepted: 3, dispatched: 4, short_closed: 5, discarded: 6 };
const OPEN = ['new', 'pending', 'discussing'];

// Sale Order Management — the PO inbox (original renderInbox): one row per PO line, lines of the same PO and status
// merged into one block. Sections: New POs waiting for review, Accepted (in process), and Re-received copies.
export function SaleOrders() {
  const list = useQuery({ queryKey: ['sale-orders'], queryFn: () => api<Po[]>('/sale-orders') });
  const [view, setView] = useState<View>('all');
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'email' ? 'email' : 'inbox';
  const email = useEmailInbox();
  const emailWaiting = (email.data?.items ?? []).filter((x) => x.status === 'to_check' || x.status === 'needs_attention').length;
  const [q, setQ] = useState(params.get('q') ?? '');
  const [adding, setAdding] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [showRe, setShowRe] = useState(true);
  const [accepting, setAccepting] = useState<{ po: Po; line: PoLine } | null>(null);
  const [asking, setAsking] = useState<{ line: PoLine; kind: 'discuss' | 'discard' } | null>(null);
  const [contactFor, setContactFor] = useState<Po | null>(null);
  const [diffFor, setDiffFor] = useState<string | null>(null);
  const undo = useUndo();

  const pos = list.data ?? [];
  const all: Pair[] = pos.flatMap((po) => po.lines.map((line) => ({ po, line, status: displayStatus(po, line) })));
  const count = (...s: string[]) => all.filter((x) => s.includes(x.status)).length;
  const { open, accepted, rereceived, discarded } = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const hit = ({ po, line }: Pair) => !ql || [po.customer, po.poNo, line.itemCode, line.description, line.material].some((x) => (x ?? '').toLowerCase().includes(ql));
    const sort = (a: Pair, b: Pair) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || a.po.id.localeCompare(b.po.id) || (a.line.lineNo ?? 0) - (b.line.lineNo ?? 0);
    const tileOk = (p: Pair) => view === 'all' || view === 'history' || (view === 'pending' ? ['new', 'pending'].includes(p.status) : p.status === view);
    const live = all.filter(hit).filter((p) => p.status !== 'discarded');
    return {
      open: live.filter((p) => !p.po.isReReceived && OPEN.includes(p.status) && tileOk(p)).sort(sort),
      accepted: live.filter((p) => !p.po.isReReceived && !OPEN.includes(p.status) && tileOk(p)).sort(sort),
      rereceived: live.filter((p) => p.po.isReReceived && tileOk(p)).sort(sort),
      discarded: all.filter(hit).filter((p) => p.status === 'discarded').sort((a, b) => (b.line.discardedAt ?? '').localeCompare(a.line.discardedAt ?? '')),
    };
  }, [all, view, q]);
  const tile = (v: View, label: string, n: number) => (
    <div className={'tile' + (view === v ? ' yellow' : '')} role="button" aria-label={`${label} tile`} style={{ padding: '12px 14px', cursor: 'pointer' }} onClick={() => setView(view === v ? 'all' : v)}>
      <div className="tl" style={{ fontSize: 9 }}>{label}</div><div className="tv" style={{ fontSize: 22 }}>{n}</div>
    </div>
  );
  const rowProps = { onAccept: (po: Po, line: PoLine) => setAccepting({ po, line }), onAsk: (line: PoLine, kind: 'discuss' | 'discard') => setAsking({ line, kind }), onContact: setContactFor, onDiff: setDiffFor };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
        <div style={{ fontSize: 16, fontWeight: 700 }}>PO inbox</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn primary" onClick={() => setUploading(true)}><i className="ti ti-upload" /> Upload PO</button>
          <button className="btn" onClick={() => downloadCsv(`po-lines-${stamp()}.csv`, ['Customer', 'PO number', 'PO date', 'Due date', 'Re-received', 'Line', 'Item code', 'Description', 'Qty', 'Unit', 'Price', 'Delivery date', 'Status', 'Order', 'Dispatched'],
            pos.flatMap((p) => p.lines.map((l) => [p.customer, p.poNo, p.poDate, p.dueDate, p.isReReceived ? 'Yes' : '', l.lineNo, l.itemCode, l.description, l.qty, l.unit, l.price, l.deliveryDate, l.status, l.orderId, l.qtyDispatched])))}><i className="ti ti-download" /> Export</button>
          <button className="btn" onClick={() => setAdding(true)}><i className="ti ti-edit" /> Add manually</button>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 12 }} role="tablist" aria-label="PO sources">
        <button role="tab" aria-selected={tab === 'inbox'} className={'btn sm' + (tab === 'inbox' ? ' dark' : '')} onClick={() => setParams({})}><i className="ti ti-inbox" /> PO inbox</button>
        <button role="tab" aria-selected={tab === 'email'} className={'btn sm' + (tab === 'email' ? ' dark' : '')} onClick={() => setParams({ tab: 'email' })}><i className="ti ti-mail" /> Received by email{emailWaiting ? ` (${emailWaiting})` : ''}</button>
      </div>
      {tab === 'email' ? <EmailInbox /> : <>
      <div className="g4">
        {tile('all', 'Total POs', pos.length)}{tile('pending', 'Pending', count('new', 'pending'))}{tile('accepted', 'Accepted', count('accepted'))}{tile('discussing', 'Discussing', count('discussing'))}
      </div>
      {view !== 'all' && (
        <div style={{ background: 'var(--accent-soft)', border: '1px solid var(--accent)', borderRadius: 8, padding: '8px 14px', margin: '10px 0', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span>Showing only: {view === 'history' ? 'Discarded lines (PO history)' : view === 'pending' ? 'New and Pending' : view === 'accepted' ? 'Accepted' : 'Discussing'}</span><button className="btn sm" onClick={() => setView('all')}>Show all</button>
        </div>
      )}
      <div className="panel" style={{ padding: '10px 14px', margin: '10px 0', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <input placeholder="Search by customer, PO number, item code, or description..." value={q} onChange={(e) => setQ(e.target.value)}
          style={{ flex: 1, minWidth: 200, boxSizing: 'border-box', padding: '8px 12px', border: '1px solid #E5E5EA', borderRadius: 7, fontSize: 12, fontFamily: 'inherit' }} />
        <button className="btn sm" onClick={() => setView(view === 'history' ? 'all' : 'history')}><i className="ti ti-history" /> {view === 'history' ? 'Back to inbox' : `Discarded (${count('discarded')})`}</button>
      </div>
      {list.error && <div className="serr show" role="alert">{(list.error as Error).message}</div>}

      {view === 'history' ? (
        <div className="panel" style={{ marginBottom: 10, overflowX: 'auto' }}>
          {!discarded.length ? <div className="empty" style={{ padding: 14 }}>No discarded lines.</div> : (
            <table className="tbl" id="discarded-table" style={{ minWidth: 900 }}>
              <thead><tr><th>Customer</th><th>PO number</th><th>Item code</th><th>Description</th><th>Qty</th><th>Reason</th><th>Discarded</th><th /></tr></thead>
              <tbody>{discarded.map(({ po, line }) => (
                <tr key={line.id}><td><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><CustomerLogo id={po.customerId} name={po.customer} size={22} />{po.customer}</span></td><td><Link className="mono" to={`/sale-orders/${po.id}`}>{po.poNo}</Link></td><td className="mono">{line.itemCode}</td><td>{line.description || '—'}</td>
                  <td>{line.qty} {line.unit}</td><td style={{ fontSize: 12, color: '#791F1F' }}>Discarded: {line.discardReason ?? '—'}</td><td style={{ fontSize: 11.5 }}>{fmtD(line.discardedAt)}{line.discardedBy ? ` · ${line.discardedBy}` : ''}</td>
                  <td><button className="btn sm" disabled={undo.isPending} onClick={() => undo.mutate(line)}><i className="ti ti-arrow-back-up" /> Undo</button></td></tr>))}</tbody>
            </table>
          )}
        </div>
      ) : <>
        <div className="panel" style={{ marginBottom: 10, overflowX: 'auto' }}>
          {list.isLoading ? <div className="empty">Loading…</div> : (
            <table className="tbl" id="inbox-table" style={{ minWidth: 1220, tableLayout: 'fixed' }}>
              <Cols />
              <Head />
              <Section id="sec-new" title="New POs — waiting for review" hint="Accept, discuss or discard each line" pairs={open} empty="No POs waiting for review." {...rowProps} />
              <Section id="sec-accepted" title="Accepted — in process" hint="Click an order to follow it" pairs={accepted} empty="No accepted lines yet." {...rowProps} />
            </table>
          )}
        </div>
        {rereceived.length > 0 && (
          <div className="panel" style={{ marginBottom: 10, overflowX: 'auto', borderColor: '#D9B8F0' }}>
            <div role="button" aria-label="Re-received section" onClick={() => setShowRe(!showRe)} style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 700, fontSize: 13, color: '#6B2FA0' }}>
              <i className="ti ti-chevron-right" style={{ transform: showRe ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }} /> Re-received POs <span className="badge" style={{ color: '#6B2FA0', borderColor: '#D9B8F0' }}>{rereceived.length}</span>
              <span style={{ fontWeight: 400, fontSize: 11.5, color: 'var(--ink-faint)' }}>Same PO number sent again — compare with the earlier copy before acting</span>
            </div>
            {showRe && <table className="tbl" id="rereceived-table" style={{ minWidth: 1220, tableLayout: 'fixed' }}><Cols /><Head /><Section id="sec-re" pairs={rereceived} empty="" {...rowProps} /></table>}
          </div>
        )}
      </>}
      </>}
      {adding && <AddPo onClose={() => setAdding(false)} />}
      {uploading && <UploadPo onClose={() => setUploading(false)} />}
      {accepting && <AcceptLine po={accepting.po} line={accepting.line} onClose={() => setAccepting(null)} />}
      {asking && <AskReason line={asking.line} kind={asking.kind} onClose={() => setAsking(null)} />}
      {contactFor && <EditContact po={contactFor} onClose={() => setContactFor(null)} />}
      {diffFor && <PoDiff poId={diffFor} onClose={() => setDiffFor(null)} />}
    </div>
  );
}

const Cols = () => <colgroup><col style={{ width: 122 }} /><col style={{ width: 205 }} /><col style={{ width: 112 }} /><col style={{ width: 136 }} /><col style={{ minWidth: 180 }} /><col style={{ width: 80 }} /><col style={{ width: 100 }} /><col style={{ width: 140 }} /><col style={{ width: 150 }} /></colgroup>;
const Head = () => <thead><tr><th>Current state</th><th>Customer</th><th>PO number</th><th>Item code</th><th>Description</th><th style={{ textAlign: 'center' }}>Qty</th><th>Due</th><th>Production status</th><th>Action</th></tr></thead>;

type RowProps = { onAccept: (po: Po, l: PoLine) => void; onAsk: (l: PoLine, k: 'discuss' | 'discard') => void; onContact: (po: Po) => void; onDiff: (id: string) => void };
function Section({ id, title, hint, pairs, empty, ...act }: { id: string; title?: string; hint?: string; pairs: Pair[]; empty: string } & RowProps) {
  // Same PO + same status next to each other are drawn as one merged block, like the original.
  const groups: { po: Po; status: string; items: PoLine[] }[] = [];
  for (const r of pairs) {
    const last = groups[groups.length - 1];
    if (last && last.po.id === r.po.id && last.status === r.status) last.items.push(r.line); else groups.push({ po: r.po, status: r.status, items: [r.line] });
  }
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return (
    <tbody id={id}>
      {title && <tr className="sec-row"><td colSpan={9} style={{ background: '#F8F8FA', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.05em', color: '#666', padding: '7px 12px' }}>
        {title} · {pairs.length} line{pairs.length === 1 ? '' : 's'}{hint ? <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, color: '#999', marginLeft: 8 }}>{hint}</span> : null}</td></tr>}
      {!pairs.length && empty && <tr className="sec-row"><td colSpan={9} className="empty" style={{ padding: 12, fontSize: 12 }}>{empty}</td></tr>}
      {groups.map((g) => {
        const due = g.po.dueDate ? new Date(g.po.dueDate + 'T00:00:00') : null; const days = due ? Math.round((due.getTime() - today.getTime()) / 86400000) : null;
        return g.items.map((it, idx) => (
          <tr key={it.id} data-line={it.id} data-po-id={g.po.id}>
            {idx === 0 && <>
              <td rowSpan={g.items.length} style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}><StatusBadge status={g.status} /></td>
              <td rowSpan={g.items.length} style={{ verticalAlign: 'top' }}>
                <div style={{ fontWeight: 700, fontSize: 13 }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><CustomerLogo id={g.po.customerId} name={g.po.customer} size={26} />{g.po.customer}</span> <span style={{ fontWeight: 400, color: 'var(--ink-faint)', fontSize: 11.5 }}>({g.po.lines.length} line item{g.po.lines.length !== 1 ? 's' : ''})</span>
                  {days != null && !['accepted', 'dispatched'].includes(g.status) && (days < 0 ? <span className="badge red" style={{ marginLeft: 6 }}>Overdue {-days}d</span> : <span className="badge" style={{ marginLeft: 6, background: '#fff', color: '#185FA5', borderColor: '#B5D4F4' }}>Due {days}d</span>)}
                  {g.po.isReReceived && <span className="badge" role="button" title="Compare with the earlier copy" onClick={() => act.onDiff(g.po.id)} style={{ marginLeft: 6, background: '#fff', color: '#6B2FA0', borderColor: '#D9B8F0', cursor: 'pointer' }}>Re-received · compare</span>}</div>
                <div style={{ fontSize: 11, color: 'var(--ink-faint)', marginTop: 2 }}>{fmtD(g.po.poDate)} → {fmtD(g.po.dueDate)}</div>
                <div style={{ fontSize: 11, color: 'var(--ink-soft)', marginTop: 3 }}>
                  {g.po.contact?.name ? <><i className="ti ti-user" style={{ color: 'var(--ink-faint)', fontSize: 11 }} /> {g.po.contact.name}{g.po.contact.phone ? ` · ${g.po.contact.phone}` : ''} · <a href="#" onClick={(e) => { e.preventDefault(); act.onContact(g.po); }} style={{ fontSize: 10.5, color: 'var(--info)', fontWeight: 600 }}>Edit</a></>
                    : <a href="#" onClick={(e) => { e.preventDefault(); act.onContact(g.po); }} style={{ fontSize: 10.5, color: 'var(--info)', fontWeight: 600 }}><i className="ti ti-user-plus" style={{ fontSize: 11 }} /> Add contact</a>}
                </div>
              </td>
              <td rowSpan={g.items.length} style={{ verticalAlign: 'top' }}><Link to={`/sale-orders/${g.po.id}`} title="Open the PO" className="mono" style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink)' }}>{g.po.poNo}</Link></td>
            </>}
            <td style={{ wordBreak: 'break-all' }}><span className="mono" style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ink)', background: '#F0F0F5', padding: '2px 7px', borderRadius: 5 }}>{it.itemCode || '—'}</span></td>
            <td><div style={{ fontSize: 13 }}>{it.description || it.material || '—'}</div>
              {it.status === 'discussing' && it.discussion && <div style={{ fontSize: 11, color: '#534AB7', marginTop: 2 }}><i className="ti ti-message" /> {it.discussion}</div>}</td>
            <td style={{ textAlign: 'center', fontSize: 13, fontWeight: 600 }}>{it.qty} {it.unit}</td>
            <td style={{ fontSize: 12.5 }}>{fmtD(it.deliveryDate ?? g.po.dueDate)}</td>
            <td style={{ fontSize: 12 }}><Production line={it} /></td>
            <td><LineActions po={g.po} line={it} {...act} /></td>
          </tr>
        ));
      })}
    </tbody>
  );
}

export function Production({ line }: { line: PoLine }) {
  if (!line.order) return <span style={{ color: '#AEAEB2' }}>—</span>;
  return <>
    <div style={{ fontWeight: 600 }}>{ORDER_STATUS[line.order.status] ?? line.order.status}</div>
    <div className="mono" style={{ fontSize: 10.5, color: '#888' }}>{line.order.id}{line.order.fgQty > 0 ? ` · ${line.order.fgQty} from FG` : ''}</div>
    {line.order.rmShort && <div style={{ fontSize: 10.5, color: '#A32D2D' }}>RM short</div>}
  </>;
}

/** Original itemActionCell: pending → Accept / Discuss / Discard; discussing → Accept / Discard. */
export function LineActions({ po, line, onAccept, onAsk }: { po: Po; line: PoLine } & Pick<RowProps, 'onAccept' | 'onAsk'>) {
  if (line.status !== 'pending' && line.status !== 'discussing') return null;
  return (
    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
      <button className="btn primary sm" onClick={() => onAccept(po, line)}>Accept</button>
      {line.status === 'pending' && <button className="btn sm" onClick={() => onAsk(line, 'discuss')}>Discuss</button>}
      <button className="btn sm danger" onClick={() => onAsk(line, 'discard')}>Discard</button>
    </div>
  );
}
