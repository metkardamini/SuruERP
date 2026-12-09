import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../auth/AuthContext';

export type Customer = {
  id: string; name: string; code: string; gst: string; pan: string; address: string; shipAddress: string;
  contact: string; phone: string; email: string; terms: string; creditLimit: number | null; active: boolean; version: number;
};
type Form = Omit<Customer, 'id' | 'version' | 'creditLimit'> & { creditLimit: string };
const EMPTY: Form = { name: '', code: '', gst: '', pan: '', address: '', shipAddress: '', contact: '', phone: '', email: '', terms: '', creditLimit: '', active: true };

export function Customers() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['customers'], queryFn: () => api<Customer[]>('/customers') });
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Customer | 'new' | null>(null);

  const rows = (list.data ?? []).filter((c) => !q || c.name.toLowerCase().includes(q.toLowerCase()) || c.gst.toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
      <div className="page-head">
        <h2>Customers</h2>
        {can('poinbox') && <button className="btn primary" onClick={() => setEditing('new')}>Add customer</button>}
      </div>
      <div className="stats"><span><b>{list.data?.length ?? 0}</b> total</span><span><b>{list.data?.filter((c) => c.active).length ?? 0}</b> active</span></div>
      <input className="search" placeholder="Search by name or GST" value={q} onChange={(e) => setQ(e.target.value)} />
      {list.isLoading && <p className="muted">Loading…</p>}
      {list.error && <div className="err" role="alert">{(list.error as Error).message}</div>}
      <table className="grid">
        <thead><tr><th>Customer</th><th>GST</th><th>Contact</th><th>Phone</th><th>Terms</th><th>Status</th><th /></tr></thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id} className={c.active ? '' : 'inactive'}>
              <td><b>{c.name}</b><div className="muted small">{c.id}{c.code ? ` · ${c.code}` : ''}</div></td>
              <td>{c.gst || '—'}</td><td>{c.contact || '—'}</td><td>{c.phone || '—'}</td><td>{c.terms || '—'}</td>
              <td><span className={'badge ' + (c.active ? 'ok' : '')}>{c.active ? 'Active' : 'Inactive'}</span></td>
              <td>{can('poinbox') && <button className="btn sm" onClick={() => setEditing(c)}>Edit</button>}</td>
            </tr>
          ))}
          {!list.isLoading && !rows.length && <tr><td colSpan={7} className="muted">No customers found.</td></tr>}
        </tbody>
      </table>
      {editing && <CustomerForm initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void qc.invalidateQueries({ queryKey: ['customers'] }); }} />}
    </div>
  );
}

function CustomerForm({ initial, onClose, onSaved }: { initial: Customer | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Form>(initial ? { ...initial, creditLimit: initial.creditLimit == null ? '' : String(initial.creditLimit) } : EMPTY);
  const [sameShip, setSameShip] = useState(!initial || initial.shipAddress === initial.address);
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (body: object) => initial ? api<Customer>(`/customers/${initial.id}`, { method: 'PUT', body: { ...body, version: initial.version } }) : api<Customer>('/customers', { method: 'POST', body }),
    onSuccess: onSaved,
    onError: (e) => {
      const ae = e as ApiError;
      setErr({ msg: ae.message, field: ae.field });
      if (ae.code === 'stale') void qc.invalidateQueries({ queryKey: ['customers'] });
    },
  });
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    const cl = f.creditLimit.replace(/,/g, '').trim();
    save.mutate({ ...f, shipAddress: sameShip ? f.address : f.shipAddress, creditLimit: cl === '' ? null : Number(cl) });
  };
  const field = (k: keyof Form, label: string, extra: object = {}) => (
    <label className={err?.field === k ? 'bad' : ''}>{label}<input aria-label={label} value={String(f[k] ?? '')} onChange={set(k)} {...extra} /></label>
  );
  return (
    <div className="modal-bg" role="dialog" aria-label={initial ? 'Edit customer' : 'Add customer'}>
      <form className="modal" onSubmit={submit}>
        <h3>{initial ? `Edit ${initial.name}` : 'Add customer'}</h3>
        <div className="form-grid">
          {field('name', 'Customer name *')}{field('code', 'Your customer code')}
          {field('gst', 'GSTIN *')}{field('pan', 'PAN')}
          {field('contact', 'Contact person')}{field('phone', 'Phone *')}
          {field('email', 'Email')}{field('terms', 'Payment terms')}
          {field('creditLimit', 'Credit limit (₹)', { inputMode: 'numeric' })}
          <label>Status<select aria-label="Status" value={f.active ? '1' : '0'} onChange={(e) => setF({ ...f, active: e.target.value === '1' })}><option value="1">Active</option><option value="0">Inactive</option></select></label>
        </div>
        <label className={err?.field === 'address' ? 'bad' : ''}>Billing address *<textarea aria-label="Billing address *" value={f.address} onChange={set('address')} /></label>
        <label className="check"><input type="checkbox" checked={sameShip} onChange={(e) => setSameShip(e.target.checked)} /> Shipping address same as billing</label>
        {!sameShip && <label>Shipping address<textarea aria-label="Shipping address" value={f.shipAddress} onChange={set('shipAddress')} /></label>}
        {err && <div className="err" role="alert">{err.msg}</div>}
        <div className="actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</button></div>
      </form>
    </div>
  );
}
