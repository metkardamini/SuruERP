import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { pagingFetch } from '../src/lib/paging.js';
import { makeFakeDb } from './fakeDb.js';

// 17 Dec hardening: PIN login through the API with a lock, request limits, complete lists, safe error messages.
let fake: ReturnType<typeof makeFakeDb>;
let app: ReturnType<typeof buildApp>;
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); app = buildApp(); });
const login = (staffId: string, pin: string) => request(app).post('/api/public/login').send({ staffId, pin });

describe('login', () => {
  it('HL1 right PIN opens a session that works, and the hidden password is never sent', async () => {
    const r = await login('ST-001', '1111');
    expect(r.status).toBe(200); expect(Object.keys(r.body).sort()).toEqual(['accessToken', 'refreshToken']);
    expect(r.headers['cache-control']).toBe('no-store');
    const me = await request(app).get('/api/me').set({ Authorization: `Bearer ${r.body.accessToken}` });
    expect(me.body.staff.id).toBe('ST-001');
  });
  it('HL2 five wrong PINs lock that person, even for the right PIN; others still get in', async () => {
    for (let i = 0; i < 4; i++) expect((await login('ST-001', '9999')).status).toBe(401);
    const r = await login('ST-001', '9999'); expect(r.status).toBe(429); expect(r.body.error.code).toBe('locked'); expect(r.body.error.message).toContain('15 minutes');
    expect((await login('ST-001', '1111')).status).toBe(429);
    expect((await login('ST-003', '3333')).status).toBe(200);
  });
  it('HL3 the last two tries are announced', async () => {
    await login('ST-001', '9999'); expect((await login('ST-001', '9999')).body.error.message).toBe('Wrong PIN. Please try again.');
    expect((await login('ST-001', '9999')).body.error.message).toContain('2 tries left');
  });
  it('HL4 an Admin PIN reset unlocks', async () => {
    for (let i = 0; i < 5; i++) await login('ST-003', '9999');
    await request(app).post('/api/staff/ST-003/pin').set({ Authorization: 'Bearer tok-admin' }).send({ pin: '2580' });
    expect((await login('ST-003', '2580')).status).toBe(200);
  });
  it('HL5 inactive and unknown staff look like a wrong PIN; a malformed PIN is refused', async () => {
    expect((await login('ST-009', '1234')).body.error.code).toBe('wrong_pin');
    expect((await login('ST-777', '1234')).body.error.code).toBe('wrong_pin');
    expect((await login('ST-001', '12')).status).toBe(400);
  });
  it('HL6 too many login attempts from one address are slowed down', async () => {
    let last = 0; for (let i = 0; i < 41; i++) last = (await login('ST-777', '1234')).status;
    expect(last).toBe(429);
  });
});

describe('direct writes are closed', () => {
  it('HW1 the stand-in database refuses direct writes to transaction tables, like the real one', async () => {
    const db = fake.factory('tok-admin');
    for (const t of ['orders', 'purchase_orders', 'rm_orders', 'dispatches', 'po_items', 'bom_entries']) expect((await db.from(t).insert({ id: 'X' })).error?.code).toBe('42501');
  });
});

describe('request limits and errors', () => {
  it('HR1 PO reading stops after 30 in 10 minutes', async () => {
    let last = 0; for (let i = 0; i < 31; i++) last = (await request(app).post('/api/po-read').set({ Authorization: 'Bearer tok-admin' })).status;
    expect(last).toBe(429);
  });
  it('HR2 a database fault reaches the browser without its technical text', async () => {
    setDbFactory(((t?: string) => { const d = fake.factory(t) as any; return { ...d, from: () => ({ select: () => ({ order: async () => ({ data: null, error: { code: 'XX000', message: 'relation secret_table broke' } }) }) }) }; }) as never);
    const r = await request(app).get('/api/customers').set({ Authorization: 'Bearer tok-admin' });
    expect(r.status).toBe(500); expect(JSON.stringify(r.body)).not.toContain('secret_table');
  });
  it('HR3 every answer carries a request ID; a crashed screen can report itself only when signed in', async () => {
    expect((await request(app).get('/api/health')).headers['x-request-id']).toMatch(/^[0-9a-f]{8}$/);
    expect((await request(app).post('/api/client-errors').send({ message: 'x' })).status).toBe(401);
    expect((await request(app).post('/api/client-errors').set({ Authorization: 'Bearer tok-staff' }).send({ message: 'x' })).status).toBe(204);
  });
});

describe('complete lists', () => {
  /** Answers like Supabase: never more than `cap` rows, total in Content-Range. */
  const server = (n: number, cap = 1000) => {
    const calls: URL[] = [];
    const f = (async (u: string) => {
      const url = new URL(u); calls.push(url);
      const off = Number(url.searchParams.get('offset') ?? 0); const lim = Math.min(Number(url.searchParams.get('limit') ?? cap), cap);
      const rows = Array.from({ length: Math.max(0, Math.min(lim, n - off)) }, (_, i) => ({ id: off + i }));
      return new Response(JSON.stringify(rows), { status: rows.length < n ? 206 : 200, headers: { 'content-range': `${off}-${off + rows.length - 1}/${n}` } });
    }) as unknown as typeof fetch;
    return { f: pagingFetch(f), calls };
  };
  const B = 'https://x.supabase.co/rest/v1/';
  it.each([[0, 1000, 1], [12, 1000, 1], [1000, 1000, 1], [2345, 1000, 3], [1200, 500, 3]])('HP1 %i rows with a cap of %i all arrive, once each', async (n, cap, calls) => {
    const s = server(n, cap); const rows = (await (await s.f(`${B}po_items?select=*`)).json()) as { id: number }[];
    expect(rows.length).toBe(n); expect(new Set(rows.map((r) => r.id)).size).toBe(n); expect(s.calls.length).toBe(calls);
  });
  it('HP2 pages have a fixed order, also after the order a screen asked for and for views without an id', async () => {
    const s = server(3);
    await s.f(`${B}customers?select=*&order=name.asc`); await s.f(`${B}rm_stock_balance?select=*`); await s.f(`${B}orders?select=*`);
    expect(s.calls.map((c) => c.searchParams.get('order'))).toEqual(['name.asc,id', 'rm_stock_id', 'id']);
  });
  it('HP3 single records, writes and function calls are left alone', async () => {
    const s = server(3);
    await s.f(`${B}orders?select=*&id=eq.ORD-1`); await s.f(`${B}customers?select=*`, { method: 'POST' }); await s.f(`${B}rpc/my_session`, { method: 'POST' });
    expect(s.calls.every((c) => !c.searchParams.has('limit'))).toBe(true);
  });
  it('HP4 a refused page is passed on as it is', async () => {
    const f = pagingFetch((async () => new Response('{"code":"42501"}', { status: 403 })) as typeof fetch);
    expect((await f(`${B}orders?select=*`)).status).toBe(403);
  });
});
