import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { convertUnit } from '../src/routes/products.js';
import { makeFakeDb } from './fakeDb.js';

let fake: ReturnType<typeof makeFakeDb>;
const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const staff = { Authorization: 'Bearer tok-staff' };
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });

const prod = { code: 'IN003910', name: 'Pump shaft', material: 'SS316', type: 'single', uom: 'Nos', hsn: '84139120', weight: '2.5', dims: { od: '50', id: '', length: '200', width: '', notes: '' }, aliases: [{ customerId: 'CUS-001', aliasName: 'Shaft A', custDrawingNo: 'KSB-1' }] };
const add = () => request(app).post('/api/products').set(admin).send(prod);

describe('product register', () => {
  it('PM1 list with BOM / routing flags', async () => {
    const r = await request(app).get('/api/products').set(staff);
    expect(r.status).toBe(200); expect(r.body[0]).toMatchObject({ id: 'PT-0001', code: 'DEMO-PRD-001', hasBom: false, hasRouting: false });
  });
  it('PM2 add: server ID, numbers stored as numbers, empty aliases dropped', async () => {
    const r = await add();
    expect(r.status).toBe(201); expect(r.body.id).toMatch(/^PT-/); expect(r.body).toMatchObject({ code: 'IN003910', weight: 2.5, hsn: '84139120' });
    expect(r.body.aliases).toHaveLength(1);
  });
  it('PM3 Product Code is unique however it is typed (spaces, dashes, case, leading zeros)', async () => {
    const r = await request(app).post('/api/products').set(admin).send({ ...prod, code: 'demo prd 001' });
    expect(r.status).toBe(409); expect(r.body.error).toMatchObject({ code: 'duplicate', field: 'code' });
  });
  it.each([[{ code: '' }, 'code'], [{ name: '' }, 'name'], [{ hsn: '12' }, 'hsn'], [{ weight: '-1' }, 'weight']])('PM4 refuses %o', async (patch, field) => {
    const r = await request(app).post('/api/products').set(admin).send({ ...prod, ...patch });
    expect(r.status).toBe(400); expect(r.body.error.field).toBe(field);
  });
  it('PM5 edit with version; code cannot change; stale refused', async () => {
    const r = await request(app).put('/api/products/PT-0001').set(admin).send({ ...prod, code: 'DEMO-PRD-001', name: 'Renamed', version: 1 });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ name: 'Renamed', version: 2 });
    expect((await request(app).put('/api/products/PT-0001').set(admin).send({ ...prod, code: 'OTHER', version: 2 })).body.error.field).toBe('code');
    expect((await request(app).put('/api/products/PT-0001').set(admin).send({ ...prod, code: 'DEMO-PRD-001', version: 1 })).status).toBe(409);
  });
  it('PM6 production staff cannot add products', async () => {
    expect((await request(app).post('/api/products').set(staff).send(prod)).status).toBe(403);
  });
  it('PM7 product page data includes stock by Product Code', async () => {
    const r = await request(app).get('/api/products/PT-0001').set(admin);
    expect(r.body).toMatchObject({ bom: null, routings: [], stock: { fg: { onHand: 40, available: 30 } } });
  });
});

const bom = { description: 'Pump shaft from SS316 round', partType: 'single', baseMaterial: 'SS316', wastagePct: '15', materials: [{ stockItemId: 'STK-0001', qtyPerPiece: 800, unit: 'grams' }], consumables: [{ name: 'Coolant', qty: 0.1, unit: 'L' }] };
describe('bill of material', () => {
  it('BM1 first save creates REV.01; grams converted to the stock unit (kg)', async () => {
    const r = await request(app).put('/api/products/PT-0001/bom').set(admin).send(bom);
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ revision: 'REV.01', wastagePct: 15 });
    expect(r.body.materials[0]).toMatchObject({ stockItemId: 'STK-0001', partNo: 'RM-SS316-RND-40', qtyPerPiece: 0.8, unit: 'kg', type: 'SS316' });
    expect((await request(app).get('/api/products').set(admin)).body[0].hasBom).toBe(true);
  });
  it('BM2 editing makes REV.02 and keeps the old one in history', async () => {
    const a = await request(app).put('/api/products/PT-0001/bom').set(admin).send(bom);
    const r = await request(app).put('/api/products/PT-0001/bom').set(admin).send({ ...bom, wastagePct: 10, version: a.body.version });
    expect(r.body).toMatchObject({ revision: 'REV.02', wastagePct: 10 }); expect(r.body.history[0]).toMatchObject({ revision: 'REV.01', wastagePct: 15 });
  });
  it('BM3 a single part needs a raw material; an assembly needs components that exist', async () => {
    expect((await request(app).put('/api/products/PT-0001/bom').set(admin).send({ ...bom, materials: [] })).body.error.message).toMatch(/raw material/);
    expect((await request(app).put('/api/products/PT-0001/bom').set(admin).send({ ...bom, partType: 'assembly', components: [] })).body.error.message).toMatch(/component/);
    expect((await request(app).put('/api/products/PT-0001/bom').set(admin).send({ ...bom, partType: 'assembly', components: [{ partNo: 'NOPE', qty: 1 }] })).body.error.message).toMatch(/not in the Product master/);
    const ok = await request(app).put('/api/products/PT-0001/bom').set(admin).send({ ...bom, partType: 'assembly', components: [{ partNo: 'demo-prd-002', qty: 2 }] });
    expect(ok.status).toBe(201); expect(ok.body.materials).toEqual([]);
  });
  it('BM4 unit that cannot be converted is refused', async () => {
    const r = await request(app).put('/api/products/PT-0001/bom').set(admin).send({ ...bom, materials: [{ stockItemId: 'STK-0001', qtyPerPiece: 2, unit: 'mm' }] });
    expect(r.status).toBe(400); expect(r.body.error.message).toMatch(/stocked in kg/);
  });
  it('BM5 outsourced route needs who supplies RM', async () => {
    expect((await request(app).put('/api/products/PT-0001/bom').set(admin).send({ ...bom, route: 'outsourced' })).body.error.field).toBe('rmSupply');
  });
  it('BM6 a BOM in use by an order needs confirmation for a new revision', async () => {
    const a = await request(app).put('/api/products/PT-0001/bom').set(admin).send(bom);
    fake.tables.bom_entries[0].extra = { lockedByOrder: 'ORD-00001' };
    const r = await request(app).put('/api/products/PT-0001/bom').set(admin).send({ ...bom, version: a.body.version });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('bom_locked');
    expect((await request(app).put('/api/products/PT-0001/bom').set(admin).send({ ...bom, version: a.body.version, confirmNewRevision: true })).body.revision).toBe('REV.02');
  });
  it('BM7 where used finds products by raw material', async () => {
    await request(app).put('/api/products/PT-0001/bom').set(admin).send(bom);
    expect((await request(app).get('/api/products/-/where-used?q=ss316').set(admin)).body).toEqual([{ code: 'DEMO-PRD-001', name: 'Demo Product 1', uses: '0.8 kg SS316' }]);
  });
  it('BM8 unit conversion table', () => {
    expect(convertUnit(250, 'grams', 'kg')).toBe(0.25); expect(convertUnit(1.5, 'm', 'mm')).toBe(1500); expect(convertUnit(1, 'kg', 'Nos')).toBeNull();
  });
});

const rtg = { stages: [{ stageId: 'STG-002', stageName: 'Cutting', type: 'inhouse', estimatedDays: 1, hasQCAfter: false }, { stageName: 'Heat treatment', type: 'outsourced', vendorId: 'SUP-001', estimatedDays: 3, hasQCAfter: true }], notes: 'First article' };
describe('routing', () => {
  it('RT1 first routing is V1 active; product shows it', async () => {
    const r = await request(app).post('/api/products/PT-0001/routings').set(admin).send(rtg);
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ routeVersion: 1, status: 'active', totalDays: 4 });
    expect((await request(app).get('/api/products').set(admin)).body[0].hasRouting).toBe(true);
  });
  it('RT2 outsourced stage needs a vendor; at least one stage', async () => {
    expect((await request(app).post('/api/products/PT-0001/routings').set(admin).send({ stages: [{ stageName: 'Plating', type: 'outsourced' }] })).body.error.message).toMatch(/vendor/);
    expect((await request(app).post('/api/products/PT-0001/routings').set(admin).send({ stages: [] })).status).toBe(400);
  });
  it('RT3 edit active; lock; locked cannot be edited; new version supersedes', async () => {
    const a = await request(app).post('/api/products/PT-0001/routings').set(admin).send(rtg);
    const e = await request(app).put(`/api/routings/${a.body.id}`).set(admin).send({ ...rtg, notes: 'Changed', version: a.body.version });
    expect(e.body.notes).toBe('Changed');
    const l = await request(app).post(`/api/routings/${a.body.id}/lock`).set(admin).send({ version: e.body.version });
    expect(l.body).toMatchObject({ status: 'locked', lockedBy: 'Demo Staff 1' });
    expect((await request(app).put(`/api/routings/${a.body.id}`).set(admin).send({ ...rtg, version: l.body.version })).body.error.message).toMatch(/locked/);
    const v2 = await request(app).post('/api/products/PT-0001/routings').set(admin).send(rtg);
    expect(v2.body.routeVersion).toBe(2);
    const d = await request(app).get('/api/products/PT-0001').set(admin);
    expect(d.body.routings.map((x: any) => `${x.routeVersion}:${x.status}`)).toEqual(['2:active', '1:locked']);
    const v3 = await request(app).post('/api/products/PT-0001/routings').set(admin).send(rtg);
    expect((await request(app).get('/api/products/PT-0001').set(admin)).body.routings.map((x: any) => x.status)).toEqual(['active', 'superseded', 'locked']);
    expect(v3.body.routeVersion).toBe(3);
  });
  it('RT4 RM stock list for the BOM picker', async () => {
    expect((await request(app).get('/api/rm-stock').set(admin)).body[0]).toMatchObject({ id: 'STK-0002', code: 'RM-EN8-RND-25', uom: 'kg', size: '25 mm' });
  });
});
