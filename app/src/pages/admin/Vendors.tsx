import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { useAuth } from '../../auth/AuthContext';

export type Vendor = {
  id: string; code: string; name: string; contact: string; phone: string; email: string; city: string; materials: string;
  gst: string; pan: string; msme: string; terms: string; leadDays: number | null; vendorType: string; active: boolean; version: number;
  bank: string; accountNo: string; ifsc: string;
};
type Form = Omit<Vendor, 'id' | 'version' | 'leadDays'> & { leadDays: string };
const EMPTY: Form = { code: '', name: '', contact: '', phone: '', email: '', city: '', materials: '', gst: '', pan: '', msme: '', terms: '', vendorType: '', active: true, bank: '', accountNo: '', ifsc: '', leadDays: '' };
const TERMS = ['Advance', 'Net 15 days', 'Net 30 days', 'Net 45 days'];
const toBody = (v: Form) => ({ ...v, leadDays: v.leadDays.trim() === '' ? null : Math.max(0, parseInt(v.leadDays, 10) || 0) });
const toForm = (v: Vendor): Form => ({ ...v, leadDays: v.leadDays == null ? '' : String(v.leadDays) });

// Vendor management — same layout as the original ERP page (outsourced job records arrive with Procurement).
export function Vendors() {
  const toast = useToast();
  const { me } = useAuth();
  const canAdd = me?.staff.role === 'admin'; // BR-PROC-004: vendor creation is Admin-only (Purchase edits)
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['suppliers'], queryFn: () => api<Vendor[]>('/suppliers') });
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Vendor | 'new' | null>(null);
  const toggle = useMutation({
    mutationFn: (v: Vendor) => api<Vendor>(`/suppliers/${v.id}`, { method: 'PUT', body: { ...toBody({ ...toForm(v), active: !v.active }), version: v.version } }),
    onSuccess: (v) => toast(`${v.name} ${v.active ? 'activated' : 'deactivated'}.`),
    onError: (e) => toast((e as Error).message, 'warn'),
    onSettled: () => qc.invalidateQueries({ queryKey: ['suppliers'] }),
  });
  const all = list.data ?? [];
  const ql = q.toLowerCase();
  const rows = all.filter((s) => !ql || s.name.toLowerCase().includes(ql) || s.materials.toLowerCase().includes(ql) || s.city.toLowerCase().includes(ql));
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div style={{ fontSize: 16, fontWeight: 700 }}>Vendor management</div>
        {canAdd && <button className="btn primary sm" onClick={() => setEditing('new')}><i className="ti ti-plus" /> Add new vendor</button>}
      </div>
      <div className="g3" style={{ marginBottom: 14 }}>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Total vendors</div><div className="tv" style={{ fontSize: 22 }}>{all.length}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Active</div><div className="tv" style={{ fontSize: 22 }}>{all.filter((s) => s.active).length}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Inactive</div><div className="tv" style={{ fontSize: 22 }}>{all.filter((s) => !s.active).length}</div></div>
      </div>
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>All vendors</div>
      <input placeholder="Search vendors..." value={q} onChange={(e) => setQ(e.target.value)}
        style={{ padding: '8px 12px', border: '1px solid #D8D8D8', borderRadius: 8, fontSize: 12, width: 240, marginBottom: 10, fontFamily: 'inherit' }} />
      {list.error && <div className="serr show" role="alert">{(list.error as Error).message}</div>}
      {list.isLoading && <div className="empty">Loading…</div>}
      {!list.isLoading && !rows.length && <div className="empty">No suppliers found.</div>}
      {rows.map((s) => (
        <div key={s.id} className="cus-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', ...(s.active ? {} : { opacity: 0.55 }) }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700 }}>{s.name} <span className="badge">{s.active ? 'Active' : 'Inactive'}</span></div>
            <div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>{s.code} · {s.city || '—'} · {s.phone || '—'}{s.materials ? ' · ' + s.materials : ''}</div>
            {s.gst && <div className="mono" style={{ marginTop: 1, color: '#888' }}>GST: {s.gst}{s.terms ? ' · ' + s.terms : ''}</div>}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn sm" onClick={() => setEditing(s)}><i className="ti ti-edit" /> Edit</button>
            <button className={'btn sm' + (s.active ? ' danger' : '')} disabled={toggle.isPending} onClick={() => toggle.mutate(s)}>{s.active ? 'Deactivate' : 'Activate'}</button>
          </div>
        </div>
      ))}
      {editing && <VendorForm initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function VendorForm({ initial, onClose }: { initial: Vendor | null; onClose: () => void }) {
  const toast = useToast();
  const { me } = useAuth();
  const seesBank = ['admin', 'purchase'].includes(me?.staff.role ?? ''); // bank details: Admin and Purchase only
  const qc = useQueryClient();
  const [f, setF] = useState<Form>(initial ? toForm(initial) : EMPTY);
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const save = useMutation({
    mutationFn: () => initial ? api<Vendor>(`/suppliers/${initial.id}`, { method: 'PUT', body: { ...toBody(f), version: initial.version } }) : api<Vendor>('/suppliers', { method: 'POST', body: toBody(f) }),
    onSuccess: (v) => { void qc.invalidateQueries({ queryKey: ['suppliers'] }); toast(initial ? 'Supplier updated.' : `Supplier added as ${v.id}.`); onClose(); },
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); if (ae.code === 'stale') void qc.invalidateQueries({ queryKey: ['suppliers'] }); },
  });
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    if (!f.name.trim() || !f.code.trim() || !f.phone.trim() || !f.gst.trim()) return setErr({ msg: 'Fill required fields.' });
    save.mutate();
  };
  const fg = (k: string) => 'fg' + (err?.field === k ? ' bad' : '');
  const inp = (k: keyof Form, label: string, req = false, extra: { maxLength?: number; type?: string } = {}) => (
    <div className={fg(k)}><label>{label}{req && <> <span className="req">*</span></>}</label><input aria-label={label} value={String(f[k] ?? '')} onChange={set(k)} {...extra} /></div>
  );
  return (
    <div className="modal-bg open" role="dialog" aria-label={initial ? 'Edit supplier' : 'Add new vendor'}>
      <form className="modal wide" onSubmit={submit}>
        <div className="mh"><span className="mt">{initial ? 'Edit supplier' : 'Add new vendor'}</span><button type="button" className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err.msg}</div>}
        <div className="fr2">{inp('name', 'Vendor name', true)}{inp('code', 'Code', true)}</div>
        <div className="fr3">{inp('contact', 'Contact')}{inp('phone', 'Phone', true)}{inp('email', 'Email')}</div>
        <div className="fr2">{inp('city', 'City')}{inp('materials', 'Materials / services supplied')}</div>
        <div className="divr" />
        <div className="fr3">{inp('gst', 'GST', true, { maxLength: 15 })}{inp('pan', 'PAN', false, { maxLength: 10 })}{inp('msme', 'MSME')}</div>
        <div className="divr" />
        {seesBank && <div className="fr3">{inp('bank', 'Bank')}{inp('accountNo', 'Account no.')}{inp('ifsc', 'IFSC', false, { maxLength: 11 })}</div>}
        <div className="fr3">
          <div className="fg"><label>Payment terms</label><select aria-label="Payment terms" value={f.terms} onChange={set('terms')}><option value="">Select...</option>{TERMS.map((t) => <option key={t}>{t}</option>)}{f.terms && !TERMS.includes(f.terms) && <option>{f.terms}</option>}</select></div>
          {inp('leadDays', 'Lead time (days)', false, { type: 'number' })}
          <div className="fg"><label>Status</label><select aria-label="Status" value={f.active ? '1' : '0'} onChange={(e) => setF({ ...f, active: e.target.value === '1' })}><option value="1">Active</option><option value="0">Inactive</option></select></div>
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save vendor'}</button>
        </div>
      </form>
    </div>
  );
}
