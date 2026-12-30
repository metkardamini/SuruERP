import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { FileRef } from './files.js';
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
  fgOverrideReason: (i.extra?.fg_override_reason as string) ?? null, partialDispatch: !!i.extra?.partialDispatch, version: i.version,
  order: o ? {
    id: o.id, status: o.status, fgQty: Number(o.fg_qty), mfgQty: Number(o.mfg_qty), mfgType: o.mfg_type, batchId: o.batch_id, qtyDispatched: Number(o.qty_dispatched),
    rmShort: Array.isArray((o.extra?.rm_check as { short?: unknown[] })?.short) && ((o.extra.rm_check as { short: unknown[] }).short.length > 0),
  } : null,
});
const toPo = (p: PoRow, lines: ReturnType<typeof toLine>[]) => ({
  id: p.id, poNo: p.po_no, customerId: p.customer_id, customer: p.customer_name ?? '', poDate: p.po_date, dueDate: p.due_date, plantNo: p.plant_no ?? '',
  source: p.source ?? 'manual', file: (p.extra?.file as FileRef | undefined) ?? null,
  email: (p.extra?.email as { from: string; subject: string; receivedAt: string; otherFiles: FileRef[] } | undefined) ?? null, isReReceived: p.is_re_received, reReceivedFromId: p.re_received_from_id,
  contact: (p.extra?.contact as { name?: string; phone?: string; email?: string }) ?? null, createdAt: p.created_at ?? null, viewed: !!p.extra?.viewedAt, version: p.version, lines,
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

// One PO with all its lines (including discarded ones) — the PO detail screen.
saleOrderRoutes.get('/:id', async (req, res, next) => {
  try {
    const po = (await loadPos(ctx(req).db, req.params.id))[0];
    if (!po) throw new ApiError(404, 'not_found', 'Purchase order not found.');
    res.json(po);
  } catch (e) { next(e); }
});

const HEAD_MSG = 'Select customer, enter PO number and due date.';
const LineInput = z.object({
  lineNo: z.union([z.literal(''), z.null(), z.coerce.number().int('Line number must be a whole number above 0.').positive('Line number must be a whole number above 0.')]).optional()
    .transform((v) => (v === '' || v == null ? null : Number(v))),
  itemCode: z.string().trim().optional().default(''), description: blank, material: blank,
  qty: z.union([z.literal(''), z.coerce.number()]).optional().transform((v) => (v === '' || v == null ? 0 : Number(v))),
  unit: z.string().trim().optional().default('Nos'),
  price: z.union([z.literal(''), z.null(), z.coerce.number().nonnegative('Price cannot be negative.')]).optional().transform((v) => (v === '' || v == null ? null : Number(v))),
  deliveryDate: optDate, drawingRef: blank, partialDispatch: z.boolean().optional().default(false),
});
const PoInput = z.object({
  customerId: blank, poNo: blank, dueDate: z.union([isoDate, z.literal('')]).optional().default(''),
  poDate: z.union([isoDate, z.literal('')]).optional().default(''), plantNo: blank,
  contact: z.object({ name: blank, phone: blank, email: blank }).optional().default({ name: '', phone: '', email: '' }),
  lines: z.array(LineInput).optional().default([]),
  source: z.enum(['manual', 'uploaded']).optional().default('manual'), file: FileRef.nullable().optional().default(null),
  intakeId: z.string().trim().max(30).optional(), // the emailed document this PO comes from
}).superRefine((p, k) => {
  // Same order of checks and the same messages as the original Add PO manually window.
  const head = !p.customerId ? 'customerId' : !p.poNo ? 'poNo' : !p.dueDate ? 'dueDate' : null;
  if (head) { k.addIssue({ code: 'custom', path: [head], message: HEAD_MSG }); return; }
  if (p.poDate && p.dueDate < p.poDate) { k.addIssue({ code: 'custom', path: ['dueDate'], message: 'Due date cannot be before the PO date.' }); return; }
  if (!p.lines.length) { k.addIssue({ code: 'custom', path: ['lines'], message: 'Add at least one line item.' }); return; }
  const no = (i: number) => p.lines[i].lineNo ?? (i + 1) * 10;
  const missing = p.lines.map((l, i) => (l.itemCode ? null : no(i))).filter((x) => x != null);
  if (missing.length) { k.addIssue({ code: 'custom', path: ['lines'], message: `Item code is required for line item${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.` }); return; }
  const seen = new Set<string>(); const nos = new Set<number>();
  p.lines.forEach((l, i) => {
    if (nos.has(no(i))) k.addIssue({ code: 'custom', path: ['lines', i, 'lineNo'], message: `Line number ${no(i)} is used twice on this PO.` });
    if (!(l.qty > 0)) k.addIssue({ code: 'custom', path: ['lines', i, 'qty'], message: `Quantity must be more than 0 for line item ${no(i)}.` });
    const key = normCode(l.itemCode);
    if (seen.has(key)) k.addIssue({ code: 'custom', path: ['lines', i, 'itemCode'], message: `Item ${l.itemCode} appears twice on this PO — combine the quantities into one line.` });
    seen.add(key); nos.add(no(i));
  });
});
const PO_FIELD: Record<string, string> = { DUPLICATE_PO: 'poNo' };

// Add a PO by hand: the PO and its lines are saved together by the database (create_purchase_order), which also
// refuses a PO number that already exists (BR-PO-001/003) unless every line of the earlier PO was discarded.
saleOrderRoutes.post('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const p = parse(PoInput, req.body);
    if (p.intakeId) {
      // a PO from an email: refuse before saving if someone already handled that email
      const e = await db.from('email_intake').select('id,status').eq('id', p.intakeId);
      const row = ((e.data as { status: string }[]) ?? [])[0];
      if (!row) throw new ApiError(404, 'not_found', 'The emailed document was not found.');
      if (!['to_check', 'needs_attention'].includes(row.status)) throw new ApiError(409, 'bad_state', 'This emailed PO was already added or discarded by someone else.');
    }
    const r = await db.rpc('create_purchase_order', { p: {
      poNo: p.poNo, customerId: p.customerId, poDate: p.poDate || null, dueDate: p.dueDate, plantNo: p.plantNo, contact: p.contact, source: p.source,
      lines: p.lines.map((l) => ({ ...l, lineNo: l.lineNo ?? undefined })),
    } });
    if (r.error) {
      const e = fromDb(r.error, 'purchase order');
      const field = PO_FIELD[e.code.toUpperCase()] ?? (/customer/i.test(e.message) ? 'customerId' : /due date/i.test(e.message) ? 'dueDate' : /line|item|quantity/i.test(e.message) ? 'lines' : undefined);
      throw Object.assign(e, { field });
    }
    if (p.file) {
      // keep the customer's original PO with it (uploaded POs)
      const f = await db.rpc('attach_po_file', { p_po_id: r.data as string, p_file: p.file });
      if (f.error) throw fromDb(f.error, 'purchase order');
    }
    if (p.intakeId) {
      const m = await db.rpc('email_intake_mark_added', { p_id: p.intakeId, p_po_id: r.data as string });
      if (m.error) throw fromDb(m.error, 'emailed document');
    }
    res.status(201).json((await loadPos(db, r.data as string))[0]);
  } catch (e) { next(e); }
});

const needVersion = (b: unknown) => {
  const v = Number((b as { version?: unknown })?.version);
  if (!Number.isInteger(v)) throw new ApiError(400, 'invalid', 'version is required (the one you loaded).');
  return v;
};
saleOrderRoutes.put('/:id/contact', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const version = needVersion(req.body);
    const c = parse(z.object({ name: blank, phone: blank, email: blank }), req.body);
    if (c.phone && !/^[+]?[\d\s-]{10,15}$/.test(c.phone)) throw Object.assign(new ApiError(400, 'invalid', 'Enter a valid phone number (10 digits).'), { field: 'phone' });
    if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) throw Object.assign(new ApiError(400, 'invalid', 'Enter a valid email address.'), { field: 'email' });
    const r = await db.rpc('set_po_contact', { p_po_id: req.params.id, p_version: version, p_contact: c });
    if (r.error) throw fromDb(r.error, 'purchase order');
    res.json((await loadPos(db, req.params.id))[0]);
  } catch (e) { next(e); }
});

// First opening of a PO (detail screen): its pending lines stop showing as "New".
saleOrderRoutes.post('/:id/viewed', async (req, res, next) => {
  try {
    const r = await ctx(req).db.rpc('mark_po_viewed', { p_po_id: req.params.id });
    if (r.error) throw fromDb(r.error, 'purchase order');
    res.status(204).end();
  } catch (e) { next(e); }
});

// ── PO line actions ─────────────────────────────────────────────────────────────────────────────
// Every action carries the line's version (as loaded); the database refuses it if someone changed the line meanwhile.
export const poLineRoutes = Router();
const rpc = async (db: Db, fn: string, args: Record<string, unknown>) => {
  const r = await db.rpc(fn, args);
  if (r.error) throw fromDb(r.error, 'PO line');
  return r.data;
};
const optVersion = (b: unknown) => {
  const v = (b as { version?: unknown })?.version;
  if (v == null || v === '') return null;
  if (!Number.isInteger(Number(v))) throw new ApiError(400, 'invalid', 'version must be the one you loaded.');
  return Number(v);
};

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

// Assembly check before acceptance (BR-ASM, SCN-005/006): free finished goods of each component and how many
// assemblies they cover. Read-only: nothing is reserved until the order's components are built.
const Component = z.object({ partNo: z.string().trim().min(1, 'Enter a component part number.'), qty: z.coerce.number().int('Component quantity must be a whole number.').positive('Component quantity must be more than 0.') });
poLineRoutes.post('/:id/assembly-check', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const a = parse(z.object({ components: z.array(Component).min(1, 'Add at least one component for the assembly.'), qty: z.coerce.number().positive().optional() }), req.body);
    const it = ((await db.from('po_items').select('*').eq('id', req.params.id)).data as ItemRow[] | null)?.[0];
    if (!it) throw new ApiError(404, 'not_found', 'PO line not found.');
    const make = a.qty ?? Number(it.qty);
    const [fg, prod] = await Promise.all([db.from('fg_stock_balance').select('code_norm,available'), db.from('products').select('code_norm,part_no,name')]);
    if (fg.error) throw fromDb(fg.error, 'finished goods');
    const free = new Map<string, number>();
    for (const r of (fg.data as { code_norm: string; available: number }[])) free.set(r.code_norm, (free.get(r.code_norm) ?? 0) + Number(r.available ?? 0));
    const names = new Map(((prod.data as { code_norm: string; name: string }[] | null) ?? []).map((p) => [p.code_norm, p.name]));
    const rows = a.components.map((c) => {
      const k = normCode(c.partNo); const f = free.get(k) ?? 0; const need = c.qty * make;
      return { partNo: c.partNo, name: names.get(k) ?? null, known: names.has(k), perAssembly: c.qty, need, free: f, short: Math.max(0, need - f), covers: Math.floor(f / c.qty) };
    });
    const buildable = Math.min(make, ...rows.map((r) => r.covers));
    res.json({ qty: make, buildable, full: buildable >= make, components: rows });
  } catch (e) { next(e); }
});

const AcceptInput = z.object({
  type: z.enum(['fg', 'inhouse', 'outsourced'], { message: 'Select In-house or Outsourced.' }),
  fgQty: z.coerce.number().min(0).optional().default(0),
  stages: z.array(z.object({ stageId: blank, stageName: z.string().trim().min(1, 'Enter a stage name.'), type: z.enum(['inhouse', 'outsourced']).optional().default('inhouse'), vendorId: blank, qcAfter: z.boolean().optional().default(false), expectedReturn: optDate })).optional().default([]),
  vendorId: blank, returnDate: optDate, rmSupply: z.enum(['', 'suru', 'vendor']).optional().default(''),
  express: z.boolean().optional().default(false),
  components: z.array(Component).optional().default([]),
  fgOverrideReason: blank, criteria: blank,
}).superRefine((a, k) => {
  if (a.type === 'outsourced') {
    if (!a.vendorId) k.addIssue({ code: 'custom', path: ['vendorId'], message: 'Select a vendor.' });
    else if (!a.returnDate) k.addIssue({ code: 'custom', path: ['returnDate'], message: 'Enter expected return date.' });
    else if (!a.rmSupply) k.addIssue({ code: 'custom', path: ['rmSupply'], message: 'Select whether Suru or the vendor supplies the raw material.' });
  }
  if (a.type === 'inhouse' && !a.stages.length && !a.components.length) k.addIssue({ code: 'custom', path: ['stages'], message: 'Select at least one manufacturing stage.' });
  const nv = a.stages.find((s) => s.type === 'outsourced' && !s.vendorId);
  if (nv) k.addIssue({ code: 'custom', path: ['stages'], message: `Select the vendor for outsourced stage ${nv.stageName}.` });
});
// Accept: the FG override reason (if any), the line and its order are saved together (accept_po_line_checked → accept_po_line).
poLineRoutes.post('/:id/accept', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const version = optVersion(req.body);
    const a = parse(AcceptInput, req.body);
    const orderId = await rpc(db, 'accept_po_line_checked', {
      p_po_item_id: req.params.id, p_version: version, p_fg_override_reason: a.fgOverrideReason || null, p_type: a.type,
      p_stages: a.stages.map((s) => ({ stage_id: s.stageId || null, stage_name: s.stageName, type: s.type, vendor_id: s.vendorId || null, qc_after: s.qcAfter, expected_return: s.expectedReturn })),
      p_fg_qty: a.fgQty, p_vendor_id: a.vendorId || null, p_return_date: a.returnDate, p_rm_supply: a.rmSupply || null,
      p_express: a.express, p_components: a.components, p_criteria: a.criteria ? { notes: a.criteria } : {},
    });
    res.status(201).json({ orderId });
  } catch (e) { next(e); }
});
const decide = (action: 'discuss' | 'discard' | 'restore', key: 'note' | 'reason' | null, message: string) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const version = optVersion(req.body);
    const text = key ? parse(z.object({ [key]: z.preprocess((v) => v ?? '', z.string().trim().min(1, message)) }), req.body)[key] as string : null;
    await rpc(ctx(req).db, 'decide_po_line', { p_po_item_id: req.params.id, p_version: version, p_action: action, p_text: text });
    res.status(204).end();
  } catch (e) { next(e); }
};
poLineRoutes.post('/:id/discuss', decide('discuss', 'note', 'Enter what needs to be discussed with the customer.'));
poLineRoutes.post('/:id/discard', decide('discard', 'reason', 'Enter the reason for discarding.'));
poLineRoutes.post('/:id/restore', decide('restore', null, ''));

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
