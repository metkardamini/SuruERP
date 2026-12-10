import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

let fake: ReturnType<typeof makeFakeDb>;
const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const staff = { Authorization: 'Bearer tok-staff' };
const qi = { Authorization: 'Bearer tok-qi' };
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });
const item = { code: 'RM-EN8-RND-50', name: 'EN8 round 50', material: 'EN8', grade: 'EN8', shape: 'Round', size: '50', uom: 'kg', minQty: '30', maxQty: '300', hsn: '72142090' };

describe('RM items', () => {
  it('RI1 list with stock from the ledger and below-minimum flag', async () => {
    const r = (await request(app).get('/api/rm-items').set(admin)).body;
    expect(r.find((x: any) => x.id === 'STK-0001')).toMatchObject({ onHand: 120, belowMin: false });
    expect(r.find((x: any) => x.id === 'STK-0002')).toMatchObject({ onHand: 0, belowMin: true });
  });
  it('RI2 add with opening stock; duplicate code refused; max below min refused', async () => {
    const r = await request(app).post('/api/rm-items').set(admin).send({ ...item, openingQty: 75 });
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ code: 'RM-EN8-RND-50', onHand: 75, minQty: 30 });
    expect((await request(app).get('/api/rm-items').set(admin)).body.find((x: any) => x.code === 'RM-EN8-RND-50').onHand).toBe(75);
    expect((await request(app).post('/api/rm-items').set(admin).send({ ...item, code: 'rm en8 rnd 50' })).body.error.code).toBe('duplicate');
    expect((await request(app).post('/api/rm-items').set(admin).send({ ...item, code: 'X', minQty: 10, maxQty: 5 })).body.error.field).toBe('maxQty');
  });
  it('RI3 edit with version; code cannot change', async () => {
    const r = await request(app).put('/api/rm-items/STK-0002').set(admin).send({ ...item, code: 'RM-EN8-RND-25', name: 'EN8 bright bar 25', version: 1 });
    expect(r.body).toMatchObject({ name: 'EN8 bright bar 25', version: 2 });
    expect((await request(app).put('/api/rm-items/STK-0002').set(admin).send({ ...item, version: 2 })).body.error.field).toBe('code');
  });
  it('RI4 adjust needs a reason and cannot go below zero; ledger shows it', async () => {
    expect((await request(app).post('/api/rm-items/STK-0001/adjust').set(admin).send({ qty: -5 })).body.error.field).toBe('reason');
    expect((await request(app).post('/api/rm-items/STK-0001/adjust').set(admin).send({ qty: -500, reason: 'Count' })).body.error.code).toBe('negative_stock');
    expect((await request(app).post('/api/rm-items/STK-0001/adjust').set(admin).send({ qty: -5, reason: 'Physical count' })).status).toBe(204);
    const l = (await request(app).get('/api/rm-items/STK-0001/ledger').set(admin)).body;
    expect(l.movements[0]).toMatchObject({ qty: -5, reason: 'Physical count' });
  });
  it('RI5 issue to an order and return the unused part', async () => {
    await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send({ type: 'inhouse', stages: [{ stageName: 'Cutting' }] });
    expect((await request(app).post('/api/rm-items/STK-0001/issue').set(admin).send({ orderId: 'ORD-00001', qty: 500 })).body.error.code).toBe('rm_short');
    expect((await request(app).post('/api/rm-items/STK-0001/issue').set(admin).send({ orderId: 'ORD-00001', qty: 20 })).status).toBe(204);
    expect((await request(app).post('/api/rm-items/STK-0001/return').set(admin).send({ orderId: 'ORD-00001', qty: 25 })).body.error.code).toBe('return_too_much');
    expect((await request(app).post('/api/rm-items/STK-0001/return').set(admin).send({ orderId: 'ORD-00001', qty: 5 })).status).toBe(204);
    expect((await request(app).get('/api/rm-items').set(admin)).body.find((x: any) => x.id === 'STK-0001').onHand).toBe(105);
  });
  it('RI6 production staff cannot add RM items', async () => {
    expect((await request(app).post('/api/rm-items').set(staff).send(item)).status).toBe(403);
  });
});

describe('procurement and inward', () => {
  it('PR1 raise → edit draft (supplier, rate) → place → GRN (partly) → inspection puts stock in', async () => {
    const id = (await request(app).post('/api/rm-orders').set(admin).send({ rmStockId: 'STK-0002', qty: 100, note: 'Monthly' })).body.id;
    let ro = (await request(app).get('/api/rm-orders').set(admin)).body[0];
    expect(ro).toMatchObject({ id, status: 'draft', rmStockId: 'STK-0002', suggestedSupplierId: 'SUP-001', qty: 100 });
    expect((await request(app).post(`/api/rm-orders/${id}/place`).set(admin)).body.error.message).toMatch(/supplier/);
    expect((await request(app).put(`/api/rm-orders/${id}`).set(admin).send({ supplierId: 'SUP-001', qty: 100, price: 82.5, expectedDate: '2026-12-15', version: ro.version })).status).toBe(200);
    expect((await request(app).post(`/api/rm-orders/${id}/place`).set(admin)).status).toBe(204);
    expect((await request(app).put(`/api/rm-orders/${id}`).set(admin).send({ supplierId: 'SUP-001', qty: 90, version: 2 })).body.error.code).toBe('bad_state');
    const lot = (await request(app).post('/api/grn').set(admin).send({ rmStockId: 'STK-0002', qty: 60, rmOrderId: id, heatNo: 'H-9', grnRef: 'GRN-22' })).body.lotId;
    ro = (await request(app).get('/api/rm-orders').set(admin)).body[0];
    expect(ro).toMatchObject({ status: 'partially_received', received: 60 });
    expect((await request(app).get('/api/rm-items').set(admin)).body.find((x: any) => x.id === 'STK-0002').onHand).toBe(0);
    await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'rm_lot', subjectId: lot, passed: 60 });
    expect((await request(app).get('/api/rm-items').set(admin)).body.find((x: any) => x.id === 'STK-0002').onHand).toBe(60);
    expect((await request(app).get('/api/rm-items/STK-0002/ledger').set(admin)).body.lots[0]).toMatchObject({ id: lot, heatNo: 'H-9', onHand: 60 });
  });
  it('PR2 GRN with TC pending → record the TC → ready for inspection', async () => {
    const lot = (await request(app).post('/api/grn').set(admin).send({ rmStockId: 'STK-0002', qty: 10, tcStatus: 'pending' })).body.lotId;
    expect((await request(app).get('/api/grn/lots').set(admin)).body.find((x: any) => x.id === lot)).toMatchObject({ status: 'tc_pending' });
    expect((await request(app).post(`/api/grn/lots/${lot}/tc`).set(admin).send({ note: 'TC 4471' })).status).toBe(204);
    expect((await request(app).post(`/api/grn/lots/${lot}/tc`).set(admin).send({})).body.error.code).toBe('bad_state');
  });
  it('PR3 cancel a draft RM order with a reason', async () => {
    const id = (await request(app).post('/api/rm-orders').set(admin).send({ rmStockId: 'STK-0002', qty: 5 })).body.id;
    expect((await request(app).post(`/api/rm-orders/${id}/cancel`).set(admin).send({})).body.error.field).toBe('reason');
    expect((await request(app).post(`/api/rm-orders/${id}/cancel`).set(admin).send({ reason: 'Not needed' })).status).toBe(204);
  });
  it('PR4 waiting orders and confirming RM', async () => {
    await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send({ type: 'inhouse', stages: [{ stageName: 'Cutting' }] });
    Object.assign(fake.tables.orders[0], { waiting_on_rm: true, status: 'awaiting_rm' });
    expect((await request(app).get('/api/rm-orders/-/waiting-orders').set(admin)).body).toEqual([expect.objectContaining({ orderId: 'ORD-00001' })]);
    fake.tables.orders[0].extra = { sim_still_short: true };
    expect((await request(app).post('/api/rm-orders/-/confirm/ORD-00001').set(admin)).body.error.code).toBe('rm_still_short');
    fake.tables.orders[0].extra = {};
    expect((await request(app).post('/api/rm-orders/-/confirm/ORD-00001').set(admin)).status).toBe(204);
  });
  it('PR5 GRN needs a quantity; production staff cannot post GRN', async () => {
    expect((await request(app).post('/api/grn').set(admin).send({ rmStockId: 'STK-0002', qty: 0 })).body.error.field).toBe('qty');
    expect((await request(app).post('/api/grn').set(staff).send({ rmStockId: 'STK-0002', qty: 1 })).status).toBe(403);
  });
});

describe('RM import and month view', () => {
  it('RMI1 import checks every row first; nothing is created if any row is bad', async () => {
    const rows = [{ code: 'EN8-40', name: 'EN8 round 40', uom: 'kg', openingQty: '250' }, { code: 'en8 40', name: 'dup', uom: 'kg' }, { code: 'X', name: '', uom: 'kg' }, { code: 'Y', name: 'Y', uom: 'tons' }];
    const r = await request(app).post('/api/rm-items/-/import').set(admin).send({ rows });
    expect(r.status).toBe(400);
    expect(r.body.errors.map((e: any) => e.row)).toEqual([3, 4, 5]);
    expect((await request(app).post('/api/rm-items/-/import').set(admin).send({ rows, dryRun: true })).body).toMatchObject({ valid: 1 });
    expect((await request(app).get('/api/rm-items').set(admin)).body.some((x: any) => x.code === 'EN8-40')).toBe(false);
    const dry = await request(app).post('/api/rm-items/-/import').set(admin).send({ rows: [rows[0]], dryRun: true });
    expect(dry.body).toMatchObject({ valid: 1, errors: [] });
    expect((await request(app).post('/api/rm-items/-/import').set(admin).send({ rows: [rows[0]] })).body.created).toBe(1);
    expect((await request(app).get('/api/rm-items').set(admin)).body.find((x: any) => x.code === 'EN8-40').onHand).toBe(250);
    expect((await request(app).post('/api/rm-items/-/import').set(staff).send({ rows: [rows[0]] })).status).toBe(403);
  });
  it('RMI2 month view: opening + receipts − issues = closing', async () => {
    const m = (await request(app).get('/api/rm-items/-/monthly?month=2026-12').set(admin)).body;
    const it0 = m.items.find((x: any) => x.id === 'STK-0001');
    expect(it0.opening + it0.receipts - it0.issues + it0.other).toBe(it0.closing);
    expect(it0.receipts).toBeGreaterThan(0);
  });
});
