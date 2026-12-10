import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

let fake: ReturnType<typeof makeFakeDb>;
const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const staff = { Authorization: 'Bearer tok-staff' };   // production staff on Cutting
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });

// PO line 2 (DEMO-PRD-002, 5 Nos, no FG) accepted in-house: Cutting → CNC machining (QC after).
async function accepted(extra: Record<string, unknown> = {}) {
  await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send({ type: 'inhouse', stages: [{ stageName: 'Cutting' }, { stageName: 'CNC machining', qcAfter: true }], ...extra });
  const o = (await request(app).get('/api/orders').set(admin)).body[0];
  return o;
}

describe('orders', () => {
  it('OR1 list shows the order with its stages and current stage', async () => {
    const o = await accepted();
    expect(o).toMatchObject({ id: 'ORD-00001', itemCode: 'DEMO-PRD-002', qty: 5, mfgQty: 5, status: 'accepted', current: { name: 'Cutting', qtyIn: 5 } });
    expect(o.stages.map((s: any) => s.name)).toEqual(['Cutting', 'CNC machining']);
  });
  it('OR2 detail includes the activity log', async () => {
    const o = await accepted();
    const d = await request(app).get(`/api/orders/${o.id}`).set(admin);
    expect(d.body.log[0]).toMatchObject({ status: 'accepted' });
  });
  it('OR3 RM shortage: normal start refused, override needs a reason, partial creates a linked order', async () => {
    const o = await accepted();
    fake.tables.orders[0].extra = { sim_short: 2 };
    expect((await request(app).post(`/api/orders/${o.id}/start`).set(admin).send({})).body.error.code).toBe('rm_shortfall');
    expect((await request(app).post(`/api/orders/${o.id}/start`).set(admin).send({ mode: 'override' })).body.error.field).toBe('reason');
    const p = await request(app).post(`/api/orders/${o.id}/start`).set(admin).send({ mode: 'partial' });
    expect(p.body).toMatchObject({ mode: 'partial', linked_order: 'ORD-00002' });
    const list = (await request(app).get('/api/orders').set(admin)).body;
    expect(list.find((x: any) => x.id === 'ORD-00002')).toMatchObject({ qty: 2, status: 'awaiting_rm', waitingOnRm: true, linkedFrom: 'ORD-00001' });
  });
  it('OR4 hold, resume, cancel (with impact) — planners only', async () => {
    const o = await accepted();
    expect((await request(app).post(`/api/orders/${o.id}/hold`).set(staff).send({ reason: 'x' })).status).toBe(403);
    expect((await request(app).post(`/api/orders/${o.id}/hold`).set(admin).send({ reason: '' })).status).toBe(400);
    expect((await request(app).post(`/api/orders/${o.id}/hold`).set(admin).send({ reason: 'Customer asked to wait' })).status).toBe(204);
    expect((await request(app).get(`/api/orders/${o.id}`).set(admin)).body).toMatchObject({ status: 'on_hold', holdReason: 'Customer asked to wait' });
    expect((await request(app).post(`/api/orders/${o.id}/resume`).set(admin).send({})).body.status).toBe('accepted');
    expect((await request(app).get(`/api/orders/${o.id}/cancel-impact`).set(admin)).body).toMatchObject({ order: o.id, qty: 5 });
    expect((await request(app).post(`/api/orders/${o.id}/cancel`).set(admin).send({ reason: 'PO withdrawn' })).status).toBe(204);
    expect(fake.tables.po_items[1].status).toBe('pending');
  });
});

describe('stages and the production queue', () => {
  it('ST1 staff see only their stage in the queue; planners see all', async () => {
    await accepted();
    expect((await request(app).get('/api/production-queue').set(staff)).body).toHaveLength(1);
    fake.tables.order_stages[0].status = 'Completed'; fake.tables.order_stages[1].qty_in = 5;
    expect((await request(app).get('/api/production-queue').set(staff)).body).toHaveLength(0);
    expect((await request(app).get('/api/production-queue').set(admin)).body[0].stage.name).toBe('CNC machining');
  });
  it('ST2 start → complete: quantities must add up; good moves to the next stage', async () => {
    const o = await accepted();
    const cut = o.stages[0].id, cnc = o.stages[1].id;
    expect((await request(app).post(`/api/order-stages/${cnc}/start`).set(admin)).body.error.code).toBe('previous_stage_open');
    expect((await request(app).post(`/api/order-stages/${cut}/start`).set(staff)).status).toBe(204);
    expect((await request(app).post(`/api/order-stages/${cut}/complete`).set(staff).send({ good: 3, rejected: 1 })).body.error.field).toBe('reason');
    expect((await request(app).post(`/api/order-stages/${cut}/complete`).set(staff).send({ good: 3, rejected: 1, reason: 'Burr' })).body.error.code).toBe('qty_mismatch');
    expect((await request(app).post(`/api/order-stages/${cut}/complete`).set(staff).send({ good: 4, rejected: 1, reason: 'Burr' })).status).toBe(204);
    const d = (await request(app).get(`/api/orders/${o.id}`).set(admin)).body;
    expect(d).toMatchObject({ status: 'in_production', rmIssued: true, current: { name: 'CNC machining', qtyIn: 4 } });
  });
  it('ST3 staff cannot work a stage that is not theirs', async () => {
    const o = await accepted();
    fake.tables.order_stages[0].status = 'Completed'; fake.tables.order_stages[1].qty_in = 5;
    expect((await request(app).post(`/api/order-stages/${o.stages[1].id}/start`).set(staff)).status).toBe(403);
  });
  it('ST4 last stage with QC after waits for QC', async () => {
    const o = await accepted();
    for (const [id, q] of [[o.stages[0].id, 5], [o.stages[1].id, 5]] as const) {
      await request(app).post(`/api/order-stages/${id}/start`).set(admin);
      await request(app).post(`/api/order-stages/${id}/complete`).set(admin).send({ good: q });
    }
    const d = (await request(app).get(`/api/orders/${o.id}`).set(admin)).body;
    expect(d.stages[1]).toMatchObject({ status: 'Completed', qcStatus: 'awaiting' });
  });
  it('ST5 outsourced stage: send needs a challan; receive back', async () => {
    await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send({ type: 'inhouse', stages: [{ stageName: 'Heat treatment', type: 'outsourced', vendorId: 'SUP-001' }] });
    const o = (await request(app).get('/api/orders').set(admin)).body[0];
    const id = o.stages[0].id;
    expect((await request(app).post(`/api/order-stages/${id}/start`).set(admin)).body.error.code).toBe('outsourced_stage');
    expect((await request(app).post(`/api/order-stages/${id}/send`).set(admin).send({ challanNo: '' })).body.error.field).toBe('challanNo');
    expect((await request(app).post(`/api/order-stages/${id}/send`).set(admin).send({ challanNo: 'JW-101', expectedReturn: '2026-12-20' })).status).toBe(204);
    expect((await request(app).post(`/api/order-stages/${id}/receive`).set(admin).send({ qty: 9 })).body.error.code).toBe('qty_mismatch');
    expect((await request(app).post(`/api/order-stages/${id}/receive`).set(admin).send({ qty: 5, returnChallan: 'V-77' })).status).toBe(204);
    expect((await request(app).get(`/api/orders/${o.id}`).set(admin)).body.stages[0]).toMatchObject({ status: 'Completed', qcStatus: 'awaiting', challanNo: 'JW-101', returnChallanNo: 'V-77' });
  });
});
