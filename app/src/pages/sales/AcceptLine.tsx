import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { type Acceptance, type Po, type PoLine, fmtD } from './types';

type Stage = { stageId: string; stageName: string; type: 'inhouse' | 'outsourced'; vendorId: string; qcAfter: boolean };
type Master = { id: string; name: string; category: string; canQcAfter: boolean };
type Vendor = { id: string; name: string; active: boolean };
type Comp = { partNo: string; qty: string };
type AsmCheck = { qty: number; buildable: number; full: boolean; components: { partNo: string; name: string | null; known: boolean; perAssembly: number; need: number; free: number; short: number; covers: number }[] };
const stepHead = { fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.05em', color: '#888', margin: '4px 0 8px' } as const;
const card = (on: boolean) => ({ flex: 1, border: `2px solid ${on ? 'var(--accent)' : '#E5E5EA'}`, background: on ? 'var(--accent-soft)' : '#fff', borderRadius: 10, padding: 10, cursor: 'pointer', textAlign: 'center' as const });
const inp = { padding: '6px 8px', border: '1px solid #D8D8D8', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', background: '#fff' } as const;

// Accept a PO line: 1) finished-goods check, 2) how the rest is made, 3) confirm.
// The database decides (role, stock, override reason, stages, vendor) and creates the order.
export function AcceptLine({ po, line, onClose }: { po: Po; line: PoLine; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const info = useQuery({ queryKey: ['acceptance', line.id], queryFn: () => api<Acceptance>(`/po-lines/${line.id}/acceptance`) });
  const master = useQuery({ queryKey: ['stages'], queryFn: () => api<Master[]>('/stages') });
  const vendors = useQuery({ queryKey: ['suppliers'], queryFn: () => api<Vendor[]>('/suppliers') });
  const [fgUse, setFgUse] = useState(0);
  const [override, setOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [route, setRoute] = useState<'inhouse' | 'outsourced'>('inhouse');
  const [stages, setStages] = useState<Stage[]>([]);
  const [pick, setPick] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [returnDate, setReturnDate] = useState('');
  const [rmSupply, setRmSupply] = useState<'' | 'suru' | 'vendor'>('');
  const [express, setExpress] = useState(false);
  const [criteria, setCriteria] = useState('');
  const [partType, setPartType] = useState<'single' | 'assembly'>('single');
  const [comps, setComps] = useState<Comp[]>([]);
  const [check, setCheck] = useState<AsmCheck | null>(null);
  const [err, setErr] = useState('');
  const [errField, setErrField] = useState('');
  const a = info.data;
  const free = a?.fgAvailable ?? 0;
  const natural = Math.min(free, line.qty);
  useEffect(() => {
    if (!a) return;
    setFgUse(Math.min(a.fgAvailable, line.qty));
    if (a.routing) setStages(a.routing.stages.filter((s) => s.type !== 'outsourced' || s.vendorId).map((s) => ({ stageId: s.stageId ?? '', stageName: s.stageName, type: s.type ?? 'inhouse', vendorId: s.vendorId ?? '', qcAfter: !!s.hasQCAfter })));
    if (a.bom?.partType === 'assembly') { setPartType('assembly'); setComps(a.bom.components.map((c) => ({ partNo: c.partNo, qty: String(c.qty) }))); }
    if (a.bom?.rmSupply) { setRoute('outsourced'); setRmSupply(a.bom.rmSupply as 'suru' | 'vendor'); setVendorId(a.bom.vendorId ?? ''); }
  }, [a, line.qty]);
  const used = override ? Math.min(fgUse, natural) : natural;
  const mfg = line.qty - used;
  const assembly = partType === 'assembly' ? comps.filter((c) => c.partNo.trim()).map((c) => ({ partNo: c.partNo.trim(), qty: Number(c.qty) || 0 })) : [];
  const runCheck = useMutation({
    mutationFn: () => api<AsmCheck>(`/po-lines/${line.id}/assembly-check`, { method: 'POST', body: { components: assembly, qty: mfg } }),
    onSuccess: (r) => { setCheck(r); setErr(''); }, onError: (e) => { setCheck(null); setErr((e as ApiError).message); },
  });

  const go = useMutation({
    mutationFn: () => api<{ orderId: string }>(`/po-lines/${line.id}/accept`, { method: 'POST', body: {
      version: line.version, type: mfg === 0 ? 'fg' : assembly.length ? 'inhouse' : route, fgQty: used, fgOverrideReason: used < natural ? overrideReason : '',
      stages: !assembly.length && route === 'inhouse' ? stages : [], vendorId: !assembly.length && route === 'outsourced' ? vendorId : '', returnDate: !assembly.length && route === 'outsourced' ? returnDate || null : null,
      rmSupply: !assembly.length && route === 'outsourced' ? rmSupply : '', express, components: mfg > 0 ? assembly : [], criteria,
    } }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['sale-orders'] }); void qc.invalidateQueries({ queryKey: ['sale-order'] }); void qc.invalidateQueries({ queryKey: ['products'] });
      toast(`${line.itemCode} accepted — order ${r.orderId}${mfg === 0 ? ' is ready for dispatch from FG stock' : ' created'}.`); onClose();
    },
    onError: (e) => { setErr((e as ApiError).message); setErrField((e as ApiError).field ?? ''); },
  });
  // Same checks and words as the original Accept window, one at a time; the database checks everything again.
  const submit = () => {
    setErr(''); setErrField('');
    const no = (msg: string, field = '') => { setErr(msg); setErrField(field); };
    if (used < natural && !overrideReason.trim()) return no('Enter a reason for manufacturing instead of using FG stock.', 'fgOverrideReason');
    if (mfg > 0 && partType === 'assembly') {
      if (!assembly.length) return no('Add at least one component for the assembly.', 'components');
      if (comps.some((c) => c.partNo.trim() && !(Number(c.qty) > 0))) return no('Component quantity must be more than 0.', 'components');
    } else if (mfg > 0 && route === 'inhouse') {
      if (!stages.length) return no('Select at least one manufacturing stage.', 'stages');
      const nv = stages.find((s) => s.type === 'outsourced' && !s.vendorId); if (nv) return no(`Select the vendor for outsourced stage ${nv.stageName}.`, 'stages');
    } else if (mfg > 0) {
      if (!vendorId) return no('Select a vendor.', 'vendorId');
      if (!returnDate) return no('Enter expected return date.', 'returnDate');
      if (!rmSupply) return no('Select whether Suru or the vendor supplies the raw material.', 'rmSupply');
    }
    go.mutate();
  };
  const bad = (k: string) => (errField === k ? ' bad' : '');
  const upd = (i: number, p: Partial<Stage>) => setStages(stages.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const qcOk = (s: Stage) => master.data?.find((m) => m.id === s.stageId || m.name === s.stageName)?.canQcAfter ?? true;

  return (
    <div className="modal-bg open" role="dialog" aria-label="Accept PO item">
      <div className="modal wide" style={{ maxWidth: 680 }}>
        <div className="mh">
          <div><div className="mt">Accept PO item</div><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>{po.customer} · PO {po.poNo} · <span className="mono">{line.itemCode}</span> · {line.qty} {line.unit} · due {fmtD(line.deliveryDate ?? po.dueDate)}</div></div>
          <button className="xb" onClick={onClose}>✕</button>
        </div>
        {err && <div className="serr show" role="alert">{err}</div>}
        {info.isLoading && <div className="empty">Checking stock…</div>}
        {info.error && <div className="serr show" role="alert">{(info.error as Error).message}</div>}
        {a && (
          <div style={{ maxHeight: '66vh', overflowY: 'auto', paddingRight: 4 }}>
            <div style={stepHead}>Step 1 of 3 — Finished goods stock check</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10, marginBottom: 10 }}>
              <div className="tile" style={{ padding: '10px 12px' }}><div className="tl" style={{ fontSize: 9 }}>PO quantity</div><div className="tv" style={{ fontSize: 20 }}>{line.qty}</div></div>
              <div className="tile" style={{ padding: '10px 12px' }}><div className="tl" style={{ fontSize: 9 }}>Free in FG stock</div><div className="tv" style={{ fontSize: 20 }}>{free}</div></div>
              <div className="tile yellow" style={{ padding: '10px 12px' }}><div className="tl" style={{ fontSize: 9 }}>To manufacture</div><div className="tv" style={{ fontSize: 20 }}>{mfg}</div></div>
            </div>
            <div style={{ background: '#F8F8FA', borderRadius: 8, padding: '8px 12px', fontSize: 12, marginBottom: 10 }}>
              {free === 0 ? 'No free finished goods for this Product Code — the full quantity is manufactured.'
                : mfg === 0 ? `${used} will be reserved from finished goods — nothing to manufacture.`
                  : `${used} will be reserved from finished goods; ${mfg} to manufacture.`}
              {!a.product && <div style={{ color: '#8A5A00', marginTop: 4 }}>New Product Code — a Product master entry is created on acceptance; PPC completes it.</div>}
            </div>
            {natural > 0 && (
              <div style={{ background: '#F8F8FA', border: '1px solid #E5E5EA', borderRadius: 8, padding: '9px 11px', marginBottom: 14 }}>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
                  <input type="checkbox" aria-label="Manufacture instead of using FG" checked={override} onChange={(e) => { setOverride(e.target.checked); setFgUse(e.target.checked ? 0 : natural); }} style={{ marginTop: 2 }} />
                  Manufacture instead of using this finished-goods stock (BR-FG-004)
                </label>
                {override && <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '8px 0', fontSize: 12 }}>Use from FG: <input aria-label="FG to use" type="number" min="0" max={natural} style={{ ...inp, width: 80 }} value={fgUse} onChange={(e) => setFgUse(Math.max(0, Math.min(natural, Number(e.target.value) || 0)))} /> of {natural}</div>
                  <textarea aria-label="FG override reason" className={bad('fgOverrideReason').trim()} rows={2} placeholder="Reason — e.g. existing stock is the wrong batch/spec for this customer" value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} style={{ width: '100%', fontSize: 11, padding: '7px 9px', border: '1px solid #D8D8D8', borderRadius: 6, fontFamily: 'inherit', boxSizing: 'border-box' }} />
                </>}
              </div>
            )}

            {mfg > 0 && <>
              <div style={stepHead}>Step 2 of 3 — How {mfg} {line.unit} will be made</div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Product type {a.bom && <span style={{ fontWeight: 400, color: '#888' }}>— from BOM {a.bom.revision}</span>}</div>
              <div style={{ display: 'flex', gap: 10, marginBottom: 12 }}>
                <div role="radio" aria-label="Single part" aria-checked={partType === 'single'} style={card(partType === 'single')} onClick={() => { setPartType('single'); setCheck(null); }}><div style={{ fontSize: 12, fontWeight: 700 }}>Single part</div><div style={{ fontSize: 10, color: '#888' }}>Machined from raw material</div></div>
                <div role="radio" aria-label="Assembly" aria-checked={partType === 'assembly'} style={card(partType === 'assembly')} onClick={() => { setPartType('assembly'); if (!comps.length) setComps([{ partNo: '', qty: '1' }]); }}><div style={{ fontSize: 12, fontWeight: 700 }}>Assembly</div><div style={{ fontSize: 10, color: '#888' }}>Built from component parts</div></div>
              </div>
              {partType === 'assembly' ? (
                <div className={'panel' + bad('components')} style={{ padding: 10, marginBottom: 12, borderColor: errField === 'components' ? 'var(--danger)' : undefined }}>
                  <div style={{ fontSize: 11, color: '#888', marginBottom: 6 }}>Components needed for one assembly (Product Codes). Component orders are planned from the order once it is created.</div>
                  {comps.map((c, i) => (
                    <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 5, alignItems: 'center' }}>
                      <input aria-label={`Component ${i + 1} code`} placeholder="Component Product Code" style={{ ...inp, flex: 1 }} value={c.partNo} onChange={(e) => { setComps(comps.map((x, j) => (j === i ? { ...x, partNo: e.target.value } : x))); setCheck(null); }} />
                      <input aria-label={`Component ${i + 1} qty`} type="number" min="1" style={{ ...inp, width: 70 }} value={c.qty} onChange={(e) => { setComps(comps.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x))); setCheck(null); }} />
                      <span style={{ fontSize: 11, color: '#888' }}>per assembly</span>
                      <button type="button" aria-label={`Remove component ${i + 1}`} onClick={() => { setComps(comps.filter((_, j) => j !== i)); setCheck(null); }} style={{ background: 'none', border: '1px solid #F09595', borderRadius: 6, padding: '2px 7px', fontSize: 11, cursor: 'pointer', color: '#A32D2D' }}>✕</button>
                    </div>
                  ))}
                  <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                    <button type="button" className="btn sm" onClick={() => setComps([...comps, { partNo: '', qty: '1' }])}><i className="ti ti-plus" /> Add component</button>
                    <button type="button" className="btn sm" disabled={!assembly.length || runCheck.isPending} onClick={() => runCheck.mutate()}><i className="ti ti-checklist" /> Check component stock</button>
                  </div>
                  {check && (
                    <div id="asm-check" style={{ marginTop: 10 }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: check.full ? '#27500A' : '#854F0B', marginBottom: 6 }}>
                        {check.full ? `All components in stock — ${check.qty} can be assembled.` : check.buildable > 0 ? `Partial: components cover ${check.buildable} of ${check.qty}; the rest wait for components.` : `Components in stock cover none of the ${check.qty} — component parts must be made or bought first.`}
                      </div>
                      <table className="tbl"><thead><tr><th>Component</th><th>Per assembly</th><th>Needed</th><th>Free FG</th><th>Short</th></tr></thead>
                        <tbody>{check.components.map((r) => <tr key={r.partNo}><td><span className="mono">{r.partNo}</span>{r.known ? <div style={{ fontSize: 10.5, color: '#888' }}>{r.name}</div> : <div style={{ fontSize: 10.5, color: '#8A5A00' }}>Not in Product master yet</div>}</td>
                          <td>{r.perAssembly}</td><td>{r.need}</td><td>{r.free}</td><td style={{ color: r.short ? '#A32D2D' : '#27500A', fontWeight: 600 }}>{r.short || '—'}</td></tr>)}</tbody></table>
                    </div>
                  )}
                </div>
              ) : <>
              <div style={{ display: 'flex', gap: 10, marginBottom: 12 }}>
                <div role="radio" aria-checked={route === 'inhouse'} style={card(route === 'inhouse')} onClick={() => setRoute('inhouse')}><div style={{ fontSize: 12, fontWeight: 700 }}>🏭 In-house</div><div style={{ fontSize: 10, color: '#888' }}>Stages on our shop floor (a stage can still go to a vendor)</div></div>
                <div role="radio" aria-checked={route === 'outsourced'} style={card(route === 'outsourced')} onClick={() => setRoute('outsourced')}><div style={{ fontSize: 12, fontWeight: 700 }}>🚚 Outsourced</div><div style={{ fontSize: 10, color: '#888' }}>The whole part is made by a vendor</div></div>
              </div>
              {route === 'inhouse' ? (
                <div className="panel" style={{ padding: 10, marginBottom: 12 }}>
                  <div style={{ fontSize: 11, color: '#888', marginBottom: 6 }}>{a.routing ? `From routing V${a.routing.routeVersion} (${a.routing.status}) — change for this order if needed.` : 'No routing on file — the stages you choose here become the product\'s routing V1.'}</div>
                  {stages.map((s, i) => (
                    <div key={i} className="acc-stage" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 7, marginBottom: 5, background: s.type === 'outsourced' ? '#FFF3E0' : '#E6F1FB', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#888', width: 18 }}>{i + 1}</span>
                      <span style={{ flex: 1, minWidth: 110, fontSize: 12.5, fontWeight: 600 }}>{s.stageName}</span>
                      <select aria-label={`${s.stageName} type`} style={inp} value={s.type} onChange={(e) => upd(i, { type: e.target.value as Stage['type'], vendorId: '' })}><option value="inhouse">In-house</option><option value="outsourced">Outsourced</option></select>
                      {s.type === 'outsourced' && <select aria-label={`${s.stageName} vendor`} style={{ ...inp, maxWidth: 160 }} value={s.vendorId} onChange={(e) => upd(i, { vendorId: e.target.value })}><option value="">Vendor...</option>{(vendors.data ?? []).filter((v) => v.active).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>}
                      <label style={{ fontSize: 11, color: qcOk(s) ? '#666' : '#bbb', display: 'flex', gap: 4, alignItems: 'center' }}><input type="checkbox" aria-label={`${s.stageName} QC after`} disabled={!qcOk(s) || s.type === 'outsourced'} checked={s.qcAfter || s.type === 'outsourced'} onChange={(e) => upd(i, { qcAfter: e.target.checked })} /> QC after</label>
                      <button aria-label={`Remove ${s.stageName}`} onClick={() => setStages(stages.filter((_, j) => j !== i))} style={{ background: 'none', border: '1px solid #F09595', borderRadius: 6, padding: '2px 7px', fontSize: 11, cursor: 'pointer', color: '#A32D2D' }}>✕</button>
                    </div>
                  ))}
                  <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                    <select aria-label="Add stage" style={{ ...inp, flex: 1 }} value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Add a stage...</option>{(master.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
                    <button className="btn sm" disabled={!pick} onClick={() => { const m = master.data?.find((x) => x.id === pick); if (m) setStages([...stages, { stageId: m.id, stageName: m.name, type: m.category === 'outsource' ? 'outsourced' : 'inhouse', vendorId: '', qcAfter: false }]); setPick(''); }}><i className="ti ti-plus" /> Add</button>
                  </div>
                  <div style={{ fontSize: 10.5, color: '#888', marginTop: 6 }}>Work sent to a vendor is always inspected when it comes back.</div>
                </div>
              ) : (
                <div className="panel" style={{ padding: 12, marginBottom: 12 }}>
                  <div className="fr2">
                    <div className={'fg' + bad('vendorId')}><label>Vendor <span className="req">*</span></label><select aria-label="Vendor" value={vendorId} onChange={(e) => setVendorId(e.target.value)}><option value="">Select vendor...</option>{(vendors.data ?? []).filter((v) => v.active).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></div>
                    <div className={'fg' + bad('returnDate')}><label>Expected return date <span className="req">*</span></label><input aria-label="Expected return date" type="date" value={returnDate} onChange={(e) => setReturnDate(e.target.value)} /></div>
                  </div>
                  <div className="fg" style={{ marginBottom: 0 }}><label>Who supplies the raw material? <span className="req">*</span></label>
                    <div style={{ display: 'flex', gap: 10 }}>
                      <div role="radio" aria-checked={rmSupply === 'suru'} style={card(rmSupply === 'suru')} onClick={() => setRmSupply('suru')}><div style={{ fontSize: 12, fontWeight: 700 }}>Suru supplies RM</div></div>
                      <div role="radio" aria-checked={rmSupply === 'vendor'} style={card(rmSupply === 'vendor')} onClick={() => setRmSupply('vendor')}><div style={{ fontSize: 12, fontWeight: 700 }}>Vendor supplies own RM</div></div>
                    </div>
                  </div>
                </div>
              )}
              </>}
            </>}

            <div style={stepHead}>Step {mfg > 0 ? 3 : 2} of {mfg > 0 ? 3 : 2} — Confirm</div>
            <div className="fg"><label>Acceptance criteria / notes for production</label><textarea aria-label="Acceptance criteria" rows={2} value={criteria} onChange={(e) => setCriteria(e.target.value)} placeholder="e.g. 100% thread gauge check; customer witness inspection" /></div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginBottom: 12, cursor: 'pointer' }}><input type="checkbox" aria-label="Express order" checked={express} onChange={(e) => setExpress(e.target.checked)} /> Express — move this order to the front of the production queue</label>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={onClose}>Cancel</button>
              <button className="btn primary" disabled={go.isPending} onClick={submit}>{go.isPending ? 'Accepting…' : mfg === 0 ? '✓ Confirm — fulfil from FG stock' : `✓ Accept and create order`}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
