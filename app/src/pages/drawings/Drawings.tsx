import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, openFile, type FileRef } from '../../lib/api';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../lib/toast';
import { FileDrop, FileList } from '../../components/Files';
import { fmtD } from '../rm/shared';

export type Drawing = { id: string; item: string; type: 'customer' | 'suru'; revision: string; customerRef: string; suruRef: string; orderId: string | null;
  file: FileRef | null; notes: string; current: boolean; createdAt: string; version: number };
const no = (d: Drawing) => (d.type === 'customer' ? d.customerRef : d.suruRef);

/** Drawing revisions for one product (Product hub) or all products (Drawing register). */
export function DrawingTable({ item, onAdd }: { item?: string; onAdd?: (preset?: Partial<Drawing>) => void }) {
  const toast = useToast();
  const q = useQuery({ queryKey: ['drawings', item ?? ''], queryFn: () => api<Drawing[]>(`/drawings${item ? `?item=${encodeURIComponent(item)}` : ''}`) });
  const [s, setS] = useState(''); const [all, setAll] = useState(false);
  const sl = s.trim().toLowerCase();
  const rows = (q.data ?? []).filter((d) => (all || d.current) && (!sl || [d.item, no(d), d.revision, d.notes].some((v) => v.toLowerCase().includes(sl))));
  return (
    <div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 10 }}>
        {!item && <input placeholder="Search product code, drawing no..." value={s} onChange={(e) => setS(e.target.value)} style={{ padding: '8px 12px', border: '1px solid #D8D8D8', borderRadius: 8, fontSize: 12, width: 300, fontFamily: 'inherit' }} />}
        <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}><input type="checkbox" aria-label="Show old revisions" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show old revisions</label>
        <div style={{ flex: 1 }} />
        {onAdd && <button type="button" className="btn primary sm" onClick={() => onAdd()}><i className="ti ti-plus" /> {item ? 'Add drawing / new revision' : 'Register drawing'}</button>}
      </div>
      {q.error && <div className="serr show" role="alert">{(q.error as Error).message}</div>}
      <div className="panel">
        <table className="tbl" id="drawings-table"><thead><tr>{!item && <th>Product code</th>}<th style={{ width: 95 }}>Type</th><th>Drawing no.</th><th style={{ width: 70 }}>Rev</th><th>File</th><th style={{ width: 95 }}>Added</th><th>Notes</th>{onAdd && <th style={{ width: 110 }} />}</tr></thead>
          <tbody>
            {q.isLoading && <tr><td colSpan={8} className="empty">Loading…</td></tr>}
            {!q.isLoading && !rows.length && <tr><td colSpan={8} className="empty">{q.data?.length ? 'No drawings match.' : 'No drawings registered yet.'}</td></tr>}
            {rows.map((d) => (
              <tr key={d.id} style={{ opacity: d.current ? 1 : 0.55 }}>{!item && <td className="mono" style={{ fontWeight: 700 }}>{d.item}</td>}
                <td><span className="badge">{d.type === 'customer' ? 'Customer' : 'Suru'}</span></td>
                <td className="mono">{no(d)}</td><td><strong>{d.revision}</strong>{!d.current && <div style={{ fontSize: 10, color: '#888' }}>superseded</div>}</td>
                <td>{d.file ? <a href="#" onClick={(e) => { e.preventDefault(); openFile(d.file!).catch((x) => toast((x as Error).message, 'warn')); }} style={{ fontSize: 12, fontWeight: 600 }}><i className="ti ti-file-type-pdf" /> {d.file.name}</a> : <span style={{ color: '#888', fontSize: 11.5 }}>No file</span>}</td>
                <td style={{ fontSize: 11.5 }}>{fmtD(d.createdAt)}</td><td style={{ fontSize: 11.5 }}>{d.notes || '—'}</td>
                {onAdd && <td>{d.current && <button type="button" className="btn sm" onClick={() => onAdd({ item: d.item, type: d.type, customerRef: d.customerRef, suruRef: d.suruRef })}>New revision</button>}</td>}</tr>
            ))}
          </tbody></table>
      </div>
    </div>
  );
}

/** Register a drawing or a new revision. A new revision supersedes the current one of the same type. */
export function DrawingForm({ preset, onClose }: { preset?: Partial<Drawing>; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const products = useQuery({ queryKey: ['products'], queryFn: () => api<{ code: string; name: string }[]>('/products'), enabled: !preset?.item });
  const [f, setF] = useState({ item: preset?.item ?? '', type: (preset?.type ?? 'customer') as 'customer' | 'suru', drawingNo: preset?.type === 'suru' ? preset?.suruRef ?? '' : preset?.customerRef ?? '', revision: '', notes: '' });
  const [file, setFile] = useState<FileRef | null>(null);
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const go = useMutation({
    mutationFn: () => api<{ id: string }>('/drawings', { method: 'POST', body: { ...f, file } }),
    onSuccess: () => { for (const k of ['drawings', 'products', 'product']) void qc.invalidateQueries({ queryKey: [k] }); toast(`Drawing ${f.drawingNo} rev ${f.revision} registered for ${f.item}.`); onClose(); },
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); },
  });
  const bad = (k: string) => (err?.field === k ? ' bad' : '');
  return (
    <div className="modal-bg open" role="dialog" aria-label="Register drawing" style={{ zIndex: 1100 }}>
      <div className="modal">
        <div className="mh"><span className="mt">{preset?.item ? `Drawing — ${preset.item}` : 'Register drawing'}</span><button className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err.msg}</div>}
        {!preset?.item && <div className={'fg' + bad('item')}><label>Product code <span className="req">*</span></label>
          <input aria-label="Drawing product" list="dwg-products" placeholder="Type or pick a product code" value={f.item} onChange={(e) => setF({ ...f, item: e.target.value })} />
          <datalist id="dwg-products">{(products.data ?? []).map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</datalist></div>}
        <div className="fr3">
          <div className="fg"><label>Type</label><select aria-label="Drawing type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as 'customer' | 'suru' })}><option value="customer">Customer drawing</option><option value="suru">Suru internal</option></select></div>
          <div className={'fg' + bad('drawingNo')}><label>Drawing no. <span className="req">*</span></label><input aria-label="Drawing no" value={f.drawingNo} onChange={(e) => setF({ ...f, drawingNo: e.target.value })} /></div>
          <div className={'fg' + bad('revision')}><label>Revision <span className="req">*</span></label><input aria-label="Drawing revision" placeholder="A, B, 01…" value={f.revision} onChange={(e) => setF({ ...f, revision: e.target.value })} /></div>
        </div>
        <div className="fg"><label>Notes</label><input aria-label="Drawing notes" placeholder="What changed in this revision" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
        <div className={'fg' + bad('file')}><label>Drawing file <span className="req">*</span></label>
          {file ? <FileList files={[file]} onRemove={() => setFile(null)} /> : <FileDrop kind="drawing" entity={f.item || 'unassigned'} multiple={false} accept=".pdf,.png,.jpg,.jpeg,.dwg,.dxf,.step,.stp,.igs,.iges" label="Upload the drawing (PDF, image or CAD)" onUploaded={setFile} />}</div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={go.isPending} onClick={() => { setErr(null); go.mutate(); }}>Register</button></div>
      </div>
    </div>
  );
}

// Drawing register — every drawing and revision, per Product Code.
export function DrawingRegister() {
  const { can } = useAuth();
  const [open, setOpen] = useState<Partial<Drawing> | null | undefined>(undefined);
  const edit = can('productdata') || can('poinbox');
  return (
    <div>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Drawing register</div>
      <div style={{ fontSize: 11, color: '#888', marginBottom: 14 }}>Customer and Suru drawings per Product Code. Adding a revision supersedes the previous one; the product master shows the current drawing number.</div>
      <DrawingTable onAdd={edit ? (p) => setOpen(p ?? null) : undefined} />
      {open !== undefined && <DrawingForm preset={open ?? undefined} onClose={() => setOpen(undefined)} />}
    </div>
  );
}
