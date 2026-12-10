import { Router } from 'express';
import { z } from 'zod';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { parse } from './admin.js';

// Finished goods and dispatch. FG stock = the FG movement ledger (in, out, reserve, release); every
// change goes through a database business function (add_fg, adjust_fg_stock, allocate_fg, deallocate_fg,
// build_assembly, create / confirm / reverse / freeze dispatch), which hold the FG rules
// (Product Code across customers, reserved vs free, final inspection before dispatch, one customer per shipment).

type Db = ReturnType<typeof ctx>['db'];
type Row = Record<string, any>;
const blank = z.string().trim().optional().default('');
const optDate = z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal(''), z.null()]).optional().transform((v) => v || null);
const rpc = async (db: Db, fn: string, args: Record<string, unknown>, what = 'finished goods') => {
  const r = await db.rpc(fn, args);
  if (r.error) throw fromDb(r.error, what);
  return r.data;
};
const one = (r: { data: unknown }) => ((r.data as Row[] | null) ?? [])[0];

export const fgRoutes = Router();
fgRoutes.get('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [b, inv, bat] = await Promise.all([db.from('fg_stock_balance').select('*'), db.from('fg_inventory').select('id,part_no,name,uom,min_qty,location'), db.from('fg_batches').select('fg_item_id,qc_status,qty_produced')]);
    if (b.error) throw fromDb(b.error, 'finished goods');
    const items = new Map(((inv.data as Row[]) ?? []).map((x) => [x.id, x]));
    const pending = new Map<string, number>();
    for (const x of (bat.data as Row[]) ?? []) if (x.qc_status === 'pending') pending.set(x.fg_item_id, (pending.get(x.fg_item_id) ?? 0) + Number(x.qty_produced));
    res.json(((b.data as Row[]) ?? []).sort((x, y) => String(x.part_no).localeCompare(String(y.part_no))).map((x) => ({
      id: x.fg_item_id, code: x.part_no, name: x.name ?? '', uom: x.uom ?? 'Nos', minQty: x.min_qty, location: items.get(x.fg_item_id)?.location ?? '',
      onHand: Number(x.on_hand), reserved: Number(x.allocated), free: Number(x.available), pendingQc: pending.get(x.fg_item_id) ?? 0,
      belowMin: x.min_qty != null && Number(x.available) < Number(x.min_qty),
    })));
  } catch (e) { next(e); }
});
fgRoutes.get('/:id/ledger', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [b, m] = await Promise.all([db.from('fg_batches').select('*').eq('fg_item_id', req.params.id), db.from('fg_movements').select('*').eq('fg_item_id', req.params.id)]);
    if (m.error) throw fromDb(m.error, 'finished goods');
    res.json({
      batches: ((b.data as Row[]) ?? []).sort((x, y) => String(y.created_at).localeCompare(String(x.created_at))).map((x) => ({
        id: x.id, batchNo: x.batch_no ?? x.id, source: x.source, orderId: x.order_id, heatNo: x.heat_no ?? '', qty: Number(x.qty_produced), qcStatus: x.qc_status, bin: x.bin ?? '', madeOn: x.manufactured_on,
      })),
      movements: ((m.data as Row[]) ?? []).sort((x, y) => String(y.moved_at ?? y.created_at).localeCompare(String(x.moved_at ?? x.created_at))).map((x) => ({
        id: x.id, at: x.moved_at ?? x.created_at, type: x.type, qty: Number(x.qty), orderId: x.order_id, dispatchId: x.dispatch_id, reason: x.reason ?? '',
      })),
    });
  } catch (e) { next(e); }
});
const AddFg = z.object({
  code: z.string().trim().min(1, 'Enter the Product Code.'), qty: z.coerce.number().positive('Enter the quantity.'),
  source: z.enum(['in_house', 'job_work', 'purchase', 'opening', 'customer_return', 'rework']), orderId: blank, heatNo: blank, vendorOrOperator: blank, bin: blank, reason: blank, madeOn: optDate,
}).refine((x) => !(['opening', 'customer_return'].includes(x.source) && !x.reason), { message: 'Enter the reason / reference.', path: ['reason'] })
  .refine((x) => !(x.source === 'in_house' && !x.reason), { message: 'Surplus from an order needs a reason.', path: ['reason'] });
fgRoutes.post('/', async (req, res, next) => {
  try {
    const a = parse(AddFg, req.body);
    const batch = await rpc(ctx(req).db, 'add_fg', { p_part_no: a.code, p_qty: a.qty, p_source: a.source, p_order_id: a.orderId || null, p_heat_no: a.heatNo || null,
      p_vendor_or_operator: a.vendorOrOperator || null, p_bin: a.bin || null, p_reason: a.reason || null, p_manufactured_on: a.madeOn });
    res.status(201).json({ batchId: batch });
  } catch (e) { next(e); }
});
fgRoutes.post('/:id/adjust', async (req, res, next) => {
  try {
    const a = parse(z.object({ qty: z.coerce.number().refine((v) => v !== 0, 'Enter the quantity to add (+) or remove (−).'), reason: z.string().trim().min(1, 'Enter the reason for the stock correction.'), scrap: z.boolean().optional().default(false) }), req.body);
    await rpc(ctx(req).db, 'adjust_fg_stock', { p_fg_item_id: req.params.id, p_qty: a.qty, p_reason: a.reason, p_batch_id: null, p_scrap: a.scrap });
    res.status(204).end();
  } catch (e) { next(e); }
});
// Reserve / release FG for an order by hand, and build assemblies from component FG.
export const fgOrderRoutes = Router();
const QtyReason = z.object({ qty: z.coerce.number().positive('Enter the quantity.'), reason: z.string().trim().min(1, 'Enter the reason.') });
fgOrderRoutes.post('/:id/allocate', async (req, res, next) => {
  try { const a = parse(QtyReason, req.body); await rpc(ctx(req).db, 'allocate_fg', { p_order_id: req.params.id, p_qty: a.qty, p_reason: a.reason }); res.status(204).end(); } catch (e) { next(e); }
});
fgOrderRoutes.post('/:id/deallocate', async (req, res, next) => {
  try { const a = parse(QtyReason, req.body); await rpc(ctx(req).db, 'deallocate_fg', { p_order_id: req.params.id, p_qty: a.qty, p_reason: a.reason }); res.status(204).end(); } catch (e) { next(e); }
});
fgOrderRoutes.post('/:id/build-assembly', async (req, res, next) => {
  try { const a = parse(z.object({ qty: z.coerce.number().positive('Enter the quantity.'), notes: blank }), req.body); res.status(201).json({ batchId: await rpc(ctx(req).db, 'build_assembly', { p_order_id: req.params.id, p_qty: a.qty, p_notes: a.notes || null }) }); } catch (e) { next(e); }
});

// ── Dispatch ────────────────────────────────────────────────────────────────────────────────────
export const dispatchRoutes = Router();
const toDispatch = (d: Row, lines: Row[]) => ({
  id: d.id, customerId: d.customer_id, customer: d.customer_name ?? '', shipTo: d.ship_to ?? '', status: d.status, dispatchedOn: d.dispatched_on, invoiceNo: d.invoice_no ?? '',
  invoiceDate: d.invoice_date, vehicleNo: d.vehicle_no ?? '', transporter: d.transporter ?? '', lrNo: d.lr_no ?? '', documents: (d.documents ?? []) as { name: string }[],
  channel: d.extra?.channel ?? '', frozenAt: d.frozen_at, reverseReason: d.extra?.reverse_reason ?? null, createdAt: d.created_at, version: d.version,
  lines: lines.map((l) => ({ id: l.id, orderId: l.order_id, poItemId: l.po_item_id, itemCode: l.part_no, description: l.description ?? '', qty: Number(l.qty), unit: l.unit ?? 'Nos' })),
});
// Orders with quantity that has passed final inspection and is not yet on a shipment.
dispatchRoutes.get('/ready', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [o, d, l, p] = await Promise.all([db.from('orders').select('*'), db.from('dispatches').select('id,status'), db.from('dispatch_lines').select('dispatch_id,order_id,qty'), db.from('purchase_orders').select('id,customer_id')]);
    if (o.error) throw fromDb(o.error, 'order');
    const drafts = new Set(((d.data as Row[]) ?? []).filter((x) => x.status === 'draft').map((x) => x.id));
    const drafted = new Map<string, number>();
    for (const x of (l.data as Row[]) ?? []) if (drafts.has(x.dispatch_id)) drafted.set(x.order_id, (drafted.get(x.order_id) ?? 0) + Number(x.qty));
    const cust = new Map(((p.data as Row[]) ?? []).map((x) => [x.id, x.customer_id]));
    res.json(((o.data as Row[]) ?? []).filter((x) => ['ready_for_dispatch', 'partially_dispatched'].includes(x.status)).map((x) => ({
      orderId: x.id, poNo: x.po_no, customerId: cust.get(x.po_id) ?? null, customer: x.customer, itemCode: x.customer_item_no, description: x.description, unit: x.unit,
      qty: Number(x.qty), dispatched: Number(x.qty_dispatched), released: Number(x.fg_qty_released ?? 0), onDraft: drafted.get(x.id) ?? 0,
      canShip: Math.max(Number(x.fg_qty_released ?? 0) - Number(x.qty_dispatched) - (drafted.get(x.id) ?? 0), 0),
      waitingRelease: Math.max(Number(x.extra?.fg_from_stock ?? 0) - Number(x.extra?.fg_stock_released ?? 0), 0), dueDate: x.delivery_date ?? x.due_date,
    })));
  } catch (e) { next(e); }
});
dispatchRoutes.get('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [d, l] = await Promise.all([db.from('dispatches').select('*'), db.from('dispatch_lines').select('*')]);
    if (d.error) throw fromDb(d.error, 'dispatch');
    const by = new Map<string, Row[]>();
    for (const x of (l.data as Row[]) ?? []) by.set(x.dispatch_id, [...(by.get(x.dispatch_id) ?? []), x]);
    res.json(((d.data as Row[]) ?? []).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).map((x) => toDispatch(x, by.get(x.id) ?? [])));
  } catch (e) { next(e); }
});
const Header = z.object({ shipTo: blank, invoiceNo: blank, invoiceDate: optDate, vehicleNo: blank, transporter: blank, lrNo: blank });
dispatchRoutes.post('/', async (req, res, next) => {
  try {
    const b = parse(Header.extend({ lines: z.array(z.object({ orderId: z.string().min(1), qty: z.coerce.number().positive('Enter the quantity for every line.') })).min(1, 'Add at least one order.') }), req.body);
    const id = await rpc(ctx(req).db, 'create_dispatch', {
      p_lines: b.lines.map((x) => ({ order_id: x.orderId, qty: x.qty })), p_ship_to: b.shipTo || null, p_invoice_no: b.invoiceNo || null, p_invoice_date: b.invoiceDate,
      p_vehicle_no: b.vehicleNo || null, p_transporter: b.transporter || null, p_lr_no: b.lrNo || null, p_queue_id: null,
    }, 'dispatch');
    res.status(201).json({ id });
  } catch (e) { next(e); }
});
// Shipping details and the list of documents on a draft or dispatched shipment (a frozen one is read-only).
dispatchRoutes.put('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const b = parse(Header.extend({ documents: z.array(z.object({ name: z.string().trim().min(1) }).passthrough()).max(30).optional(), channel: z.enum(['', 'own_vehicle', 'transporter', 'courier', 'hand', 'customer_pickup']).optional(), version: z.coerce.number().int() }), req.body);
    const cur = one(await db.from('dispatches').select('*').eq('id', req.params.id));
    if (!cur) throw new ApiError(404, 'not_found', 'Dispatch not found.');
    if (!['draft', 'dispatched'].includes(cur.status)) throw new ApiError(409, 'frozen', 'A frozen or cancelled dispatch is read-only.');
    const r = await db.from('dispatches').update({
      ship_to: b.shipTo || null, invoice_no: b.invoiceNo || null, invoice_date: b.invoiceDate, vehicle_no: b.vehicleNo || null, transporter: b.transporter || null, lr_no: b.lrNo || null,
      ...(b.documents ? { documents: b.documents } : {}), ...(b.channel !== undefined ? { extra: { ...(cur.extra ?? {}), channel: b.channel } } : {}), version: b.version,
    }).eq('id', cur.id).select('*');
    if (r.error) throw fromDb(r.error, 'dispatch');
    if (!r.data?.length) throw new ApiError(403, 'forbidden', 'You do not have permission to change dispatches.');
    res.json(toDispatch(one(r), ((await db.from('dispatch_lines').select('*').eq('dispatch_id', cur.id)).data as Row[]) ?? []));
  } catch (e) { next(e); }
});
dispatchRoutes.post('/:id/confirm', async (req, res, next) => {
  try { await rpc(ctx(req).db, 'confirm_dispatch', { p_dispatch_id: req.params.id }, 'dispatch'); res.status(204).end(); } catch (e) { next(e); }
});
dispatchRoutes.post('/:id/freeze', async (req, res, next) => {
  try { await rpc(ctx(req).db, 'freeze_dispatch', { p_dispatch_id: req.params.id }, 'dispatch'); res.status(204).end(); } catch (e) { next(e); }
});
dispatchRoutes.post('/:id/reverse', async (req, res, next) => {
  try { await rpc(ctx(req).db, 'reverse_dispatch', { p_dispatch_id: req.params.id, p_reason: parse(z.object({ reason: z.string().trim().min(1, 'Enter the reason for reversing this dispatch.') }), req.body).reason }, 'dispatch'); res.status(204).end(); } catch (e) { next(e); }
});
dispatchRoutes.delete('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const cur = one(await db.from('dispatches').select('id,status').eq('id', req.params.id));
    if (!cur) throw new ApiError(404, 'not_found', 'Dispatch not found.');
    if (cur.status !== 'draft') throw new ApiError(409, 'bad_state', 'Only a draft dispatch can be deleted; reverse a dispatched one instead.');
    const r = await db.from('dispatches').delete().eq('id', cur.id).select('id');
    if (r.error) throw fromDb(r.error, 'dispatch');
    if (!r.data?.length) throw new ApiError(403, 'forbidden', 'You do not have permission to delete dispatches.');
    res.status(204).end();
  } catch (e) { next(e); }
});
