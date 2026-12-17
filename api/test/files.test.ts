import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const staff = { Authorization: 'Bearer tok-staff' };
let fake: ReturnType<typeof makeFakeDb>;
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });
const up = (h: Record<string, string>, q: string, body = Buffer.from('%PDF-1.4 test')) => request(app).post(`/api/files?${q}`).set(h).set('Content-Type', 'application/octet-stream').send(body);

describe('files', () => {
  it('FL1 upload stores the file privately and returns a reference; signed link to open it', async () => {
    const r = await up(admin, 'kind=drawing&entity=DEMO-PRD-001&name=KS 101 rev A.pdf');
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ name: 'KS 101 rev A.pdf', type: 'application/pdf', size: 13, uploadedBy: 'Demo Staff 1' });
    expect(r.body.path).toMatch(/^drawing\/DEMO-PRD-001\/\d+-[0-9a-f]{8}-KS_101_rev_A\.pdf$/);
    expect(fake.files.size).toBe(1);
    expect((await request(app).get('/api/files/url').query({ path: r.body.path }).set(staff)).body.url).toContain('https://files.test/erp-files/');
    expect((await request(app).get('/api/files/url').query({ path: 'drawing/x/none.pdf' }).set(admin)).status).toBe(404);
  });
  it('FL2 refuses empty, unknown types, non-image photos and missing fields', async () => {
    expect((await up(admin, 'kind=drawing&entity=X&name=a.pdf', Buffer.alloc(0))).body.error.message).toMatch(/empty/);
    expect((await up(admin, 'kind=drawing&entity=X&name=virus.exe')).body.error.message).toMatch(/not accepted/);
    expect((await up(admin, 'kind=qc-photo&entity=X&name=a.pdf')).body.error.message).toMatch(/Photos must/);
    expect((await up(admin, 'kind=nope&entity=X&name=a.pdf')).status).toBe(400);
    expect((await request(app).post('/api/files?kind=drawing&entity=X&name=a.pdf').send(Buffer.from('x'))).status).toBe(401);
  });
});

describe('signed upload links (the file goes straight to the private bucket)', () => {
  const link = (h: Record<string, string>, b: Record<string, unknown>) => request(app).post('/api/files/upload-url').set(h).send(b);
  it('FL4 the API checks the file and returns a one-use upload link + the reference to keep', async () => {
    const r = await link(admin, { kind: 'drawing', entity: 'DEMO-PRD-001', name: 'KS 101.pdf', size: 2048 });
    expect(r.status).toBe(201);
    expect(r.body.file).toMatchObject({ name: 'KS 101.pdf', type: 'application/pdf', size: 2048, uploadedBy: 'Demo Staff 1' });
    expect(r.body.file.path).toMatch(/^drawing\/DEMO-PRD-001\/\d+-[0-9a-f]{8}-KS_101\.pdf$/);
    expect(r.body.url).toContain('token=');
    expect(fake.files.size).toBe(0);
    expect(fake.putSigned(r.body.token, Buffer.from('%PDF'), 'application/pdf')).toBe(true);
    expect(fake.putSigned(r.body.token, Buffer.from('%PDF'), 'application/pdf')).toBe(false); // one use only
    expect((await request(app).get('/api/files/url').query({ path: r.body.file.path }).set(staff)).body.url).toContain('https://files.test/erp-files/drawing/');
  });
  it('FL5 refuses too large, unknown types, non-image photos and signed-out callers', async () => {
    expect((await link(admin, { kind: 'drawing', entity: 'X', name: 'big.pdf', size: 21 * 1024 * 1024 })).body.error.message).toBe('The file is larger than 20 MB.');
    expect((await link(admin, { kind: 'drawing', entity: 'X', name: 'virus.exe', size: 10 })).body.error).toMatchObject({ field: 'file' });
    expect((await link(admin, { kind: 'qc-photo', entity: 'X', name: 'a.pdf', size: 10 })).body.error.message).toMatch(/Photos must/);
    expect((await link(admin, { kind: 'drawing', entity: 'X', name: 'a.pdf', size: 0 })).body.error.message).toBe('The file is empty.');
    expect((await request(app).post('/api/files/upload-url').send({ kind: 'drawing', entity: 'X', name: 'a.pdf', size: 10 })).status).toBe(401);
  });
});

describe('drawing register', () => {
  it('DW1 register revisions: new revision supersedes the old, product drawing no. follows', async () => {
    const f = (await up(admin, 'kind=drawing&entity=DEMO-PRD-001&name=a.pdf')).body;
    expect((await request(app).post('/api/drawings').set(admin).send({ item: 'NOPE', revision: 'A', drawingNo: 'KS-1', file: f })).body.error.field).toBe('item');
    expect((await request(app).post('/api/drawings').set(admin).send({ item: 'DEMO-PRD-001', revision: 'A', drawingNo: 'KS-101' })).body.error).toMatchObject({ field: 'file', message: 'Upload the drawing file (BR-PROD-005).' });
    expect((await request(app).post('/api/drawings').set(admin).send({ item: 'DEMO-PRD-001', revision: 'A', drawingNo: 'KS-101', file: f })).status).toBe(201);
    expect((await request(app).post('/api/drawings').set(admin).send({ item: 'DEMO-PRD-001', revision: 'a', drawingNo: 'KS-101', file: f })).body.error).toMatchObject({ code: 'duplicate_revision', field: 'revision' });
    expect((await request(app).post('/api/drawings').set(admin).send({ item: 'DEMO-PRD-001', revision: 'B', drawingNo: 'KS-101', notes: 'Chamfer changed', file: { ...f, name: 'b.pdf' } })).status).toBe(201);
    const list = (await request(app).get('/api/drawings?item=DEMO-PRD-001').set(admin)).body;
    expect(list.map((d: any) => [d.revision, d.current])).toEqual([['B', true], ['A', false]]);
    expect(list[1].file.name).toBe('a.pdf');
    expect((await request(app).get('/api/products').set(admin)).body.find((p: any) => p.code === 'DEMO-PRD-001').customerDrawingNo).toBe('KS-101');
  });
  it('DW2 production staff cannot register drawings', async () => {
    const f = (await up(admin, 'kind=drawing&entity=DEMO-PRD-001&name=a.pdf')).body;
    expect((await request(app).post('/api/drawings').set(staff).send({ item: 'DEMO-PRD-001', revision: 'A', drawingNo: 'KS-1', file: f })).status).toBe(403);
  });
});

describe('QC photos', () => {
  it('FL3 photos are kept with the inspection and shown in history', async () => {
    const qi = { Authorization: 'Bearer tok-qi' };
    await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'fg', fgQty: 20 });
    const ph = (await up(qi, 'kind=qc-photo&entity=ORD-00001&name=dent.jpg', Buffer.from([0xff, 0xd8, 0xff]))).body;
    expect((await request(app).post('/api/qc/inspect').set(qi).send({ checkpoint: 'fg_release', subjectId: 'ORD-00001', passed: 19, failed: 1, reason: 'Dent', photos: [ph] })).status).toBe(201);
    expect((await request(app).get('/api/qc/history').set(admin)).body[0].photos[0].name).toBe('dent.jpg');
  });
});

describe('my PIN', () => {
  it('PIN1 change own PIN needs the current PIN and a non-trivial new one', async () => {
    const a = { Authorization: 'Bearer tok-staff' };
    expect((await request(app).post('/api/me/pin').set(a).send({ currentPin: '9999', newPin: '2580' })).body.error.message).toMatch(/current PIN is incorrect/);
    expect((await request(app).post('/api/me/pin').set(a).send({ currentPin: '3333', newPin: '1111' })).body.error.field).toBe('newPin');
    expect((await request(app).post('/api/me/pin').set(a).send({ currentPin: '3333', newPin: '25a0' })).status).toBe(400);
    expect((await request(app).post('/api/me/pin').set(a).send({ currentPin: '3333', newPin: '2580' })).status).toBe(204);
    expect(fake.pins['ST-003']).toBe('2580');
  });
});

describe('customer logo', () => {
  it('LG1 logo saved on the customer, listed with a short-lived link; non-images refused; removable', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const logo = (await request(app).post('/api/files?kind=logo&entity=CUS-001&name=ksb.png').set(admin).set('Content-Type', 'application/octet-stream').send(png)).body;
    const cur = (await request(app).get('/api/customers').set(admin)).body.find((c: any) => c.id === 'CUS-001');
    const body = { ...cur, creditLimit: cur.creditLimit, version: cur.version };
    delete body.id; delete body.logoUrl; body.gst = '27AAACK1234A1Z5'; body.phone = '9876543210';
    expect((await request(app).put('/api/customers/CUS-001').set(admin).send({ ...body, logo: { ...logo, type: 'application/pdf' } })).body.error.field).toBe('logo');
    expect((await request(app).put('/api/customers/CUS-001').set(admin).send({ ...body, logo })).status).toBe(200);
    let c = (await request(app).get('/api/customers').set(staff)).body.find((x: any) => x.id === 'CUS-001');
    expect(c.logo.name).toBe('ksb.png');
    expect(c.logoUrl).toContain('/_fake-storage/file?key=');
    expect((await request(app).put('/api/customers/CUS-001').set(admin).send({ ...body, logo: undefined, version: c.version })).status).toBe(200);
    c = (await request(app).get('/api/customers').set(admin)).body.find((x: any) => x.id === 'CUS-001');
    expect(c.logo.name).toBe('ksb.png');
    expect((await request(app).put('/api/customers/CUS-001').set(admin).send({ ...body, logo: null, version: c.version })).status).toBe(200);
    expect((await request(app).get('/api/customers').set(admin)).body.find((x: any) => x.id === 'CUS-001').logoUrl).toBeNull();
  });
});
