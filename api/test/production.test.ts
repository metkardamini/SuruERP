import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

// Production second pass (14 Dec): stage actions carry the version the user loaded, operator, queue per stage with the
// planners' own order, dashboard progress / blocking reason / at risk. Rules come from the database's stage functions.
let fake: ReturnType<typeof makeFakeDb>;
const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const staff = { Authorization: 'Bearer tok-staff' };       // production staff on Cutting only
const pur = { Authorization: 'Bearer tok-purchase' };      // Purchase: procurement area, no production
const qi = { Authorization: 'Bearer tok-qi' };
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });
const v = (id: string) => fake.tables.order_stages.find((x) => x.id === id)!.version as number;
const post = (who: object, path: string, body: object = {}) => request(app).post(`/api/${path}`).set(who).send(body);

// PO line 2 (DEMO-PRD-002, 5 Nos) accepted in-house: Cutting → CNC machining (QC after).
async function accepted(line = 'POI-0002', stages: object[] = [{ stageName: 'Cutting' }, { stageName: 'CNC machining', qcAfter: true }], extra: object = {}) {
  await post(admin, `po-lines/${line}/accept`, { type: 'inhouse', stages, ...(line === 'POI-0001' ? { fgOverrideReason: 'Customer wants a fresh batch' } : {}), ...extra });
  const list = (await request(app).get('/api/orders').set(admin)).body;
  return list.find((o: any) => o.poItemId === line);
}
const order = async (id: string) => (await request(app).get(`/api/orders/${id}`).set(admin)).body;

describe('stage actions', () => {
  it('PR1 happy path: staff start and complete their stage, good moves on, operator recorded', async () => {
    const o = await accepted(); const cut = o.stages[0].id;
    expect(o.stages[0]).toMatchObject({ status: 'Pending', version: 1, operatorId: null });
    expect((await post(staff, `order-stages/${cut}/start`, { version: v(cut), operatorId: null })).status).toBe(204); // the screen sends null for "no operator"
    let d = await order(o.id);
    expect(d.stages[0]).toMatchObject({ status: 'In Progress', operatorId: 'ST-003', version: 2 });
    expect((await post(staff, `order-stages/${cut}/complete`, { version: v(cut), good: 4, rejected: 1, reason: 'Burr' })).status).toBe(204);
    d = await order(o.id);
    expect(d).toMatchObject({ status: 'in_production', current: { name: 'CNC machining', qtyIn: 4 }, progress: { done: 1, total: 2, pct: 50 } });
  });
  it('PR2 every validation: version, quantities, reason, challan, return date, quantity back', async () => {
    const o = await accepted(); const cut = o.stages[0].id, cnc = o.stages[1].id;
    expect((await post(admin, `order-stages/${cnc}/start`, { version: v(cnc) })).body.error).toMatchObject({ code: 'previous_stage_open', message: 'Finish the earlier stages (and their QC) first.' }); // TC-WF-001
    let r = await post(admin, `order-stages/${cut}/start`, {});
    expect(r.status).toBe(400); expect(r.body.error).toMatchObject({ field: 'version', message: 'version is required (the one you loaded).' });
    await post(admin, `order-stages/${cut}/start`, { version: v(cut) });
    const c = (b: object) => post(admin, `order-stages/${cut}/complete`, { version: v(cut), ...b });
    expect((await c({ good: '' })).body.error).toMatchObject({ field: 'good' });
    expect((await c({ good: -1 })).body.error).toMatchObject({ field: 'good', message: 'Quantities cannot be negative.' });
    expect((await c({ good: 2.5 })).body.error).toMatchObject({ field: 'good', message: 'Quantities are whole pieces.' });
    expect((await c({ good: 4, rejected: 1 })).body.error).toMatchObject({ field: 'reason', message: 'Enter the reason for the rejected quantity.' });
    r = await c({ good: 3, rejected: 1, reason: 'Burr' });
    expect(r.status).toBe(400); expect(r.body.error).toMatchObject({ code: 'qty_mismatch', field: 'good' });
    // outsourced stage
    const j = await accepted('POI-0001', [{ stageName: 'Heat treatment', type: 'outsourced', vendorId: 'SUP-001' }]); const ht = j.stages[0].id;
    expect((await post(admin, `order-stages/${ht}/start`, { version: v(ht) })).body.error.code).toBe('outsourced_stage');
    expect((await post(admin, `order-stages/${ht}/send`, { version: v(ht), challanNo: ' ' })).body.error).toMatchObject({ field: 'challanNo', message: 'Enter the job-work challan number sent with the material.' });
    expect((await post(admin, `order-stages/${ht}/send`, { version: v(ht), challanNo: 'JW-1', expectedReturn: '20/12/2026' })).body.error).toMatchObject({ field: 'expectedReturn', message: 'Enter expected return date.' });
    expect((await post(admin, `order-stages/${ht}/send`, { version: v(ht), challanNo: 'JW-1' })).body.error).toMatchObject({ code: 'no_return_date', field: 'expectedReturn' });
    expect((await post(admin, `order-stages/${ht}/send`, { version: v(ht), challanNo: 'JW-1', expectedReturn: '2026-12-20' })).status).toBe(204);
    expect((await post(admin, `order-stages/${ht}/receive`, { version: v(ht), qty: 0 })).body.error).toMatchObject({ field: 'qty', message: 'Enter the quantity received back.' });
    expect((await post(admin, `order-stages/${ht}/receive`, { version: v(ht), qty: 21 })).body.error).toMatchObject({ code: 'qty_mismatch', field: 'qty' });
    expect((await post(admin, `order-stages/${ht}/receive`, { version: v(ht), qty: 20, returnChallan: 'V-77' })).status).toBe(204);
    expect((await order(j.id)).stages[0]).toMatchObject({ status: 'Completed', qcStatus: 'awaiting', challanNo: 'JW-1', returnChallanNo: 'V-77' });
  });
  it('PR3 stale: a save with the version loaded before someone else moved the stage is refused (409)', async () => {
    const o = await accepted(); const cut = o.stages[0].id; const loaded = v(cut);
    await post(staff, `order-stages/${cut}/start`, { version: loaded });
    const r = await post(admin, `order-stages/${cut}/complete`, { version: loaded, good: 5 });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: 'stale', message: 'Someone else changed this stage at the same time. Reload and make your change again.' });
    expect((await post(admin, `order-stages/${cut}/start`, { version: loaded })).status).toBe(409);
    expect((await order(o.id)).stages[0].status).toBe('In Progress');
  });
  it('PR4 permissions: staff refused on a stage that is not theirs, on naming another operator, on vendor work; QC refused', async () => {
    const o = await accepted(); const [cut, cnc] = o.stages.map((s: any) => s.id);
    expect((await post(staff, `order-stages/${cut}/start`, { version: v(cut), operatorId: 'ST-001' })).status).toBe(403);
    expect((await post(qi, `order-stages/${cut}/start`, { version: v(cut) })).status).toBe(403);
    await post(staff, `order-stages/${cut}/start`, { version: v(cut) });
    await post(staff, `order-stages/${cut}/complete`, { version: v(cut), good: 5 });
    const r = await post(staff, `order-stages/${cnc}/start`, { version: v(cnc) });
    expect(r.status).toBe(403); expect(r.body.error.message).toBe('You can only work on the stages assigned to you.');
    const j = await accepted('POI-0001', [{ stageName: 'Heat treatment', type: 'outsourced', vendorId: 'SUP-001' }]); const ht = j.stages[0].id;
    expect((await post(staff, `order-stages/${ht}/send`, { version: v(ht), challanNo: 'JW-2', expectedReturn: '2026-12-20' })).status).toBe(403);
    expect((await post(pur, `order-stages/${ht}/send`, { version: v(ht), challanNo: 'JW-2', expectedReturn: '2026-12-20' })).status).toBe(204); // procurement may send
    expect((await post(pur, `order-stages/${ht}/receive`, { version: v(ht), qty: 20 })).status).toBe(403);                                  // but not receive (stores / inward)
  });
  it('PR5 operator: planner names production staff for the stage; Admin or someone not assigned is refused', async () => {
    const o = await accepted(); const [cut, cnc] = o.stages.map((s: any) => s.id);
    let r = await post(admin, `order-stages/${cut}/start`, { version: v(cut), operatorId: 'ST-001' });
    expect(r.status).toBe(400); expect(r.body.error).toMatchObject({ field: 'operatorId', message: 'Select an operator from the production staff.' });
    fake.tables.staff.push({ id: 'ST-007', name: 'Grinder Ganesh', role: 'staff', stages: ['CNC machining'], active: true, token: 'tok-ganesh', version: 1 });
    expect((await request(app).get('/api/production-queue/operators?stage=Cutting').set(admin)).body).toEqual({ qualified: true, staff: [{ id: 'ST-003', name: 'Demo Staff 3' }] });
    r = await post(admin, `order-stages/${cut}/start`, { version: v(cut), operatorId: 'ST-007' });
    expect(r.body.error).toMatchObject({ field: 'operatorId', message: 'Grinder Ganesh is not assigned to Cutting.' });
    expect((await post(admin, `order-stages/${cut}/start`, { version: v(cut), operatorId: 'ST-003' })).status).toBe(204);
    const d = await order(o.id);
    expect(d.stages[0].operatorId).toBe('ST-003');
    expect(d.log.some((l: any) => l.status === 'operator' && l.notes === 'Demo Staff 3')).toBe(true);
    void cnc;
  });
  it('PR6 held order: stage cannot start; blocker says who must act', async () => {
    const o = await accepted(); const cut = o.stages[0].id;
    await post(admin, `orders/${o.id}/hold`, { reason: 'Customer asked to wait' });
    expect((await post(admin, `order-stages/${cut}/start`, { version: v(cut) })).body.error.code).toBe('on_hold');
    expect((await order(o.id)).blocker).toEqual({ blocked: true, reason: 'On hold: Customer asked to wait', role: 'PPC', next: 'Resume the order' });
  });
});

describe('production dashboard', () => {
  it('PD1 progress, express, due date, days at stage, next action', async () => {
    const o = await accepted('POI-0002', undefined, { express: true });
    expect(o).toMatchObject({ express: true, deliveryDate: '2026-12-31', progress: { done: 0, total: 2, pct: 0 }, daysInStage: expect.any(Number),
      blocker: { blocked: false, role: 'Production', next: 'Start Cutting' } });
    const cut = o.stages[0].id, cnc = o.stages[1].id;
    for (const id of [cut, cnc]) { await post(admin, `order-stages/${id}/start`, { version: v(id) }); await post(admin, `order-stages/${id}/complete`, { version: v(id), good: 5 }); }
    expect((await order(o.id)).blocker).toEqual({ blocked: true, reason: 'Waiting for QC after CNC machining', role: 'QC', next: 'Inspect CNC machining' });
  });
  it('PD2 at risk: 2 days left and under 80 % done; a vendor past its return date is late', async () => {
    const o = await accepted();
    const soon = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    fake.tables.orders.find((x) => x.id === o.id)!.delivery_date = soon;
    expect((await order(o.id))).toMatchObject({ atRisk: true, daysLeft: 2 });
    const j = await accepted('POI-0001', [{ stageName: 'Heat treatment', type: 'outsourced', vendorId: 'SUP-001' }]); const ht = j.stages[0].id;
    await post(admin, `order-stages/${ht}/send`, { version: v(ht), challanNo: 'JW-5', expectedReturn: '2026-01-05' });
    expect((await order(j.id)).blocker).toMatchObject({ blocked: true, reason: 'Vendor late: Demo Supplier 1 was due back 2026-01-05', role: 'Procurement', next: 'Chase the vendor' });
  });
  it('PD3 waiting on RM: shown on the dashboard with its blocker; in the queue with Start blocked and the reason (15 Dec)', async () => {
    const o = await accepted();
    fake.tables.orders[0].extra = { sim_short: 2 };
    await post(admin, `orders/${o.id}/start`, { mode: 'partial' });
    const list = (await request(app).get('/api/orders').set(admin)).body;
    expect(list.find((x: any) => x.linkedFrom === o.id)).toMatchObject({ waitingOnRm: true, blocker: { blocked: true, role: 'Procurement', reason: 'Waiting for raw material' } });
    const q = (await request(app).get('/api/production-queue').set(admin)).body;
    const linked = list.find((x: any) => x.linkedFrom === o.id).id;
    expect(q.map((r: any) => r.order.id).sort()).toEqual([o.id, linked].sort());
    expect(q.find((r: any) => r.order.id === linked).startBlock).toMatchObject({ code: 'waiting_on_rm', reason: 'Waiting for raw material — Procurement must confirm the RM first.' });
    expect(q.find((r: any) => r.order.id === o.id).startBlock).toBeNull();
    const st = q.find((r: any) => r.order.id === linked).stage;
    expect((await post(admin, `order-stages/${st.id}/start`, { version: st.version })).body.error.code).toBe('waiting_on_rm');
  });
  it('PD4 no bill of material: Start blocked in the queue with the reason; the database refuses the start (15 Dec)', async () => {
    fake.tables.bom_entries.splice(fake.tables.bom_entries.findIndex((b) => b.part_no === 'DEMO-PRD-002'), 1);
    const o = await accepted();
    const q = (await request(app).get('/api/production-queue').set(admin)).body;
    expect(q[0].startBlock).toMatchObject({ code: 'no_bom', reason: 'No bill of material for DEMO-PRD-002 — PPC must add the BOM before production can start.' });
    const r = await post(admin, `order-stages/${o.stages[0].id}/start`, { version: 1 });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatchObject({ code: 'no_bom', message: 'No bill of material for DEMO-PRD-002. Production cannot start until PPC adds the BOM (Product data).' });
    expect((await order(o.id)).stages[0].status).toBe('Pending');
  });
  it('PD5 planner may start a stage without naming an operator (15 Dec: operator optional)', async () => {
    const o = await accepted();
    expect((await post(admin, `order-stages/${o.stages[0].id}/start`, { version: 1, operatorId: null })).status).toBe(204);
    expect((await order(o.id)).stages[0]).toMatchObject({ status: 'In Progress', operatorId: null });
  });
});

describe('production queue', () => {
  it('PQ1 staff see only their own stages; planners see every stage', async () => {
    const o = await accepted();
    expect((await request(app).get('/api/production-queue').set(staff)).body.map((r: any) => r.stage.name)).toEqual(['Cutting']);
    const cut = o.stages[0].id;
    await post(staff, `order-stages/${cut}/start`, { version: v(cut) }); await post(staff, `order-stages/${cut}/complete`, { version: v(cut), good: 5 });
    expect((await request(app).get('/api/production-queue').set(staff)).body).toHaveLength(0);
    expect((await request(app).get('/api/production-queue').set(admin)).body[0]).toMatchObject({ pos: 1, stage: { name: 'CNC machining' }, stageCount: 2 });
    expect((await request(app).get('/api/production-queue').set(qi)).status).toBe(200);
  });
  it('PQ2 order: express first, then due date; planners set their own order and new orders slot in', async () => {
    const a = await accepted('POI-0001', [{ stageName: 'Cutting' }]);                          // due 2026-12-31
    const b = await accepted('POI-0002', [{ stageName: 'Cutting' }], { express: true });     // express
    const ids = async (who = admin) => (await request(app).get('/api/production-queue').set(who)).body.map((r: any) => r.order.id);
    expect(await ids()).toEqual([b.id, a.id]);
    expect((await post(staff, 'production-queue/priority', { orderIds: [a.id, b.id] })).status).toBe(403);
    expect((await post(admin, 'production-queue/priority', { orderIds: [] })).body.error).toMatchObject({ field: 'orderIds', message: 'Nothing to order.' });
    expect((await post(admin, 'production-queue/priority', { orderIds: [a.id, a.id] })).body.error.message).toBe('An order is listed twice.');
    expect((await post(admin, 'production-queue/priority', { orderIds: [a.id, b.id] })).status).toBe(204);
    expect(await ids()).toEqual([a.id, b.id]);
    expect(await ids(staff)).toEqual([a.id, b.id]); // the shop floor sees the planners' order
  });
});
