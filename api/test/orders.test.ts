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
// Stage actions and the production queue: production.test.ts (14 Dec).
