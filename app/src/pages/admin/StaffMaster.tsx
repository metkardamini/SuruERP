import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../lib/toast';
import { ROLE_LABEL } from '../../layout/nav';

export type StaffMember = { id: string; name: string; role: string; stages: string[]; active: boolean; version: number };
type Stage = { id: string; name: string };
const SUMMARY_ORDER = ['qi', 'staff', 'store', 'purchase', 'prodmgr', 'ppc', 'dispatch', 'admin'];
const NEW_ROLES: [string, string][] = [['staff', 'Production staff'], ['prodmgr', 'Production Manager'], ['ppc', 'Planning Engineer'], ['store', 'Store Executive'], ['purchase', 'Purchase Executive'], ['qi', 'QC Engineer'], ['dispatch', 'Dispatch Executive']];

// Staff Master — same layout as the original ERP page.
export function StaffMaster() {
  const { me } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['staff'], queryFn: () => api<StaffMember[]>('/staff') });
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [pinFor, setPinFor] = useState<StaffMember | null>(null);
  const toggle = useMutation({
    mutationFn: (s: StaffMember) => api<StaffMember>(`/staff/${s.id}`, { method: 'PATCH', body: { active: !s.active, version: s.version } }),
    onSuccess: (s) => toast(s.name + (s.active ? ' activated.' : ' deactivated — they can no longer log in.')),
    onError: (e) => toast((e as Error).message, 'warn'),
    onSettled: () => qc.invalidateQueries({ queryKey: ['staff'] }),
  });
  const all = list.data ?? [];
  const counts: Record<string, number> = {};
  all.filter((s) => s.active).forEach((s) => { counts[s.role] = (counts[s.role] ?? 0) + 1; });
  const ql = q.toLowerCase();
  const rows = all.filter((s) => !ql || s.name.toLowerCase().includes(ql) || (ROLE_LABEL[s.role] ?? s.role).toLowerCase().includes(ql));

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <div style={{ fontSize: 16, fontWeight: 700 }}>Staff Master</div>
        <button className="btn primary sm" onClick={() => setAdding(true)}><i className="ti ti-plus" /> Add staff</button>
      </div>
      <input placeholder="Search by name or role..." value={q} onChange={(e) => setQ(e.target.value)}
        style={{ padding: '8px 12px', border: '1px solid #D8D8D8', borderRadius: 8, fontSize: 12, width: 280, marginBottom: 10, fontFamily: 'inherit' }} />
      <div className="g4" style={{ marginBottom: 14 }}>
        {SUMMARY_ORDER.filter((r) => counts[r]).map((r) => (
          <div key={r} className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>{ROLE_LABEL[r] ?? r}</div><div className="tv" style={{ fontSize: 22 }}>{counts[r]}</div></div>
        ))}
      </div>
      {list.error && <div className="serr show" role="alert">{(list.error as Error).message}</div>}
      <div className="panel">
        <table className="tbl">
          <thead><tr><th style={{ width: 70 }}>ID</th><th>Name</th><th style={{ width: 110 }}>Role</th><th style={{ width: 90 }}>Status</th><th style={{ width: 210 }} /></tr></thead>
          <tbody>
            {list.isLoading && <tr><td colSpan={5} className="empty">Loading…</td></tr>}
            {rows.map((s) => (
              <tr key={s.id}>
                <td className="mono" style={{ fontSize: 11 }}>{s.id}</td>
                <td style={{ fontWeight: 600 }}>{s.name}{s.role === 'staff' && s.stages.length > 0 && <div style={{ fontSize: 10.5, color: '#888', fontWeight: 400 }}>{s.stages.join(', ')}</div>}</td>
                <td><span className="badge">{ROLE_LABEL[s.role] ?? s.role}</span></td>
                <td><span className="badge">{s.active ? 'Active' : 'Inactive'}</span></td>
                <td>
                  <button className="btn sm" onClick={() => setPinFor(s)}><i className="ti ti-key" /> Reset PIN</button>
                  {s.role !== 'admin' && s.id !== me?.staff.id && (
                    <button className={'btn sm' + (s.active ? ' danger' : '')} disabled={toggle.isPending} onClick={() => toggle.mutate(s)}>{s.active ? 'Deactivate' : 'Activate'}</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding && <AddStaff onClose={() => setAdding(false)} />}
      {pinFor && <ResetPin who={pinFor} onClose={() => setPinFor(null)} />}
    </div>
  );
}

function AddStaff({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const stages = useQuery({ queryKey: ['stages'], queryFn: () => api<Stage[]>('/stages') });
  const [f, setF] = useState({ name: '', role: 'staff', pin: '', stages: [] as string[] });
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const save = useMutation({
    mutationFn: () => api<{ id: string }>('/staff', { method: 'POST', body: f }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['staff'] }); toast(`${f.name} added as ${r.id}. They can log in with the PIN you set.`); onClose(); },
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    if (!f.name.trim() || !f.pin) return setErr({ msg: 'All fields required.' });
    if (!/^\d{4}$/.test(f.pin)) return setErr({ msg: 'PIN must be 4 digits.', field: 'pin' });
    save.mutate();
  };
  const fg = (k: string) => 'fg' + (err?.field === k ? ' bad' : '');
  const tick = (name: string, on: boolean) => setF({ ...f, stages: on ? [...f.stages, name] : f.stages.filter((x) => x !== name) });
  return (
    <div className="modal-bg open" role="dialog" aria-label="Add staff member">
      <form className="modal" onSubmit={submit}>
        <div className="mh"><span className="mt">Add staff member</span><button type="button" className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err.msg}</div>}
        <div className="fr2">
          <div className={fg('name')}><label>Full name <span className="req">*</span></label><input aria-label="Full name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="fg"><label>Staff ID</label><input value="Assigned on save" readOnly disabled style={{ background: '#F2F2F7', color: '#888' }} /></div>
        </div>
        <div className="fr2">
          <div className="fg"><label>Role</label><select aria-label="Role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{NEW_ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          <div className={fg('pin')}><label>PIN (4 digits) <span className="req">*</span></label><input aria-label="PIN" type="password" inputMode="numeric" maxLength={4} value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value })} /></div>
        </div>
        {f.role === 'staff' && (
          <div className="fg"><label>Assign stages</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, marginTop: 5 }}>
              {(stages.data ?? []).map((s) => (
                <label key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer', padding: '2px 0' }}>
                  <input type="checkbox" style={{ width: 'auto', accentColor: 'var(--accent)' }} checked={f.stages.includes(s.name)} onChange={(e) => tick(s.name, e.target.checked)} /> {s.name}
                </label>
              ))}
            </div>
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={save.isPending}>{save.isPending ? 'Adding…' : 'Add staff'}</button>
        </div>
      </form>
    </div>
  );
}

function ResetPin({ who, onClose }: { who: StaffMember; onClose: () => void }) {
  const toast = useToast();
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const save = useMutation({
    mutationFn: () => api(`/staff/${who.id}/pin`, { method: 'POST', body: { pin } }),
    onSuccess: () => { toast(`PIN updated for ${who.name}.`); onClose(); },
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <div className="modal-bg open" role="dialog" aria-label="Reset PIN">
      <form className="modal" onSubmit={(e) => { e.preventDefault(); setErr(''); if (!/^\d{4}$/.test(pin)) { setErr('PIN must be 4 digits.'); return; } save.mutate(); }}>
        <div className="mh"><span className="mt">Reset PIN — {who.name}</span><button type="button" className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err}</div>}
        <div className="fg"><label>New PIN (4 digits) <span className="req">*</span></label><input aria-label="New PIN" type="password" inputMode="numeric" maxLength={4} value={pin} onChange={(e) => setPin(e.target.value)} /></div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={save.isPending}><i className="ti ti-key" /> Set PIN</button>
        </div>
      </form>
    </div>
  );
}
