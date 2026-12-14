import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const pur = { Authorization: 'Bearer tok-purchase' };
const staff = { Authorization: 'Bearer tok-staff' };
let fake: ReturnType<typeof makeFakeDb>;
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });
const job = async () => {
  await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send({ type: 'outsourced', vendorId: 'SUP-001', returnDate: '2026-12-20', rmSupply: 'suru' });
  return (await request(app).get('/api/job-work').set(pur)).body[0];
};

describe('job work', () => {
  it('JW1 outsourced acceptance creates a vendor job for Purchase, rate pending', async () => {
    const j = await job();
    expect(j).toMatchObject({ orderId: 'ORD-00001', itemCode: 'DEMO-PRD-002', vendorName: 'Demo Supplier 1', status: 'Pending', jw: {} });
    expect((await request(app).get('/api/job-work').set(staff)).status).toBe(403);
  });
  it('JW2 rate → PO → sent → acknowledged → challan → invoice, in order', async () => {
    const j = await job(); const u = (a: string, b = {}) => request(app).post(`/api/job-work/${j.stageId}/${a}`).set(pur).send(b);
    expect((await u('po')).body.error.code).toBe('no_rate');
    expect((await u('rate', { rate: 0, rateType: 'per_piece' })).status).toBe(400);
    expect((await u('rate', { rate: 12.5, rateType: 'per_piece' })).body).toMatchObject({ rate: 12.5, amount: 12.5 * j.qty });
    expect((await u('ack')).body.error.code).toBe('bad_state');
    expect((await u('po')).body).toMatchObject({ poNo: 'JWPO-001', poStatus: 'generated' });
    expect((await u('sent', { sentTo: 'not-an-email' })).body.error.field).toBe('sentTo');
    expect((await u('sent', { sentTo: 'jobs@vendor.in' })).body.poStatus).toBe('sent');
    expect((await u('ack')).body.poStatus).toBe('acknowledged');
    expect((await u('challan')).body.challanNo).toBe('JWC-001');
    expect((await u('challan')).body.challanNo).toBe('JWC-001');
    expect((await u('invoice', { no: '' })).status).toBe(400);
    expect((await u('invoice', { no: 'VI-77', date: '2026-12-21', amount: 500 })).body.invoice).toMatchObject({ no: 'VI-77', amount: 500 });
  });
  it('JW3 a new rate after the PO re-opens it; vendor cannot change once material is sent', async () => {
    const j = await job(); const u = (a: string, b = {}) => request(app).post(`/api/job-work/${j.stageId}/${a}`).set(pur).send(b);
    await u('rate', { rate: 1000, rateType: 'lump' }); await u('po'); await u('sent');
    expect((await u('rate', { rate: 1200, rateType: 'lump' })).body).toMatchObject({ amount: 1200, poStatus: 'generated', poRevised: true });
    await request(app).post(`/api/order-stages/${j.stageId}/send`).set(admin).send({ challanNo: 'JWC-9', expectedReturn: '2026-12-20', version: fake.tables.order_stages.find((x) => x.id === j.stageId)!.version });
    expect((await u('rate', { vendorId: 'SUP-NOPE', rate: 5, rateType: 'per_piece' })).body.error.code).toBe('bad_state');
  });
});
