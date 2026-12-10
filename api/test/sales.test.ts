import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

let fake: ReturnType<typeof makeFakeDb>;
const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const staff = { Authorization: 'Bearer tok-staff' };
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });

const po = { poNo: '4500777', customerId: 'CUS-001', poDate: '2026-12-10', dueDate: '2027-01-10', contact: { name: 'Mr Rao', phone: '9822000000', email: '' },
  lines: [{ itemCode: 'IN003910', description: 'Pump shaft', qty: 50, unit: 'Nos', price: '120.5' }, { itemCode: 'IN003911', description: 'Bush', qty: '10' }] };

describe('PO inbox', () => {
  it('SO1 list: POs with their lines in order', async () => {
    const r = await request(app).get('/api/sale-orders').set(admin);
    expect(r.status).toBe(200); expect(r.body[0]).toMatchObject({ id: 'PO-0001', poNo: '4500001', customer: 'Demo Customer 1' });
    expect(r.body[0].lines.map((l: any) => l.itemCode)).toEqual(['DEMO-PRD-001', 'DEMO-PRD-002']);
  });
  it('SO2 add a PO by hand: server IDs, line value = qty × price, contact kept, lines pending', async () => {
    const r = await request(app).post('/api/sale-orders').set(admin).send(po);
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ poNo: '4500777', customer: 'Demo Customer 1', isReReceived: false, contact: { name: 'Mr Rao' } });
    expect(r.body.lines[0]).toMatchObject({ lineNo: 10, qty: 50, price: 120.5, value: 6025, status: 'pending', deliveryDate: '2027-01-10' });
  });
  it('SO3 same PO number for the same customer arrives as "re-received"', async () => {
    const r = await request(app).post('/api/sale-orders').set(admin).send({ ...po, poNo: '45-00001' });
    expect(r.body).toMatchObject({ isReReceived: true, reReceivedFromId: 'PO-0001' });
  });
  it('SO3b re-received PO compared line by line with the earlier copy', async () => {
    const r = await request(app).post('/api/sale-orders').set(admin).send({ ...po, poNo: '45-00001', lines: [
      { itemCode: 'demo-prd-001', description: 'Demo Product 1', qty: 25, unit: 'Nos', deliveryDate: '2026-12-31' },
      { itemCode: 'NEW-77', description: 'New bush', qty: 4 }] });
    const d = (await request(app).get(`/api/sale-orders/${r.body.id}/diff`).set(admin)).body;
    expect(d.summary).toEqual({ added: 1, removed: 1, changed: 1, same: 0 });
    expect(d.rows.find((x: any) => x.kind === 'changed').changes).toEqual([{ field: 'Quantity', from: '20 Nos', to: '25 Nos' }]);
    expect(d.rows.find((x: any) => x.kind === 'removed').itemCode).toBe('DEMO-PRD-002');
    expect((await request(app).get('/api/sale-orders/PO-0001/diff').set(admin)).status).toBe(404);
  });
  it.each([
    [{ poNo: '' }, 'poNo'], [{ customerId: '' }, 'customerId'], [{ dueDate: '2026-12-01' }, 'dueDate'], [{ lines: [] }, 'lines'],
    [{ lines: [{ itemCode: 'A', qty: 1 }, { itemCode: 'a', qty: 2 }] }, 'lines'], [{ lines: [{ itemCode: 'A', qty: 0 }] }, 'lines'],
  ])('SO4 refuses %o', async (patch, field) => {
    const r = await request(app).post('/api/sale-orders').set(admin).send({ ...po, ...patch });
    expect(r.status).toBe(400); expect(r.body.error.field).toBe(field);
  });
  it('SO5 production staff cannot add POs', async () => {
    expect((await request(app).post('/api/sale-orders').set(staff).send(po)).status).toBe(403);
  });
  it('SO6 contact can be edited', async () => {
    const r = await request(app).put('/api/sale-orders/PO-0001/contact').set(admin).send({ name: 'Ms Iyer', phone: '9000000000' });
    expect(r.body.contact).toMatchObject({ name: 'Ms Iyer' });
  });
});

describe('PO line actions', () => {
  it('SL1 acceptance info: FG free for the Product Code', async () => {
    const r = await request(app).get('/api/po-lines/POI-0001/acceptance').set(admin);
    expect(r.body).toMatchObject({ fgAvailable: 30, product: { id: 'PT-0001' }, routing: null, bom: null });
  });
  it('SL2 manufacturing while FG is free needs an FG override reason (database refusal passed on)', async () => {
    const r = await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'inhouse', stages: [{ stageName: 'Cutting' }] });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('fg_override_reason');
  });
  it('SL3 accept using FG for 20 → order ready for dispatch; the line shows its order', async () => {
    const r = await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'fg', fgQty: 20 });
    expect(r.status).toBe(201); expect(r.body.orderId).toBe('ORD-00001');
    const l = (await request(app).get('/api/sale-orders').set(admin)).body[0].lines[0];
    expect(l).toMatchObject({ status: 'accepted', orderId: 'ORD-00001', order: { status: 'ready_for_dispatch', fgQty: 20 } });
    expect((await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'fg', fgQty: 20 })).body.error.code).toBe('bad_state');
  });
  it('SL4 FG override reason lets manufacture go ahead', async () => {
    const r = await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'inhouse', stages: [{ stageName: 'Cutting' }], fgOverrideReason: 'Customer wants a fresh heat' });
    expect(r.status).toBe(201);
  });
  it('SL5 discuss, discard (needs a reason), restore', async () => {
    expect((await request(app).post('/api/po-lines/POI-0002/discuss').set(admin).send({ note: '' })).status).toBe(400);
    expect((await request(app).post('/api/po-lines/POI-0002/discuss').set(admin).send({ note: 'Price to confirm' })).status).toBe(204);
    expect((await request(app).post('/api/po-lines/POI-0002/discard').set(admin).send({})).body.error.field).toBe('reason');
    expect((await request(app).post('/api/po-lines/POI-0002/discard').set(admin).send({ reason: 'Duplicate' })).status).toBe(204);
    expect((await request(app).post('/api/po-lines/POI-0002/restore').set(admin)).status).toBe(204);
    expect(fake.tables.po_items[1].status).toBe('pending');
  });
  it('SL6 production staff cannot act on PO lines', async () => {
    const r = await request(app).post('/api/po-lines/POI-0002/discuss').set(staff).send({ note: 'x' });
    expect(r.status).toBe(403);
  });
  it('SL7 outsourced needs a vendor', async () => {
    const r = await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send({ type: 'outsourced', rmSupply: 'suru', returnDate: '2026-12-20' });
    expect(r.status).toBe(400); expect(r.body.error.message).toMatch(/vendor/);
  });
});
