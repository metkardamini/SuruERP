import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { type Product, type Routing, type RoutingStage, type StageMaster, type Vendor, fmtDate } from './types';

const inp = { padding: '6px 8px', border: '1px solid #D8D8D8', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', background: '#fff' } as const;
const arrow = { background: 'none', border: '1px solid #D8D8D8', borderRadius: 4, width: 22, height: 18, cursor: 'pointer', fontSize: 10 } as const;

// Routing tab — the ordered stages a product goes through. The active version can be edited until it is
// locked; after that, saving creates the next version and the old one stays as history.
export function RoutingTab({ product, routings }: { product: Product; routings: Routing[] }) {
  const toast = useToast();
  const qc = useQueryClient();
  const master = useQuery({ queryKey: ['stages'], queryFn: () => api<StageMaster[]>('/stages') });
  const vendors = useQuery({ queryKey: ['suppliers'], queryFn: () => api<Vendor[]>('/suppliers') });
  const active = routings.find((r) => r.status === 'active') ?? null;
  const latest = routings[0] ?? null;
  const [stages, setStages] = useState<RoutingStage[]>([]);
  const [notes, setNotes] = useState('');
  const [pick, setPick] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { const base = active ?? latest; setStages(base ? base.stages.map((s) => ({ ...s })) : []); setNotes(base?.notes ?? ''); }, [active, latest]);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['product', product.id] }); void qc.invalidateQueries({ queryKey: ['products'] }); };

  const save = useMutation({
    mutationFn: () => active
      ? api<Routing>(`/routings/${active.id}`, { method: 'PUT', body: { stages, notes, version: active.version } })
      : api<Routing>(`/products/${product.id}/routings`, { method: 'POST', body: { stages, notes } }),
    onSuccess: (r) => { refresh(); toast(active ? 'Routing updated.' : `Routing V${r.routeVersion} saved.`); },
    onError: (e) => setErr((e as ApiError).message),
  });
  const newVersion = useMutation({
    mutationFn: () => api<Routing>(`/products/${product.id}/routings`, { method: 'POST', body: { stages, notes } }),
    onSuccess: (r) => { refresh(); toast(`Routing V${r.routeVersion} saved; the previous version is kept in history.`); },
    onError: (e) => setErr((e as ApiError).message),
  });
  const lock = useMutation({
    mutationFn: (r: Routing) => api<Routing>(`/routings/${r.id}/lock`, { method: 'POST', body: { version: r.version } }),
    onSuccess: (r) => { refresh(); toast(`Routing V${r.routeVersion} locked.`); },
    onError: (e) => toast((e as Error).message, 'warn'),
  });

  const upd = (i: number, patch: Partial<RoutingStage>) => setStages(stages.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, d: number) => { const a = [...stages]; [a[i], a[i + d]] = [a[i + d], a[i]]; setStages(a); };
  const addStage = () => {
    const m = master.data?.find((s) => s.id === pick); if (!m) return;
    setStages([...stages, { stageId: m.id, stageName: m.name, type: m.category === 'outsource' ? 'outsourced' : 'inhouse', vendorId: '', estimatedDays: 1, hasQCAfter: false }]); setPick('');
  };
  const submit = (asNew: boolean) => {
    setErr('');
    if (!stages.length) return setErr('Add at least one stage.');
    const nv = stages.find((s) => s.type === 'outsourced' && !s.vendorId);
    if (nv) return setErr(`Please select a vendor for outsourced stage: ${nv.stageName}.`);
    if (asNew) newVersion.mutate(); else save.mutate();
  };
  const qcOk = (s: RoutingStage) => master.data?.find((m) => m.id === s.stageId || m.name === s.stageName)?.canQcAfter ?? true;
  const total = stages.reduce((n, s) => n + (Number(s.estimatedDays) || 0), 0);
  const busy = save.isPending || newVersion.isPending;

  return (
    <div style={{ maxHeight: '64vh', overflowY: 'auto', paddingRight: 4 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <div style={{ fontSize: 13, fontWeight: 700 }}>
          {active ? `Editing V${active.routeVersion} (active)` : latest ? `New version V${latest.routeVersion + 1} — V${latest.routeVersion} is ${latest.status}` : 'New routing V1'}
          <span style={{ fontSize: 11, color: '#888', fontWeight: 400, marginLeft: 8 }}>{stages.length} stages · Est. {total} days</span>
        </div>
      </div>
      {err && <div className="serr show" role="alert">{err}</div>}
      <div className="panel" style={{ padding: 10, marginBottom: 10 }}>
        {!stages.length && <div className="empty">No stages yet — add them below in the order the part is made.</div>}
        {stages.map((s, i) => (
          <div key={i} className="rtg-stage" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8, marginBottom: 6, background: s.type === 'outsourced' ? '#FFF3E0' : '#E6F1FB', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <button aria-label={`Move ${s.stageName} up`} style={arrow} disabled={i === 0} onClick={() => move(i, -1)}>▲</button>
              <button aria-label={`Move ${s.stageName} down`} style={arrow} disabled={i === stages.length - 1} onClick={() => move(i, 1)}>▼</button>
            </div>
            <span style={{ width: 24, height: 24, background: '#fff', borderRadius: 6, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, color: '#888' }}>{i + 1}</span>
            <span style={{ flex: 1, minWidth: 120, fontSize: 13, fontWeight: 600 }}>{s.stageName}</span>
            <select aria-label={`${s.stageName} type`} style={inp} value={s.type} onChange={(e) => upd(i, { type: e.target.value as RoutingStage['type'], vendorId: '' })}><option value="inhouse">In-house</option><option value="outsourced">Outsourced</option></select>
            {s.type === 'outsourced' && (
              <select aria-label={`${s.stageName} vendor`} style={{ ...inp, maxWidth: 170 }} value={s.vendorId} onChange={(e) => upd(i, { vendorId: e.target.value })}>
                <option value="">Select vendor...</option>{(vendors.data ?? []).filter((v) => v.active || v.id === s.vendorId).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            )}
            <label style={{ fontSize: 11, color: '#666', display: 'flex', alignItems: 'center', gap: 4 }}>Days <input aria-label={`${s.stageName} days`} type="number" min="0" step="1" style={{ ...inp, width: 54 }} value={s.estimatedDays} onChange={(e) => upd(i, { estimatedDays: Math.max(0, parseInt(e.target.value, 10) || 0) })} /></label>
            <label style={{ fontSize: 11, color: qcOk(s) ? '#666' : '#bbb', display: 'flex', alignItems: 'center', gap: 4 }} title={qcOk(s) ? '' : 'Not a QC checkpoint stage in the Operation Master'}>
              <input type="checkbox" aria-label={`${s.stageName} QC after`} disabled={!qcOk(s)} checked={s.hasQCAfter} onChange={(e) => upd(i, { hasQCAfter: e.target.checked })} style={{ accentColor: 'var(--accent)' }} /> QC after</label>
            <button aria-label={`Remove ${s.stageName}`} onClick={() => setStages(stages.filter((_, j) => j !== i))} style={{ background: 'none', border: '1px solid #F09595', borderRadius: 6, padding: '3px 8px', fontSize: 11, cursor: 'pointer', color: '#A32D2D' }}><i className="ti ti-trash" /></button>
          </div>
        ))}
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <select aria-label="Add stage" style={{ ...inp, flex: 1 }} value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Choose a stage from the Operation Master...</option>{(master.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <button type="button" className="btn sm" disabled={!pick} onClick={addStage}><i className="ti ti-plus" /> Add stage</button>
        </div>
      </div>
      <div className="fg"><label>Notes</label><input aria-label="Routing notes" placeholder="e.g. First-article inspection after CNC" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 }}>
        {active && <button className="btn" disabled={busy} onClick={() => submit(true)}>Save as new version</button>}
        <button className="btn primary" disabled={busy} onClick={() => submit(false)}><i className="ti ti-check" /> {busy ? 'Saving…' : 'Save routing'}</button>
      </div>

      {routings.length > 0 && (
        <div style={{ marginTop: 22 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#888', marginBottom: 10, letterSpacing: '.04em' }}>Version history</div>
          {routings.map((r, ri) => (
            <div key={r.id} className="panel" style={{ padding: 14, marginBottom: 10, ...(ri > 0 ? { opacity: 0.7 } : {}) }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span style={{ fontSize: 14, fontWeight: 700 }}>V{r.routeVersion}</span>
                  {r.status === 'locked' ? <span className="badge" style={{ background: '#EEEDFE', color: '#534AB7' }}>&#128274; Locked</span>
                    : r.status === 'active' ? <span className="badge" style={{ background: '#E1F5EE', color: '#0F6E56' }}>Active</span>
                      : <span className="badge" style={{ background: '#F2F2F7', color: '#888' }}>Superseded</span>}
                  <span style={{ fontSize: 11, color: '#888' }}>{r.stages.length} stages · Est. {r.totalDays} days</span>
                </div>
                {r.status === 'active' && <button className="btn sm" style={{ color: '#534AB7' }} disabled={lock.isPending} onClick={() => { if (window.confirm('Lock this routing? Locked routings cannot be edited. A new version will be needed for any changes.')) lock.mutate(r); }}>&#128274; Lock</button>}
              </div>
              {r.notes && <div style={{ fontSize: 12, color: '#888', marginBottom: 8, fontStyle: 'italic' }}>{r.notes}</div>}
              <table className="tbl" style={{ fontSize: 12 }}>
                <thead><tr><th style={{ width: 40 }}>#</th><th>Stage</th><th style={{ width: 90 }}>Type</th><th>Vendor</th><th style={{ width: 70 }}>Est. days</th><th style={{ width: 50 }}>QC</th></tr></thead>
                <tbody>{r.stages.map((s, si) => (
                  <tr key={si}><td style={{ textAlign: 'center', fontWeight: 600 }}>{si + 1}</td><td>{s.stageName}</td>
                    <td><span className="badge" style={{ fontSize: 10, ...(s.type === 'outsourced' ? { background: '#FFF3E0', color: '#854F0B' } : { background: '#E1F5EE', color: '#0F6E56' }) }}>{s.type === 'outsourced' ? 'Outsourced' : 'In-house'}</span></td>
                    <td style={{ color: '#888' }}>{vendors.data?.find((v) => v.id === s.vendorId)?.name ?? '—'}</td>
                    <td style={{ textAlign: 'center' }}>{s.estimatedDays} day{s.estimatedDays !== 1 ? 's' : ''}</td>
                    <td>{s.hasQCAfter ? <span style={{ color: '#3B6D11', fontSize: 11 }}>&#10003; QC</span> : <span style={{ color: '#aaa', fontSize: 11 }}>—</span>}</td></tr>
                ))}</tbody>
              </table>
              <div style={{ fontSize: 11, color: '#888', marginTop: 6 }}>Created: {fmtDate(r.createdAt)}{r.lockedAt ? ` · Locked: ${fmtDate(r.lockedAt)} by ${r.lockedBy}` : ''}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
