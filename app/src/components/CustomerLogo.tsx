import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';

type C = { id: string; name: string; logoUrl: string | null };
const PALETTE = ['#E3EEF9', '#EAF3DE', '#FFF3E0', '#F3E8FB', '#FCEBEB', '#E6F4F1'];
const INK = ['#1E4E7A', '#27500A', '#854F0B', '#6B2FA0', '#791F1F', '#0B5D52'];
const initials = (n: string) => n.replace(/\b(pvt|private|ltd|limited|india|llp|co)\b\.?/gi, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';

/** The customer's logo wherever a PO is shown (falls back to initials). Looks the customer up by id, else by name. */
export function CustomerLogo({ id, name, size = 28 }: { id?: string | null; name: string; size?: number }) {
  const q = useQuery({ queryKey: ['customers'], queryFn: () => api<C[]>('/customers'), staleTime: 30 * 60_000 });
  const [broken, setBroken] = useState(false);
  const c = q.data?.find((x) => (id && x.id === id) || x.name.toLowerCase() === name.toLowerCase());
  const box = { width: size, height: size, borderRadius: 6, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', verticalAlign: 'middle' } as const;
  if (c?.logoUrl && !broken)
    return <img className="cust-logo" src={c.logoUrl} alt={`${c.name} logo`} onError={() => setBroken(true)} style={{ ...box, objectFit: 'contain', background: '#fff', border: '1px solid var(--border, #E5E5EA)', padding: 2 }} />;
  const k = [...name].reduce((n, ch) => n + ch.charCodeAt(0), 0) % PALETTE.length;
  return <span className="cust-logo initials" aria-label={`${name} (no logo)`} style={{ ...box, background: PALETTE[k], color: INK[k], fontSize: Math.round(size * 0.38), fontWeight: 700 }}>{initials(name)}</span>;
}
