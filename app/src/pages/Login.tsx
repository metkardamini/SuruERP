import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../auth/AuthContext';
import { applyAccentColor, type Branding } from '../lib/branding';
import { ROLE_LABEL } from '../layout/nav';

type Person = { id: string; name: string; role: string };

// Same look as the original ERP login (dark page, white card, Admin / Office and Production Staff tabs).
export function Login() {
  const { signIn } = useAuth();
  const [people, setPeople] = useState<Person[]>([]);
  const [brand, setBrand] = useState<Branding | null>(null);
  const [tab, setTab] = useState<'admin' | 'prod'>('admin');
  const [staffId, setStaffId] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Person[]>('/public/login-directory').then(setPeople).catch((e) => setError(e.message));
    api<Branding>('/public/branding').then((b) => { setBrand(b); applyAccentColor(b.brandColor); }).catch(() => applyAccentColor(null));
  }, []);

  const list = people.filter((p) => (tab === 'prod' ? p.role === 'staff' : p.role !== 'staff'));
  const submit = async (e?: FormEvent) => {
    e?.preventDefault(); setError('');
    if (!staffId) { setError('Select your name.'); return; }
    setBusy(true);
    try { await signIn(staffId, pin); } catch (err) { setError((err as Error).message); setPin(''); } finally { setBusy(false); }
  };
  const tabStyle = (on: boolean) => ({ flex: 1, textAlign: 'center' as const, padding: 8, borderRadius: 7, fontSize: 12, fontWeight: 700, cursor: 'pointer',
    background: on ? '#fff' : 'transparent', color: on ? '#1C1C1E' : '#888', boxShadow: on ? '0 1px 3px rgba(0,0,0,.1)' : 'none' });

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', background: '#1C1C1E' }}>
      <form onSubmit={submit} style={{ background: '#fff', borderRadius: 16, padding: 32, width: 380, maxWidth: '90vw', boxShadow: '0 20px 60px rgba(0,0,0,.35)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 22 }}>
          <div style={{ width: 46, height: 46, borderRadius: 9, background: 'var(--accent)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 20, flexShrink: 0 }}>
            {(brand?.shortName || brand?.name || 'S').charAt(0)}
          </div>
          <div>
            <div style={{ fontSize: 16, fontWeight: 800 }}>{brand?.name ?? 'Suru Industries'}</div>
            <div style={{ fontSize: 11, color: '#888' }}>{(brand?.tagline || 'ERP') + ' — Phase 1'}</div>
          </div>
        </div>
        <div style={{ display: 'flex', background: '#F2F2F2', borderRadius: 9, padding: 3, marginBottom: 18 }}>
          <div style={tabStyle(tab === 'admin')} onClick={() => { setTab('admin'); setStaffId(''); }}>Admin / Office</div>
          <div style={tabStyle(tab === 'prod')} onClick={() => { setTab('prod'); setStaffId(''); }}>Production Staff</div>
        </div>
        <div className="fg"><label>User</label>
          <select aria-label="User" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">Select...</option>
            {list.map((p) => <option key={p.id} value={p.id}>{p.name} ({ROLE_LABEL[p.role] ?? p.role})</option>)}
          </select>
        </div>
        <div className="fg"><label>PIN</label>
          <input aria-label="PIN" type="password" maxLength={4} inputMode="numeric" placeholder="4-digit PIN" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
        </div>
        {error && <div className="serr show" role="alert" style={{ marginBottom: 10 }}>{error}</div>}
        <button className="btn dark" disabled={busy} style={{ width: '100%', justifyContent: 'center' }}>{busy ? 'Logging in…' : 'Log in'}</button>
        <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid #F0F0F0', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 10.5, color: '#aaa' }}>
          <span>Powered by</span>
          <img src="/daivo-icon.jpg" alt="" style={{ width: 14, height: 14, borderRadius: 3, objectFit: 'cover' }} />
          <span style={{ fontWeight: 700, color: '#888' }}>Daivo Solutions</span>
        </div>
      </form>
    </div>
  );
}
