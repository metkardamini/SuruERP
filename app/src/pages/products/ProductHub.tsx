import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type FileRef } from '../../lib/api';
import { FileDrop, FileList } from '../../components/Files';
import { DrawingForm, DrawingTable, type Drawing } from '../drawings/Drawings';
import { useToast } from '../../lib/toast';
import { type Alias, type Dims, type Product, type ProductDetail, sectionHead } from './types';
import { BomTab } from './BomTab';
import { RoutingTab } from './RoutingTab';

export type HubTab = 'details' | 'bom' | 'routing' | 'drawings' | 'stock';
type Customer = { id: string; name: string };
type Form = { code: string; name: string; material: string; type: 'single' | 'assembly'; uom: string; hsn: string; weight: string; customerDrawingNo: string; suruDrawingNo: string; dims: Dims; aliases: Alias[]; documents: FileRef[] };
const EMPTY: Form = { code: '', name: '', material: '', type: 'single', uom: 'Nos', hsn: '', weight: '', customerDrawingNo: '', suruDrawingNo: '', dims: { od: '', id: '', length: '', width: '', notes: '' }, aliases: [], documents: [] };
const toForm = (p: Product): Form => ({ ...p, weight: p.weight == null ? '' : String(p.weight) });
const small = { width: '100%', padding: '7px 8px', border: '1px solid #D8D8D8', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', boxSizing: 'border-box' } as const;

// Product hub — one window per product with tabs, like the original ERP: details, BOM, routing, drawings, stock.
export function ProductHub({ productId, initialTab, onClose, onCreated }: { productId: string | null; initialTab: HubTab; onClose: () => void; onCreated: (id: string) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [tab, setTab] = useState<HubTab>(productId ? initialTab : 'details');
  const detail = useQuery({ queryKey: ['product', productId], queryFn: () => api<ProductDetail>(`/products/${productId}`), enabled: !!productId });
  const customers = useQuery({ queryKey: ['customers'], queryFn: () => api<Customer[]>('/customers') });
  const [f, setF] = useState<Form>(EMPTY);
  const [dwg, setDwg] = useState<Partial<Drawing> | null>(null);
  // BR-PROD-004/005: a new product is saved together with its drawing (it goes into the Drawing register too).
  const [first, setFirst] = useState<{ type: 'customer' | 'suru'; drawingNo: string; revision: string; file: FileRef | null }>({ type: 'customer', drawingNo: '', revision: '', file: null });
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const p = detail.data?.product;
  useEffect(() => { if (p) setF(toForm(p)); }, [p]);
  useEffect(() => { setErr(null); }, [tab]);

  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, weight: f.weight.trim() === '' ? null : f.weight };
      return p ? api<Product>(`/products/${p.id}`, { method: 'PUT', body: { ...body, version: p.version } }) : api<Product>('/products', { method: 'POST', body: { ...body, drawing: first } });
    },
    onSuccess: (saved) => {
      void qc.invalidateQueries({ queryKey: ['products'] }); void qc.invalidateQueries({ queryKey: ['product', saved.id] });
      if (p) toast('Product updated.'); else { toast(`Product ${saved.code} saved as ${saved.id}. BOM and Routing are now unlocked.`); onCreated(saved.id); }
    },
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); if (ae.code === 'stale') void detail.refetch(); },
  });
  const submit = () => {
    setErr(null);
    if (!f.code.trim()) return setErr({ msg: 'Product code is required.', field: 'code' });
    if (!f.name.trim()) return setErr({ msg: 'Product name is required.', field: 'name' });
    if (!p && !first.file) return setErr({ msg: 'Drawing upload is mandatory for new products (BR-PROD-004).', field: 'drawing' });
    save.mutate();
  };
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const setDim = (k: keyof Dims) => (e: { target: { value: string } }) => setF({ ...f, dims: { ...f.dims, [k]: e.target.value } });
  const setAlias = (i: number, k: keyof Alias, v: string) => setF({ ...f, aliases: f.aliases.map((a, j) => (j === i ? { ...a, [k]: v } : a)) });
  const fg = (k: string) => 'fg' + (err?.field === k ? ' bad' : '');
  const locked = !p;
  const badge = (ok: boolean) => p && <span style={{ fontSize: 9.5, padding: '1px 6px', borderRadius: 8, fontWeight: 600, background: ok ? '#EAF3DE' : '#FCEBEB', color: ok ? '#27500A' : '#791F1F' }}>{ok ? 'Defined' : 'Missing'}</span>;
  const tabBtn = (t: HubTab, label: ReactNode, needsSaved = false) => (
    <div role="tab" aria-selected={tab === t} onClick={() => !(needsSaved && locked) && setTab(t)}
      style={{ paddingBottom: 10, fontSize: 13, fontWeight: tab === t ? 700 : 400, color: tab === t ? '#1C1C1E' : '#888', borderBottom: `2.5px solid ${tab === t ? 'var(--accent)' : 'transparent'}`, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, ...(needsSaved && locked ? { opacity: 0.4, pointerEvents: 'none' } : {}) }}>{label}</div>
  );
  const saveProductBtn = <button className="btn primary" disabled={save.isPending} onClick={submit}><i className="ti ti-check" /> {save.isPending ? 'Saving…' : 'Save product'}</button>;

  return (
    <div className="modal-bg open" role="dialog" aria-label={p ? `Product ${p.code}` : 'Add product'}>
      <div className="modal wide" style={{ maxWidth: 860 }}>
        <div className="mh">
          <div>
            <span className="mt" style={{ fontFamily: 'monospace' }}>{p ? p.code : productId ? 'Loading…' : 'Add product'}</span>
            <div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>{p ? p.name : 'New product — save to unlock BOM, Routing, and Stock'}</div>
          </div>
          <button className="xb" onClick={onClose}>✕</button>
        </div>
        {err && <div className="serr show" role="alert">{err.msg}</div>}
        {detail.error && <div className="serr show" role="alert">{(detail.error as Error).message}</div>}
        <div style={{ display: 'flex', gap: 22, borderBottom: '1px solid #E5E5EA', marginBottom: 18, flexWrap: 'wrap' }} role="tablist">
          {tabBtn('details', 'Product details')}
          {tabBtn('bom', <>Bill of material {badge(!!detail.data?.bom)}</>, true)}
          {tabBtn('routing', <>Routing {badge(!!detail.data?.routings.some((r) => r.status !== 'superseded'))}</>, true)}
          {tabBtn('drawings', 'Drawings')}
          {tabBtn('stock', 'Stock', true)}
        </div>
        {locked && <div style={{ background: 'var(--accent-soft)', border: '1px solid var(--accent)', borderRadius: 8, padding: '8px 12px', fontSize: 11.5, color: 'var(--accent-ink)', marginBottom: 14 }}><i className="ti ti-info-circle" /> Save the product on this tab first — Bill of Material, Routing, and Stock unlock once it has a saved Product code.</div>}

        {tab === 'details' && (
          <div style={{ maxHeight: '64vh', overflowY: 'auto', paddingRight: 4 }}>
            <div style={sectionHead}>Core information</div>
            <div className="fr2">
              <div className={fg('code')}><label>Product code <span className="req">*</span></label><input aria-label="Product code" placeholder="e.g. IN003910 (= Customer Item No.)" value={f.code} onChange={set('code')} disabled={!!p} /></div>
              <div className="fg"><label>Material grade</label><input aria-label="Material grade" placeholder="e.g. SS316" value={f.material} onChange={set('material')} /></div>
            </div>
            <div className={fg('name')}><label>Product name <span className="req">*</span></label><input aria-label="Product name" placeholder="Suru internal product name" value={f.name} onChange={set('name')} /></div>
            <div className="fr2">
              <div className="fg"><label>Product type <span className="req">*</span></label>
                <div style={{ display: 'flex', gap: 8, marginTop: 5 }}>
                  {(['single', 'assembly'] as const).map((t) => <button key={t} type="button" className={'btn pm-type-btn' + (f.type === t ? ' on' : '')} style={{ flex: 1, ...(f.type === t ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-ink)', fontWeight: 700 } : {}) }} onClick={() => setF({ ...f, type: t })}>{t === 'single' ? 'Single part' : 'Assembly'}</button>)}
                </div>
              </div>
              <div className="fg"><label>UOM</label><input aria-label="UOM" placeholder="Nos" value={f.uom} onChange={set('uom')} /></div>
            </div>
            <div className="fr2">
              <div className={fg('hsn')}><label>HSN code</label><input aria-label="HSN code" maxLength={8} placeholder="e.g. 84139120" value={f.hsn} onChange={set('hsn')} /><div style={{ fontSize: 10, color: '#888', marginTop: 3 }}>GST tax classification — appears on purchase orders and dispatch documents</div></div>
              <div className="fg" />
            </div>
            {!p && (
              <>
                <div className="divr" />
                <div style={sectionHead}>Drawing <span className="req">*</span> <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, fontSize: 10 }}>(mandatory for a new product — it is added to the Drawing register)</span></div>
                <div className={fg('drawing')}>
                  <div className="fr3">
                    <div className="fg"><label>Drawing type</label><select aria-label="New drawing type" value={first.type} onChange={(e) => setFirst({ ...first, type: e.target.value as 'customer' | 'suru' })}><option value="customer">Customer drawing</option><option value="suru">Suru internal</option></select></div>
                    <div className="fg"><label>Drawing no.</label><input aria-label="New drawing no" placeholder="Blank = the Product code" value={first.drawingNo} onChange={(e) => setFirst({ ...first, drawingNo: e.target.value })} /></div>
                    <div className="fg"><label>Revision</label><input aria-label="New drawing revision" placeholder="A, 01… (01 if blank)" value={first.revision} onChange={(e) => setFirst({ ...first, revision: e.target.value })} /></div>
                  </div>
                  {first.file ? <FileList files={[first.file]} onRemove={() => setFirst({ ...first, file: null })} />
                    : <FileDrop kind="drawing" entity={f.code || 'new-product'} multiple={false} accept=".pdf,.png,.jpg,.jpeg,.dwg,.dxf,.step,.stp,.igs,.iges" label="Upload the drawing (PDF, image or CAD)" onUploaded={(file) => setFirst((cur) => ({ ...cur, file }))} />}
                </div>
              </>
            )}
            <div className="divr" />
            <div style={sectionHead}>Dimensions &amp; weight</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '.8rem' }}>
              <div className="fg"><label>OD (mm)</label><input aria-label="OD (mm)" placeholder="50" value={f.dims.od} onChange={setDim('od')} /></div>
              <div className="fg"><label>ID (mm)</label><input aria-label="ID (mm)" placeholder="25" value={f.dims.id} onChange={setDim('id')} /></div>
              <div className="fg"><label>Length (mm)</label><input aria-label="Length (mm)" placeholder="200" value={f.dims.length} onChange={setDim('length')} /></div>
              <div className="fg"><label>Width (mm)</label><input aria-label="Width (mm)" value={f.dims.width} onChange={setDim('width')} /></div>
            </div>
            <div className="fr2">
              <div className={fg('weight')}><label>Weight (kg)</label><input aria-label="Weight (kg)" type="number" step="0.001" placeholder="2.500" value={f.weight} onChange={set('weight')} /></div>
              <div className="fg"><label>Dimension notes</label><input aria-label="Dimension notes" placeholder="e.g. Tolerance +/-0.02mm" value={f.dims.notes} onChange={setDim('notes')} /></div>
            </div>
            <div className="divr" />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <div style={{ ...sectionHead, marginBottom: 0 }}>Customer aliases <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, fontSize: 10 }}>(same product, different customer names)</span></div>
              <button type="button" className="btn sm" onClick={() => setF({ ...f, aliases: [...f.aliases, { customerId: '', aliasName: '', custDrawingNo: '' }] })}><i className="ti ti-plus" /> Add</button>
            </div>
            {!f.aliases.length && <div style={{ fontSize: 12, color: '#aaa', padding: '6px 0' }}>No aliases yet. Click Add to link a customer.</div>}
            {f.aliases.map((a, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 28px', gap: 8, marginBottom: 8, alignItems: 'end' }}>
                <div><label style={{ fontSize: 11, color: '#888', display: 'block', marginBottom: 3 }}>Customer</label>
                  <select aria-label={`Alias ${i + 1} customer`} value={a.customerId} onChange={(e) => setAlias(i, 'customerId', e.target.value)} style={small}><option value="">Select...</option>{(customers.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
                <div><label style={{ fontSize: 11, color: '#888', display: 'block', marginBottom: 3 }}>Their name for this product</label><input aria-label={`Alias ${i + 1} name`} placeholder="e.g. Pump Body A" value={a.aliasName} onChange={(e) => setAlias(i, 'aliasName', e.target.value)} style={small} /></div>
                <div><label style={{ fontSize: 11, color: '#888', display: 'block', marginBottom: 3 }}>Customer drawing no.</label><input aria-label={`Alias ${i + 1} drawing`} placeholder="e.g. KSB-001" value={a.custDrawingNo} onChange={(e) => setAlias(i, 'custDrawingNo', e.target.value)} style={small} /></div>
                <button type="button" aria-label={`Remove alias ${i + 1}`} onClick={() => setF({ ...f, aliases: f.aliases.filter((_, j) => j !== i) })} style={{ background: 'none', border: '1px solid #D8D8D8', borderRadius: 6, cursor: 'pointer', color: '#A32D2D', fontSize: 14, height: 34, width: 28, padding: 0 }}>x</button>
              </div>
            ))}
            <div className="divr" />
            <div style={sectionHead}>Additional documents</div>
            <FileList files={f.documents} onRemove={(d) => setF({ ...f, documents: f.documents.filter((x) => x.path !== d.path) })} />
            <FileDrop kind="product-doc" entity={f.code || 'new-product'} label="Upload documents (specs, quality plans, certificates)" onUploaded={(d) => setF((cur) => ({ ...cur, documents: [...cur.documents, d] }))} />
            {f.documents.length > 0 && <div style={{ fontSize: 11, color: '#888', marginTop: 4 }}>Save the product to keep document changes.</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>{saveProductBtn}</div>
          </div>
        )}

        {tab === 'drawings' && (
          <div style={{ maxHeight: '64vh', overflowY: 'auto', paddingRight: 4 }}>
            <div style={sectionHead}>Drawing</div>
            <div className="fr2">
              <div className="fg"><label>Customer drawing no.</label><input aria-label="Customer drawing no." placeholder="e.g. CUST-DWG-4402" value={f.customerDrawingNo} onChange={set('customerDrawingNo')} /></div>
              <div className="fg"><label>Suru internal drawing no.</label><input aria-label="Suru internal drawing no." placeholder="e.g. SI-2024-001" value={f.suruDrawingNo} onChange={set('suruDrawingNo')} /></div>
            </div>
            {p ? <><div style={{ ...sectionHead, marginTop: 14 }}>Drawing files &amp; revisions</div><DrawingTable item={p.code} onAdd={(pre) => setDwg(pre ?? { item: p.code, type: 'customer', customerRef: f.customerDrawingNo, suruRef: f.suruDrawingNo })} /></>
              : <div style={{ fontSize: 11.5, color: '#888' }}>Save the product first, then upload drawing files here.</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>{saveProductBtn}</div>
          </div>
        )}

        {tab === 'bom' && p && detail.data && <BomTab product={p} bom={detail.data.bom} />}
        {tab === 'routing' && p && detail.data && <RoutingTab product={p} routings={detail.data.routings} />}
        {dwg && <DrawingForm preset={{ ...dwg, item: p?.code }} onClose={() => setDwg(null)} />}

        {tab === 'stock' && p && detail.data && (
          <div style={{ maxHeight: '64vh', overflowY: 'auto' }}>
            {detail.data.stock.fg && (
              <div className="panel" style={{ padding: 14, marginBottom: 10 }}>
                <div style={{ ...sectionHead, fontWeight: 700 }}>Finished goods stock</div>
                <div style={{ fontSize: 20, fontWeight: 700 }}>{detail.data.stock.fg.onHand} {detail.data.stock.fg.uom}</div>
                <div style={{ fontSize: 11, color: '#888', marginTop: 4 }}>Reserved for orders: {detail.data.stock.fg.allocated} · Free to use: {detail.data.stock.fg.available}</div>
              </div>
            )}
            {detail.data.stock.rm && (
              <div className="panel" style={{ padding: 14, marginBottom: 10 }}>
                <div style={{ ...sectionHead, fontWeight: 700 }}>Raw material stock</div>
                <div style={{ fontSize: 20, fontWeight: 700 }}>{detail.data.stock.rm.onHand} {detail.data.stock.rm.uom}</div>
              </div>
            )}
            {!detail.data.stock.fg && !detail.data.stock.rm && <div className="empty">No stock record linked to this product code yet.</div>}
          </div>
        )}
      </div>
    </div>
  );
}
