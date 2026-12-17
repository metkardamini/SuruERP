import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

// Product data (12 Dec, migration 020): product + first drawing, BOM revisions, routing versions — each save is one
// database step with the database's own refusals.
let fake: ReturnType<typeof makeFakeDb>;
const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const staff = { Authorization: 'Bearer tok-staff' };
const pm = { Authorization: 'Bearer tok-pm' };
beforeEach(() => {
  fake = makeFakeDb(); setDbFactory(fake.factory);
  fake.tables.bom_entries.length = 0; // these tests create the first BOM themselves
  // A Production Manager: has Product data, but BR-BOM-001 keeps BOMs to Admin and PPC.
  fake.tables.staff.push({ id: 'ST-020', name: 'Demo PM', role: 'prodmgr', stages: [], active: true, token: 'tok-pm', version: 1 });
  fake.tables.role_permissions.push({ role: 'prodmgr', area: 'productdata', allowed: true });
});

const file = { path: 'drawing/IN003910/1-abc-KSB.pdf', name: 'KSB.pdf', size: 10, type: 'application/pdf', uploadedAt: '2026-12-12T05:00:00Z', uploadedBy: 'Demo Staff 1' };
const prod = { code: 'IN003910', name: 'Pump shaft', material: 'SS316', type: 'single', uom: 'Nos', hsn: '84139120', weight: '2.5', dims: { od: '50', id: '', length: '200', width: '', notes: '' },
  aliases: [{ customerId: 'CUS-001', aliasName: 'Shaft A', custDrawingNo: 'KSB-1' }, { customerId: '', aliasName: '', custDrawingNo: '' }],
  drawing: { type: 'customer', drawingNo: 'KSB-DWG-1', revision: 'A', file } };
const add = (body: Record<string, unknown> = prod, h = admin) => request(app).post('/api/products').set(h).send(body);

describe('product register', () => {
  it('PM1 list with BOM / routing flags', async () => {
    const r = await request(app).get('/api/products').set(staff);
    expect(r.status).toBe(200); expect(r.body[0]).toMatchObject({ id: 'PT-0001', code: 'DEMO-PRD-001', hasBom: false, hasRouting: false });
  });
  it('PM2 add: server ID, numbers as numbers, empty aliases dropped, the drawing goes into the register in the same step', async () => {
    const r = await add();
    expect(r.status).toBe(201); expect(r.body.id).toMatch(/^PT-/);
    expect(r.body).toMatchObject({ code: 'IN003910', weight: 2.5, hsn: '84139120', customerDrawingNo: 'KSB-DWG-1' });
    expect(r.body.aliases).toHaveLength(1);
    const d = (await request(app).get('/api/drawings?item=IN003910').set(admin)).body;
    expect(d).toHaveLength(1); expect(d[0]).toMatchObject({ revision: 'A', customerRef: 'KSB-DWG-1', current: true, file: { name: 'KSB.pdf' } });
  });
  it('PM3 Product Code is unique however it is typed (spaces, dashes, case, leading zeros) — nothing is saved', async () => {
    for (const code of ['demo prd 001', 'DEMO_PRD-001', ' Demo-Prd-001 ']) {
      const r = await add({ ...prod, code });
      expect(r.status).toBe(409); expect(r.body.error).toMatchObject({ code: 'duplicate_code', field: 'code' });
      expect(r.body.error.message).toMatch(/already exists \(DEMO-PRD-001\)/);
    }
    await add({ ...prod, code: '058221' });
    expect((await add({ ...prod, code: '58221' })).body.error.code).toBe('duplicate_code'); // BR-CODE-001: leading zeros
    expect(fake.tables.products).toHaveLength(3); expect(fake.tables.drawings).toHaveLength(1);
  });
  it('PM4 a new product needs its drawing (BR-PROD-004)', async () => {
    const r = await add({ ...prod, drawing: undefined });
    expect(r.status).toBe(400); expect(r.body.error).toMatchObject({ field: 'drawing', message: 'Drawing upload is mandatory for new products (BR-PROD-004).' });
    expect((await add({ ...prod, drawing: { type: 'customer', drawingNo: 'X' } })).body.error.field).toBe('drawing');
  });
  it.each([[{ code: '' }, 'code', 'Product code is required.'], [{ name: '' }, 'name', 'Product name is required.'], [{ hsn: '12' }, 'hsn', 'HSN code should be 4 to 8 digits, numbers only.'],
    [{ hsn: '84AB' }, 'hsn', 'HSN code should be 4 to 8 digits, numbers only.'], [{ weight: '-1' }, 'weight', 'Enter a number of zero or more.'], [{ type: 'kit' }, 'type', undefined]])('PM5 refuses %o', async (patch, field, msg) => {
    const r = await add({ ...prod, ...patch });
    expect(r.status).toBe(400); expect(r.body.error.field).toBe(field);
    if (msg) expect(r.body.error.message).toBe(msg);
  });
  it('PM6 edit with version; code cannot change; stale refused', async () => {
    const r = await request(app).put('/api/products/PT-0001').set(admin).send({ ...prod, code: 'DEMO-PRD-001', name: 'Renamed', version: 1 });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ name: 'Renamed', version: 2 });
    expect((await request(app).put('/api/products/PT-0001').set(admin).send({ ...prod, code: 'OTHER', version: 2 })).body.error.field).toBe('code');
    const stale = await request(app).put('/api/products/PT-0001').set(admin).send({ ...prod, code: 'DEMO-PRD-001', version: 1 });
    expect(stale.status).toBe(409); expect(stale.body.error.code).toBe('stale');
  });
  it('PM7 production staff cannot add or change products', async () => {
    expect((await add(prod, staff)).status).toBe(403);
    expect((await request(app).put('/api/products/PT-0001').set(staff).send({ ...prod, code: 'DEMO-PRD-001', version: 1 })).status).toBe(403);
  });
  it('PM8 product page data includes stock by Product Code', async () => {
    const r = await request(app).get('/api/products/PT-0001').set(admin);
    expect(r.body).toMatchObject({ bom: null, routings: [], stock: { fg: { onHand: 40, available: 30 } } });
    expect((await request(app).get('/api/products/PT-9999').set(admin)).status).toBe(404);
  });
});

const bom = { description: 'Pump shaft from SS316 round', partType: 'single', baseMaterial: 'SS316', wastagePct: '15', materials: [{ stockItemId: 'STK-0001', qtyPerPiece: 800, unit: 'grams' }], consumables: [{ name: 'Coolant', qty: 0.1, unit: 'L' }] };
const putBom = (body: Record<string, unknown>, h = admin, id = 'PT-0001') => request(app).put(`/api/products/${id}/bom`).set(h).send(body);
describe('bill of material', () => {
  it('BM1 first save creates REV.01; grams converted to the stock unit (kg); product shows a BOM', async () => {
    const r = await putBom(bom);
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ revision: 'REV.01', wastagePct: 15 });
    expect(r.body.materials[0]).toMatchObject({ stockItemId: 'STK-0001', partNo: 'RM-SS316-RND-40', qtyPerPiece: 0.8, unit: 'kg', type: 'SS316' });
    expect((await request(app).get('/api/products').set(admin)).body[0].hasBom).toBe(true);
  });
  it('BM2 editing makes REV.02 and keeps the old one in history', async () => {
    const a = await putBom(bom);
    const r = await putBom({ ...bom, wastagePct: 10, version: a.body.version });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ revision: 'REV.02', wastagePct: 10 });
    expect(r.body.history[0]).toMatchObject({ revision: 'REV.01', wastagePct: 15, savedBy: 'Demo Staff 1' });
  });
  it('BM3 a single part needs a raw material; an assembly needs components that exist and are not itself', async () => {
    expect((await putBom({ ...bom, materials: [] })).body.error).toMatchObject({ field: 'materials', message: 'Add at least one raw material to the BOM.' });
    expect((await putBom({ ...bom, partType: 'assembly', components: [] })).body.error.message).toBe('Add at least one component for the assembly BOM.');
    expect((await putBom({ ...bom, partType: 'assembly', components: [{ partNo: 'NOPE', qty: 1 }] })).body.error).toMatchObject({ field: 'components', message: 'Component NOPE is not in the Product master. Add it as a product first.' });
    expect((await putBom({ ...bom, partType: 'assembly', components: [{ partNo: 'demo prd 001', qty: 1 }] })).body.error.message).toBe('An assembly cannot list itself as a component.');
    expect((await putBom({ ...bom, partType: 'assembly', components: [{ partNo: 'DEMO-PRD-002', qty: 1.5 }] })).body.error.message).toBe('Component quantity must be a whole number above 0.');
    const ok = await putBom({ ...bom, partType: 'assembly', components: [{ partNo: 'demo-prd-002', qty: 2 }] });
    expect(ok.status).toBe(201); expect(ok.body.materials).toEqual([]); expect(ok.body.components).toEqual([{ partNo: 'demo-prd-002', qty: 2 }]);
  });
  it('BM4 a unit that cannot be converted is refused with the plain message', async () => {
    const r = await putBom({ ...bom, materials: [{ stockItemId: 'STK-0001', qtyPerPiece: 2, unit: 'mm' }] });
    expect(r.status).toBe(400); expect(r.body.error).toMatchObject({ code: 'unit_mismatch', field: 'materials' });
    expect(r.body.error.message).toMatch(/stocked in kg; "mm" can't be converted/);
  });
  it.each([[{ description: '' }, 'description', 'Description is required.'], [{ wastagePct: 120 }, 'wastagePct', 'Wastage must be between 0 and 100%.'],
    [{ route: 'outsourced' }, 'rmSupply', 'Select whether Suru or the vendor supplies the raw material.'],
    [{ materials: [{ stockItemId: 'STK-0001', qtyPerPiece: 0, unit: 'kg' }] }, 'materials', 'Qty per piece must be greater than 0.'],
    [{ materials: [{ stockItemId: 'STK-9', qtyPerPiece: 1, unit: 'kg' }] }, 'materials', 'Raw material STK-9 is not in RM stock.']])('BM5 refuses %o', async (patch, field, msg) => {
    const r = await putBom({ ...bom, ...patch });
    expect(r.status).toBe(400); expect(r.body.error).toMatchObject({ field, message: msg });
  });
  it('BM6 a BOM in use by an order needs confirmation for a new revision; history remembers the order', async () => {
    const a = await putBom(bom);
    fake.tables.bom_entries[0].extra = { lockedByOrder: 'ORD-00001' };
    const r = await putBom({ ...bom, version: a.body.version });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('bom_locked'); expect(r.body.error.message).toMatch(/ORD-00001/);
    const ok = await putBom({ ...bom, version: a.body.version, confirmNewRevision: true });
    expect(ok.body).toMatchObject({ revision: 'REV.02', lockedByOrder: null }); expect(ok.body.history[0].lockedByOrder).toBe('ORD-00001');
  });
  it('BM7 stale BOM save refused', async () => {
    const a = await putBom(bom);
    await putBom({ ...bom, wastagePct: 5, version: a.body.version });
    const r = await putBom({ ...bom, wastagePct: 7, version: a.body.version });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('stale');
  });
  it('BM8 only Admin and PPC create or change a BOM (BR-BOM-001): Production Manager and staff are refused', async () => {
    const r = await putBom(bom, pm);
    expect(r.status).toBe(403); expect(r.body.error.message).toBe('Only Admin and PPC can create or change a BOM (BR-BOM-001).');
    expect((await putBom(bom, staff)).status).toBe(403);
    expect(fake.tables.bom_entries).toHaveLength(0);
    expect((await request(app).get('/api/products/PT-0001').set(pm)).status).toBe(200); // can still see it
    fake.tables.staff.push({ id: 'ST-021', name: 'Demo PPC', role: 'ppc', stages: [], active: true, token: 'tok-ppc', version: 1 });
    fake.tables.role_permissions.push({ role: 'ppc', area: 'productdata', allowed: true });
    const ppc = await putBom(bom, { Authorization: 'Bearer tok-ppc' });
    expect(ppc.status).toBe(201); expect(ppc.body.revision).toBe('REV.01'); // TC-BOM-001: PPC creates the BOM
  });
  it('BM9 where used finds products by raw material and by component', async () => {
    await putBom(bom);
    await putBom({ ...bom, partType: 'assembly', components: [{ partNo: 'DEMO-PRD-001', qty: 2 }] }, admin, 'PT-0002');
    expect((await request(app).get('/api/products/-/where-used?q=ss316').set(admin)).body).toEqual([{ code: 'DEMO-PRD-001', name: 'Demo Product 1', uses: '0.8 kg SS316' }]);
    expect((await request(app).get('/api/products/-/where-used?q=demo-prd-001').set(admin)).body[0]).toMatchObject({ code: 'DEMO-PRD-002', uses: '2 × DEMO-PRD-001' });
  });
});

const rtg = { stages: [{ stageId: 'STG-002', stageName: 'Cutting', type: 'inhouse', estimatedDays: 1, hasQCAfter: false }, { stageName: 'Heat treatment', type: 'outsourced', vendorId: 'SUP-001', estimatedDays: 3, hasQCAfter: true }], notes: 'First article' };
const newVersion = (h = admin, body: Record<string, unknown> = rtg) => request(app).post('/api/products/PT-0001/routings').set(h).send(body);
const statuses = async () => (await request(app).get('/api/products/PT-0001').set(admin)).body.routings.map((x: any) => `${x.routeVersion}:${x.status}`);
describe('routing', () => {
  it('RT1 first routing is V1 active; product shows it', async () => {
    const r = await newVersion();
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ routeVersion: 1, status: 'active', totalDays: 4 });
    expect(r.body.stages[1]).toMatchObject({ stageName: 'Heat treatment', vendorId: 'SUP-001', hasQCAfter: true });
    expect((await request(app).get('/api/products').set(admin)).body[0].hasRouting).toBe(true);
  });
  it('RT2 outsourced stage needs a known vendor; at least one stage', async () => {
    expect((await newVersion(admin, { stages: [{ stageName: 'Plating', type: 'outsourced' }] })).body.error).toMatchObject({ field: 'stages', message: 'Please select a vendor for outsourced stage: Plating.' });
    expect((await newVersion(admin, { stages: [{ stageName: 'Plating', type: 'outsourced', vendorId: 'SUP-999' }] })).body.error.message).toBe('The vendor chosen for Plating is not in Vendor management.');
    expect((await newVersion(admin, { stages: [] })).body.error.message).toBe('Add at least one stage.');
    expect(fake.tables.routings).toHaveLength(0);
  });
  it('RT3 edit active; stale refused; lock; locked cannot be edited; new versions keep history', async () => {
    const a = await newVersion();
    const e = await request(app).put(`/api/routings/${a.body.id}`).set(admin).send({ ...rtg, notes: 'Changed', version: a.body.version });
    expect(e.body.notes).toBe('Changed');
    const stale = await request(app).put(`/api/routings/${a.body.id}`).set(admin).send({ ...rtg, version: a.body.version });
    expect(stale.status).toBe(409); expect(stale.body.error.code).toBe('stale');
    const l = await request(app).post(`/api/routings/${a.body.id}/lock`).set(admin).send({ version: e.body.version });
    expect(l.body).toMatchObject({ status: 'locked', lockedBy: 'Demo Staff 1' });
    const le = await request(app).put(`/api/routings/${a.body.id}`).set(admin).send({ ...rtg, version: l.body.version });
    expect(le.status).toBe(409); expect(le.body.error.message).toBe('This routing is locked and cannot be edited — create a new version instead.');
    expect((await newVersion()).body.routeVersion).toBe(2);
    expect(await statuses()).toEqual(['2:active', '1:locked']);
    expect((await newVersion()).body.routeVersion).toBe(3);
    expect(await statuses()).toEqual(['3:active', '2:superseded', '1:locked']);
  });
  it('RT4 a routing locked by an order (PO acceptance) shows as locked and cannot be edited (BR-RTG-006/007)', async () => {
    const a = await newVersion();
    Object.assign(fake.tables.routings[0], { locked_at: '2026-12-12T06:00:00Z', locked_by: 'Demo Staff 1' }); // what accept_po_line does
    expect(await statuses()).toEqual(['1:locked']);
    expect((await request(app).put(`/api/routings/${a.body.id}`).set(admin).send({ ...rtg, version: a.body.version })).status).toBe(409);
    expect((await request(app).post(`/api/routings/${a.body.id}/lock`).set(admin).send({ version: a.body.version })).body.error.code).toBe('locked');
    await newVersion();
    expect(await statuses()).toEqual(['2:active', '1:locked']);
  });
  it('RT5 Production Manager may keep routings; QC / production staff may not', async () => {
    expect((await newVersion(pm)).status).toBe(201);
    expect((await newVersion(staff)).status).toBe(403);
  });
  it('RT6 RM stock list for the BOM picker', async () => {
    expect((await request(app).get('/api/rm-stock').set(admin)).body[0]).toMatchObject({ id: 'STK-0002', code: 'RM-EN8-RND-25', uom: 'kg', size: '25 mm' });
  });
});
