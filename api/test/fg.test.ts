import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

let fake: ReturnType<typeof makeFakeDb>;
const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const qi = { Authorization: 'Bearer tok-qi' };
const staff = { Authorization: 'Bearer tok-staff' };
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });

// PO line 1: 20 × DEMO-PRD-001 fully from FG (30 free).
const acceptFromFg = () => request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'fg', fgQty: 20 });

describe('finished goods', () => {
  it('FG1 stock: on hand, reserved, free from the ledger; reserving at acceptance moves free → reserved', async () => {
    expect((await request(app).get('/api/fg').set(admin)).body[0]).toMatchObject({ code: 'DEMO-PRD-001', onHand: 40, reserved: 10, free: 30 });
    await acceptFromFg();
    expect((await request(app).get('/api/fg').set(admin)).body[0]).toMatchObject({ onHand: 40, reserved: 30, free: 10 });
  });
  it('FG2 opening stock needs a reason; goes straight into stock', async () => {
    expect((await request(app).post('/api/fg').set(admin).send({ code: 'DEMO-PRD-002', qty: 12, source: 'opening' })).body.error.field).toBe('reason');
    expect((await request(app).post('/api/fg').set(admin).send({ code: 'DEMO-PRD-002', qty: 12, source: 'opening', reason: 'Pre-ERP count' })).status).toBe(201);
    expect((await request(app).get('/api/fg').set(admin)).body.find((x: any) => x.code === 'DEMO-PRD-002')).toMatchObject({ onHand: 12, free: 12 });
  });
  it('FG3 job-work FG waits for QC (pending), not yet in stock', async () => {
    await request(app).post('/api/fg').set(admin).send({ code: 'DEMO-PRD-002', qty: 8, source: 'job_work', vendorOrOperator: 'SUP-001' });
    expect((await request(app).get('/api/fg').set(admin)).body.find((x: any) => x.code === 'DEMO-PRD-002')).toMatchObject({ onHand: 0, pendingQc: 8 });
  });
  it('FG4 correction cannot eat into reserved stock', async () => {
    expect((await request(app).post('/api/fg/INV-0001/adjust').set(admin).send({ qty: -35, reason: 'Count' })).body.error.code).toBe('reserved');
    expect((await request(app).post('/api/fg/INV-0001/adjust').set(admin).send({ qty: -5, reason: 'Damaged in handling', scrap: true })).status).toBe(204);
    expect((await request(app).get('/api/fg/INV-0001/ledger').set(admin)).body.movements[0]).toMatchObject({ type: 'scrap', qty: -5 });
  });
});

describe('dispatch', () => {
  it('DS1 FG from stock must pass release inspection before it can ship (BR-FG-007)', async () => {
    await acceptFromFg();
    let r = (await request(app).get('/api/dispatches/ready').set(admin)).body[0];
    expect(r).toMatchObject({ orderId: 'ORD-00001', canShip: 0, waitingRelease: 20 });
    expect((await request(app).post('/api/dispatches').set(admin).send({ lines: [{ orderId: 'ORD-00001', qty: 20 }] })).body.error.code).toBe('not_released');
    const q = (await request(app).get('/api/qc/queue').set(qi)).body.find((x: any) => x.checkpoint === 'fg_release');
    expect(q).toMatchObject({ subjectId: 'ORD-00001', qty: 20 });
    await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'fg_release', subjectId: 'ORD-00001', passed: 20 });
    r = (await request(app).get('/api/dispatches/ready').set(admin)).body[0];
    expect(r).toMatchObject({ canShip: 20, waitingRelease: 0 });
  });
  it('DS2 draft → invoice and documents needed → confirm (part) → stock out, order part-dispatched → freeze', async () => {
    await acceptFromFg(); await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'fg_release', subjectId: 'ORD-00001', passed: 20 });
    const id = (await request(app).post('/api/dispatches').set(admin).send({ lines: [{ orderId: 'ORD-00001', qty: 12 }], vehicleNo: 'MH15 AB 1234' })).body.id;
    expect((await request(app).get('/api/dispatches/ready').set(admin)).body[0]).toMatchObject({ onDraft: 12, canShip: 8 });
    expect((await request(app).post(`/api/dispatches/${id}/confirm`).set(admin)).body.error.code).toBe('no_invoice');
    const d = (await request(app).get('/api/dispatches').set(admin)).body[0];
    expect((await request(app).put(`/api/dispatches/${id}`).set(admin).send({ invoiceNo: 'INV-501', invoiceDate: '2026-12-10', vehicleNo: 'MH15 AB 1234', version: d.version })).status).toBe(200);
    // 15 Dec decision: documents are needed to CONFIRM a dispatch, not only to freeze it.
    const nd = await request(app).post(`/api/dispatches/${id}/confirm`).set(admin);
    expect(nd.status).toBe(400); expect(nd.body.error).toMatchObject({ code: 'no_documents', message: 'Upload the dispatch documents (invoice, delivery challan) before confirming the dispatch.' });
    const d1 = (await request(app).get('/api/dispatches').set(admin)).body[0];
    await request(app).put(`/api/dispatches/${id}`).set(admin).send({ invoiceNo: 'INV-501', documents: [{ name: 'INV-501.pdf' }], version: d1.version });
    expect((await request(app).post(`/api/dispatches/${id}/confirm`).set(admin)).status).toBe(204);
    expect((await request(app).get('/api/fg').set(admin)).body[0]).toMatchObject({ onHand: 28, reserved: 18 });
    expect((await request(app).get(`/api/orders/ORD-00001`).set(admin)).body).toMatchObject({ status: 'partially_dispatched', qtyDispatched: 12 });
    expect((await request(app).post(`/api/dispatches/${id}/freeze`).set(admin)).status).toBe(204);
    expect((await request(app).post(`/api/dispatches/${id}/reverse`).set(admin).send({ reason: 'x' })).body.error.code).toBe('frozen');
  });
  it('DS3 reverse a dispatched shipment returns stock; delete a draft', async () => {
    await acceptFromFg(); await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'fg_release', subjectId: 'ORD-00001', passed: 20 });
    const id = (await request(app).post('/api/dispatches').set(admin).send({ lines: [{ orderId: 'ORD-00001', qty: 20 }], invoiceNo: 'INV-9' })).body.id;
    fake.tables.dispatches.find((x) => x.id === id)!.documents = [{ name: 'INV-9.pdf' }]; // needed to confirm (15 Dec)
    await request(app).post(`/api/dispatches/${id}/confirm`).set(admin);
    expect((await request(app).post(`/api/dispatches/${id}/reverse`).set(admin).send({})).body.error.field).toBe('reason');
    expect((await request(app).post(`/api/dispatches/${id}/reverse`).set(admin).send({ reason: 'Wrong vehicle' })).status).toBe(204);
    expect((await request(app).get('/api/fg').set(admin)).body[0]).toMatchObject({ onHand: 40, reserved: 30 });
    const d = (await request(app).post('/api/dispatches').set(admin).send({ lines: [{ orderId: 'ORD-00001', qty: 5 }] })).body.id;
    expect((await request(app).delete(`/api/dispatches/${d}`).set(admin)).status).toBe(204);
  });
  it('DS4 production staff cannot create dispatches', async () => {
    await acceptFromFg();
    expect((await request(app).post('/api/dispatches').set(staff).send({ lines: [{ orderId: 'ORD-00001', qty: 1 }] })).status).toBe(403);
  });
});

describe('manual FG reservation', () => {
  it('FG9 reserve free FG for an order and release it, with reasons', async () => {
    const acc = await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'inhouse', stages: [{ stageName: 'Cutting' }], fgOverrideReason: 'Customer wants fresh make' });
    expect(acc.status, JSON.stringify(acc.body)).toBeLessThan(300);
    const id = (await request(app).get('/api/orders').set(admin)).body[0].id;
    expect((await request(app).post(`/api/fg-orders/${id}/allocate`).set(admin).send({ qty: 5 })).status).toBe(400);
    expect((await request(app).post(`/api/fg-orders/${id}/allocate`).set(admin).send({ qty: 50, reason: 'x' })).body.error.code).toBe('qty_mismatch');
    expect((await request(app).post(`/api/fg-orders/${id}/allocate`).set(admin).send({ qty: 5, reason: 'Use stock' })).status).toBe(204);
    expect((await request(app).get('/api/fg').set(admin)).body[0]).toMatchObject({ reserved: 15, free: 25 });
    expect((await request(app).post(`/api/fg-orders/${id}/deallocate`).set(admin).send({ qty: 9, reason: 'x' })).body.error.code).toBe('qty_mismatch');
    expect((await request(app).post(`/api/fg-orders/${id}/deallocate`).set(admin).send({ qty: 5, reason: 'Made instead' })).status).toBe(204);
    expect((await request(app).get('/api/fg').set(admin)).body[0]).toMatchObject({ reserved: 10, free: 30 });
  });
});
