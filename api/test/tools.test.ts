import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const staff = { Authorization: 'Bearer tok-staff' };
beforeEach(() => { setDbFactory(makeFakeDb().factory); });

describe('tools', () => {
  it('TL1 list with availability and calibration status', async () => {
    const r = (await request(app).get('/api/tools').set(admin)).body;
    expect(r[0]).toMatchObject({ id: 'TL-0001', qty: 3, available: 3, calibration: { overdue: false } });
    expect(r[1].calibration.overdue).toBe(true);
  });
  it('TL2 issue to a person, return, holders shown; cannot return more than held', async () => {
    expect((await request(app).post('/api/tools/TL-0001/issue').set(admin).send({ qty: 2 })).body.error.field).toBe('staffId');
    expect((await request(app).post('/api/tools/TL-0001/issue').set(admin).send({ qty: 2, staffId: 'ST-003' })).status).toBe(204);
    expect((await request(app).post('/api/tools/TL-0001/issue').set(admin).send({ qty: 2, holderName: 'Visitor' })).body.error.code).toBe('tool_short');
    expect((await request(app).get('/api/tools').set(admin)).body[0]).toMatchObject({ out: 2, available: 1, holders: [{ name: 'Demo Staff 3', qty: 2 }] });
    expect((await request(app).post('/api/tools/TL-0001/return').set(admin).send({ qty: 3, staffId: 'ST-003' })).body.error.code).toBe('return_too_much');
    expect((await request(app).post('/api/tools/TL-0001/return').set(admin).send({ qty: 2, staffId: 'ST-003' })).status).toBe(204);
    expect((await request(app).get('/api/tools/TL-0001/history').set(admin)).body.movements).toHaveLength(2);
  });
  it('TL3 overdue calibration blocks issue; recording a calibration fixes it', async () => {
    expect((await request(app).post('/api/tools/TL-0002/issue').set(admin).send({ qty: 1, staffId: 'ST-003' })).body.error.code).toBe('calibration_due');
    expect((await request(app).post('/api/tools/TL-0002/calibration').set(admin).send({ calibratedOn: '2026-12-10', dueOn: '2026-12-01' })).body.error.field).toBe('dueOn');
    expect((await request(app).post('/api/tools/TL-0002/calibration').set(admin).send({ calibratedOn: '2026-12-10', dueOn: '2027-12-10', certificateNo: 'CAL-77' })).status).toBe(201);
    expect((await request(app).post('/api/tools/TL-0002/issue').set(admin).send({ qty: 1, staffId: 'ST-003' })).status).toBe(204);
  });
  it('TL4 add / edit a tool; total cannot go below what is issued; staff cannot', async () => {
    expect((await request(app).post('/api/tools').set(admin).send({ name: 'Bore gauge', qty: 2 })).body.id).toBe('TL-003');
    await request(app).post('/api/tools/TL-0001/issue').set(admin).send({ qty: 2, staffId: 'ST-003' });
    expect((await request(app).put('/api/tools/TL-0001').set(admin).send({ name: 'Vernier', qty: 1, version: 1 })).body.error.field).toBe('qty');
    expect((await request(app).post('/api/tools').set(staff).send({ name: 'x', qty: 1 })).status).toBe(403);
  });
});
