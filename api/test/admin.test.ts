import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

let fake: ReturnType<typeof makeFakeDb>;
const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const staff = { Authorization: 'Bearer tok-staff' };
const purchase = { Authorization: 'Bearer tok-purchase' };
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });

describe('staff master', () => {
  it('S1 admin lists staff', async () => {
    const r = await request(app).get('/api/staff').set(admin);
    expect(r.status).toBe(200); expect(r.body[0]).toMatchObject({ id: 'ST-001', role: 'admin', version: 1 });
  });
  it('S2 admin adds staff with a login PIN; stages kept only for production staff', async () => {
    const r = await request(app).post('/api/staff').set(admin).send({ name: 'Ravi', role: 'staff', pin: '5555', stages: ['Cutting'] });
    expect(r.status).toBe(201); expect(r.body.id).toBe('ST-010'); expect(fake.pins['ST-010']).toBe('5555');
    const q = await request(app).post('/api/staff').set(admin).send({ name: 'Asha', role: 'qi', pin: '1234', stages: ['Cutting'] });
    expect(fake.tables.staff.find((s) => s.id === q.body.id)?.stages).toEqual([]);
  });
  it.each([[{ pin: '12' }, 'pin'], [{ name: '' }, 'name'], [{ role: 'admin' }, 'role']])('S3 refuses %o', async (patch, field) => {
    const r = await request(app).post('/api/staff').set(admin).send({ name: 'X', role: 'staff', pin: '1234', ...patch });
    expect(r.status).toBe(400); expect(r.body.error.field).toBe(field);
  });
  it('S4 non-admin cannot add staff (database refusal comes back as 403 with the plain message)', async () => {
    const r = await request(app).post('/api/staff').set(staff).send({ name: 'X', role: 'staff', pin: '1234' });
    expect(r.status).toBe(403); expect(r.body.error.message).toMatch(/Only Admin/);
  });
  it('S5 deactivate with version; stale version refused; cannot deactivate yourself', async () => {
    const r = await request(app).patch('/api/staff/ST-003').set(admin).send({ active: false, version: 1 });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ active: false, version: 2 });
    expect((await request(app).patch('/api/staff/ST-003').set(admin).send({ active: true, version: 1 })).status).toBe(409);
    expect((await request(app).patch('/api/staff/ST-001').set(admin).send({ active: false, version: 1 })).status).toBe(400);
  });
  it('S6 admin resets a PIN; others cannot', async () => {
    expect((await request(app).post('/api/staff/ST-003/pin').set(admin).send({ pin: '9999' })).status).toBe(204);
    expect(fake.pins['ST-003']).toBe('9999');
    expect((await request(app).post('/api/staff/ST-001/pin').set(staff).send({ pin: '9999' })).status).toBe(403);
  });
});

const vendor = { name: 'Bharat Forge', code: 'BF-01', phone: '98220 11111', gst: '27AAACB1234A1Z5', pan: 'aaacb1234a', city: 'Pune', materials: 'Forgings', bank: 'HDFC', accountNo: '50100', ifsc: 'hdfc0001234', terms: 'Net 30 days', leadDays: 10 };
describe('vendors', () => {
  it('V1 list includes bank details', async () => {
    const r = await request(app).get('/api/suppliers').set(admin);
    expect(r.body[0]).toMatchObject({ id: 'SUP-001', code: 'SUP-DEMO-001', leadDays: 7, bank: '' });
  });
  it('V2 add: server ID, GST/PAN/IFSC upper-cased, bank stored separately', async () => {
    const r = await request(app).post('/api/suppliers').set(admin).send(vendor);
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ id: 'SUP-002', pan: 'AAACB1234A', ifsc: 'HDFC0001234' });
    expect(fake.tables.supplier_bank_details[0]).toMatchObject({ supplier_id: 'SUP-002', account_no: '50100' });
  });
  it.each([[{ gst: 'BAD' }, 'gst'], [{ phone: '1' }, 'phone'], [{ ifsc: 'X1' }, 'ifsc'], [{ code: '' }, 'code']])('V3 refuses %o', async (patch, field) => {
    const r = await request(app).post('/api/suppliers').set(admin).send({ ...vendor, ...patch });
    expect(r.status).toBe(400); expect(r.body.error.field).toBe(field);
  });
  it('V4 duplicate vendor code refused', async () => {
    const r = await request(app).post('/api/suppliers').set(admin).send({ ...vendor, code: 'SUP-DEMO-001' });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('duplicate_code'); expect(r.body.error.field).toBe('code');
  });
  it('V5 edit / deactivate with version; production staff cannot', async () => {
    const r = await request(app).put('/api/suppliers/SUP-001').set(admin).send({ ...vendor, code: 'SUP-DEMO-001', active: false, version: 1 });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ active: false, version: 2 });
    expect((await request(app).put('/api/suppliers/SUP-001').set(staff).send({ ...vendor, version: 2 })).status).toBe(403);
  });
  it('V6 admin can add a vendor without bank details', async () => {
    const { bank: _b, accountNo: _a, ifsc: _i, ...noBank } = vendor;
    expect((await request(app).post('/api/suppliers').set(admin).send(noBank)).status).toBe(201);
  });
});

describe('operation master', () => {
  it('O1 list in order', async () => {
    const r = await request(app).get('/api/stages').set(admin);
    expect(r.body.map((s: any) => s.name)).toEqual(['Raw material inward', 'Cutting', 'CNC machining']);
  });
  it('O2 add goes to the end; duplicate name refused', async () => {
    const r = await request(app).post('/api/stages').set(admin).send({ name: 'Heat treatment', category: 'outsource', canQcAfter: false });
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ id: 'STG-004', sortOrder: 4, canQcAfter: false });
    const d = await request(app).post('/api/stages').set(admin).send({ name: ' cutting ' });
    expect(d.status).toBe(409); expect(d.body.error.field).toBe('name');
  });
  it('O3 edit, reorder, delete', async () => {
    expect((await request(app).put('/api/stages/STG-002').set(admin).send({ name: 'Saw cutting', category: 'machining', canQcAfter: true, version: 1 })).status).toBe(200);
    expect((await request(app).post('/api/stages/reorder').set(admin).send({ ids: ['STG-003', 'STG-002', 'STG-001'] })).status).toBe(204);
    expect((await request(app).get('/api/stages').set(admin)).body.map((s: any) => s.id)).toEqual(['STG-003', 'STG-002', 'STG-001']);
    expect((await request(app).delete('/api/stages/STG-001').set(admin)).status).toBe(204);
  });
  it('O4 a stage used by orders cannot be deleted', async () => {
    const r = await request(app).delete('/api/stages/STG-003').set(admin);
    expect(r.status).toBe(409); expect(r.body.error.message).toMatch(/Rename it instead/);
  });
  it('O5 production staff cannot change stages', async () => {
    expect((await request(app).post('/api/stages').set(staff).send({ name: 'X' })).status).toBe(403);
    expect((await request(app).delete('/api/stages/STG-001').set(staff)).status).toBe(403);
  });
});

const co = { name: 'Suru Industries', shortName: 'SI', tagline: 'Precision Manufacturing', address: 'Sinnar', gst: '27AAACS1234A1Z5', pan: '', phone: '', email: '', brandColor: '#0c9488' };
describe('organization profile', () => {
  it('P1 read', async () => { expect((await request(app).get('/api/company').set(staff)).body).toMatchObject({ name: 'Suru Industries', brandColor: '#F5C518' }); });
  it('P2 admin saves; login branding follows', async () => {
    const r = await request(app).put('/api/company').set(admin).send({ ...co, version: 1 });
    expect(r.status).toBe(200); expect(r.body.brandColor).toBe('#0C9488');
    expect((await request(app).get('/api/public/branding')).body).toMatchObject({ shortName: 'SI', brandColor: '#0C9488' });
  });
  it.each([[{ name: '' }, 'name'], [{ gst: 'X' }, 'gst'], [{ brandColor: 'teal' }, 'brandColor']])('P3 refuses %o', async (patch, field) => {
    const r = await request(app).put('/api/company').set(admin).send({ ...co, ...patch, version: 1 });
    expect(r.status).toBe(400); expect(r.body.error.field).toBe(field);
  });
  it('P4 non-admin cannot save', async () => { expect((await request(app).put('/api/company').set(staff).send({ ...co, version: 1 })).status).toBe(403); });
});

describe('roles & permissions', () => {
  it('R1 grid: admin all true, others from the table', async () => {
    const r = await request(app).get('/api/permissions').set(admin);
    expect(Object.values(r.body.admin).every(Boolean)).toBe(true);
    expect(r.body.staff).toMatchObject({ proddash: true, poinbox: false, adminhub: false });
  });
  it('R2 save changes what the role sees at next sign-in; admin row ignored', async () => {
    expect((await request(app).put('/api/permissions').set(admin).send({ staff: { qc: true }, admin: { qc: false } })).status).toBe(204);
    expect((await request(app).get('/api/me').set(staff)).body.areas).toContain('qc');
  });
  it('R3 unknown area refused; non-admin cannot save', async () => {
    expect((await request(app).put('/api/permissions').set(admin).send({ staff: { nope: true } })).status).toBe(400);
    expect((await request(app).put('/api/permissions').set(staff).send({ staff: { qc: true } })).status).toBe(403);
  });
});
