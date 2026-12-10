import { Router } from 'express';
import { z } from 'zod';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { normCode } from '../lib/validate.js';
import { parse } from './admin.js';

// Sale Orders (PO inbox). POs and their lines are written here; every state change of a line
// (accept, discuss, discard, restore, FG override) goes through the database business functions,
// which check the role, the State Transition Matrix and stock, and write the activity log.

type Db = ReturnType<typeof ctx>['db'];
const blank = z.string().trim().optional().default('');
const isoDate = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31.');
const optDate = z.union([isoDate, z.literal(''), z.null()]).optional().transform((v) => v || null);

type PoRow = {
  id: string; po_no: string; customer_id: string | null; customer_name: string | null; po_date: string | null; due_date: string | null;
  plant_no: string | null; source: string | null; status: string | null; is_re_received: boolean; re_received_from_id: string | null;
  extra: Record<string, unknown>; created_at?: string; version: number;
};
type ItemRow = {
  id: string; po_id: string; line_no: number | null; item_code: string | null; code_norm: string | null; material: string | null; description: string | null;
  qty: number; unit: string | null; value: number | null; delivery_date: string | null; status: string | null; qty_dispatched: number; order_id: string | null;
  extra: Record<string, unknown>; version: number;
};
type OrderRow = { id: string; po_item_id: string | null; status: string; qty: number; qty_dispatched: number; fg_qty: number; mfg_qty: number; mfg_type: string | null; batch_id: string | null; extra: Record<string, unknown> };

const toLine = (i: ItemRow, o?: OrderRow) => ({
  id: i.id, lineNo: i.line_no, itemCode: i.item_code ?? '', description: i.description ?? '', material: i.material ?? '', qty: Number(i.qty), unit: i.unit ?? 'Nos',
  price: Number((i.extra?.price as number) ?? 0) || null, value: i.value, deliveryDate: i.delivery_date, drawingRef: String(i.extra?.drawingRef ?? ''),
  status: i.status ?? 'pending', qtyDispatched: Number(i.qty_dispatched ?? 0), orderId: i.order_id,
  discussion: (i.extra?.discussion as string) ?? null, discardReason: (i.extra?.discardReason as string) ?? null, discardedAt: (i.extra?.discardedAt as string) ?? null, discardedBy: (i.extra?.discardedBy as string) ?? null,
  fgOverrideReason: (i.extra?.fg_override_reason as string) ?? null, version: i.version,
  order: o ? {
    id: o.id, status: o.status, fgQty: Number(o.fg_qty), mfgQty: Number(o.mfg_qty), mfgType: o.mfg_type, batchId: o.batch_id, qtyDispatched: Number(o.qty_dispatched),
    rmShort: Array.isArray((o.extra?.rm_check as { short?: unknown[] })?.short) && ((o.extra.rm_check as { short: unknown[] }).short.length > 0),
  } : null,
});
const toPo = (p: PoRow, lines: ReturnType<typeof toLine>[]) => ({
  id: p.id, poNo: p.po_no, customerId: p.customer_id, customer: p.customer_name ?? '', poDate: p.po_date, dueDate: p.due_date, plantNo: p.plant_no ?? '',
  source: p.source ?? 'manual', isReReceived: p.is_re_received, reReceivedFromId: p.re_received_from_id,
  contact: (p.extra?.contact as { name?: string; phone?: string; email?: string }) ?? null, createdAt: p.created_at ?? null, version: p.version, lines,
});

export async function loadPos(db: Db, poId?: string) {
  let pq = db.from('purchase_orders').select('*');
  let iq = db.from('po_items').select('*');
  if (poId) { pq = pq.eq('id', poId); iq = iq.eq('po_id', poId); }
  const [p, i, o] = await Promise.all([pq, iq, db.from('orders').select('id,po_item_id,status,qty,qty_dispatched,fg_qty,mfg_qty,mfg_type,batch_id,extra')]);
  if (p.error) throw fromDb(p.error, 'purchase order');
  if (i.error) throw fromDb(i.error, 'PO line');
  const orders = new Map(((o.data as OrderRow[] | null) ?? []).filter((x) => x.po_item_id && x.status !== 'cancelled').map((x) => [x.po_item_id as string, x]));
  const byPo = new Map<string, ItemRow[]>();
  for (const it of i.data as ItemRow[]) byPo.set(it.po_id, [...(byPo.get(it.po_id) ?? []), it]);
  return (p.data as PoRow[])
    .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')) || b.id.localeCompare(a.id))
    .map((po) => toPo(po, (byPo.get(po.id) ?? []).sort((a, b) => (a.line_no ?? 0) - (b.line_no ?? 0)).map((it) => toLine(it, orders.get(it.id)))));
}

export const saleOrderRoutes = Router();

saleOrderRoutes.get('/', async (req, res, next) => {
  try { res.json(await loadPos(ctx(req).db)); } catch (e) { next(e); }
});

const LineInput = z.object({
  itemCode: z.string().trim().min(1, 'Every line needs an item code (Product Code).'), description: blank, material: blank,
  qty: z.coerce.number().positive('Quantity must be more than 0.'), unit: z.string().trim().optional().default('Nos'),
  price: z.union([z.coerce.number().nonnegative(), z.literal(''), z.null()]).optional().transform((v) => (v === '' || v == null ? null : Number(v))),
  deliveryDate: optDate, drawingRef: blank,
});
const PoInput = z.object({
  poNo: z.string().trim().min(1, 'PO number is required.'),
  customerId: z.string().trim().min(1, 'Choose the customer.'),
  poDate: isoDate, dueDate: isoDate, plantNo: blank,
  contact: z.object({ name: blank, phone: blank, email: blank }).optional().default({ name: '', phone: '', email: '' }),
  lines: z.array(LineInput).min(1, 'Add at least one line item.'),
}).superRefine((p, k) => {
  if (p.dueDate < p.poDate) k.addIssue({ code: 'custom', path: ['dueDate'], message: 'Due date cannot be before the PO date.' });
  const seen = new Set<string>();
  p.lines.forEach((l, i) => {
    const key = normCode(l.itemCode);
    if (seen.has(key)) k.addIssue({ code: 'custom', path: ['lines', i, 'itemCode'], message: `Item ${l.itemCode} appears twice on this PO — combine the quantities into one line.` });
    seen.add(key);
  });
});

// Add a PO by hand. A PO number that already exists for the customer comes in as "re-received".
saleOrderRoutes.post('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const p = parse(PoInput, req.body);
    const cust = ((await db.from('customers').select('id,name,active').eq('id', p.customerId)).data as { id: string; name: string; active: boolean }[] | null)?.[0];
    if (!cust) throw Object.assign(new ApiError(400, 'invalid', 'Customer not found.'), { field: 'customerId' });
    if (!cust.active) throw Object.assign(new ApiError(400, 'invalid', `${cust.name} is inactive — activate the customer first.`), { field: 'customerId' });
    const same = await db.from('purchase_orders').select('id,po_no,customer_id,is_re_received').eq('customer_id', p.customerId);
    if (same.error) throw fromDb(same.error, 'purchase order');
    const prior = (same.data as { id: string; po_no: string; is_re_received: boolean }[]).find((x) => normCode(x.po_no) === normCode(p.poNo) && !x.is_re_received);
    const ids = await db.rpc('next_id', { p_prefix: 'PO' });
    if (ids.error) throw fromDb(ids.error, 'purchase order');
    const poId = ids.data as string;
    const ins = await db.from('purchase_orders').insert({
      id: poId, po_no: p.poNo, customer_id: cust.id, customer_name: cust.name, po_date: p.poDate, due_date: p.dueDate, plant_no: p.plantNo || null,
      source: 'manual', status: 'open', is_re_received: !!prior, re_received_from_id: prior?.id ?? null,
      extra: { contact: p.contact.name || p.contact.phone || p.contact.email ? p.contact : null },
    }).select('*');
    if (ins.error) throw fromDb(ins.error, 'purchase order');
    for (const [n, l] of p.lines.entries()) {
      const lid = await db.rpc('next_id', { p_prefix: 'POI' });
      if (lid.error) throw fromDb(lid.error, 'PO line');
      const r = await db.from('po_items').insert({
        id: lid.data as string, po_id: poId, line_no: (n + 1) * 10, item_code: l.itemCode, description: l.description || null, material: l.material || null,
        qty: l.qty, unit: l.unit || 'Nos', value: l.price == null ? null : Math.round(l.price * l.qty * 100) / 100, delivery_date: l.deliveryDate ?? p.dueDate,
        status: 'pending', extra: { price: l.price ?? 0, drawingRef: l.drawingRef, partialDispatch: false },
      }).select('id');
      if (r.error) throw fromDb(r.error, 'PO line');
    }
    res.status(201).json((await loadPos(db, poId))[0]);
  } catch (e) { next(e); }
});

saleOrderRoutes.put('/:id/contact', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const c = parse(z.object({ name: blank, phone: blank, email: blank }), req.body);
    const cur = ((await db.from('purchase_orders').select('*').eq('id', req.params.id)).data as PoRow[] | null)?.[0];
    if (!cur) throw new ApiError(404, 'not_found', 'Purchase order not found.');
    const r = await db.from('purchase_orders').update({ extra: { ...(cur.extra ?? {}), contact: c } }).eq('id', cur.id).select('id');
    if (r.error) throw fromDb(r.error, 'purchase order');
    if (!r.data?.length) throw new ApiError(403, 'forbidden', 'You do not have permission to change purchase orders.');
    res.json((await loadPos(db, cur.id))[0]);
  } catch (e) { next(e); }
});

// ── PO line actions ─────────────────────────────────────────────────────────────────────────────
export const poLineRoutes = Router();
const rpc = async (db: Db, fn: string, args: Record<string, unknown>) => {
  const r = await db.rpc(fn, args);
  if (r.error) throw fromDb(r.error, 'PO line');
  return r.data;
};
const reason = (label: string) => z.object({ reason: z.string().trim().min(1, `Enter ${label}.`) });

// What the Accept window needs: FG free for this Product Code, the product's routing and BOM status.
poLineRoutes.get('/:id/acceptance', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const it = ((await db.from('po_items').select('*').eq('id', req.params.id)).data as ItemRow[] | null)?.[0];
    if (!it) throw new ApiError(404, 'not_found', 'PO line not found.');
    const code = normCode(it.item_code);
    const [fg, prod, rtg, bom] = await Promise.all([
      db.from('fg_stock_balance').select('fg_item_id,available,on_hand,allocated').eq('code_norm', code),
      db.from('products').select('id,part_no,name,type').eq('code_norm', code),
      db.from('routings').select('id,route_version,status,stages').eq('code_norm', code),
      db.from('bom_entries').select('id,revision,part_type,components,route,rm_supply,vendor').eq('code_norm', code),
    ]);
    const fgRows = (fg.data as { available: number; on_hand: number; allocated: number }[] | null) ?? [];
    const active = ((rtg.data as { route_version: number; status: string; stages: unknown[] }[] | null) ?? []).filter((r) => r.status !== 'superseded').sort((a, b) => b.route_version - a.route_version)[0];
    const b = ((bom.data as { revision: string; part_type: string; components: { partNo: string; qty: number }[]; rm_supply: string | null; vendor: string | null }[] | null) ?? [])[0];
    const p = ((prod.data as { id: string; name: string; type: string }[] | null) ?? [])[0];
    res.json({
      line: toLine(it),
      fgAvailable: fgRows.reduce((s, x) => s + Number(x.available ?? 0), 0),
      product: p ? { id: p.id, name: p.name, type: p.type } : null,
      routing: active ? { routeVersion: active.route_version, status: active.status, stages: active.stages } : null,
      bom: b ? { revision: b.revision, partType: b.part_type, components: b.components ?? [], rmSupply: b.rm_supply, vendorId: b.vendor } : null,
    });
  } catch (e) { next(e); }
});

const AcceptInput = z.object({
  type: z.enum(['fg', 'inhouse', 'outsourced'], { message: 'Choose FG stock, in-house or outsourced.' }),
  fgQty: z.coerce.number().min(0).optional().default(0),
  stages: z.array(z.object({ stageId: blank, stageName: z.string().trim().min(1), type: z.enum(['inhouse', 'outsourced']).optional().default('inhouse'), vendorId: blank, qcAfter: z.boolean().optional().default(false), expectedReturn: optDate })).optional().default([]),
  vendorId: blank, returnDate: optDate, rmSupply: z.enum(['', 'suru', 'vendor']).optional().default(''),
  express: z.boolean().optional().default(false),
  components: z.array(z.object({ partNo: z.string().trim().min(1), qty: z.coerce.number().int().positive() })).optional().default([]),
  fgOverrideReason: blank,
});
poLineRoutes.post('/:id/accept', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const a = parse(AcceptInput, req.body);
    if (a.fgOverrideReason) await rpc(db, 'set_fg_override', { p_po_item_id: req.params.id, p_reason: a.fgOverrideReason });
    const orderId = await rpc(db, 'accept_po_line', {
      p_po_item_id: req.params.id, p_type: a.type,
      p_stages: a.stages.map((s) => ({ stage_id: s.stageId || null, stage_name: s.stageName, type: s.type, vendor_id: s.vendorId || null, qc_after: s.qcAfter, expected_return: s.expectedReturn })),
      p_fg_qty: a.fgQty, p_vendor_id: a.vendorId || null, p_return_date: a.returnDate, p_rm_supply: a.rmSupply || null,
      p_express: a.express, p_components: a.components, p_criteria: {},
    });
    res.status(201).json({ orderId });
  } catch (e) { next(e); }
});
poLineRoutes.post('/:id/discuss', async (req, res, next) => {
  try { await rpc(ctx(req).db, 'discuss_po_line', { p_po_item_id: req.params.id, p_note: parse(z.object({ note: z.string().trim().min(1, 'Enter what needs to be discussed with the customer.') }), req.body).note }); res.status(204).end(); } catch (e) { next(e); }
});
poLineRoutes.post('/:id/discard', async (req, res, next) => {
  try { await rpc(ctx(req).db, 'discard_po_line', { p_po_item_id: req.params.id, p_reason: parse(reason('the reason for discarding'), req.body).reason }); res.status(204).end(); } catch (e) { next(e); }
});
poLineRoutes.post('/:id/restore', async (req, res, next) => {
  try { await rpc(ctx(req).db, 'restore_po_line', { p_po_item_id: req.params.id }); res.status(204).end(); } catch (e) { next(e); }
});

// Re-received PO: compare it line by line with the earlier copy of the same PO number (matched by Product Code).
saleOrderRoutes.get('/:id/diff', async (req, res, next) => {
  try {
    const pos = await loadPos(ctx(req).db);
    const cur = pos.find((p) => p.id === req.params.id);
    if (!cur) throw new ApiError(404, 'not_found', 'PO not found.');
    const prev = cur.reReceivedFromId ? pos.find((p) => p.id === cur.reReceivedFromId) : null;
    if (!prev) throw new ApiError(404, 'not_found', 'This PO has no earlier copy to compare with.');
    const key = (c: string) => normCode(c);
    const oldBy = new Map(prev.lines.map((l) => [key(l.itemCode), l]));
    const newBy = new Map(cur.lines.map((l) => [key(l.itemCode), l]));
    type L = (typeof cur.lines)[number];
    const changes = (a: L, b: L) => [
      ...(a.qty !== b.qty ? [{ field: 'Quantity', from: `${a.qty} ${a.unit}`, to: `${b.qty} ${b.unit}` }] : []),
      ...((a.deliveryDate ?? '') !== (b.deliveryDate ?? '') ? [{ field: 'Delivery date', from: a.deliveryDate ?? '—', to: b.deliveryDate ?? '—' }] : []),
      ...((a.price ?? 0) !== (b.price ?? 0) ? [{ field: 'Price', from: a.price == null ? '—' : String(a.price), to: b.price == null ? '—' : String(b.price) }] : []),
      ...(a.description.trim() !== b.description.trim() ? [{ field: 'Description', from: a.description, to: b.description }] : []),
      ...((a.drawingRef ?? '') !== (b.drawingRef ?? '') ? [{ field: 'Drawing', from: a.drawingRef || '—', to: b.drawingRef || '—' }] : []),
    ];
    const rows = [
      ...cur.lines.map((b) => { const a = oldBy.get(key(b.itemCode)); const c = a ? changes(a, b) : [];
        return { itemCode: b.itemCode, description: b.description, kind: !a ? 'added' : c.length ? 'changed' : 'same', changes: c, oldStatus: a?.status ?? null, oldOrderId: a?.orderId ?? null, newLineId: b.id }; }),
      ...prev.lines.filter((a) => !newBy.has(key(a.itemCode))).map((a) => ({ itemCode: a.itemCode, description: a.description, kind: 'removed', changes: [], oldStatus: a.status, oldOrderId: a.orderId, newLineId: null })),
    ];
    res.json({ previous: { id: prev.id, poNo: prev.poNo, poDate: prev.poDate, dueDate: prev.dueDate }, current: { id: cur.id, poNo: cur.poNo, poDate: cur.poDate, dueDate: cur.dueDate },
      summary: { added: rows.filter((r) => r.kind === 'added').length, removed: rows.filter((r) => r.kind === 'removed').length, changed: rows.filter((r) => r.kind === 'changed').length, same: rows.filter((r) => r.kind === 'same').length }, rows });
  } catch (e) { next(e); }
});
