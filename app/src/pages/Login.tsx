import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../auth/AuthContext';

type Person = { id: string; name: string; role: string };
type Branding = { name: string; tagline: string; brandColor: string };

export function Login() {
  const { signIn } = useAuth();
  const [people, setPeople] = useState<Person[]>([]);
  const [brand, setBrand] = useState<Branding | null>(null);
  const [tab, setTab] = useState<'office' | 'floor'>('office');
  const [staffId, setStaffId] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Person[]>('/public/login-directory').then(setPeople).catch((e) => setError(e.message));
    api<Branding>('/public/branding').then(setBrand).catch(() => {});
  }, []);

  const list = people.filter((p) => (tab === 'floor' ? p.role === 'staff' : p.role !== 'staff'));
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError('');
    if (!staffId) { setError('Select your name.'); return; }
    setBusy(true);
    try { await signIn(staffId, pin); } catch (err) { setError((err as Error).message); setPin(''); } finally { setBusy(false); }
  };

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <h1>{brand?.name ?? 'Suru Industries'}</h1>
        <p className="muted">{brand?.tagline || 'ERP sign in'}</p>
        <div className="tabs">
          <button type="button" className={tab === 'office' ? 'on' : ''} onClick={() => { setTab('office'); setStaffId(''); }}>Office</button>
          <button type="button" className={tab === 'floor' ? 'on' : ''} onClick={() => { setTab('floor'); setStaffId(''); }}>Shop floor</button>
        </div>
        <label>Name
          <select aria-label="Name" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">Select your name…</option>
            {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label>PIN
          <input aria-label="PIN" type="password" inputMode="numeric" maxLength={4} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
        </label>
        {error && <div className="err" role="alert">{error}</div>}
        <button className="btn primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </div>
  );
}
