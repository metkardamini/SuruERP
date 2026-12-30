import { Fragment, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, openFile, type FileRef } from '../../lib/api';
import { normCode } from '../../lib/normCode';
import { useToast } from '../../lib/toast';
import type { Po } from './types';
import { CustomerLogo } from '../../components/CustomerLogo';
import { CustomerForm } from '../Customers';
import { createPortal } from 'react-dom';

type Customer = { id: string; name: string; active: boolean };
type Product = { code: string; name: string; uom: string };
type Line = { lineNo: string; itemCode: string; description: string; qty: string; unit: string; price: string; deliveryDate: string; drawingRef: string; partialDispatch: boolean };
const blankLine = (n: number): Line => ({ lineNo: String(n * 10), itemCode: '', description: '', qty: '', unit: 'Nos', price: '', deliveryDate: '', drawingRef: '', partialDispatch: false });
const iso = (d: Date) => d.toISOString().slice(0, 10);
const cell = { padding: '6px 8px', border: '1px solid #D8D8D8', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', width: '100%', boxSizing: 'border-box' } as const;
const GRID = '.45fr 1.1fr 1.7fr .55fr .6fr .7fr .9fr .8fr .45fr 26px';
const isBlank = (l: Line) => !l.itemCode.trim() && !l.description.trim() && !l.qty.trim() && !l.price.trim();

// Add PO manually (original subManual). Item code = Product Code; known codes fill the description. The PO and its
// lines are saved together; a PO number that already exists is refused (upload the revised PDF instead).
export type PoRead = {
  customerName: string; customerGstin: string; customerAddress: string; customer: { id: string; name: string; confidence: 'exact' | 'near' | 'several'; others: { id: string; name: string }[] } | null;
  poNo: string; poDate: string; dueDate: string; plantNo: string; contact: { name: string; phone: string; email: string };
  items: { lineNo: string; itemCode: string; readCode: string; description: string; qty: number; unit: string; price: number | null; drawingRef: string; deliveryDate: string;
    product: { code: string; name: string; viaAlias: boolean } | null; lastOrdered: { poNo: string; poDate: string | null; customer: string; qty: number; unit: string; price: number | null } | null }[];
  duplicateOf: { id: string; poNo: string; customer: string; poDate: string | null } | null; warnings: string[];
};
type Hint = PoRead['items'][number] | null;

export function AddPo({ onClose, read, file, problem, intakeId, note: warn }: { onClose: () => void; read?: PoRead | null; file?: FileRef | null; problem?: string | null; intakeId?: string; note?: string }) {
  const uploaded = file !== undefined;
  const [addingCustomer, setAddingCustomer] = useState(false);
  const toast = useToast(); const qc = useQueryClient(); const nav = useNavigate();
  const customers = useQuery({ queryKey: ['customers'], queryFn: () => api<Customer[]>('/customers') });
  const products = useQuery({ queryKey: ['products'], queryFn: () => api<Product[]>('/products') });
  const [f, setF] = useState({ customerId: read?.customer?.id ?? '', poNo: read?.poNo ?? '', poDate: read?.poDate || iso(new Date()), dueDate: read?.dueDate ?? '', plantNo: read?.plantNo ?? '',
    contactName: read?.contact.name ?? '', contactPhone: read?.contact.phone ?? '', contactEmail: read?.contact.email ?? '' });
  const [lines, setLines] = useState<Line[]>(read?.items.length ? read.items.map((x, i) => ({ lineNo: x.lineNo || String((i + 1) * 10), itemCode: x.itemCode, description: x.description, qty: x.qty ? String(x.qty) : '',
    unit: x.unit || 'Nos', price: x.price != null ? String(x.price) : '', deliveryDate: x.deliveryDate, drawingRef: x.drawingRef, partialDispatch: false })) : [blankLine(1)]);
  const [hints, setHints] = useState<Hint[]>(read?.items.map((x) => x) ?? []);
  const [err, setErr] = useState<{ msg: string; field?: string; lines?: number[] } | null>(null);
  const kept = () => lines.filter((l) => !isBlank(l));
  const save = useMutation({
    mutationFn: () => api<Po>('/sale-orders', { method: 'POST', body: {
      customerId: f.customerId, poNo: f.poNo, poDate: f.poDate, dueDate: f.dueDate, plantNo: f.plantNo, contact: { name: f.contactName, phone: f.contactPhone, email: f.contactEmail },
      lines: kept().map((l) => ({ ...l, deliveryDate: l.deliveryDate || null })),
      ...(uploaded ? { source: 'uploaded', file: file ?? null } : {}), ...(intakeId ? { intakeId } : {}),
    } }),
    onSuccess: (po) => {
      void qc.invalidateQueries({ queryKey: ['sale-orders'] }); if (intakeId) void qc.invalidateQueries({ queryKey: ['email-inbox'] });
      toast(`PO ${po.poNo} added with ${po.lines.length} line${po.lines.length > 1 ? 's' : ''}${po.isReReceived ? ' — marked Re-received for review' : ''}.`); onClose();
      setTimeout(() => document.querySelector(`tr[data-po-id="${po.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 200);
    },
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); },
  });
  const setLine = (i: number, k: keyof Line, v: string | boolean) => setLines(lines.map((l, j) => {
    if (j !== i) return l;
    const n = { ...l, [k]: v };
    if (k === 'itemCode') { const p = products.data?.find((x) => normCode(x.code) === normCode(String(v))); if (p && !l.description) { n.description = p.name; n.unit = p.uom || n.unit; } }
    return n;
  }));
  const submit = (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    // Same checks, order and words as the original window; the server checks again (and the duplicate PO number).
    if (!f.customerId || !f.poNo.trim() || !f.dueDate) return setErr({ msg: 'Select customer, enter PO number and due date.', field: !f.customerId ? 'customerId' : !f.poNo.trim() ? 'poNo' : 'dueDate' });
    const ls = kept();
    if (!ls.length) return setErr({ msg: 'Add at least one line item.', field: 'lines' });
    const missing = lines.map((l, i) => (!isBlank(l) && !l.itemCode.trim() ? i : -1)).filter((i) => i >= 0);
    if (missing.length) return setErr({ msg: `Item code is required for line item${missing.length > 1 ? 's' : ''}: ${missing.map((i) => lines[i].lineNo || (i + 1) * 10).join(', ')}.`, field: 'lines', lines: missing });
    save.mutate();
  };
  const fg = (k: string) => 'fg' + (err?.field === k ? ' bad' : '');
  const badLine = (i: number) => (err?.lines?.includes(i) ? ' bad' : '');
  return (
    <div className="modal-bg open" role="dialog" aria-label={uploaded ? 'Check uploaded PO' : 'Add PO manually'}>
      <form className="modal wide" style={{ maxWidth: 1000 }} onSubmit={submit}>
        <div className="mh"><span className="mt">{uploaded ? 'Check the PO before saving' : 'Add PO manually'}</span><button type="button" className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err.msg}{err.field === 'poNo' && /already exists/.test(err.msg) && <> <a href="#" onClick={(e) => { e.preventDefault(); onClose(); nav('/sale-orders?q=' + encodeURIComponent(f.poNo)); }}>Find it in the inbox</a></>}</div>}
        {warn && <div role="note" style={note('#FCEBEB', '#791F1F')}><i className="ti ti-alert-triangle" /> {warn}</div>}
        {uploaded && <UploadBanner read={read ?? null} file={file ?? null} problem={problem ?? null} customerId={f.customerId} onPick={(id) => setF({ ...f, customerId: id })} onAddCustomer={() => setAddingCustomer(true)} />}
        {addingCustomer && read && createPortal(<CustomerForm initial={null} prefill={{ name: read.customerName, gst: read.customerGstin, address: read.customerAddress, shipAddress: read.customerAddress, contact: read.contact.name, phone: read.contact.phone, email: read.contact.email }}
          onClose={() => setAddingCustomer(false)} onSaved={(c) => { setAddingCustomer(false); void qc.invalidateQueries({ queryKey: ['customers'] }); setF((cur) => ({ ...cur, customerId: c.id })); toast(`Customer ${c.name} added and selected for this PO.`); }} />, document.body)}
        <div className="fr2">
          <div className={fg('customerId')}><label>Customer <span className="req">*</span></label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>{f.customerId && <CustomerLogo id={f.customerId} name={(customers.data ?? []).find((c) => c.id === f.customerId)?.name ?? ''} size={34} />}
            <select style={{ flex: 1 }} aria-label="Customer" value={f.customerId} onChange={(e) => setF({ ...f, customerId: e.target.value })}><option value="">Select customer...</option>{(customers.data ?? []).filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div></div>
          <div className={fg('poNo')}><label>PO number <span className="req">*</span></label><input aria-label="PO number" placeholder="e.g. 4508063366" value={f.poNo} onChange={(e) => setF({ ...f, poNo: e.target.value })} /></div>
        </div>
        <div className="fr3">
          <div className={fg('poDate')}><label>PO date</label><input aria-label="PO date" type="date" value={f.poDate} onChange={(e) => setF({ ...f, poDate: e.target.value })} /></div>
          <div className={fg('dueDate')}><label>Due date <span className="req">*</span></label><input aria-label="Due date" type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></div>
          <div className="fg"><label>Plant number</label><input aria-label="Plant number" placeholder="e.g. KSB-PUNE-01" value={f.plantNo} onChange={(e) => setF({ ...f, plantNo: e.target.value })} /></div>
        </div>
        <div className="fr3">
          <div className="fg"><label>Contact person</label><input aria-label="Contact person" value={f.contactName} onChange={(e) => setF({ ...f, contactName: e.target.value })} /></div>
          <div className="fg"><label>Contact phone</label><input aria-label="Contact phone" value={f.contactPhone} onChange={(e) => setF({ ...f, contactPhone: e.target.value })} /></div>
          <div className="fg"><label>Contact email</label><input aria-label="Contact email" value={f.contactEmail} onChange={(e) => setF({ ...f, contactEmail: e.target.value })} /></div>
        </div>
        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em', color: '#888', margin: '.85rem 0 .5rem' }}>Line items</div>
        <div className={err?.field === 'lines' && !err.lines ? 'fg bad' : ''} style={{ overflowX: 'auto' }}>
          <div style={{ minWidth: 860 }}>
            <div style={{ display: 'grid', gridTemplateColumns: GRID, gap: 6, fontSize: 10.5, color: '#888', fontWeight: 600, marginBottom: 4 }}>
              <span>Line</span><span>Item code *</span><span>Description</span><span>Qty *</span><span>Unit</span><span>Price (₹)</span><span>Delivery date</span><span>Drawing ref</span><span title="Customer accepts part deliveries">Partial</span><span />
            </div>
            {lines.map((l, i) => (<Fragment key={i}>
              <div style={{ display: 'grid', gridTemplateColumns: GRID, gap: 6, marginBottom: 6 }}>
                <input aria-label={`Line ${i + 1} number`} style={cell} value={l.lineNo} onChange={(e) => setLine(i, 'lineNo', e.target.value)} />
                <input aria-label={`Line ${i + 1} item code`} className={badLine(i)} list="pm-codes" style={cell} value={l.itemCode} onChange={(e) => setLine(i, 'itemCode', e.target.value)} />
                <input aria-label={`Line ${i + 1} description`} style={cell} value={l.description} onChange={(e) => setLine(i, 'description', e.target.value)} />
                <input aria-label={`Line ${i + 1} qty`} type="number" min="0" style={cell} value={l.qty} onChange={(e) => setLine(i, 'qty', e.target.value)} />
                <select aria-label={`Line ${i + 1} unit`} style={cell} value={l.unit} onChange={(e) => setLine(i, 'unit', e.target.value)}>{['Nos', 'Set', 'kg', 'm'].map((u) => <option key={u}>{u}</option>)}</select>
                <input aria-label={`Line ${i + 1} price`} type="number" min="0" step="0.01" style={cell} value={l.price} onChange={(e) => setLine(i, 'price', e.target.value)} />
                <input aria-label={`Line ${i + 1} delivery date`} type="date" style={cell} value={l.deliveryDate} onChange={(e) => setLine(i, 'deliveryDate', e.target.value)} />
                <input aria-label={`Line ${i + 1} drawing ref`} style={cell} value={l.drawingRef} onChange={(e) => setLine(i, 'drawingRef', e.target.value)} />
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}><input type="checkbox" aria-label={`Line ${i + 1} partial dispatch`} checked={l.partialDispatch} onChange={(e) => setLine(i, 'partialDispatch', e.target.checked)} /></label>
                <button type="button" aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => { setLines(lines.filter((_, j) => j !== i)); setHints(hints.filter((_, j) => j !== i)); }} style={{ background: 'none', border: '1px solid #D8D8D8', borderRadius: 6, cursor: 'pointer', color: '#A32D2D' }}>x</button>
              </div>
              {hints[i] && <LineHint h={hints[i]!} code={l.itemCode} known={!!products.data?.some((x) => normCode(x.code) === normCode(l.itemCode))} />}
            </Fragment>))}
          </div>
          <datalist id="pm-codes">{(products.data ?? []).map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</datalist>
        </div>
        <button type="button" className="btn sm" onClick={() => { setLines([...lines, blankLine(lines.length + 1)]); setHints([...hints, null]); }} style={{ margin: '.5rem 0' }}><i className="ti ti-plus" /> Add line item</button>
        <div style={{ fontSize: 10.5, color: '#888' }}>Empty rows are ignored. Leave the delivery date empty to use the PO due date. Item code = Product Code; a new code gets a Product master entry when the line is accepted.</div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: '.85rem' }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={save.isPending}>{save.isPending ? 'Adding…' : 'Add to PO inbox'}</button>
        </div>
      </form>
    </div>
  );
}

const note = (bg: string, fg: string) => ({ background: bg, color: fg, borderRadius: 8, padding: '8px 12px', fontSize: 12, marginBottom: 10 }) as const;
const money = (n: number | null) => (n == null ? '' : ` at ₹${n.toLocaleString('en-IN')}`);
const day = (d: string | null) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

/** What was read, and what to check: reading problems, customer match, PO number already in the inbox. */
function UploadBanner({ read, file, problem, customerId, onPick, onAddCustomer }: { read: PoRead | null; file: FileRef | null; problem: string | null; customerId: string; onPick: (id: string) => void; onAddCustomer?: () => void }) {
  const c = read?.customer;
  return (
    <div data-testid="upload-banner">
      <div style={note('var(--accent-soft)', 'var(--accent-ink)')}>
        {problem ? <><strong>Fill in by hand.</strong> {problem}</> : <><strong>Read automatically — check every field before saving.</strong> Nothing is saved until you press Add.</>}
        {file && <> · <a href="#" onClick={(e) => { e.preventDefault(); void openFile(file); }} style={{ fontWeight: 600 }}>Open {file.name}</a></>}
      </div>
      {read && read.customerName && (!c ? <div style={{ ...note('#FCEBEB', '#791F1F'), display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between' }}>
          <span>The PO is from “{read.customerName}”{read.customerGstin ? ` (GSTIN ${read.customerGstin})` : ''}, which is not in the customer master. {customerId ? 'You picked a customer below — check it is right.' : 'Add them now, or pick the right customer below.'}</span>
          {!customerId && onAddCustomer && <button type="button" className="btn sm primary" style={{ flexShrink: 0 }} onClick={onAddCustomer}><i className="ti ti-user-plus" /> Add as new customer</button>}</div>
        : c.confidence !== 'exact' && <div style={note('#FFF3E0', '#854F0B')}>The PO says “{read.customerName}”. {c.confidence === 'near' ? <>Matched to <strong>{c.name}</strong> — check it is the same company.</> : <>Several customers are close: {[c, ...c.others].map((o, i) => <span key={o.id}>{i ? ', ' : ''}<a href="#" onClick={(e) => { e.preventDefault(); onPick(o.id); }} style={{ fontWeight: o.id === customerId ? 700 : 500 }}>{o.name}</a></span>)}. Pick the right one.</>}</div>)}
      {read?.duplicateOf && <div style={note('#F3E8FB', '#6B2FA0')}>PO {read.duplicateOf.poNo} ({read.duplicateOf.customer}{read.duplicateOf.poDate ? `, ${day(read.duplicateOf.poDate)}` : ''}) is already in the inbox. Saving this copy marks it <strong>Re-received</strong>, so you can compare the two before acting.</div>}
      {read && read.warnings.length > 0 && <div style={note('#FFF3E0', '#854F0B')}>{read.warnings.join(' ')}</div>}
    </div>
  );
}

/** Per line: whether the code is a known Product Code, and when it was last ordered. */
function LineHint({ h, code, known }: { h: NonNullable<Hint>; code: string; known: boolean }) {
  const bits: React.ReactNode[] = [];
  if (!code.trim()) bits.push(<span key="n" style={{ color: '#A32D2D' }}>No item code read — enter it.</span>);
  else if (!known) bits.push(<span key="k" style={{ color: '#854F0B' }}>New Product Code — a Product master entry is created when the line is accepted.</span>);
  else if (h.product?.viaAlias) bits.push(<span key="a" style={{ color: '#27500A' }}>Customer code {h.readCode} → our Product Code {h.product.code}.</span>);
  else if (h.readCode && h.readCode !== code) bits.push(<span key="z" style={{ color: '#27500A' }}>Read as {h.readCode} — same Product Code.</span>);
  if (h.lastOrdered) bits.push(<span key="l">Last ordered on PO {h.lastOrdered.poNo}{h.lastOrdered.poDate ? ` (${day(h.lastOrdered.poDate)})` : ''}: {h.lastOrdered.qty} {h.lastOrdered.unit}{money(h.lastOrdered.price)}.</span>);
  else if (code.trim()) bits.push(<span key="f">First order for this item.</span>);
  return <div className="line-hint" style={{ fontSize: 10.5, color: '#666', margin: '-3px 0 8px 4px', display: 'flex', gap: 10, flexWrap: 'wrap' }}>{bits}</div>;
}
