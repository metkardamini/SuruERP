// 11 Dec 2026 — Admin masters, second pass (migration 018): vendor + bank details saved in one step,
// bank details only for Admin / Purchase, stage rename carried to production staff, one-step reorder,
// Roles & Permissions for Admin only.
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
const qi = { Authorization: 'Bearer tok-qi' };
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });

const vendor = { name: 'Bharat Forge', code: 'BF-01', phone: '9822011111', email: 'po@bf.in', gst: '27AAACB1234A1Z5', pan: 'AAACB1234A', bank: 'HDFC', accountNo: '50100', ifsc: 'HDFC0001234', terms: 'Net 30 days', leadDays: 10 };

describe('suppliers', () => {
  it('M1 admin adds a vendor with bank details; one record each, returned with the saved values', async () => {
    const r = await request(app).post('/api/suppliers').set(admin).send({ ...vendor, gst: '27aaacb1234a1z5', ifsc: 'hdfc0001234' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ id: 'SUP-002', gst: '27AAACB1234A1Z5', bank: 'HDFC', accountNo: '50100', ifsc: 'HDFC0001234', version: 1 });
    expect(fake.tables.supplier_bank_details).toHaveLength(1);
  });
  it('M1b Purchase cannot add a vendor (BR-PROC-004, TC-PROC-003) but edits one and its bank details', async () => {
    const r = await request(app).post('/api/suppliers').set(purchase).send(vendor);
    expect(r.status).toBe(403); expect(r.body.error.message).toBe('Only Admin can add a new vendor.');
    expect(fake.tables.suppliers).toHaveLength(1);
    const e = await request(app).put('/api/suppliers/SUP-001').set(purchase).send({ ...vendor, code: 'SUP-DEMO-001', version: 1 });
    expect(e.status).toBe(200); expect(e.body).toMatchObject({ name: 'Bharat Forge', accountNo: '50100', version: 2 });
  });
  it.each([
    [{ name: '' }, 'name', 'Vendor name is required.'],
    [{ code: '  ' }, 'code', 'Code is required.'],
    [{ phone: '' }, 'phone', 'Phone is required.'],
    [{ phone: '12345' }, 'phone', 'Enter a valid phone number (at least 10 digits).'],
    [{ gst: '' }, 'gst', 'GST is required.'],
    [{ gst: '27AAACB1234' }, 'gst', "GST number doesn't look right — expected format: 27AAAAA0000A1ZX."],
    [{ pan: 'ABC' }, 'pan', "PAN doesn't look right — expected format: AAAAA0000A."],
    [{ email: 'po@' }, 'email', 'Enter a valid email address.'],
    [{ ifsc: 'HDFC1234' }, 'ifsc', "IFSC doesn't look right — expected format: ABCD0123456."],
  ])('M2 refuses %o with the original message', async (patch, field, msg) => {
    const r = await request(app).post('/api/suppliers').set(admin).send({ ...vendor, ...patch });
    expect(r.status).toBe(400); expect(r.body.error).toMatchObject({ field, message: msg });
    expect(fake.tables.suppliers).toHaveLength(1);
  });
  it('M3 vendor code is unique ignoring case and spaces', async () => {
    const r = await request(app).post('/api/suppliers').set(admin).send({ ...vendor, code: ' sup-demo-001 ' });
    expect(r.status).toBe(409); expect(r.body.error).toMatchObject({ code: 'duplicate_code', field: 'code' });
    expect(r.body.error.message).toMatch(/already exists/);
  });
  it('M4 stale save is refused (409) and changes nothing, bank details included', async () => {
    await request(app).post('/api/suppliers').set(admin).send(vendor);
    const ok = await request(app).put('/api/suppliers/SUP-002').set(admin).send({ ...vendor, city: 'Pune', version: 1 });
    expect(ok.status).toBe(200); expect(ok.body.version).toBe(2);
    const stale = await request(app).put('/api/suppliers/SUP-002').set(admin).send({ ...vendor, bank: 'SBI', version: 1 });
    expect(stale.status).toBe(409); expect(stale.body.error.code).toBe('stale');
    expect(fake.tables.supplier_bank_details[0].bank).toBe('HDFC');
  });
  it('M5 clearing every bank field removes the bank details', async () => {
    await request(app).post('/api/suppliers').set(admin).send(vendor);
    const r = await request(app).put('/api/suppliers/SUP-002').set(admin).send({ ...vendor, bank: '', accountNo: '', ifsc: '', version: 1 });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ bank: '', accountNo: '', ifsc: '' });
    expect(fake.tables.supplier_bank_details).toHaveLength(0);
  });
  it('M6 bank details are hidden from roles other than Admin and Purchase', async () => {
    await request(app).post('/api/suppliers').set(admin).send(vendor);
    const seen = await request(app).get('/api/suppliers').set(qi);
    expect(seen.body.find((v: any) => v.id === 'SUP-002')).toMatchObject({ name: 'Bharat Forge', bank: '', accountNo: '', ifsc: '' });
    expect((await request(app).get('/api/suppliers').set(purchase)).body.find((v: any) => v.id === 'SUP-002').accountNo).toBe('50100');
  });
  it('M7 QC and production staff cannot add or change vendors (403, plain message)', async () => {
    const r = await request(app).post('/api/suppliers').set(qi).send(vendor);
    expect(r.status).toBe(403); expect(r.body.error.message).toBe('Only Admin and Purchase can change vendors.');
    expect((await request(app).put('/api/suppliers/SUP-001').set(staff).send({ ...vendor, version: 1 })).status).toBe(403);
  });
  it('M8 edit needs the version that was loaded', async () => {
    const r = await request(app).put('/api/suppliers/SUP-001').set(admin).send(vendor);
    expect(r.status).toBe(400); expect(r.body.error.message).toMatch(/version is required/);
  });
});

describe('operation master', () => {
  it('M9 renaming a stage keeps production staff assigned to it', async () => {
    const r = await request(app).put('/api/stages/STG-002').set(admin).send({ name: 'Saw cutting', category: 'machining', canQcAfter: false, version: 1 });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ name: 'Saw cutting', canQcAfter: false, version: 2 });
    expect(fake.tables.staff.find((s) => s.id === 'ST-003')?.stages).toEqual(['Saw cutting']);
  });
  it('M10 rename to an existing name, blank name, stale save', async () => {
    const d = await request(app).put('/api/stages/STG-002').set(admin).send({ name: ' cnc MACHINING', version: 1 });
    expect(d.status).toBe(409); expect(d.body.error).toMatchObject({ code: 'duplicate_name', field: 'name' });
    const b = await request(app).put('/api/stages/STG-002').set(admin).send({ name: ' ', version: 1 });
    expect(b.status).toBe(400); expect(b.body.error).toMatchObject({ field: 'name', message: 'Stage name is required.' });
    const s = await request(app).put('/api/stages/STG-002').set(admin).send({ name: 'Sawing', version: 7 });
    expect(s.status).toBe(409); expect(s.body.error.code).toBe('stale');
  });
  it('M11 unknown category refused', async () => {
    const r = await request(app).post('/api/stages').set(admin).send({ name: 'Painting', category: 'paint' });
    expect(r.status).toBe(400); expect(r.body.error.field).toBe('category');
  });
  it('M12 reorder must include every stage; QC cannot reorder or rename', async () => {
    const r = await request(app).post('/api/stages/reorder').set(admin).send({ ids: ['STG-003', 'STG-001'] });
    expect(r.status).toBe(400); expect(r.body.error.message).toMatch(/Reload and try again/);
    expect((await request(app).post('/api/stages/reorder').set(qi).send({ ids: ['STG-003', 'STG-002', 'STG-001'] })).status).toBe(403);
    expect((await request(app).put('/api/stages/STG-002').set(qi).send({ name: 'X', version: 1 })).status).toBe(403);
  });
});

describe('roles & permissions', () => {
  it('M13 only Admin can change permissions, even someone given the Admin hub area', async () => {
    fake.tables.role_permissions.push({ role: 'purchase', area: 'adminhub', allowed: true });
    const r = await request(app).put('/api/permissions').set(purchase).send({ purchase: { qc: true } });
    expect(r.status).toBe(403);
    expect(fake.tables.role_permissions.some((p) => p.role === 'purchase' && p.area === 'qc')).toBe(false);
  });
  it('M14 unknown role refused', async () => {
    const r = await request(app).put('/api/permissions').set(admin).send({ boss: { qc: true } });
    expect(r.status).toBe(400); expect(r.body.error.message).toBe('Unknown role: boss.');
  });
});

describe('staff', () => {
  it('M15 add production staff with stages, set a PIN, deactivate; stale deactivate refused', async () => {
    const a = await request(app).post('/api/staff').set(admin).send({ name: 'Sunil Pawar', role: 'staff', pin: '4321', stages: ['Cutting', 'CNC machining'] });
    expect(a.status).toBe(201);
    expect((await request(app).post(`/api/staff/${a.body.id}/pin`).set(admin).send({ pin: '8765' })).status).toBe(204);
    expect(fake.pins[a.body.id]).toBe('8765');
    expect((await request(app).post(`/api/staff/${a.body.id}/pin`).set(admin).send({ pin: '87a5' })).body.error.message).toBe('PIN must be 4 digits.');
    const d = await request(app).patch(`/api/staff/${a.body.id}`).set(admin).send({ active: false, version: 1 });
    expect(d.body).toMatchObject({ active: false, version: 2 });
    expect((await request(app).patch(`/api/staff/${a.body.id}`).set(admin).send({ active: true, version: 1 })).status).toBe(409);
  });
  it('M16 purchase cannot add staff or reset someone else\'s PIN', async () => {
    expect((await request(app).post('/api/staff').set(purchase).send({ name: 'X', role: 'qi', pin: '1234' })).status).toBe(403);
    expect((await request(app).post('/api/staff/ST-003/pin').set(purchase).send({ pin: '1234' })).status).toBe(403);
  });
});
