import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

let fake: ReturnType<typeof makeFakeDb>;
const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const staff = { Authorization: 'Bearer tok-staff' };
const good = { name: 'KSB Limited', gst: '27AAACK1234A1Z5', pan: 'aaack1234a', address: 'Chinchwad, Pune', phone: '98220 00000', email: 'buy@ksb.example', terms: 'Net 30 days', creditLimit: 500000, code: 'KSB-01' };

beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });

describe('public (login screen)', () => {
  it('A1 health check answers', async () => { expect((await request(app).get('/api/health')).body.ok).toBe(true); });
  it('A2 login directory lists only active staff', async () => {
    const r = await request(app).get('/api/public/login-directory');
    expect(r.status).toBe(200); expect(r.body.map((s: any) => s.id)).toEqual(['ST-001', 'ST-003', 'ST-004', 'ST-005']);
  });
  it('A3 branding comes back in app shape', async () => {
    expect((await request(app).get('/api/public/branding')).body).toMatchObject({ name: 'Suru Industries', brandColor: '#F5C518' });
  });
});

describe('sign-in rules', () => {
  it('A4 no token: refused with 401', async () => { expect((await request(app).get('/api/me')).status).toBe(401); });
  it('A5 bad token: refused with 401', async () => { expect((await request(app).get('/api/me').set({ Authorization: 'Bearer nope' })).status).toBe(401); });
  it('A6 inactive staff: refused with 403', async () => { expect((await request(app).get('/api/me').set({ Authorization: 'Bearer tok-inactive' })).status).toBe(403); });
  it('A7 admin gets all 12 areas', async () => {
    const r = await request(app).get('/api/me').set(admin); expect(r.body.staff.role).toBe('admin'); expect(r.body.areas).toHaveLength(12);
  });
  it('A8 production staff gets only their allowed areas', async () => {
    expect((await request(app).get('/api/me').set(staff)).body.areas).toEqual(['proddash', 'prodqueue']);
  });
});

describe('customers', () => {
  it('C1 list maps database rows (code/ship address from extra)', async () => {
    const r = await request(app).get('/api/customers').set(admin);
    expect(r.body[0]).toMatchObject({ id: 'CUS-001', name: 'Demo Customer 1', shipAddress: 'Pune', version: 1 });
  });
  it('C2 add: server ID, GST/PAN upper-cased, extra fields stored', async () => {
    const r = await request(app).post('/api/customers').set(admin).send(good);
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ id: 'CUS-002', pan: 'AAACK1234A', code: 'KSB-01', shipAddress: 'Chinchwad, Pune', creditLimit: 500000 });
  });
  it.each([
    [{ gst: '27AAACK1234' }, 'gst'], [{ phone: '123' }, 'phone'], [{ pan: 'BAD' }, 'pan'], [{ email: 'x@' }, 'email'], [{ name: '' }, 'name'], [{ address: ' ' }, 'address'],
  ])('C3 validation refuses %o', async (patch, field) => {
    const r = await request(app).post('/api/customers').set(admin).send({ ...good, ...patch });
    expect(r.status).toBe(400); expect(r.body.error.field).toBe(field);
  });
  it('C4 edit keeps other saved fields and bumps the version', async () => {
    const r = await request(app).put('/api/customers/CUS-001').set(admin).send({ ...good, name: 'Demo Customer 1A', version: 1 });
    expect(r.status).toBe(200); expect(r.body.version).toBe(2);
    expect(fake.tables.customers[0].extra).toMatchObject({ legacyNote: 'keep me', code: 'KSB-01' });
  });
  it('C5 edit with an old version is refused with 409', async () => {
    await request(app).put('/api/customers/CUS-001').set(admin).send({ ...good, version: 1 });
    const r = await request(app).put('/api/customers/CUS-001').set(admin).send({ ...good, name: 'Late', version: 1 });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('stale');
  });
  it('C6 production staff can read but not add or edit', async () => {
    expect((await request(app).get('/api/customers').set(staff)).status).toBe(200);
    expect((await request(app).post('/api/customers').set(staff).send(good)).status).toBe(403);
    expect((await request(app).put('/api/customers/CUS-001').set(staff).send({ ...good, version: 1 })).status).toBe(403);
  });
  it('C8 India: GST is required (30 Dec rule)', async () => {
    const r = await request(app).post('/api/customers').set(admin).send({ ...good, gst: '' });
    expect(r.status).toBe(400); expect(r.body.error.field).toBe('gst'); expect(r.body.error.message).toMatch(/India/);
  });
  it('C9 outside India: no GST needed; any GST/PAN typed is dropped; tax ID kept', async () => {
    const r = await request(app).post('/api/customers').set(admin).send({ ...good, name: 'SPX Flow US, LLC', country: 'United States', gst: 'junk', pan: 'junk', taxId: 'EIN 12-3456789', phone: '+1 704 752 4400' });
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ country: 'United States', taxId: 'EIN 12-3456789', gst: '', pan: '' });
  });
  it('C10 existing customers read as India; customers of one company may share a GST', async () => {
    expect((await request(app).get('/api/customers').set(admin)).body[0].country).toBe('India');
    expect((await request(app).post('/api/customers').set(admin).send({ ...good, name: 'KSB Sinnar' })).status).toBe(201);
    expect((await request(app).post('/api/customers').set(admin).send({ ...good, name: 'KSB Pimpri' })).status).toBe(201);
  });
  it('C7 unknown customer: 404', async () => {
    expect((await request(app).put('/api/customers/CUS-999').set(admin).send({ ...good, version: 1 })).status).toBe(404);
  });
});
