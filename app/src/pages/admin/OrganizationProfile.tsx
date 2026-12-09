import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { applyAccentColor, DAIVO_BRAND } from '../../lib/branding';
import { useAuth } from '../../auth/AuthContext';

type Company = { name: string; shortName: string; tagline: string; address: string; gst: string; pan: string; phone: string; email: string; brandColor: string; version: number };

// Organization Profile — same layout as the original ERP page. Logo upload comes with file storage.
export function OrganizationProfile() {
  const toast = useToast();
  const qc = useQueryClient();
  const { can } = useAuth();
  const co = useQuery({ queryKey: ['company'], queryFn: () => api<Company>('/company') });
  const [f, setF] = useState<Company | null>(null);
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  useEffect(() => { if (co.data) setF(co.data); }, [co.data]);
  const save = useMutation({
    mutationFn: (body: Company) => api<Company>('/company', { method: 'PUT', body }),
    onSuccess: (c) => {
      setF(c); qc.setQueryData(['company'], c); void qc.invalidateQueries({ queryKey: ['branding'] });
      applyAccentColor(c.brandColor); document.title = `${c.name} ERP`; toast('Company settings saved.');
    },
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); toast(ae.message, 'warn'); if (ae.code === 'stale') void co.refetch(); },
  });
  if (co.error) return <div className="serr show" role="alert">{(co.error as Error).message}</div>;
  if (!f) return <div className="empty">Loading…</div>;
  const set = (k: keyof Company) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const fg = (k: string) => 'fg' + (err?.field === k ? ' bad' : '');
  const submit = (e: FormEvent) => { e.preventDefault(); setErr(null); if (!f.name.trim()) { toast('Company name is required.', 'warn'); setErr({ msg: 'Company name is required.', field: 'name' }); return; } save.mutate(f); };
  const ro = !can('adminhub');
  const hexOk = /^#[0-9a-fA-F]{6}$/.test(f.brandColor);
  return (
    <form onSubmit={submit}>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Organization Profile</div>
      <div style={{ fontSize: 11, color: '#888', marginBottom: 18 }}>These settings drive the sidebar, dispatch documents, and AI assistant.</div>
      {err && <div className="serr show" role="alert" style={{ maxWidth: 560 }}>{err.msg}</div>}
      <fieldset disabled={ro} style={{ maxWidth: 560, border: 'none', padding: 0, margin: 0 }}>
        <div className="panel" style={{ padding: 20, marginBottom: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: '#888', marginBottom: 14, textTransform: 'uppercase', letterSpacing: '.5px' }}>Branding</div>
          <div className="fr2">
            <div className={fg('name')}><label>Company name <span className="req">*</span></label><input aria-label="Company name" placeholder="e.g. Suru Industries" value={f.name} onChange={set('name')} /></div>
            <div className="fg"><label>Short name / Initials</label><input aria-label="Short name" maxLength={3} placeholder="e.g. SI" value={f.shortName} onChange={set('shortName')} /></div>
          </div>
          <div className="fg"><label>Tagline</label><input aria-label="Tagline" placeholder="e.g. Precision Manufacturing" value={f.tagline} onChange={set('tagline')} /></div>
          <div className="fg"><label>Logo</label>
            <div className="uz" style={{ opacity: 0.6, cursor: 'default' }}><i className="ti ti-upload" /> Logo upload arrives with document storage — the initial badge is used meanwhile.</div>
          </div>
          <div className={fg('brandColor')}><label>Brand color</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <input type="color" aria-label="Brand color picker" value={hexOk ? f.brandColor : DAIVO_BRAND} onChange={set('brandColor')} style={{ width: 42, height: 34, border: '1px solid #D8D8D8', borderRadius: 7, padding: 2, cursor: 'pointer' }} />
              <input aria-label="Brand color" placeholder="#0C9488" style={{ width: 110 }} value={f.brandColor} onChange={set('brandColor')} />
              <button type="button" className="btn sm" title="Resets to Daivo's default teal" onClick={() => setF({ ...f, brandColor: DAIVO_BRAND })}><i className="ti ti-refresh" /> Reset to default</button>
              <span style={{ fontSize: 10, color: '#888' }}>Used for the active-nav highlight and accents throughout the app. Default is Daivo teal — change it here for your own brand.</span>
            </div>
          </div>
        </div>
        <div className="panel" style={{ padding: 20, marginBottom: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: '#888', marginBottom: 14, textTransform: 'uppercase', letterSpacing: '.5px' }}>Address &amp; legal</div>
          <div className="fg"><label>Address</label><input aria-label="Address" placeholder="e.g. Malegaon MIDC, Sinnar, Nashik, Maharashtra - 422103" value={f.address} onChange={set('address')} /></div>
          <div className="fr2">
            <div className={fg('gst')}><label>GST number</label><input aria-label="GST number" maxLength={15} placeholder="e.g. 27XXXXX" value={f.gst} onChange={set('gst')} /></div>
            <div className={fg('pan')}><label>PAN</label><input aria-label="PAN" maxLength={10} placeholder="e.g. ABCDE1234F" value={f.pan} onChange={set('pan')} /></div>
          </div>
          <div className="fr2">
            <div className={fg('phone')}><label>Phone</label><input aria-label="Phone" placeholder="+91 XXXXX XXXXX" value={f.phone} onChange={set('phone')} /></div>
            <div className={fg('email')}><label>Email</label><input aria-label="Email" placeholder="info@company.com" value={f.email} onChange={set('email')} /></div>
          </div>
        </div>
        {!ro && <button className="btn primary" disabled={save.isPending}><i className="ti ti-check" /> {save.isPending ? 'Saving…' : 'Save settings'}</button>}
      </fieldset>
    </form>
  );
}
