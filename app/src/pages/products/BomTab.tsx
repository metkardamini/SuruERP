import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { useAuth } from '../../auth/AuthContext';
import { type Bom, type Component, type Consumable, type Finished, type Material, type Product, type RmItem, type Vendor, fmtDate } from './types';

type Form = {
  name: string; description: string; partType: 'single' | 'assembly'; baseMaterial: string; dimensions: string; rate: string; wastagePct: string;
  route: '' | 'inhouse' | 'outsourced'; vendorId: string; rmSupply: '' | 'suru' | 'vendor'; finished: Finished;
  materials: (Pick<Material, 'stockItemId' | 'qtyPerPiece' | 'unit'> & { label?: string })[]; components: Component[]; consumables: Consumable[];
};
const UNITS = ['kg', 'grams', 'm', 'mm', 'cm', 'feet', 'inch', 'Nos'];
const card = (on: boolean) => ({ flex: 1, border: `2px solid ${on ? 'var(--accent)' : '#E5E5EA'}`, background: on ? 'var(--accent-soft)' : '#fff', borderRadius: 10, padding: 10, cursor: 'pointer', textAlign: 'center' as const });
const box = { background: '#F8F8FA', borderRadius: 9, padding: '.85rem', marginBottom: '.8rem' } as const;
const boxHead = { fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em', color: '#888', marginBottom: '.5rem' } as const;
const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#fff', border: '1px solid #E5E5EA', borderRadius: 8, padding: '6px 10px', marginBottom: 4, fontSize: 12 } as const;
const x = { background: 'none', border: 'none', cursor: 'pointer', color: '#A32D2D', fontSize: 13 } as const;

function toForm(p: Product, b: Bom | null): Form {
  if (!b) return { name: p.name, description: p.name, partType: p.type, baseMaterial: p.material, dimensions: '', rate: '', wastagePct: '', route: '', vendorId: '', rmSupply: '', finished: { weightUnit: 'kg', lengthUnit: 'mm', widthUnit: 'mm' }, materials: [], components: [], consumables: [] };
  return {
    name: b.name, description: b.description, partType: b.partType, baseMaterial: b.baseMaterial, dimensions: b.dimensions, rate: b.rate == null ? '' : String(b.rate),
    wastagePct: b.wastagePct ? String(b.wastagePct) : '', route: b.route, vendorId: b.vendorId, rmSupply: b.rmSupply, finished: b.finished,
    materials: b.materials.map((m) => ({ stockItemId: m.stockItemId, qtyPerPiece: m.qtyPerPiece, unit: m.unit, label: `${m.partNo} · ${m.type}` })),
    components: b.components, consumables: b.consumables,
  };
}

// Bill of material tab — everything is for ONE piece. Saving an existing BOM makes the next revision.
export function BomTab({ product, bom }: { product: Product; bom: Bom | null }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { me } = useAuth();
  // BR-BOM-001: only Admin and PPC create or change a BOM; everyone else with Product data sees it read-only.
  const editor = ['admin', 'ppc'].includes(me?.staff.role ?? '');
  const rm = useQuery({ queryKey: ['rm-stock'], queryFn: () => api<RmItem[]>('/rm-stock') });
  const vendors = useQuery({ queryKey: ['suppliers'], queryFn: () => api<Vendor[]>('/suppliers') });
  const products = useQuery({ queryKey: ['products'], queryFn: () => api<Product[]>('/products') });
  const [f, setF] = useState<Form>(() => toForm(product, bom));
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const [pick, setPick] = useState({ stockItemId: '', qty: '', unit: 'kg' });
  const [comp, setComp] = useState({ partNo: '', qty: '' });
  const [cons, setCons] = useState({ name: '', qty: '', unit: 'Nos' });
  const [showHistory, setShowHistory] = useState(false);
  const [whereQ, setWhereQ] = useState('');
  const where = useQuery({ queryKey: ['where-used', whereQ], queryFn: () => api<{ code: string; name: string; uses: string }[]>(`/products/-/where-used?q=${encodeURIComponent(whereQ)}`), enabled: whereQ.trim().length > 1 });
  useEffect(() => { setF(toForm(product, bom)); }, [product, bom]);
  useEffect(() => { const s = rm.data?.find((r) => r.id === pick.stockItemId); if (s) setPick((p) => ({ ...p, unit: s.uom })); }, [pick.stockItemId, rm.data]);

  const save = useMutation({
    mutationFn: (confirmNewRevision: boolean) => api<Bom>(`/products/${product.id}/bom`, {
      method: 'PUT',
      body: {
        ...f, rate: f.rate.trim() === '' ? null : f.rate, wastagePct: f.wastagePct.trim() === '' ? null : f.wastagePct,
        materials: f.materials.map(({ stockItemId, qtyPerPiece, unit }) => ({ stockItemId, qtyPerPiece, unit })), confirmNewRevision,
        ...(bom ? { version: bom.version } : {}),
      },
    }),
    onSuccess: (b) => {
      void qc.invalidateQueries({ queryKey: ['product', product.id] }); void qc.invalidateQueries({ queryKey: ['products'] });
      toast(bom ? `BOM saved as ${b.revision}.` : 'BOM entry saved.');
    },
    onError: (e) => {
      const ae = e as ApiError;
      if (ae.code === 'bom_locked' && window.confirm(ae.message)) { save.mutate(true); return; }
      setErr({ msg: ae.message, field: ae.field }); if (ae.code === 'stale') void qc.invalidateQueries({ queryKey: ['product', product.id] });
    },
  });

  const addMaterial = () => {
    const s = rm.data?.find((r) => r.id === pick.stockItemId); const q = Number(pick.qty);
    if (!s || !(q > 0)) { setErr({ msg: 'Choose a raw material and a quantity per piece above 0.' }); return; }
    setErr(null); setF({ ...f, materials: [...f.materials, { stockItemId: s.id, qtyPerPiece: q, unit: pick.unit, label: `${s.code} · ${s.grade || s.name}` }] }); setPick({ stockItemId: '', qty: '', unit: 'kg' });
  };
  const addComponent = () => {
    const q = Number(comp.qty);
    if (!comp.partNo || !Number.isInteger(q) || q <= 0) { setErr({ msg: 'Choose a component and a whole-number quantity.' }); return; }
    setErr(null); setF({ ...f, components: [...f.components, { partNo: comp.partNo, qty: q }] }); setComp({ partNo: '', qty: '' });
  };
  const addConsumable = () => {
    const q = Number(cons.qty);
    if (!cons.name.trim() || !(q > 0)) { setErr({ msg: 'Enter the consumable name and quantity.' }); return; }
    setErr(null); setF({ ...f, consumables: [...f.consumables, { name: cons.name.trim(), qty: q, unit: cons.unit }] }); setCons({ name: '', qty: '', unit: 'Nos' });
  };
  const submit = () => {
    setErr(null);
    if (!f.description.trim()) return setErr({ msg: 'Description is required.', field: 'description' });
    if (f.route === 'outsourced' && !f.rmSupply) return setErr({ msg: 'Select whether Suru or the vendor supplies the raw material.', field: 'rmSupply' });
    save.mutate(false);
  };
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const setFin = (k: keyof Finished) => (e: { target: { value: string } }) => setF({ ...f, finished: { ...f.finished, [k]: e.target.value } });
  const fg = (k: string) => 'fg' + (err?.field === k ? ' bad' : '');
  const pct = Number(f.wastagePct) || 0;

  return (
    <div style={{ maxHeight: '64vh', overflowY: 'auto', paddingRight: 4 }}>
      <div style={{ background: '#F8F8FA', borderRadius: 9, padding: '10px 12px', marginBottom: 14 }}>
        <label style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#888' }}>Where used — search by raw material</label>
        <input aria-label="Where used" placeholder="e.g. SS304 — find every product whose BOM uses it" value={whereQ} onChange={(e) => setWhereQ(e.target.value)}
          style={{ width: '100%', padding: '8px 10px', border: '1px solid #D8D8D8', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', marginTop: 6, boxSizing: 'border-box' }} />
        {whereQ.trim().length > 1 && where.data && (
          <div style={{ marginTop: 8 }}>
            {!where.data.length ? <div style={{ fontSize: 12, color: '#888' }}>No parts found using a material matching "{whereQ}".</div> : (
              <>
                <div style={{ fontSize: 11, color: '#888', marginBottom: 6 }}>{where.data.length} part{where.data.length > 1 ? 's use' : ' uses'} this material:</div>
                {where.data.map((w) => <div key={w.code} style={row}><span><strong className="mono">{w.code}</strong> · {w.name}</span><span style={{ color: '#888', fontSize: 11 }}>{w.uses}</span></div>)}
              </>
            )}
          </div>
        )}
      </div>

      {!editor && <div className="ro-note" style={{ background: '#F2F2F7', borderRadius: 8, padding: '8px 12px', fontSize: 11.5, color: '#555', marginBottom: 12 }}><i className="ti ti-lock" /> Only Admin and PPC can create or change a BOM (BR-BOM-001). You can view it here.</div>}
      {err && <div className="serr show" role="alert">{err.msg}</div>}
      {bom && (
        <div style={{ background: 'var(--accent-soft)', border: '1px solid var(--accent)', borderRadius: 9, padding: '8px 12px', marginBottom: '.85rem', fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>Current revision: <strong>{bom.revision}</strong> · saved {fmtDate(bom.updatedAt)}{bom.lockedByOrder && <> · <span style={{ color: '#A32D2D' }}>in use by {bom.lockedByOrder}</span></>}</span>
          <button type="button" className="btn sm" onClick={() => setShowHistory(!showHistory)}><i className="ti ti-history" /> {showHistory ? 'Hide' : 'View'} history</button>
        </div>
      )}
      {showHistory && bom && (
        <div className="panel" style={{ padding: 12, marginBottom: 12 }}>
          {!bom.history.length ? <div style={{ fontSize: 12, color: '#888' }}>No earlier revisions.</div> : [...bom.history].reverse().map((h) => (
            <div key={h.revision} style={{ fontSize: 12, padding: '6px 0', borderBottom: '1px solid #F2F2F7' }}>
              <strong>{h.revision}</strong> <span style={{ color: '#888' }}>· replaced {fmtDate(h.savedAt)} by {h.savedBy}</span>
              <div style={{ color: '#666', marginTop: 2 }}>{h.materials?.map((m) => `${m.qtyPerPiece} ${m.unit} ${m.type}`).join(', ') || h.components?.map((c) => `${c.qty} × ${c.partNo}`).join(', ') || '—'}{h.wastagePct ? ` · wastage ${h.wastagePct}%` : ''}</div>
            </div>
          ))}
        </div>
      )}

      <div className="fr2">
        <div className="fg"><label>Part No.</label><input value={product.code} disabled style={{ background: '#F2F2F7' }} /></div>
        <div className="fg"><label>Part name</label><input aria-label="Part name" value={f.name} onChange={set('name')} /></div>
      </div>
      <div className={fg('description')}><label>Description <span className="req">*</span></label><input aria-label="Description" value={f.description} onChange={set('description')} /></div>
      <div className="fg"><label>Part type</label>
        <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
          <div role="radio" aria-checked={f.partType === 'single'} style={card(f.partType === 'single')} onClick={() => setF({ ...f, partType: 'single' })}><div style={{ fontSize: 12, fontWeight: 700 }}>🔩 Single part</div><div style={{ fontSize: 10, color: '#888', marginTop: 2 }}>Made directly from raw material</div></div>
          <div role="radio" aria-checked={f.partType === 'assembly'} style={card(f.partType === 'assembly')} onClick={() => setF({ ...f, partType: 'assembly' })}><div style={{ fontSize: 12, fontWeight: 700 }}>🧩 Assembly</div><div style={{ fontSize: 10, color: '#888', marginTop: 2 }}>Built from other manufactured parts</div></div>
        </div>
      </div>
      <div className="fr3">
        <div className="fg"><label>Base material</label><input aria-label="Base material" placeholder="e.g. SS316" value={f.baseMaterial} onChange={set('baseMaterial')} /></div>
        <div className="fg"><label>Dimensions</label><input aria-label="Dimensions" placeholder={'e.g. 3/8" x 1/2"'} value={f.dimensions} onChange={set('dimensions')} /></div>
        <div className="fg"><label>Current rate (₹/piece)</label><input aria-label="Current rate" type="number" step="0.01" value={f.rate} onChange={set('rate')} /></div>
      </div>
      <div className="fg" style={{ maxWidth: 340 }}><label>RM wastage / deviation buffer (%)</label><input aria-label="Wastage %" type="number" step="0.1" min="0" max="100" placeholder="e.g. 15" value={f.wastagePct} onChange={set('wastagePct')} />
        <div style={{ background: '#F0F6FC', border: '1px solid #D3E5F5', borderRadius: 7, padding: '6px 10px', marginTop: 5, fontSize: 10.5, color: '#2C5A82' }}>
          <i className="ti ti-info-circle" /> Extra raw material issued per piece to cover normal cutting/process loss — e.g. 15% means 200g becomes 230g issued. <strong>If left blank, 0% deviation is assumed</strong> (no extra material issued).
        </div>
      </div>
      <div className="fg"><label>Default manufacturing route</label>
        <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
          <div role="radio" aria-checked={f.route === 'inhouse'} style={card(f.route === 'inhouse')} onClick={() => setF({ ...f, route: 'inhouse' })}><div style={{ fontSize: 12, fontWeight: 700 }}>🏭 In-house</div></div>
          <div role="radio" aria-checked={f.route === 'outsourced'} style={card(f.route === 'outsourced')} onClick={() => setF({ ...f, route: 'outsourced' })}><div style={{ fontSize: 12, fontWeight: 700 }}>🚚 Outsourced</div></div>
        </div>
        {f.route === 'outsourced' && (
          <>
            <div style={{ marginTop: '.6rem' }}><label>Default vendor</label>
              <select aria-label="Default vendor" value={f.vendorId} onChange={set('vendorId')}><option value="">Select...</option>{(vendors.data ?? []).filter((v) => v.active || v.id === f.vendorId).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></div>
            <div style={{ marginTop: '.6rem' }} className={fg('rmSupply')}><label>Who supplies the raw material? <span className="req">*</span></label>
              <div style={{ display: 'flex', gap: 10 }}>
                <div role="radio" aria-checked={f.rmSupply === 'suru'} style={card(f.rmSupply === 'suru')} onClick={() => setF({ ...f, rmSupply: 'suru' })}><div style={{ fontSize: 12, fontWeight: 700 }}>Suru supplies RM</div></div>
                <div role="radio" aria-checked={f.rmSupply === 'vendor'} style={card(f.rmSupply === 'vendor')} onClick={() => setF({ ...f, rmSupply: 'vendor' })}><div style={{ fontSize: 12, fontWeight: 700 }}>Vendor supplies own RM</div></div>
              </div>
            </div>
          </>
        )}
      </div>
      <div style={{ background: 'var(--accent-soft)', border: '1px solid var(--accent)', borderRadius: 9, padding: '8px 12px', marginBottom: '.85rem', fontSize: 11, color: 'var(--accent-ink)' }}>
        <i className="ti ti-info-circle" /> Everything below — materials, weight, dimensions — is for <strong>ONE single piece</strong>, not the whole order quantity.
      </div>
      <div style={box}>
        <div style={boxHead}>Finished product spec (optional — for QC reference)</div>
        <div className="fr3">
          {([['weight', 'weightUnit', 'Finished weight', ['kg', 'grams']], ['length', 'lengthUnit', 'Length', ['mm', 'cm', 'inch', 'meters', 'feet']], ['width', 'widthUnit', 'Width', ['mm', 'cm', 'inch', 'meters', 'feet']]] as const).map(([k, u, l, opts]) => (
            <div key={k} className="fg" style={{ marginBottom: 0 }}><label>{l}</label>
              <div style={{ display: 'flex', gap: 5 }}><input aria-label={l} type="number" min="0" step="0.001" style={{ flex: 1 }} value={f.finished[k] ?? ''} onChange={setFin(k)} />
                <select style={{ width: 75 }} value={f.finished[u] ?? opts[0]} onChange={setFin(u)}>{opts.map((o) => <option key={o}>{o}</option>)}</select></div>
            </div>
          ))}
        </div>
      </div>

      {f.partType === 'single' ? (
        <div style={box}>
          <div style={boxHead}>Raw materials per piece</div>
          {f.materials.map((m, i) => (
            <div key={i} style={row}><span><strong>{m.qtyPerPiece} {m.unit}</strong> · {m.label ?? m.stockItemId}{pct > 0 && <span style={{ color: '#888' }}> → {Math.round(m.qtyPerPiece * (1 + pct / 100) * 1000) / 1000} {m.unit} issued with {pct}% wastage</span>}</span>
              <button aria-label={`Remove material ${i + 1}`} style={x} onClick={() => setF({ ...f, materials: f.materials.filter((_, j) => j !== i) })}>✕</button></div>
          ))}
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 8 }}>
            <div className="fg" style={{ marginBottom: 0, flex: 2, minWidth: 200 }}><label>Raw material stock item <span className="req">*</span></label>
              <select aria-label="Raw material stock item" value={pick.stockItemId} onChange={(e) => setPick({ ...pick, stockItemId: e.target.value })}>
                <option value="">{rm.data?.length ? 'Select raw material...' : 'No RM stock items yet — add them in Raw Material Inventory'}</option>
                {(rm.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.code} · {[s.grade, s.shape, s.size].filter(Boolean).join(' ')} ({s.uom})</option>)}
              </select></div>
            <div className="fg" style={{ marginBottom: 0, width: 100 }}><label>Qty / piece</label><input aria-label="Qty per piece" type="number" min="0" step="0.001" value={pick.qty} onChange={(e) => setPick({ ...pick, qty: e.target.value })} /></div>
            <div className="fg" style={{ marginBottom: 0, width: 90 }}><label>Unit</label><select aria-label="Material unit" value={pick.unit} onChange={(e) => setPick({ ...pick, unit: e.target.value })}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
            <button type="button" className="btn sm" onClick={addMaterial} style={{ height: 34 }}><i className="ti ti-plus" /> Add to BOM</button>
          </div>
          <div style={{ fontSize: 10.5, color: '#888', marginTop: 6 }}>The quantity is converted into the stock item's own unit when saved (e.g. 800 grams → 0.8 kg).</div>
        </div>
      ) : (
        <div style={box}>
          <div style={boxHead}>Components per assembly</div>
          {f.components.map((c, i) => (
            <div key={i} style={row}><span><strong>{c.qty} ×</strong> <span className="mono">{c.partNo}</span> {products.data?.find((p) => p.code === c.partNo)?.name ?? ''}</span>
              <button aria-label={`Remove component ${i + 1}`} style={x} onClick={() => setF({ ...f, components: f.components.filter((_, j) => j !== i) })}>✕</button></div>
          ))}
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 8 }}>
            <div className="fg" style={{ marginBottom: 0, flex: 2, minWidth: 200 }}><label>Component (from Product master)</label>
              <select aria-label="Component" value={comp.partNo} onChange={(e) => setComp({ ...comp, partNo: e.target.value })}>
                <option value="">Select component...</option>{(products.data ?? []).filter((p) => p.id !== product.id).map((p) => <option key={p.id} value={p.code}>{p.code} · {p.name}</option>)}
              </select></div>
            <div className="fg" style={{ marginBottom: 0, width: 100 }}><label>Qty</label><input aria-label="Component qty" type="number" min="1" step="1" value={comp.qty} onChange={(e) => setComp({ ...comp, qty: e.target.value })} /></div>
            <button type="button" className="btn sm" onClick={addComponent} style={{ height: 34 }}><i className="ti ti-plus" /> Add component</button>
          </div>
        </div>
      )}

      <div style={box}>
        <div style={boxHead}>Consumables per piece (optional)</div>
        {f.consumables.map((c, i) => (
          <div key={i} style={row}><span><strong>{c.qty} {c.unit}</strong> · {c.name}</span><button aria-label={`Remove consumable ${i + 1}`} style={x} onClick={() => setF({ ...f, consumables: f.consumables.filter((_, j) => j !== i) })}>✕</button></div>
        ))}
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 8 }}>
          <div className="fg" style={{ marginBottom: 0, flex: 2, minWidth: 180 }}><label>Consumable</label><input aria-label="Consumable name" placeholder="e.g. Coolant, welding rod" value={cons.name} onChange={(e) => setCons({ ...cons, name: e.target.value })} /></div>
          <div className="fg" style={{ marginBottom: 0, width: 90 }}><label>Qty</label><input aria-label="Consumable qty" type="number" min="0" step="0.001" value={cons.qty} onChange={(e) => setCons({ ...cons, qty: e.target.value })} /></div>
          <div className="fg" style={{ marginBottom: 0, width: 80 }}><label>Unit</label><input aria-label="Consumable unit" value={cons.unit} onChange={(e) => setCons({ ...cons, unit: e.target.value })} /></div>
          <button type="button" className="btn sm" onClick={addConsumable} style={{ height: 34 }}><i className="ti ti-plus" /> Add</button>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
        {editor && <button className="btn primary" disabled={save.isPending} onClick={submit}>{save.isPending ? 'Saving…' : 'Save BOM entry'}</button>}
      </div>
    </div>
  );
}
