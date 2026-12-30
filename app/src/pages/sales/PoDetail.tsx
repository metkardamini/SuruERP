import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { openFile } from '../../lib/api';
import { AcceptLine } from './AcceptLine';
import { AskReason, EditContact, PoDiff, StatusBadge, displayStatus, useUndo } from './PoDialogs';
import { LineActions, Production } from './SaleOrders';
import { type Po, type PoLine, fmtD } from './types';
import { CustomerLogo } from '../../components/CustomerLogo';

const money = (n: number | null) => (n == null ? '—' : '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 }));

// PO detail: the PO header, its contact, and every line (including discarded ones) with its decision and order.
// Opening a PO for the first time marks it viewed, so its pending lines stop showing as "New" in the inbox.
export function PoDetail() {
  const { poId = '' } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['sale-order', poId], queryFn: () => api<Po>(`/sale-orders/${poId}`) });
  const viewed = useMutation({
    mutationFn: () => api(`/sale-orders/${poId}/viewed`, { method: 'POST' }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['sale-orders'] }); void qc.invalidateQueries({ queryKey: ['sale-order', poId] }); },
  });
  const po = q.data;
  useEffect(() => { if (po && !po.viewed && viewed.isIdle) viewed.mutate(); }, [po, viewed]);
  const [accepting, setAccepting] = useState<PoLine | null>(null);
  const [asking, setAsking] = useState<{ line: PoLine; kind: 'discuss' | 'discard' } | null>(null);
  const [contact, setContact] = useState(false);
  const [diff, setDiff] = useState(false);
  const undo = useUndo();

  if (q.isLoading) return <div className="empty">Loading…</div>;
  if (q.error || !po) return <div><Back /><div className="serr show" role="alert">{(q.error as Error)?.message ?? 'Purchase order not found.'}</div></div>;
  const total = po.lines.filter((l) => l.status !== 'discarded').reduce((s, l) => s + (l.value ?? 0), 0);
  const counts = (s: string) => po.lines.filter((l) => l.status === s).length;
  const field = (label: string, value: React.ReactNode) => <div><div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.05em', color: '#999' }}>{label}</div><div style={{ fontSize: 13, marginTop: 2 }}>{value}</div></div>;

  return (
    <div>
      <Back />
      <div className="panel" style={{ padding: 16, marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}><CustomerLogo id={po.customerId} name={po.customer} size={48} /><div>
            <div style={{ fontSize: 18, fontWeight: 700 }}>PO <span className="mono" id="po-no">{po.poNo}</span>
              {po.isReReceived && <span className="badge" style={{ marginLeft: 8, color: '#6B2FA0', borderColor: '#D9B8F0' }}>Re-received</span>}</div>
            <div style={{ fontSize: 13, color: 'var(--ink-soft)', marginTop: 2 }}>{po.customer}</div>
          </div></div>
          <div style={{ display: 'flex', gap: 8 }}>
            {po.file && <button className="btn" onClick={() => void openFile(po.file!)}><i className="ti ti-file-type-pdf" /> Customer's PO</button>}
            {po.email?.otherFiles.map((f) => <button key={f.path} className="btn" onClick={() => void openFile(f)}><i className="ti ti-ruler" /> {f.name}</button>)}
            {po.isReReceived && <button className="btn" onClick={() => setDiff(true)}><i className="ti ti-git-compare" /> Compare with earlier copy</button>}
            {po.reReceivedFromId && <Link className="btn" to={`/sale-orders/${po.reReceivedFromId}`}>Open earlier copy</Link>}
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 14, marginTop: 14 }}>
          {field('PO date', fmtD(po.poDate))}{field('Due date', fmtD(po.dueDate))}{field('Plant', po.plantNo || '—')}
          {field('Entered', po.source === 'manual' ? 'By hand' : 'Uploaded')}{field('Value (open lines)', money(total))}
          {field('Contact', <>{po.contact?.name ? `${po.contact.name}${po.contact.phone ? ' · ' + po.contact.phone : ''}${po.contact.email ? ' · ' + po.contact.email : ''}` : '—'} <a href="#" onClick={(e) => { e.preventDefault(); setContact(true); }} style={{ fontSize: 11, color: 'var(--info)', fontWeight: 600 }}>{po.contact?.name ? 'Edit' : 'Add'}</a></>)}
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap', fontSize: 12 }}>
          {(['pending', 'discussing', 'accepted', 'dispatched', 'discarded'] as const).filter((s) => counts(s)).map((s) => <span key={s} className="badge">{counts(s)} {s}</span>)}
        </div>
      </div>
      <div className="panel" style={{ overflowX: 'auto' }}>
        <table className="tbl" id="po-lines" style={{ minWidth: 1050 }}>
          <thead><tr><th style={{ width: 50 }}>Line</th><th style={{ width: 120 }}>Item code</th><th>Description</th><th style={{ width: 80 }}>Qty</th><th style={{ width: 90 }}>Price</th><th style={{ width: 90 }}>Value</th><th style={{ width: 100 }}>Delivery</th><th style={{ width: 140 }}>State</th><th style={{ width: 150 }}>Production</th><th style={{ width: 170 }}>Action</th></tr></thead>
          <tbody>{po.lines.map((l) => (
            <tr key={l.id} data-line={l.id}>
              <td className="mono">{l.lineNo ?? '—'}</td>
              <td className="mono" style={{ fontWeight: 700 }}>{l.itemCode}</td>
              <td><div>{l.description || l.material || '—'}</div>
                <div style={{ fontSize: 11, color: '#888' }}>{[l.drawingRef && `Drawing ${l.drawingRef}`, l.partialDispatch && 'Partial dispatch OK'].filter(Boolean).join(' · ')}</div>
                {l.discussion && l.status === 'discussing' && <div style={{ fontSize: 11, color: '#534AB7' }}><i className="ti ti-message" /> {l.discussion}</div>}
                {l.status === 'discarded' && <div style={{ fontSize: 11, color: '#791F1F' }}>Discarded: {l.discardReason ?? '—'}{l.discardedBy ? ` (${l.discardedBy}, ${fmtD(l.discardedAt)})` : ''}</div>}
                {l.fgOverrideReason && <div style={{ fontSize: 11, color: '#854F0B' }}>FG override: {l.fgOverrideReason}</div>}</td>
              <td>{l.qty} {l.unit}{l.qtyDispatched > 0 && <div style={{ fontSize: 10.5, color: '#888' }}>{l.qtyDispatched} sent</div>}</td>
              <td>{l.price ? money(l.price) : '—'}</td><td>{money(l.value)}</td>
              <td style={{ fontSize: 12 }}>{fmtD(l.deliveryDate ?? po.dueDate)}</td>
              <td><StatusBadge status={displayStatus(po, l)} /></td>
              <td style={{ fontSize: 12 }}><Production line={l} /></td>
              <td>{l.status === 'discarded'
                ? <button className="btn sm" disabled={undo.isPending} onClick={() => undo.mutate(l)}><i className="ti ti-arrow-back-up" /> Undo</button>
                : <LineActions po={po} line={l} onAccept={(_p, line) => setAccepting(line)} onAsk={(line, kind) => setAsking({ line, kind })} />}</td>
            </tr>))}</tbody>
        </table>
      </div>
      {accepting && <AcceptLine po={po} line={accepting} onClose={() => setAccepting(null)} />}
      {asking && <AskReason line={asking.line} kind={asking.kind} onClose={() => setAsking(null)} />}
      {contact && <EditContact po={po} onClose={() => setContact(false)} />}
      {diff && <PoDiff poId={po.id} onClose={() => setDiff(false)} />}
    </div>
  );
}

const Back = () => <Link to="/sale-orders" className="btn sm" style={{ marginBottom: 12, display: 'inline-flex' }}><i className="ti ti-arrow-left" /> PO inbox</Link>;
