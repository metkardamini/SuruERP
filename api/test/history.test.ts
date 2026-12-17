import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const qi = { Authorization: 'Bearer tok-qi' };
let fake: ReturnType<typeof makeFakeDb>;
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });

describe('history', () => {
  it('H1 sale order history: status counts, delivery, completed PO, discarded line', async () => {
    let h = (await request(app).get('/api/history/sale-orders').set(admin)).body;
    expect(h.pos[0]).toMatchObject({ poNo: '4500001', lines: 2, complete: false, counts: { pending: 2 } });
    await request(app).post('/api/po-lines/POI-0002/discard').set(admin).send({ reason: 'Customer revised' });
    await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'fg', fgQty: 20 });
    await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'fg_release', subjectId: 'ORD-00001', passed: 20 });
    const id = (await request(app).post('/api/dispatches').set(admin).send({ lines: [{ orderId: 'ORD-00001', qty: 20 }], invoiceNo: 'INV-9' })).body.id;
    fake.tables.dispatches.find((x) => x.id === id)!.documents = [{ name: 'INV-9.pdf' }]; // needed to confirm (15 Dec)
    await request(app).post(`/api/dispatches/${id}/confirm`).set(admin);
    h = (await request(app).get('/api/history/sale-orders').set(admin)).body;
    expect(h.pos[0]).toMatchObject({ complete: true, counts: { delivered: 1, discarded: 1 } });
    expect(h.pos[0].completedOn).toBeTruthy();
    expect(h.deliveries[0]).toMatchObject({ id, invoiceNo: 'INV-9', lines: [{ orderId: 'ORD-00001', qty: 20 }] });
    expect(h.cancelled[0]).toMatchObject({ type: 'Discarded', ref: '4500001', itemCode: 'DEMO-PRD-002', reason: 'Customer revised' });
  });
  it('H2 cancelled order appears with its reason', async () => {
    await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send({ type: 'inhouse', stages: [{ stageName: 'Cutting' }] });
    const oid = (await request(app).get('/api/orders').set(admin)).body[0].id;
    await request(app).post(`/api/orders/${oid}/cancel`).set(admin).send({ reason: 'Customer withdrew' });
    const h = (await request(app).get('/api/history/sale-orders').set(admin)).body;
    expect(h.cancelled.find((x: any) => x.type === 'Cancelled')).toMatchObject({ ref: oid, reason: 'Customer withdrew' });
  });
  it('H3 inspection history carries the type, part and customer', async () => {
    await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'fg', fgQty: 20 });
    await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'fg_release', subjectId: 'ORD-00001', passed: 18, failed: 2, reason: 'Dent', disposition: 'scrap' });
    const r = (await request(app).get('/api/qc/history').set(admin)).body[0];
    expect(r).toMatchObject({ item: 'DEMO-PRD-001', customer: 'Demo Customer 1', failed: 2, reason: 'Dent' });
  });
});
