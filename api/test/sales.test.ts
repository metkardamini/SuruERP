import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

// Sale Orders (PO inbox) — 13 Dec second pass. The database functions (create_purchase_order, decide_po_line,
// accept_po_line_checked, mark_po_viewed) are mirrored in fakeDb with the same refusals.
let fake: ReturnType<typeof makeFakeDb>;
const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const staff = { Authorization: 'Bearer tok-staff' };
const qi = { Authorization: 'Bearer tok-qi' };
beforeEach(() => { fake = makeFakeDb(); setDbFactory(fake.factory); });

const po = { poNo: '4500777', customerId: 'CUS-001', poDate: '2026-12-10', dueDate: '2027-01-10', contact: { name: 'Mr Rao', phone: '9822000000', email: '' },
  lines: [{ itemCode: 'IN003910', description: 'Pump shaft', qty: 50, unit: 'Nos', price: '120.5', partialDispatch: true }, { itemCode: 'IN003911', description: 'Bush', qty: '10' }] };
const lineOf = async (id: string) => (await request(app).get('/api/sale-orders').set(admin)).body.flatMap((p: any) => p.lines).find((l: any) => l.id === id);
/** A copy of PO 4500001 arriving as an upload (the PDF reading comes on 19 Dec) — the only way a re-received PO is made. */
const reReceive = async (lines: unknown[]) => (await fake.factory('tok-admin').rpc('create_purchase_order', { p: { poNo: '45-00001', customerId: 'CUS-001', dueDate: '2027-01-15', source: 'uploaded', lines } })).data as string;

describe('PO inbox and PO detail', () => {
  it('SO1 list: POs with their lines in order; existing POs count as opened', async () => {
    const r = await request(app).get('/api/sale-orders').set(admin);
    expect(r.status).toBe(200); expect(r.body[0]).toMatchObject({ id: 'PO-0001', poNo: '4500001', customer: 'Demo Customer 1' });
    expect(r.body[0].lines.map((l: any) => l.itemCode)).toEqual(['DEMO-PRD-001', 'DEMO-PRD-002']);
  });
  it('SO2 add a PO by hand: PO + lines saved together, server IDs, value = qty × price, contact kept, lines pending, shown as New', async () => {
    const r = await request(app).post('/api/sale-orders').set(admin).send(po);
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ poNo: '4500777', customer: 'Demo Customer 1', isReReceived: false, viewed: false, contact: { name: 'Mr Rao' } });
    expect(r.body.lines[0]).toMatchObject({ lineNo: 10, qty: 50, price: 120.5, value: 6025, status: 'pending', deliveryDate: '2027-01-10', partialDispatch: true });
    expect(r.body.lines[1]).toMatchObject({ lineNo: 20, value: null });
    expect(fake.tables.activity_log.at(-1)).toMatchObject({ status: 'po_added' });
  });
  it('SO2b line numbers typed on the form are kept', async () => {
    const r = await request(app).post('/api/sale-orders').set(admin).send({ ...po, lines: [{ lineNo: '1', itemCode: 'A-1', qty: 2, price: '' }, { lineNo: 2, itemCode: 'A-2', qty: 3 }, { lineNo: '', itemCode: 'A-3', qty: '4' }] });
    expect(r.body.lines.map((l: any) => l.lineNo)).toEqual([1, 2, 30]);
    expect(r.body.lines[0]).toMatchObject({ price: null, value: null });
  });
  it('SO3 duplicate PO number refused for the same customer, in any spelling (TC-PO-002, BR-PO-001/003); another customer may use it (15 Dec)', async () => {
    const r = await request(app).post('/api/sale-orders').set(admin).send({ ...po, poNo: '45-00001' });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: 'duplicate_po', field: 'poNo', message: 'PO 45-00001 already exists for Demo Customer 1. If this is an updated/resent version, upload it as a PDF instead — that goes to the Re-received section for review.' });
    expect(fake.tables.purchase_orders).toHaveLength(1);
    fake.tables.customers.push({ ...structuredClone(fake.tables.customers[0]), id: 'CUS-002', name: 'Demo Customer 2' });
    const other = await request(app).post('/api/sale-orders').set(admin).send({ ...po, customerId: 'CUS-002', poNo: '4500001' });
    expect(other.status).toBe(201); expect(other.body.isReReceived).toBe(false);
  });
  it('SO3a PO number free again once every line of the earlier PO was discarded', async () => {
    await request(app).post('/api/po-lines/POI-0001/discard').set(admin).send({ reason: 'Entered twice' });
    await request(app).post('/api/po-lines/POI-0002/discard').set(admin).send({ reason: 'Entered twice' });
    const r = await request(app).post('/api/sale-orders').set(admin).send({ ...po, poNo: '4500001' });
    expect(r.status).toBe(201); expect(r.body.isReReceived).toBe(false);
  });
  it('SO3b re-received PO (uploaded copy) compared line by line with the earlier copy (SCN-022, TC-PO-003)', async () => {
    const id = await reReceive([{ itemCode: 'demo-prd-001', description: 'Demo Product 1', qty: 25, unit: 'Nos', deliveryDate: '2026-12-31' }, { itemCode: 'NEW-77', description: 'New bush', qty: 4 }]);
    const p = (await request(app).get(`/api/sale-orders/${id}`).set(admin)).body;
    expect(p).toMatchObject({ isReReceived: true, reReceivedFromId: 'PO-0001' });
    const d = (await request(app).get(`/api/sale-orders/${id}/diff`).set(admin)).body;
    expect(d.summary).toEqual({ added: 1, removed: 1, changed: 1, same: 0 });
    expect(d.rows.find((x: any) => x.kind === 'changed').changes).toEqual([{ field: 'Quantity', from: '20 Nos', to: '25 Nos' }]);
    expect(d.rows.find((x: any) => x.kind === 'removed').itemCode).toBe('DEMO-PRD-002');
    expect((await request(app).get('/api/sale-orders/PO-0001/diff').set(admin)).status).toBe(404);
  });
  it.each([
    [{ customerId: '' }, 'customerId', 'Select customer, enter PO number and due date.'],
    [{ poNo: '  ' }, 'poNo', 'Select customer, enter PO number and due date.'],
    [{ dueDate: '' }, 'dueDate', 'Select customer, enter PO number and due date.'],
    [{ dueDate: '2026-12-01' }, 'dueDate', 'Due date cannot be before the PO date.'],
    [{ lines: [] }, 'lines', 'Add at least one line item.'],
    [{ lines: [{ itemCode: '', description: 'Shaft', qty: 1 }, { itemCode: 'B', qty: 1 }, { itemCode: ' ', qty: 2 }] }, 'lines', 'Item code is required for line items: 10, 30.'],
    [{ lines: [{ itemCode: 'B', qty: 1 }, { itemCode: '', qty: 1 }] }, 'lines', 'Item code is required for line item: 20.'],
    [{ lines: [{ itemCode: 'A-1', qty: 1 }, { itemCode: 'a 1', qty: 2 }] }, 'lines', 'Item a 1 appears twice on this PO — combine the quantities into one line.'],
    [{ lines: [{ itemCode: 'A', qty: 0 }] }, 'lines', 'Quantity must be more than 0 for line item 10.'],
    [{ lines: [{ lineNo: 5, itemCode: 'A', qty: 1 }, { lineNo: 5, itemCode: 'B', qty: 1 }] }, 'lines', 'Line number 5 is used twice on this PO.'],
    [{ lines: [{ itemCode: 'A', qty: 1, price: -3 }] }, 'lines', 'Price cannot be negative.'],
  ])('SO4 refuses %o', async (patch, field, message) => {
    const r = await request(app).post('/api/sale-orders').set(admin).send({ ...po, ...patch });
    expect(r.status).toBe(400); expect(r.body.error).toMatchObject({ field, message });
    expect(fake.tables.purchase_orders).toHaveLength(1);
  });
  it('SO4b inactive customer refused by the database, Customer field marked', async () => {
    fake.tables.customers[0].active = false;
    const r = await request(app).post('/api/sale-orders').set(admin).send(po);
    expect(r.status).toBe(400); expect(r.body.error).toMatchObject({ field: 'customerId', message: 'Demo Customer 1 is inactive — activate the customer first.' });
  });
  it('SO5 production staff and QC cannot add POs', async () => {
    expect((await request(app).post('/api/sale-orders').set(staff).send(po)).status).toBe(403);
    const r = await request(app).post('/api/sale-orders').set(qi).send(po);
    expect(r.status).toBe(403); expect(fake.tables.purchase_orders).toHaveLength(1);
  });
  it('SO6 contact edited with the version loaded; an old version is refused (409 stale)', async () => {
    const r = await request(app).put('/api/sale-orders/PO-0001/contact').set(admin).send({ name: 'Ms Iyer', phone: '9000000000', version: 1 });
    expect(r.status).toBe(200); expect(r.body.contact).toMatchObject({ name: 'Ms Iyer' });
    const s = await request(app).put('/api/sale-orders/PO-0001/contact').set(admin).send({ name: 'Mr X', version: 1 });
    expect(s.status).toBe(409); expect(s.body.error.code).toBe('stale');
    expect((await request(app).put('/api/sale-orders/PO-0001/contact').set(admin).send({ name: 'Mr X' })).status).toBe(400);
    expect((await request(app).put('/api/sale-orders/PO-0001/contact').set(admin).send({ phone: '12', version: 2 })).body.error.field).toBe('phone');
  });
  it('SO7 PO detail: opening it marks it viewed (no longer New); unknown PO 404', async () => {
    const id = (await request(app).post('/api/sale-orders').set(admin).send(po)).body.id;
    expect((await request(app).get(`/api/sale-orders/${id}`).set(admin)).body.viewed).toBe(false);
    expect((await request(app).post(`/api/sale-orders/${id}/viewed`).set(admin)).status).toBe(204);
    expect((await request(app).get(`/api/sale-orders/${id}`).set(admin)).body.viewed).toBe(true);
    expect((await request(app).get('/api/sale-orders/PO-9999').set(admin)).status).toBe(404);
    expect((await request(app).post(`/api/sale-orders/${id}/viewed`).set(staff)).status).toBe(403);
  });
});

describe('PO line actions', () => {
  it('SL1 acceptance info: FG free for the Product Code', async () => {
    const r = await request(app).get('/api/po-lines/POI-0001/acceptance').set(admin);
    expect(r.body).toMatchObject({ fgAvailable: 30, product: { id: 'PT-0001' }, routing: null, bom: { revision: 'REV.01' } });
  });
  it('SL2 manufacturing while FG is free needs an FG override reason (database refusal passed on)', async () => {
    const r = await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'inhouse', stages: [{ stageName: 'Cutting' }] });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('fg_override_reason');
  });
  it('SL3 FG-only: accept using FG for 20 → order ready for dispatch; the line shows its order; second accept refused (SCN-001)', async () => {
    const r = await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'fg', fgQty: 20, version: 1 });
    expect(r.status).toBe(201); expect(r.body.orderId).toBe('ORD-00001');
    expect(await lineOf('POI-0001')).toMatchObject({ status: 'accepted', orderId: 'ORD-00001', order: { status: 'ready_for_dispatch', fgQty: 20 } });
    expect((await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'fg', fgQty: 20 })).body.error.code).toBe('bad_state');
  });
  it('SL4 FG override reason and acceptance saved together; express kept', async () => {
    const r = await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'inhouse', stages: [{ stageId: 'STG-002', stageName: 'Cutting' }], fgOverrideReason: 'Customer wants a fresh heat', express: true });
    expect(r.status).toBe(201);
    expect(fake.tables.orders[0]).toMatchObject({ express: true, mfg_qty: 20 });
    expect(fake.tables.po_items[0].extra.fg_override_reason).toBe('Customer wants a fresh heat');
  });
  it('SL4b a refused acceptance leaves no FG override reason behind', async () => {
    const r = await request(app).post('/api/po-lines/POI-0001/accept').set(admin).send({ type: 'outsourced', vendorId: 'SUP-001', returnDate: '2026-12-20', rmSupply: 'suru', fgOverrideReason: 'x', fgQty: 99 });
    expect(r.status).toBe(409); expect(fake.tables.po_items[0].extra.fg_override_reason).toBeUndefined();
  });
  it('SL5 discuss, discard (needs a reason), undo', async () => {
    expect((await request(app).post('/api/po-lines/POI-0002/discuss').set(admin).send({ note: '' })).body.error).toMatchObject({ field: 'note', message: 'Enter what needs to be discussed with the customer.' });
    expect((await request(app).post('/api/po-lines/POI-0002/discuss').set(admin).send({ note: 'Price to confirm', version: 1 })).status).toBe(204);
    expect((await request(app).post('/api/po-lines/POI-0002/discard').set(admin).send({})).body.error).toMatchObject({ field: 'reason', message: 'Enter the reason for discarding.' });
    expect((await request(app).post('/api/po-lines/POI-0002/discard').set(admin).send({ reason: 'Duplicate', version: 2 })).status).toBe(204);
    expect(await lineOf('POI-0002')).toMatchObject({ status: 'discarded', discardReason: 'Duplicate', discardedBy: 'Demo Staff 1' });
    expect((await request(app).post('/api/po-lines/POI-0002/restore').set(admin).send({ version: 3 })).status).toBe(204);
    expect(await lineOf('POI-0002')).toMatchObject({ status: 'pending', discardReason: null });
    expect((await request(app).post('/api/po-lines/POI-0002/restore').set(admin)).body.error.code).toBe('bad_state');
  });
  it('SL5b stale: a line changed by someone else since it was loaded is refused (409)', async () => {
    await request(app).post('/api/po-lines/POI-0002/discuss').set(admin).send({ note: 'Price', version: 1 });
    const r = await request(app).post('/api/po-lines/POI-0002/discard').set(admin).send({ reason: 'Late', version: 1 });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('stale');
    const a = await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send({ type: 'inhouse', stages: [{ stageName: 'Cutting' }], version: 1 });
    expect(a.status).toBe(409); expect(a.body.error.code).toBe('stale');
    expect((await lineOf('POI-0002')).status).toBe('discussing');
  });
  it('SL6 production staff and QC cannot act on PO lines', async () => {
    expect((await request(app).post('/api/po-lines/POI-0002/discuss').set(staff).send({ note: 'x' })).status).toBe(403);
    expect((await request(app).post('/api/po-lines/POI-0002/accept').set(qi).send({ type: 'inhouse', stages: [{ stageName: 'Cutting' }] })).status).toBe(403);
    expect((await lineOf('POI-0002')).status).toBe('pending');
  });
  it.each([
    [{ type: 'outsourced', rmSupply: 'suru', returnDate: '2026-12-20' }, 'vendorId', 'Select a vendor.'],
    [{ type: 'outsourced', vendorId: 'SUP-001', rmSupply: 'suru' }, 'returnDate', 'Enter expected return date.'],
    [{ type: 'outsourced', vendorId: 'SUP-001', returnDate: '2026-12-20' }, 'rmSupply', 'Select whether Suru or the vendor supplies the raw material.'],
    [{ type: 'inhouse' }, 'stages', 'Select at least one manufacturing stage.'],
    [{ type: 'inhouse', stages: [{ stageName: 'Plating', type: 'outsourced' }] }, 'stages', 'Select the vendor for outsourced stage Plating.'],
    [{ type: 'x' }, 'type', 'Select In-house or Outsourced.'],
    [{ type: 'inhouse', components: [{ partNo: '', qty: 1 }] }, 'components', 'Enter a component part number.'],
  ])('SL7 acceptance refuses %o', async (body, field, message) => {
    const r = await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send(body);
    expect(r.status).toBe(400); expect(r.body.error).toMatchObject({ field, message });
  });
  it('SL8 outsourced: vendor stage with the expected return date (SCN-004)', async () => {
    const r = await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send({ type: 'outsourced', vendorId: 'SUP-001', returnDate: '2026-12-20', rmSupply: 'vendor' });
    expect(r.status).toBe(201);
    expect(fake.tables.order_stages.find((s) => s.order_id === r.body.orderId)).toMatchObject({ type: 'outsourced', vendor_id: 'SUP-001', expected_return: '2026-12-20', qc_after: true });
  });
  it('SL9 in-house with a stage sent to a vendor (SCN-007 routing stages)', async () => {
    const r = await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send({ type: 'inhouse', stages: [{ stageId: 'STG-002', stageName: 'Cutting' }, { stageName: 'Plating', type: 'outsourced', vendorId: 'SUP-001' }] });
    expect(r.status).toBe(201);
    expect(fake.tables.order_stages.filter((s) => s.order_id === r.body.orderId).map((s) => `${s.stage_name}/${s.type}`)).toEqual(['Cutting/inhouse', 'Plating/outsourced']);
  });
  it('SL10 assembly check: free FG of each component and how many assemblies they cover (SCN-005/006)', async () => {
    const r = await request(app).post('/api/po-lines/POI-0002/assembly-check').set(admin).send({ components: [{ partNo: 'demo-prd-001', qty: 2 }, { partNo: 'NEW-C', qty: 1 }] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ qty: 5, buildable: 0, full: false });
    expect(r.body.components[0]).toMatchObject({ partNo: 'demo-prd-001', known: true, perAssembly: 2, need: 10, free: 30, short: 0, covers: 15 });
    expect(r.body.components[1]).toMatchObject({ known: false, free: 0, short: 5 });
    const one = await request(app).post('/api/po-lines/POI-0002/assembly-check').set(admin).send({ components: [{ partNo: 'DEMO-PRD-001', qty: 2 }] });
    expect(one.body).toMatchObject({ buildable: 5, full: true });
    expect((await request(app).post('/api/po-lines/POI-0002/assembly-check').set(admin).send({ components: [] })).body.error.message).toBe('Add at least one component for the assembly.');
  });
  it('SL11 assembly acceptance: components kept on the order, no stages needed', async () => {
    const r = await request(app).post('/api/po-lines/POI-0002/accept').set(admin).send({ type: 'inhouse', components: [{ partNo: 'DEMO-PRD-001', qty: 2 }] });
    expect(r.status).toBe(201);
    expect(fake.tables.orders[0]).toMatchObject({ part_type: 'assembly', assembly_components: [{ partNo: 'DEMO-PRD-001', qty: 2 }] });
  });
});
