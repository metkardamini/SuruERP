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

// DEMO-PRD-002 × 5: Cutting (no QC) → CNC machining (QC after), both done with 5 good.
async function waitingForQc() {
  await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send({ type: 'inhouse', stages: [{ stageName: 'Cutting' }, { stageName: 'CNC machining', qcAfter: true }] });
  const o = (await request(app).get('/api/orders').set(admin)).body[0];
  const v = (id: string) => fake.tables.order_stages.find((x) => x.id === id)!.version;
  for (const s of o.stages) { await request(app).post(`/api/order-stages/${s.id}/start`).set(admin).send({ version: v(s.id) }); await request(app).post(`/api/order-stages/${s.id}/complete`).set(admin).send({ good: 5, version: v(s.id) }); }
  return o;
}

describe('QC', () => {
  it('QC1 queue lists the stage checkpoint and the inward RM lot', async () => {
    await waitingForQc();
    const q = (await request(app).get('/api/qc/queue').set(qi)).body;
    expect(q.map((x: any) => x.checkpoint).sort()).toEqual(['rm_lot', 'stage']);
    expect(q.find((x: any) => x.checkpoint === 'stage')).toMatchObject({ title: 'After CNC machining', qty: 5, orderId: 'ORD-00001' });
  });
  it('QC2 stage inspection: failed needs a reason; 4 pass / 1 rework → order to final inspection, 1 waiting for rework', async () => {
    const o = await waitingForQc();
    const st = o.stages[1].id;
    expect((await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'stage', subjectId: st, passed: 4, failed: 1 })).body.error.field).toBe('reason');
    expect((await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'stage', subjectId: st, passed: 3, failed: 1, reason: 'x' })).body.error.code).toBe('qty_mismatch');
    expect((await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'stage', subjectId: st, passed: 4, failed: 1, reason: 'Surface finish', disposition: 'rework' })).status).toBe(201);
    const q = (await request(app).get('/api/qc/queue').set(qi)).body;
    expect(q.find((x: any) => x.checkpoint === 'final')).toMatchObject({ subjectId: o.id, qty: 4 });
    expect((await request(app).get('/api/qc/rework').set(qi)).body).toEqual([expect.objectContaining({ orderId: o.id, pending: 1 })]);
  });
  it('QC3 final inspection → ready for dispatch; history shows both', async () => {
    const o = await waitingForQc();
    await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'stage', subjectId: o.stages[1].id, passed: 5 });
    expect((await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'final', subjectId: o.id, passed: 5, bin: 'R1' })).status).toBe(201);
    expect((await request(app).get(`/api/orders/${o.id}`).set(admin)).body.status).toBe('ready_for_dispatch');
    const h = (await request(app).get('/api/qc/history').set(qi)).body;
    expect(h.map((x: any) => x.checkpoint)).toEqual(['Final inspection', 'After CNC machining']);
    expect(h[0]).toMatchObject({ inspector: 'Demo QC 5', result: 'pass' });
  });
  it('QC4 inward lot: accepted + rejected must equal received', async () => {
    expect((await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'rm_lot', subjectId: 'LOT-00001', passed: 90, failed: 5, reason: 'Cracks' })).body.error.code).toBe('qty_mismatch');
    expect((await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'rm_lot', subjectId: 'LOT-00001', passed: 90, failed: 10, reason: 'Cracks' })).status).toBe(201);
  });
  it('QC5 production staff cannot record QC', async () => {
    expect((await request(app).post('/api/qc/inspect').set(staff).send({ checkpoint: 'rm_lot', subjectId: 'LOT-00001', passed: 100 })).status).toBe(403);
  });
  it('QC6 rework decision: rework creates a linked order; scrap needs a reason; not more than waiting', async () => {
    const o = await waitingForQc();
    await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'stage', subjectId: o.stages[1].id, passed: 3, failed: 2, reason: 'Finish', disposition: 'rework' });
    expect((await request(app).post(`/api/qc/rework/${o.id}`).set(qi).send({ qty: 3, action: 'scrap', reason: 'x' })).body.error.code).toBe('qty_mismatch');
    expect((await request(app).post(`/api/qc/rework/${o.id}`).set(qi).send({ qty: 1, action: 'scrap' })).body.error.field).toBe('reason');
    expect((await request(app).post(`/api/qc/rework/${o.id}`).set(qi).send({ qty: 1, action: 'rework' })).body.error.message).toMatch(/stages, or a vendor/);
    const r = await request(app).post(`/api/qc/rework/${o.id}`).set(qi).send({ qty: 1, action: 'rework', stages: [{ stageName: 'Grinding' }] });
    expect(r.status).toBe(201); expect(r.body.reworkOrder).toMatch(/^ORD-/);
    // 15 Dec decision (BR-RWK-004): the rework order takes fresh raw material from the BOM when it starts.
    const rw = (await request(app).get(`/api/orders/${r.body.reworkOrder}`).set(admin)).body;
    expect(rw).toMatchObject({ rmIssued: false, linkedFrom: o.id, mfgQty: 1 });
    expect((await request(app).post(`/api/qc/rework/${o.id}`).set(qi).send({ qty: 1, action: 'scrap', reason: 'Beyond repair' })).status).toBe(201);
    expect((await request(app).get('/api/qc/rework').set(qi)).body).toEqual([]);
  });
});
