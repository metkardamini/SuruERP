import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { supabase } from '../lib/supabase';
import { api } from '../lib/api';

export type Staff = { id: string; name: string; role: string; stages: string[]; active: boolean };
type Me = { staff: Staff; areas: string[] };
type AuthState = {
  me: Me | null; loading: boolean;
  signIn: (staffId: string, pin: string) => Promise<void>;
  signOut: () => Promise<void>;
  can: (area: string) => boolean;
};
const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const loadMe = useCallback(async () => {
    try { setMe(await api<Me>('/me')); }
    catch { setMe(null); await supabase.auth.signOut(); }
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      if (data.session) await loadMe();
      setLoading(false);
    });
  }, [loadMe]);

  const signIn = async (staffId: string, pin: string) => {
    if (!/^\d{4}$/.test(pin)) throw new Error('Enter your 4-digit PIN.');
    const s = await api<{ accessToken: string; refreshToken: string }>('/public/login', { method: 'POST', body: { staffId, pin } });
    const r = await supabase.auth.setSession({ access_token: s.accessToken, refresh_token: s.refreshToken });
    if (r.error) throw new Error('Could not start your session. Please try again.');
    const m = await api<Me>('/me').catch(async (e) => { await supabase.auth.signOut(); throw e; });
    setMe(m);
  };
  const signOut = async () => { await supabase.auth.signOut(); setMe(null); };
  const can = (area: string) => !!me && (me.staff.role === 'admin' || me.areas.includes(area));

  return <Ctx.Provider value={{ me, loading, signIn, signOut, can }}>{children}</Ctx.Provider>;
}

export const useAuth = () => { const c = useContext(Ctx); if (!c) throw new Error('useAuth outside AuthProvider'); return c; };
