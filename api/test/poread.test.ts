import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { matchCustomer, pickAnswer, setPoReader, toIso, type ReadPo } from '../src/routes/poread.js';
import { makeFakeDb } from './fakeDb.js';

const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const staff = { Authorization: 'Bearer tok-staff' };
let fake: ReturnType<typeof makeFakeDb>;
const sample: ReadPo = {
  customer: 'DEMO CUSTOMER 1 PVT. LTD.', poNumber: '4500999', poDate: '10.12.2026', dueDate: '', plantNo: 'P-01',
  contact: { name: 'Ms Rao', phone: '9800000000', email: 'rao@demo.in' },
  items: [
    { lineNo: '00010', itemCode: '0DEMO-PRD-001', description: 'Demo shaft', qty: 25, unit: 'PC', price: 1250.5, drawingRef: 'D-1 REV 2', delivDate: '31/12/2026' },
    { lineNo: '00020', itemCode: 'NEW-555', description: 'New bush', qty: 4, unit: 'SET', price: null, drawingRef: '', delivDate: '15 Jan 2027' },
  ],
};
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); setPoReader(async () => structuredClone(sample)); });
afterEach(() => setPoReader(null));
const send = (h: Record<string, string>, name = 'KSB PO.pdf', body = Buffer.from('%PDF-1.4 po')) =>
  request(app).post(`/api/po-read?name=${encodeURIComponent(name)}`).set(h).set('Content-Type', 'application/octet-stream').send(body);

describe('PO reading', () => {
  it('PR0 takes the tool call, or a JSON answer in text; refuses anything else', () => {
    expect(pickAnswer([{ type: 'text', text: 'ok' }, { type: 'tool_use', input: { customer: 'A', poNumber: '1', items: [] } }]).customer).toBe('A');
    expect(pickAnswer([{ type: 'text', text: 'Here it is:\n```json\n{"customer":"B","poNumber":"2","items":[{"itemCode":"X","description":"d","qty":1}]}\n```' }]).items).toHaveLength(1);
    expect(() => pickAnswer([{ type: 'text', text: 'Sorry, I cannot read this.' }])).toThrow(/could not be read/);
  });
  it('PR1 reads the PO, keeps the file, matches customer / products / history, cleans dates and units', async () => {
    const r = await send(admin);
    expect(r.status).toBe(200);
    expect(r.body.file).toMatchObject({ name: 'KSB PO.pdf', type: 'application/pdf' });
    expect(fake.files.size).toBe(1);
    const d = r.body.read;
    expect(d).toMatchObject({ customer: { id: 'CUS-001', confidence: 'exact' }, poNo: '4500999', poDate: '2026-12-10', dueDate: '2026-12-31', plantNo: 'P-01', duplicateOf: null });
    expect(d.items[0]).toMatchObject({ lineNo: '10', itemCode: 'DEMO-PRD-001', readCode: '0DEMO-PRD-001', qty: 25, unit: 'Nos', price: 1250.5, deliveryDate: '2026-12-31', product: { code: 'DEMO-PRD-001' } });
    expect(d.items[0].lastOrdered).toMatchObject({ poNo: '4500001' });
    expect(d.items[1]).toMatchObject({ itemCode: 'NEW-555', unit: 'Set', deliveryDate: '2027-01-15', product: null, lastOrdered: null });
  });
  it('PR2 an existing PO number is flagged; saving the uploaded copy makes it re-received with the file attached', async () => {
    setPoReader(async () => ({ ...structuredClone(sample), poNumber: '45-00001' }));
    const r = (await send(admin)).body;
    expect(r.read.duplicateOf).toMatchObject({ poNo: '4500001' });
    // 15 Dec: unique per customer — the same number read for another customer is not a duplicate.
    fake.tables.customers.push({ ...structuredClone(fake.tables.customers[0]), id: 'CUS-002', name: 'Other Pumps Ltd', gst: null });
    setPoReader(async () => ({ ...structuredClone(sample), customer: 'Other Pumps Ltd', poNumber: '45-00001' }));
    expect((await send(admin)).body.read).toMatchObject({ customer: { id: 'CUS-002' }, duplicateOf: null });
    const save = await request(app).post('/api/sale-orders').set(admin).send({ customerId: 'CUS-001', poNo: '45-00001', dueDate: '2026-12-31', source: 'uploaded', file: r.file,
      lines: [{ itemCode: 'DEMO-PRD-001', qty: 25 }] });
    expect(save.status).toBe(201);
    expect(save.body).toMatchObject({ isReReceived: true, source: 'uploaded', file: { name: 'KSB PO.pdf' } });
  });
  it('PR3 reading not set up or failing still returns the file with a plain message', async () => {
    setPoReader(null); delete process.env.ANTHROPIC_API_KEY;
    const r = await send(admin);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ read: null, problem: { code: 'ai_not_set_up' }, file: { name: 'KSB PO.pdf' } });
  });
  it('PR4 refuses empty files, other types and people without PO inbox access', async () => {
    expect((await send(admin, 'a.pdf', Buffer.alloc(0))).body.error.message).toMatch(/empty/);
    expect((await send(admin, 'a.docx')).body.error.message).toMatch(/PDF or a photo/);
    expect((await send(staff)).status).toBe(403);
  });
  it('PR5 helpers: day-first dates, customer near matches', () => {
    expect([toIso('15.08.2026'), toIso('2026-08-15'), toIso('5-8-26'), toIso('15 Aug 2026'), toIso('31.02.2026'), toIso('')]).toEqual(['2026-08-15', '2026-08-15', '2026-08-05', '2026-08-15', '', '']);
    const cs = [{ id: 'C1', name: 'KSB Limited' }, { id: 'C2', name: 'Sulzer Pumps India Pvt Ltd' }, { id: 'C3', name: 'Sulzer Chemtech' }];
    expect(matchCustomer('KSB LTD.', cs)).toMatchObject({ id: 'C1', confidence: 'exact' });
    expect(matchCustomer('Sulzer Pumps', cs)).toMatchObject({ id: 'C2' });
    expect(matchCustomer('Sulzer', cs)).toMatchObject({ confidence: 'several' });
    expect(matchCustomer('Emerson', cs)).toBeNull();
    const withGst = [...cs, { id: 'C4', name: 'KSB — Pimpri Plant', gst: '27AAACK1234A1Z5' }];
    expect(matchCustomer('Some other spelling', withGst, '27aaack1234a1z5')).toMatchObject({ id: 'C4', confidence: 'exact', by: 'gst' });
    expect(matchCustomer('KSB LTD.', withGst, '27ZZZZZ0000Z1Z0')).toMatchObject({ id: 'C1' });
  });
});
