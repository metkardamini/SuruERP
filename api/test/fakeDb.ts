// In-memory stand-in for Supabase, used only by API tests (the build machine cannot reach Supabase).
// Mirrors the database rules that matter here: login tokens, row-level security for customers,
// optimistic locking (version), server IDs.
import type { Db } from '../src/lib/supabase.js';

type Row = Record<string, any>;
export function makeFakeDb() {
  const staff: Row[] = [
    { id: 'ST-001', name: 'Demo Staff 1', role: 'admin', stages: [], active: true, token: 'tok-admin' },
    { id: 'ST-003', name: 'Demo Staff 3', role: 'staff', stages: ['Cutting'], active: true, token: 'tok-staff' },
    { id: 'ST-009', name: 'Old Staff', role: 'qi', stages: [], active: false, token: 'tok-inactive' },
  ];
  const perms: Row[] = [{ role: 'staff', area: 'proddash', allowed: true }, { role: 'staff', area: 'prodqueue', allowed: true }, { role: 'staff', area: 'poinbox', allowed: false }];
  const tables: Record<string, Row[]> = {
    customers: [{ id: 'CUS-001', name: 'Demo Customer 1', gst: null, pan: null, address: 'Pune', contact: 'Demo Contact 1', email: null, phone: null, terms: 'Net 30 days', credit_limit: null, active: true, address_history: [], extra: { legacyNote: 'keep me' }, version: 1 }],
    role_permissions: perms,
  };
  let cus = 1;
  const canWriteCustomers = (s: Row) => s.role === 'admin' || s.role === 'ppc' || s.role === 'prodmgr';

  const factory = (token?: string): Db => {
    // Tokens are either the short test names below or a JWT whose `sub` is the staff ID (browser tests).
    let sub = '';
    if (token && token.split('.').length === 3) { try { sub = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub; } catch { /* not a JWT */ } }
    const me = staff.find((s) => token && (s.token === token || s.id === sub));
    const err = (message: string, code: string) => ({ data: null, error: { message, code } });
    const rpc = async (name: string, args?: Row) => {
      if (name === 'login_directory') return { data: staff.filter((s) => s.active).map(({ id, name: n, role }) => ({ id, name: n, role })), error: null };
      if (name === 'login_branding') return { data: [{ name: 'Suru Industries', short_name: 'S', tagline: 'Precision Manufacturing', brand_color: '#F5C518' }], error: null };
      if (!me) return err('JWT expired', 'PGRST301');
      if (name === 'my_session') { const { token: _t, ...pub } = me; return { data: pub, error: null }; }
      if (name === 'next_id' && args?.p_prefix === 'CUS') return { data: 'CUS-' + String(++cus).padStart(3, '0'), error: null };
      return err('unknown rpc', 'P0001');
    };
    const from = (table: string) => {
      const q: Row = { filters: [] as [string, unknown][], op: 'select' };
      const run = async () => {
        if (!me) return err('JWT expired', 'PGRST301');
        const t = tables[table];
        const match = (r: Row) => q.filters.every(([c, v]: [string, unknown]) => r[c] === v);
        if (q.op === 'select') return { data: t.filter(match).map((r) => structuredClone(r)), error: null };
        const w = table === 'customers' && canWriteCustomers(me);
        if (q.op === 'insert') {
          if (!w) return err('new row violates row-level security policy', '42501');
          if (t.some((r) => r.id === q.payload.id)) return err('duplicate key value', '23505');
          const nr = { version: 1, ...q.payload }; nr.version = 1; t.push(nr); return { data: [structuredClone(nr)], error: null };
        }
        if (q.op === 'update') {
          if (!w) return { data: [], error: null };
          const hits = t.filter(match);
          for (const h of hits) if ('version' in q.payload && q.payload.version !== h.version) return err('stale_row', '40001');
          hits.forEach((h) => { const v = h.version; Object.assign(h, q.payload); h.version = v + 1; });
          return { data: hits.map((h) => structuredClone(h)), error: null };
        }
        return err('unsupported', 'P0001');
      };
      const api: Row = {
        select: () => api, order: () => api,
        eq: (c: string, v: unknown) => { q.filters.push([c, v]); return api; },
        insert: (p: Row) => { q.op = 'insert'; q.payload = p; return api; },
        update: (p: Row) => { q.op = 'update'; q.payload = p; return api; },
        then: (res: any, rej: any) => run().then(res, rej),
      };
      return api;
    };
    return { rpc, from } as unknown as Db;
  };
  return { factory, tables };
}
