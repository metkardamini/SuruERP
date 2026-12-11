import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../../lib/toast';

type Stage = { id: string; name: string; category: string; canQcAfter: boolean; sortOrder: number; version: number };
const CAT_BG: Record<string, string> = { rm: '#E1F5EE', machining: '#E6F1FB', outsource: '#FFF3E0', custom: '#F2F2F7' };
const small = { background: 'none', border: '1px solid #D8D8D8', borderRadius: 4, width: 22, height: 18, cursor: 'pointer', fontSize: 10 } as const;

// Operation Master — the stage list used in routing and order acceptance (same look as the original).
export function OperationMaster() {
  const toast = useToast();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['stages'], queryFn: () => api<Stage[]>('/stages') });
  const [editing, setEditing] = useState<Stage | 'new' | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['stages'] });
  const move = useMutation({
    mutationFn: (ids: string[]) => api('/stages/reorder', { method: 'POST', body: { ids } }),
    onError: (e) => toast((e as Error).message, 'warn'), onSettled: refresh,
  });
  const del = useMutation({
    mutationFn: (s: Stage) => api(`/stages/${s.id}`, { method: 'DELETE' }),
    onSuccess: () => toast('Stage deleted.'), onError: (e) => toast((e as Error).message, 'warn'), onSettled: refresh,
  });
  const stages = list.data ?? [];
  const swap = (i: number, d: number) => {
    const ids = stages.map((s) => s.id); const j = i + d;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    qc.setQueryData(['stages'], ids.map((id) => stages.find((s) => s.id === id)!));
    move.mutate(ids);
  };
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
        <div style={{ fontSize: 16, fontWeight: 700 }}>Operation Master</div>
        <button className="btn primary sm" onClick={() => setEditing('new')}><i className="ti ti-plus" /> Add stage</button>
      </div>
      <div style={{ fontSize: 11, color: '#888', marginBottom: 16 }}>These stages appear in Routing and order acceptance. Changes apply immediately to all new orders. Renaming a stage keeps the production staff assigned to it; existing orders keep the name they were planned with.</div>
      {list.error && <div className="serr show" role="alert">{(list.error as Error).message}</div>}
      <div className="panel" style={{ padding: 14 }}>
        {list.isLoading && <div className="empty">Loading…</div>}
        {!list.isLoading && !stages.length && <div className="empty">No stages defined.</div>}
        {stages.map((s, i) => (
          <div key={s.id} className="stage-row" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 8, marginBottom: 6, background: CAT_BG[s.category] ?? '#F8F8FA' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <button aria-label={`Move ${s.name} up`} style={small} disabled={i === 0 || move.isPending} onClick={() => swap(i, -1)}>▲</button>
              <button aria-label={`Move ${s.name} down`} style={small} disabled={i === stages.length - 1 || move.isPending} onClick={() => swap(i, 1)}>▼</button>
            </div>
            <span style={{ width: 26, height: 26, background: '#fff', borderRadius: 6, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, color: '#888', flexShrink: 0 }}>{i + 1}</span>
            <span style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>{s.name}</span>
            <span style={{ fontSize: 10, color: '#888', background: '#fff', borderRadius: 4, padding: '2px 6px' }}>{s.category}</span>
            <span style={{ fontSize: 10, color: '#888' }}>{s.canQcAfter ? 'QC eligible' : ''}</span>
            <button aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)} style={{ background: 'none', border: '1px solid #D8D8D8', borderRadius: 6, padding: '3px 8px', fontSize: 11, cursor: 'pointer' }}><i className="ti ti-edit" /></button>
            <button aria-label={`Delete ${s.name}`} disabled={del.isPending} onClick={() => { if (window.confirm(`Delete stage "${s.name}"? This affects new routings only — existing orders are not changed.`)) del.mutate(s); }}
              style={{ background: 'none', border: '1px solid #F09595', borderRadius: 6, padding: '3px 8px', fontSize: 11, cursor: 'pointer', color: '#A32D2D' }}><i className="ti ti-trash" /></button>
          </div>
        ))}
      </div>
      {editing && <StageForm initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function StageForm({ initial, onClose }: { initial: Stage | null; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: initial?.name ?? '', category: initial?.category ?? 'machining', canQcAfter: initial?.canQcAfter ?? true });
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const save = useMutation({
    mutationFn: () => initial ? api<Stage>(`/stages/${initial.id}`, { method: 'PUT', body: { ...f, version: initial.version } }) : api<Stage>('/stages', { method: 'POST', body: f }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['stages'] }); toast(initial ? 'Stage updated.' : 'Stage added.'); onClose(); },
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); if (ae.code === 'stale') void qc.invalidateQueries({ queryKey: ['stages'] }); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); setErr(null); if (!f.name.trim()) return setErr({ msg: 'Stage name required.', field: 'name' }); save.mutate(); };
  return (
    <div className="modal-bg open" role="dialog" aria-label={initial ? 'Edit stage' : 'Add stage'}>
      <form className="modal" onSubmit={submit}>
        <div className="mh"><span className="mt">{initial ? 'Edit stage' : 'Add stage'}</span><button type="button" className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err.msg}</div>}
        <div className={'fg' + (err?.field === 'name' ? ' bad' : '')}><label>Stage name <span className="req">*</span></label><input aria-label="Stage name" placeholder="e.g. Heat treatment" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="fr2">
          <div className="fg"><label>Category</label>
            <select aria-label="Category" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} style={{ width: '100%', padding: '8px 10px', border: '1px solid #D8D8D8', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', background: '#fff' }}>
              <option value="machining">Machining (in-house)</option><option value="outsource">Outsource</option><option value="rm">Raw material</option><option value="custom">Custom</option>
            </select>
          </div>
          <div className="fg"><label>QC checkpoint eligible</label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, cursor: 'pointer', fontSize: 12 }}>
              <input type="checkbox" checked={f.canQcAfter} onChange={(e) => setF({ ...f, canQcAfter: e.target.checked })} style={{ accentColor: 'var(--accent)', width: 16, height: 16 }} /> Allow QC checkpoint after this stage
            </label>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={save.isPending}><i className="ti ti-check" /> Save</button>
        </div>
      </form>
    </div>
  );
}
