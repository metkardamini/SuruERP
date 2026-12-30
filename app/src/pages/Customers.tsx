import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../auth/AuthContext';

import type { FileRef } from '../lib/api';
import { FileDrop } from '../components/Files';
import { CustomerLogo } from '../components/CustomerLogo';
export type Customer = {
  id: string; name: string; code: string; gst: string; pan: string; address: string; shipAddress: string;
  contact: string; phone: string; email: string; terms: string; creditLimit: number | null; active: boolean; version: number;
  logo?: FileRef | null; logoUrl?: string | null; country?: string; taxId?: string;
};
type Form = Omit<Customer, 'id' | 'version' | 'creditLimit'> & { creditLimit: string };
const EMPTY: Form = { name: '', code: '', gst: '', pan: '', address: '', shipAddress: '', contact: '', phone: '', email: '', terms: '', creditLimit: '', active: true, logo: null, country: 'India', taxId: '' };
const COUNTRIES = ['India', 'United States', 'Germany', 'Belgium', 'United Kingdom', 'Netherlands', 'France', 'Italy', 'Taiwan', 'China', 'Japan', 'Singapore', 'United Arab Emirates', 'Saudi Arabia'];
export const inIndia = (c?: string) => !c || /^(india|in|bharat)$/i.test(c.trim());
const TERMS = ['Advance', 'Net 15 days', 'Net 30 days', 'Net 45 days', 'Net 60 days', 'Net 90 days'];
const toBody = (c: Customer | Form, extra: Partial<Form> = {}) => {
  const f = { ...c, ...extra, logoUrl: undefined } as Form & { creditLimit: string | number | null };
  const cl = f.creditLimit == null ? '' : String(f.creditLimit).replace(/,/g, '').trim();
  return { ...f, creditLimit: cl === '' ? null : Number(cl) };
};

// Customer master — same layout as the original ERP page.
export function Customers() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['customers'], queryFn: () => api<Customer[]>('/customers') });
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Customer | 'new' | null>(null);
  const [toast, setToast] = useState('');
  const toggle = useMutation({
    mutationFn: (c: Customer) => api<Customer>(`/customers/${c.id}`, { method: 'PUT', body: { ...toBody(c, { active: !c.active } as Partial<Form>), version: c.version } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['customers'] }),
    onError: (e) => setToast((e as Error).message),
  });
  const all = list.data ?? [];
  const rows = all.filter((c) => !q || c.name.toLowerCase().includes(q.toLowerCase()) || c.gst.toLowerCase().includes(q.toLowerCase()));
  const edit = can('poinbox') || can('adminhub');

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div>
          <div style={{ fontSize: 16, fontWeight: 700 }}>Customer master</div>
          <div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>All customers must be created here before adding a PO</div>
        </div>
        {edit && <button className="btn primary sm" onClick={() => setEditing('new')}><i className="ti ti-plus" /> Add customer</button>}
      </div>
      <div className="g2" style={{ marginBottom: 14 }}>
        <div className="tile yellow" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Total customers</div><div className="tv" style={{ fontSize: 22 }}>{all.length}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Active</div><div className="tv" style={{ fontSize: 22 }}>{all.filter((c) => c.active).length}</div></div>
      </div>
      <input placeholder="Search customers..." value={q} onChange={(e) => setQ(e.target.value)}
        style={{ padding: '8px 12px', border: '1px solid #D8D8D8', borderRadius: 8, fontSize: 12, width: 260, marginBottom: 10, fontFamily: 'inherit' }} />
      {toast && <div className="serr show" role="alert">{toast}</div>}
      {list.error && <div className="serr show" role="alert">{(list.error as Error).message}</div>}
      {list.isLoading && <div className="empty">Loading…</div>}
      {!list.isLoading && !rows.length && <div className="empty">No customers found.</div>}
      {rows.map((c) => {
        const shipDiff = c.shipAddress && c.shipAddress !== c.address;
        return (
          <div key={c.id} className="cus-card" style={c.active ? undefined : { opacity: 0.55 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}><CustomerLogo id={c.id} name={c.name} size={30} />{c.name} <span className="badge">{c.active ? 'Active' : 'Inactive'}</span> <span className="badge">{c.id}</span></div>
                <div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>{inIndia(c.country) ? (c.gst || 'No GST') : `${c.country}${c.taxId ? ' · Tax ID ' + c.taxId : ''}`} · {c.phone || '—'} · {c.contact || '—'}</div>
                <div style={{ fontSize: 11, color: '#888', marginTop: 1 }}>📍 {c.address || '—'}</div>
                {shipDiff && <div style={{ fontSize: 11, color: '#888', marginTop: 1 }}>🚚 Ship to: {c.shipAddress}</div>}
                {c.terms && <div style={{ fontSize: 11, color: '#888', marginTop: 1 }}>Terms: {c.terms}{c.creditLimit != null ? ` · Credit: ₹${c.creditLimit.toLocaleString('en-IN')}` : ''}</div>}
              </div>
              {edit && (
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  <button className="btn sm" onClick={() => setEditing(c)}><i className="ti ti-edit" /> Edit</button>
                  <button className={'btn sm' + (c.active ? ' danger' : '')} disabled={toggle.isPending} onClick={() => { setToast(''); toggle.mutate(c); }}>{c.active ? 'Deactivate' : 'Activate'}</button>
                </div>
              )}
            </div>
          </div>
        );
      })}
      {editing && <CustomerForm initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void qc.invalidateQueries({ queryKey: ['customers'] }); }} />}
    </div>
  );
}

/** Add or edit a customer. `prefill` fills a new customer's form (e.g. from an uploaded PO). */
export function CustomerForm({ initial, prefill, onClose, onSaved }: { initial: Customer | null; prefill?: Partial<Form>; onClose: () => void; onSaved: (c: Customer) => void }) {
  const [f, setF] = useState<Form>(initial ? { ...initial, creditLimit: initial.creditLimit == null ? '' : String(initial.creditLimit) } : { ...EMPTY, ...prefill });
  const [sameShip, setSameShip] = useState(!initial || initial.shipAddress === initial.address);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (body: object) => initial ? api<Customer>(`/customers/${initial.id}`, { method: 'PUT', body: { ...body, version: initial.version } }) : api<Customer>('/customers', { method: 'POST', body }),
    onSuccess: (c) => onSaved(c),
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); if (ae.code === 'stale') void qc.invalidateQueries({ queryKey: ['customers'] }); },
  });
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => { e.preventDefault(); setErr(null); save.mutate(toBody({ ...f, shipAddress: sameShip ? f.address : f.shipAddress })); };
  const fg = (k: string) => 'fg' + (err?.field === k ? ' bad' : '');
  return (
    <div className="modal-bg open" role="dialog" aria-label={initial ? 'Edit customer' : 'Add customer'}>
      <form className="modal wide" onSubmit={submit}>
        <div className="mh"><span className="mt">{initial ? 'Edit customer' : 'Add customer'}</span><button type="button" className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err.msg}</div>}
        <div className="fr2">
          <div className={fg('name')}><label>Customer name <span className="req">*</span></label><input aria-label="Customer name" value={f.name} onChange={set('name')} placeholder="e.g. KSB — Pimpri Plant" /></div>
          <div className="fg"><label>Customer code</label><input aria-label="Customer code" value={f.code} onChange={set('code')} placeholder="e.g. CUS-KSB-PMP-001" /></div>
        </div>
        <div className={fg('logo')}><label>Customer logo</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            {f.logo ? <><img src={logoPreview ?? initial?.logoUrl ?? ''} alt="Customer logo" style={{ width: 56, height: 56, objectFit: 'contain', border: '1px solid #E5E5EA', borderRadius: 8, background: '#fff', padding: 3 }} />
              <span style={{ fontSize: 12 }}>{f.logo.name}</span><button type="button" className="btn sm" onClick={() => { setF({ ...f, logo: null }); setLogoPreview(null); }}>Remove</button></>
              : <div style={{ flex: 1 }}><FileDrop kind="logo" entity={initial?.id ?? (f.name || 'new-customer')} multiple={false} accept="image/png,image/jpeg,image/webp" label="Upload logo (PNG, JPG or WEBP) — shown on every PO of this customer"
                onUploaded={(x) => setF((cur) => ({ ...cur, logo: x }))} onPicked={(file) => setLogoPreview(URL.createObjectURL(file))} /></div>}
          </div></div>
        <div className="fg" style={{ background: '#F8F8FA', borderRadius: 9, padding: '8px 12px', marginBottom: '.6rem', fontSize: 11, color: '#888' }}>
          <i className="ti ti-info-circle" /> Each plant/location should be a separate customer entry (e.g. "KSB — Pimpri Plant" and "KSB — Chennai Plant"). Invoice, dispatch challan, and GRN will use this customer's details directly.
        </div>
        <div className="fr3">
          <div className={fg('country')}><label>Country <span className="req">*</span></label><input aria-label="Country" list="countries" value={f.country ?? 'India'} onChange={set('country')} placeholder="India" />
            <datalist id="countries">{COUNTRIES.map((c) => <option key={c} value={c} />)}</datalist></div>
          {inIndia(f.country) ? <>
            <div className={fg('gst')}><label>GST number <span className="req">*</span></label><input aria-label="GST number" maxLength={15} value={f.gst} onChange={set('gst')} placeholder="27AAAAA0000A1ZX" /></div>
            <div className={fg('pan')}><label>PAN number</label><input aria-label="PAN number" maxLength={10} value={f.pan} onChange={set('pan')} placeholder="AAAAA0000A" /></div>
          </> : <div className={fg('taxId')} style={{ gridColumn: 'span 2' }}><label>Tax ID <span style={{ fontWeight: 400, color: '#888' }}>(optional — GST applies only in India)</span></label><input aria-label="Tax ID" maxLength={40} value={f.taxId ?? ''} onChange={set('taxId')} placeholder="e.g. EIN / VAT number" /></div>}
        </div>
        <div className="fr3">
          <div className={fg('creditLimit')}><label>Credit limit (₹)</label><input aria-label="Credit limit" value={f.creditLimit} onChange={set('creditLimit')} placeholder="e.g. 10,00,000" /></div>
        </div>
        <div className={fg('address')}><label>Billing address <span className="req">*</span></label><textarea aria-label="Billing address" rows={2} value={f.address} onChange={set('address')} placeholder="Full billing address including city, state, PIN" /></div>
        <div className="fg"><label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}><input type="checkbox" style={{ width: 'auto' }} checked={sameShip} onChange={(e) => setSameShip(e.target.checked)} /> Same as billing address</label></div>
        {!sameShip && <div className="fg"><label>Shipping address</label><textarea aria-label="Shipping address" rows={2} value={f.shipAddress} onChange={set('shipAddress')} placeholder="Full shipping address if different from billing" /></div>}
        <div className="fr3">
          <div className="fg"><label>Contact person</label><input aria-label="Contact person" value={f.contact} onChange={set('contact')} placeholder="e.g. Rajiv Mehta" /></div>
          <div className={fg('phone')}><label>Phone <span className="req">*</span></label><input aria-label="Phone" value={f.phone} onChange={set('phone')} placeholder="+91 98xxx xxxxx" /></div>
          <div className={fg('email')}><label>Email</label><input aria-label="Email" value={f.email} onChange={set('email')} placeholder="email@company.com" /></div>
        </div>
        <div className="fr2">
          <div className="fg"><label>Payment terms</label><select aria-label="Payment terms" value={f.terms} onChange={set('terms')}><option value="">Select...</option>{TERMS.map((t) => <option key={t}>{t}</option>)}{f.terms && !TERMS.includes(f.terms) && <option>{f.terms}</option>}</select></div>
          <div className="fg"><label>Status</label><select aria-label="Status" value={f.active ? '1' : '0'} onChange={(e) => setF({ ...f, active: e.target.value === '1' })}><option value="1">Active</option><option value="0">Inactive</option></select></div>
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save customer'}</button>
        </div>
      </form>
    </div>
  );
}
