import { Router } from 'express';
import { z } from 'zod';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { normCode } from '../lib/validate.js';
import { parse } from './admin.js';

// Raw material: RM items (rm_stock), stock = sum of the movement ledger (rm_movements, by lot), RM orders
// (procurement), GRN lots (inward). Stock only ever changes through database business functions
// (adjust, issue, return, GRN + inspection), so the ledger and the lot balances always agree.

type Db = ReturnType<typeof ctx>['db'];
type Row = Record<string, any>;
const blank = z.string().trim().optional().default('');
const optNum = z.union([z.coerce.number().min(0), z.literal(''), z.null()]).optional().transform((v) => (v === '' || v == null ? null : Number(v)));
const optDate = z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal(''), z.null()]).optional().transform((v) => v || null);
const rpc = async (db: Db, fn: string, args: Record<string, unknown>) => {
  const r = await db.rpc(fn, args);
  if (r.error) throw fromDb(r.error, 'raw material');
  return r.data;
};
const one = (r: { data: unknown }) => ((r.data as Row[] | null) ?? [])[0];

/** Refuses unless the signed-in person has the permission area (database can()). */
async function needArea(db: Db, area: string, what: string) {
  const r = await db.rpc('can', { p_area: area });
  if (r.error) throw fromDb(r.error, what);
  if (r.data !== true) throw new ApiError(403, 'forbidden', `You do not have permission to change ${what}.`);
}

// ── RM items ────────────────────────────────────────────────────────────────────────────────────
export const rmItemRoutes = Router();
const toItem = (s: Row, bal?: Row) => ({
  id: s.id, code: s.part_no, name: s.name ?? '', material: s.material ?? '', grade: s.grade ?? '', shape: s.shape ?? '', size: s.size ?? '', sizeUnit: s.size_unit ?? 'mm',
  standard: s.standard ?? '', hsn: s.hsn ?? '', uom: s.uom ?? 'kg', lengthPerKg: s.length_per_kg, minQty: s.min_qty, maxQty: s.max_qty, location: s.location ?? '', rack: s.rack ?? '',
  supplier: s.supplier ?? '', rate: s.rate, needsTesting: !!s.needs_testing, version: s.version,
  onHand: Number(bal?.on_hand ?? 0), belowMin: !!bal?.below_min,
});
rmItemRoutes.get('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [s, b] = await Promise.all([db.from('rm_stock').select('*').order('part_no'), db.from('rm_stock_balance').select('rm_stock_id,on_hand,below_min')]);
    if (s.error) throw fromDb(s.error, 'raw material');
    const bal = new Map(((b.data as Row[]) ?? []).map((x) => [x.rm_stock_id, x]));
    res.json((s.data as Row[]).map((x) => toItem(x, bal.get(x.id))));
  } catch (e) { next(e); }
});
const ItemInput = z.object({
  code: z.string().trim().min(1, 'RM code is required.'), name: z.string().trim().min(1, 'Name is required.'), material: blank, grade: blank, shape: blank,
  size: blank, sizeUnit: z.string().trim().optional().default('mm'), standard: blank,
  hsn: z.string().trim().optional().default('').refine((v) => !v || /^[0-9]{4,8}$/.test(v), 'HSN code must be 4 to 8 digits.'),
  uom: z.enum(['kg', 'm', 'mm', 'Nos', 'L'], { message: 'Choose the stock unit.' }), lengthPerKg: optNum, minQty: optNum, maxQty: optNum,
  location: blank, rack: blank, supplier: blank, rate: optNum, needsTesting: z.boolean().optional().default(false),
}).refine((x) => x.minQty == null || x.maxQty == null || x.maxQty >= x.minQty, { message: 'Maximum cannot be below the minimum.', path: ['maxQty'] });
type ItemIn = z.infer<typeof ItemInput>;
const itemCols = (x: ItemIn) => ({
  name: x.name, material: x.material || null, grade: x.grade || null, shape: x.shape || null, size: x.size || null, size_unit: x.sizeUnit, standard: x.standard || null,
  hsn: x.hsn || null, uom: x.uom, length_per_kg: x.lengthPerKg, min_qty: x.minQty, max_qty: x.maxQty, location: x.location || null, rack: x.rack || null,
  supplier: x.supplier || null, rate: x.rate, needs_testing: x.needsTesting,
});
rmItemRoutes.post('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const x = parse(ItemInput, req.body);
    await needArea(db, 'rminv', 'RM items');
    const all = await db.from('rm_stock').select('id,part_no');
    if (all.error) throw fromDb(all.error, 'raw material');
    const dup = (all.data as Row[]).find((s) => normCode(s.part_no) === normCode(x.code));
    if (dup) throw Object.assign(new ApiError(409, 'duplicate', `RM code ${x.code} already exists (${dup.part_no}).`), { field: 'code' });
    const id = await rpc(db, 'next_id', { p_prefix: 'STK' });
    const r = await db.from('rm_stock').insert({ id, part_no: x.code, ...itemCols(x) }).select('*');
    if (r.error) throw fromDb(r.error, 'raw material');
    const opening = Number((req.body as Row)?.openingQty ?? 0);
    if (opening > 0) await rpc(db, 'adjust_rm_stock', { p_rm_stock_id: id, p_qty: opening, p_reason: 'Opening stock', p_lot_id: null, p_scrap: false });
    res.status(201).json(toItem(one(r), { on_hand: opening }));
  } catch (e) { next(e); }
});
// Bulk import (opening stock, go-live): every row is checked first; nothing is created unless all rows are valid.
rmItemRoutes.post('/-/import', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    await needArea(db, 'rminv', 'RM items');
    const rows = z.array(z.record(z.string(), z.unknown())).min(1, 'The file has no rows.').max(1000, 'Import at most 1000 rows at a time.').parse((req.body as Row)?.rows ?? []);
    const all = await db.from('rm_stock').select('id,part_no');
    if (all.error) throw fromDb(all.error, 'raw material');
    const existing = new Set((all.data as Row[]).map((x) => normCode(x.part_no)));
    const seen = new Set<string>();
    const ok: { item: ItemIn; opening: number }[] = []; const errors: { row: number; code: string; message: string }[] = [];
    rows.forEach((r, i) => {
      const clean = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]).filter(([, v]) => v !== '' && v != null));
      const p = ItemInput.safeParse(clean);
      const code = String(clean.code ?? '');
      if (!p.success) { errors.push({ row: i + 2, code, message: p.error.issues.map((x) => (x.code === 'invalid_type' && clean[String(x.path[0])] === undefined ? `${String(x.path[0])} is required` : `${x.path.join('.') || 'row'}: ${x.message}`)).join('; ') }); return; }
      const k = normCode(p.data.code);
      if (existing.has(k)) { errors.push({ row: i + 2, code, message: 'Already in RM inventory.' }); return; }
      if (seen.has(k)) { errors.push({ row: i + 2, code, message: 'Appears twice in the file.' }); return; }
      const opening = clean.openingQty == null ? 0 : Number(clean.openingQty);
      if (!Number.isFinite(opening) || opening < 0) { errors.push({ row: i + 2, code, message: 'openingQty must be a number, 0 or more.' }); return; }
      seen.add(k); ok.push({ item: p.data, opening });
    });
    if ((req.body as Row)?.dryRun) { res.json({ valid: ok.length, errors }); return; }
    if (errors.length) { res.status(400).json({ valid: ok.length, errors, error: errors.length ? { code: 'invalid', message: `${errors.length} row${errors.length > 1 ? 's have' : ' has'} problems — nothing was imported.` } : undefined }); return; }
    const created: string[] = [];
    for (const { item, opening } of ok) {
      const id = await rpc(db, 'next_id', { p_prefix: 'STK' });
      const r = await db.from('rm_stock').insert({ id, part_no: item.code, ...itemCols(item) }).select('id');
      if (r.error) throw fromDb(r.error, 'raw material');
      if (opening > 0) await rpc(db, 'adjust_rm_stock', { p_rm_stock_id: id, p_qty: opening, p_reason: 'Opening stock (import)', p_lot_id: null, p_scrap: false });
      created.push(id);
    }
    res.status(201).json({ created: created.length, ids: created });
  } catch (e) { next(e); }
});

// Month view: opening, receipts, issues, returns/adjustments and closing per RM item.
rmItemRoutes.get('/-/monthly', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const month = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
    const start = `${month}-01`; const [y, m] = month.split('-').map(Number); const end = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`;
    const [items, mv] = await Promise.all([db.from('rm_stock').select('id,part_no,name,grade,uom'), db.from('rm_movements').select('rm_stock_id,type,qty,reason,moved_at,created_at')]);
    if (mv.error) throw fromDb(mv.error, 'raw material');
    const by = new Map<string, { opening: number; receipts: number; issues: number; other: number }>();
    for (const x of (mv.data as Row[]) ?? []) {
      const at = String(x.moved_at ?? x.created_at).slice(0, 10); const q = Number(x.qty);
      const b = by.get(x.rm_stock_id) ?? { opening: 0, receipts: 0, issues: 0, other: 0 }; by.set(x.rm_stock_id, b);
      if (at < start) b.opening += q;
      else if (at < end) { if (x.type === 'receipt' || x.type === 'opening' || (q > 0 && /^opening stock/i.test(String(x.reason ?? '')))) b.receipts += q; else if (x.type === 'issue') b.issues += -q; else b.other += q; }
    }
    res.json({ month, items: ((items.data as Row[]) ?? []).map((i) => { const b = by.get(i.id) ?? { opening: 0, receipts: 0, issues: 0, other: 0 };
      return { id: i.id, code: i.part_no, name: i.name ?? '', grade: i.grade ?? '', uom: i.uom ?? 'kg', ...b, closing: b.opening + b.receipts - b.issues + b.other }; }).sort((a, b) => a.code.localeCompare(b.code)) });
  } catch (e) { next(e); }
});
rmItemRoutes.put('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const x = parse(ItemInput, req.body);
    const version = Number((req.body as Row)?.version);
    if (!Number.isInteger(version)) throw new ApiError(400, 'invalid', 'version is required (the one you loaded).');
    await needArea(db, 'rminv', 'RM items');
    const cur = one(await db.from('rm_stock').select('*').eq('id', req.params.id));
    if (!cur) throw new ApiError(404, 'not_found', 'RM item not found.');
    if (normCode(cur.part_no) !== normCode(x.code)) throw Object.assign(new ApiError(400, 'invalid', 'The RM code cannot be changed once saved.'), { field: 'code' });
    const r = await db.from('rm_stock').update({ ...itemCols(x), version }).eq('id', cur.id).select('*');
    if (r.error) throw fromDb(r.error, 'raw material');
    if (!r.data?.length) throw new ApiError(403, 'forbidden', 'You do not have permission to change RM items.');
    const b = one(await db.from('rm_stock_balance').select('*').eq('rm_stock_id', cur.id));
    res.json(toItem(one(r), b));
  } catch (e) { next(e); }
});
// One item: lots with their balance and the movement ledger.
rmItemRoutes.get('/:id/ledger', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [lots, bal, mv] = await Promise.all([
      db.from('rm_lots').select('*').eq('rm_stock_id', req.params.id), db.from('rm_lot_balance').select('*').eq('rm_stock_id', req.params.id),
      db.from('rm_movements').select('*').eq('rm_stock_id', req.params.id),
    ]);
    if (mv.error) throw fromDb(mv.error, 'raw material');
    const lb = new Map(((bal.data as Row[]) ?? []).map((x) => [x.rm_lot_id, Number(x.on_hand)]));
    res.json({
      lots: ((lots.data as Row[]) ?? []).sort((a, b) => String(a.received_on ?? a.created_at).localeCompare(String(b.received_on ?? b.created_at))).map((l) => ({
        id: l.id, receivedOn: l.received_on, heatNo: l.heat_no ?? '', grnRef: l.grn_ref ?? '', supplierId: l.supplier_id, status: l.status, tcStatus: l.tc_status,
        received: Number(l.qty_received), accepted: Number(l.qty_accepted), rejected: Number(l.qty_rejected), unit: l.unit, onHand: lb.get(l.id) ?? 0, location: l.location ?? '',
      })),
      movements: ((mv.data as Row[]) ?? []).sort((a, b) => String(b.moved_at ?? b.created_at).localeCompare(String(a.moved_at ?? a.created_at))).map((m) => ({
        id: m.id, at: m.moved_at ?? m.created_at, type: m.type, qty: Number(m.qty), unit: m.unit, lotId: m.rm_lot_id, orderId: m.order_id, rmOrderId: m.rm_order_id, reason: m.reason ?? m.ref ?? '',
      })),
    });
  } catch (e) { next(e); }
});
const Adjust = z.object({ qty: z.coerce.number().refine((v) => v !== 0, 'Enter the quantity to add (+) or remove (−).'), reason: z.string().trim().min(1, 'Enter the reason for the stock correction.'), lotId: blank, scrap: z.boolean().optional().default(false) });
rmItemRoutes.post('/:id/adjust', async (req, res, next) => {
  try { const a = parse(Adjust, req.body); await rpc(ctx(req).db, 'adjust_rm_stock', { p_rm_stock_id: req.params.id, p_qty: a.qty, p_reason: a.reason, p_lot_id: a.lotId || null, p_scrap: a.scrap }); res.status(204).end(); } catch (e) { next(e); }
});
const Move = z.object({ orderId: z.string().trim().min(1, 'Choose the order.'), qty: z.coerce.number().positive('Enter the quantity.'), lotId: blank, reason: blank });
rmItemRoutes.post('/:id/issue', async (req, res, next) => {
  try { const m = parse(Move, req.body); await rpc(ctx(req).db, 'issue_rm_to_order', { p_rm_stock_id: req.params.id, p_order_id: m.orderId, p_qty: m.qty, p_lot_id: m.lotId || null }); res.status(204).end(); } catch (e) { next(e); }
});
rmItemRoutes.post('/:id/return', async (req, res, next) => {
  try { const m = parse(Move, req.body); await rpc(ctx(req).db, 'return_rm', { p_rm_stock_id: req.params.id, p_order_id: m.orderId, p_qty: m.qty, p_reason: m.reason || null }); res.status(204).end(); } catch (e) { next(e); }
});

// ── RM orders (procurement) ─────────────────────────────────────────────────────────────────────
export const rmOrderRoutes = Router();
const toRmOrder = (r: Row) => ({
  id: r.id, supplierId: r.supplier_id, supplier: r.supplier_name ?? '', code: r.part_no ?? '', material: r.material ?? '', grade: r.grade ?? '', size: r.size ?? '',
  qty: Number(r.qty ?? 0), unit: r.unit ?? 'kg', price: r.price, orderedOn: r.ordered_on, expectedDate: r.expected_date, grnDate: r.grn_date, heatNo: r.heat_no ?? '',
  tcStatus: r.tc_status, insResult: r.ins_result, status: r.status ?? 'draft', linkedOrder: r.linked_order, note: r.extra?.note ?? r.extra?.cancelReason ?? '', rmStockId: r.extra?.rm_stock_id ?? null,
  createdAt: r.created_at, version: r.version,
});
rmOrderRoutes.get('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [r, lots, stock] = await Promise.all([db.from('rm_orders').select('*'), db.from('rm_lots').select('rm_order_id,qty_received'), db.from('rm_stock').select('id,part_no')]);
    if (r.error) throw fromDb(r.error, 'RM order');
    const stockBy = new Map(((stock.data as Row[]) ?? []).map((x) => [normCode(x.part_no), x.id]));
    const got = new Map<string, number>();
    for (const l of (lots.data as Row[]) ?? []) if (l.rm_order_id) got.set(l.rm_order_id, (got.get(l.rm_order_id) ?? 0) + Number(l.qty_received));
    res.json((r.data as Row[]).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).map((x) => ({ ...toRmOrder(x), rmStockId: stockBy.get(normCode(x.part_no)) ?? null, suggestedSupplierId: x.extra?.suggested_supplier_id ?? null, received: got.get(x.id) ?? 0 })));
  } catch (e) { next(e); }
});
const Raise = z.object({ rmStockId: z.string().min(1, 'Choose the raw material.'), qty: z.coerce.number().positive('Enter the quantity needed.'), linkedOrder: blank, supplierId: blank, expectedDate: optDate, note: blank });
rmOrderRoutes.post('/', async (req, res, next) => {
  try {
    const x = parse(Raise, req.body);
    const id = await rpc(ctx(req).db, 'raise_rm_order', { p_rm_stock_id: x.rmStockId, p_qty: x.qty, p_linked_order: x.linkedOrder || null, p_supplier_id: x.supplierId || null, p_expected_date: x.expectedDate, p_note: x.note || null });
    res.status(201).json({ id });
  } catch (e) { next(e); }
});
const EditDraft = z.object({ supplierId: z.string().min(1, 'Choose the supplier.'), qty: z.coerce.number().positive('Enter the quantity.'), price: optNum, expectedDate: optDate, version: z.coerce.number().int() });
rmOrderRoutes.put('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const x = parse(EditDraft, req.body);
    const cur = one(await db.from('rm_orders').select('*').eq('id', req.params.id));
    if (!cur) throw new ApiError(404, 'not_found', 'RM order not found.');
    if ((cur.status ?? 'draft') !== 'draft') throw new ApiError(409, 'bad_state', 'Only a draft RM order can be edited.');
    const sup = one(await db.from('suppliers').select('id,name').eq('id', x.supplierId));
    if (!sup) throw Object.assign(new ApiError(400, 'invalid', 'Supplier not found.'), { field: 'supplierId' });
    const r = await db.from('rm_orders').update({ supplier_id: sup.id, supplier_name: sup.name, qty: x.qty, price: x.price, expected_date: x.expectedDate, version: x.version }).eq('id', cur.id).select('*');
    if (r.error) throw fromDb(r.error, 'RM order');
    if (!r.data?.length) throw new ApiError(403, 'forbidden', 'You do not have permission to change RM orders.');
    res.json(toRmOrder(one(r)));
  } catch (e) { next(e); }
});
rmOrderRoutes.post('/:id/place', async (req, res, next) => {
  try { await rpc(ctx(req).db, 'place_rm_order', { p_rm_order_id: req.params.id }); res.status(204).end(); } catch (e) { next(e); }
});
rmOrderRoutes.post('/:id/cancel', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const reason = parse(z.object({ reason: z.string().trim().min(1, 'Enter the reason.') }), req.body).reason;
    const cur = one(await db.from('rm_orders').select('*').eq('id', req.params.id));
    if (!cur) throw new ApiError(404, 'not_found', 'RM order not found.');
    if (!['draft', 'ordered'].includes(cur.status ?? 'draft')) throw new ApiError(409, 'bad_state', 'Only a draft or ordered RM order with nothing received can be cancelled.');
    const r = await db.from('rm_orders').update({ status: 'cancelled', extra: { ...(cur.extra ?? {}), cancelReason: reason } }).eq('id', cur.id).select('id');
    if (r.error) throw fromDb(r.error, 'RM order');
    if (!r.data?.length) throw new ApiError(403, 'forbidden', 'You do not have permission to change RM orders.');
    res.status(204).end();
  } catch (e) { next(e); }
});
// Orders waiting for raw material, and confirming RM for one once stock has arrived.
rmOrderRoutes.get('/-/waiting-orders', async (req, res, next) => {
  try {
    const r = await ctx(req).db.from('orders').select('*');
    if (r.error) throw fromDb(r.error, 'order');
    res.json(((r.data as Row[]) ?? []).filter((o) => o.waiting_on_rm && !['cancelled', 'closed'].includes(o.status)).map((o) => ({
      orderId: o.id, itemCode: o.customer_item_no, description: o.description, qty: Number(o.mfg_qty), unit: o.unit, linkedFrom: o.linked_from_order, detail: o.extra?.waiting_on_rm_detail ?? '',
    })));
  } catch (e) { next(e); }
});
rmOrderRoutes.post('/-/confirm/:orderId', async (req, res, next) => {
  try { await rpc(ctx(req).db, 'confirm_rm_for_waiting_order', { p_order_id: req.params.orderId }); res.status(204).end(); } catch (e) { next(e); }
});

// ── Inward / GRN ────────────────────────────────────────────────────────────────────────────────
export const grnRoutes = Router();
const Grn = z.object({
  rmStockId: z.string().min(1, 'Choose the raw material.'), qty: z.coerce.number().positive('Enter the quantity received.'), rmOrderId: blank,
  heatNo: blank, tcStatus: z.enum(['received', 'pending', 'not_required']).optional().default('received'), grnRef: blank,
  unit: z.string().trim().optional().default('kg'), pieces: z.union([z.coerce.number().int().min(0), z.literal(''), z.null()]).optional().transform((v) => (v === '' || v == null ? null : Number(v))),
  pieceLen: optNum, location: blank,
});
grnRoutes.post('/', async (req, res, next) => {
  try {
    const g = parse(Grn, req.body);
    const lot = await rpc(ctx(req).db, 'post_grn', {
      p_rm_stock_id: g.rmStockId, p_qty: g.qty, p_rm_order_id: g.rmOrderId || null, p_heat_no: g.heatNo || null, p_tc_status: g.tcStatus, p_grn_ref: g.grnRef || null,
      p_unit: g.unit, p_pieces: g.pieces, p_piece_len: g.pieceLen, p_location: g.location || null,
    });
    res.status(201).json({ lotId: lot });
  } catch (e) { next(e); }
});
grnRoutes.get('/lots', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [l, s, sup] = await Promise.all([db.from('rm_lots').select('*'), db.from('rm_stock').select('id,part_no,name,grade'), db.from('suppliers').select('id,name')]);
    if (l.error) throw fromDb(l.error, 'GRN');
    const st = new Map(((s.data as Row[]) ?? []).map((x) => [x.id, x])); const sp = new Map(((sup.data as Row[]) ?? []).map((x) => [x.id, x.name]));
    res.json(((l.data as Row[]) ?? []).sort((a, b) => String(b.created_at ?? b.received_on).localeCompare(String(a.created_at ?? a.received_on))).map((x) => ({
      id: x.id, rmStockId: x.rm_stock_id, code: st.get(x.rm_stock_id)?.part_no ?? x.rm_stock_id, name: [st.get(x.rm_stock_id)?.grade, st.get(x.rm_stock_id)?.name].filter(Boolean).join(' · '),
      rmOrderId: x.rm_order_id, supplier: sp.get(x.supplier_id) ?? '', grnRef: x.grn_ref ?? '', heatNo: x.heat_no ?? '', tcStatus: x.tc_status, status: x.status,
      received: Number(x.qty_received), accepted: Number(x.qty_accepted), rejected: Number(x.qty_rejected), unit: x.unit, receivedOn: x.received_on,
    })));
  } catch (e) { next(e); }
});
grnRoutes.post('/lots/:id/tc', async (req, res, next) => {
  try { await rpc(ctx(req).db, 'record_tc', { p_lot_id: req.params.id, p_note: parse(z.object({ note: blank }), req.body).note || null }); res.status(204).end(); } catch (e) { next(e); }
});
