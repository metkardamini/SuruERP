import { Router } from 'express';
import { z } from 'zod';
import { FileRef } from './files.js';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { parse } from './admin.js';

// QC: one queue of everything waiting for inspection (stage checkpoints, vendor returns, final inspection,
// inward RM lots, FG batches), one way to record a result (record_inspection in the database), inspection
// history, and the rework decision (decide_rework). The database checks the role, quantities and state.

type Db = ReturnType<typeof ctx>['db'];
const blank = z.string().trim().optional().default('');
const rpc = async (db: Db, fn: string, args: Record<string, unknown>) => {
  const r = await db.rpc(fn, args);
  if (r.error) throw fromDb(r.error, 'inspection');
  return r.data;
};

type Row = Record<string, any>;
export const qcRoutes = Router();

qcRoutes.get('/queue', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [st, ord, lots, stock, batches, insp] = await Promise.all([
      db.from('order_stages').select('*').eq('qc_status', 'awaiting'),
      db.from('orders').select('*'),
      db.from('rm_lots').select('*'),
      db.from('rm_stock').select('id,part_no,name,grade,uom'),
      db.from('fg_batches').select('*').eq('qc_status', 'pending'),
      db.from('qc_inspections').select('order_stage_id,qty_passed,inspected_at'),
    ]);
    for (const x of [st, ord]) if (x.error) throw fromDb(x.error, 'inspection');
    const orders = new Map(((ord.data as Row[]) ?? []).map((o) => [o.id, o]));
    const allStages = ((await db.from('order_stages').select('order_id,seq,id,qty_good,qc_after')).data as Row[] | null) ?? [];
    const stockBy = new Map(((stock.data as Row[]) ?? []).map((s) => [s.id, s]));
    const passedFor = (stageId: string) => (((insp.data as Row[]) ?? []).filter((q) => q.order_stage_id === stageId).sort((a, b) => String(b.inspected_at).localeCompare(String(a.inspected_at)))[0]?.qty_passed);
    const items: Row[] = [];
    for (const s of (st.data as Row[]) ?? []) {
      const o = orders.get(s.order_id); if (!o || ['cancelled', 'on_hold'].includes(o.status)) continue;
      items.push({ checkpoint: s.type === 'outsourced' ? 'outsourced_return' : 'stage', subjectId: s.id, title: `After ${s.stage_name}`, orderId: o.id, itemCode: o.customer_item_no,
        description: o.description, customer: o.customer, qty: Number(s.qty_good), unit: o.unit, vendor: s.vendor_name, since: s.returned_on ?? s.finished_at, canRework: true });
    }
    for (const o of ((ord.data as Row[]) ?? []).filter((x) => x.status === 'awaiting_final_qc')) {
      const last = allStages.filter((s) => s.order_id === o.id).sort((a, b) => b.seq - a.seq)[0];
      const made = last ? (last.qc_after ? Number(passedFor(last.id) ?? last.qty_good) : Number(last.qty_good)) : Number(o.mfg_qty);
      items.push({ checkpoint: 'final', subjectId: o.id, title: 'Final inspection', orderId: o.id, itemCode: o.customer_item_no, description: o.description, customer: o.customer,
        qty: made, unit: o.unit, vendor: null, since: o.updated_at, canRework: true });
    }
    // FG reserved from stock at acceptance must pass a final inspection before it can be dispatched (BR-FG-007).
    for (const o of ((ord.data as Row[]) ?? []).filter((x) => !['cancelled', 'closed', 'dispatched', 'on_hold'].includes(x.status))) {
      const open = Number(o.extra?.fg_from_stock ?? 0) - Number(o.extra?.fg_stock_released ?? 0);
      if (open > 0) items.push({ checkpoint: 'fg_release', subjectId: o.id, title: 'Final inspection — FG from stock', orderId: o.id, itemCode: o.customer_item_no,
        description: o.description, customer: o.customer, qty: open, unit: o.unit, vendor: null, since: o.created_at, canRework: false });
    }
    for (const l of ((lots.data as Row[]) ?? []).filter((x) => ['awaiting_inspection', 'tc_pending'].includes(x.status))) {
      const s = stockBy.get(l.rm_stock_id);
      items.push({ checkpoint: 'rm_lot', subjectId: l.id, title: l.status === 'tc_pending' ? 'Inward inspection — test certificate pending' : 'Inward inspection', orderId: null,
        itemCode: s?.part_no ?? l.rm_stock_id, description: [s?.grade, s?.name].filter(Boolean).join(' · '), customer: null, qty: Number(l.qty_received), unit: l.unit,
        vendor: l.supplier_id, heatNo: l.heat_no, grnRef: l.grn_ref, tcPending: l.status === 'tc_pending', since: l.received_on ?? l.created_at, canRework: false });
    }
    for (const b of ((batches.data as Row[]) ?? [])) {
      items.push({ checkpoint: 'fg_batch', subjectId: b.id, title: `FG batch inspection (${b.source})`, orderId: b.order_id, itemCode: b.part_no, description: b.batch_no ?? '', customer: null,
        qty: Number(b.qty_produced), unit: 'Nos', vendor: b.vendor_or_operator, since: b.created_at, canRework: false });
    }
    res.json(items.sort((a, b) => String(a.since ?? '').localeCompare(String(b.since ?? ''))));
  } catch (e) { next(e); }
});

const InspectInput = z.object({
  checkpoint: z.enum(['stage', 'outsourced_return', 'final', 'fg_release', 'fg_batch', 'rm_lot']),
  subjectId: z.string().min(1), passed: z.coerce.number().min(0), failed: z.coerce.number().min(0).optional().default(0),
  reason: blank, notes: blank, disposition: z.enum(['scrap', 'rework']).optional().default('scrap'), replace: z.boolean().optional().default(false), bin: blank,
  photos: z.array(FileRef).max(10, 'At most 10 photos.').optional().default([]),
}).refine((x) => !(x.failed > 0 && !x.reason), { message: 'Enter the failure reason.', path: ['reason'] })
  .refine((x) => x.passed + x.failed > 0, { message: 'Enter the passed and failed quantities.', path: ['passed'] });
qcRoutes.post('/inspect', async (req, res, next) => {
  try {
    const i = parse(InspectInput, req.body);
    const id = await rpc(ctx(req).db, 'record_inspection', {
      p_checkpoint: i.checkpoint, p_subject_id: i.subjectId, p_passed: i.passed, p_failed: i.failed, p_reason: i.reason || null, p_notes: i.notes || null,
      p_disposition: i.disposition, p_replace: i.replace, p_photos: i.photos, p_bin: i.bin || null,
    });
    res.status(201).json({ inspectionId: id });
  } catch (e) { next(e); }
});

qcRoutes.get('/history', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [q, s, o, st, lots, stock, fb] = await Promise.all([
      db.from('qc_inspections').select('*'), db.from('staff').select('id,name'), db.from('orders').select('id,customer,customer_item_no,description,unit'),
      db.from('order_stages').select('id,stage_name,vendor_name,type'), db.from('rm_lots').select('id,rm_stock_id,heat_no,rm_order_id'),
      db.from('rm_stock').select('id,part_no,name,grade'), db.from('fg_batches').select('id,part_no'),
    ]);
    if (q.error) throw fromDb(q.error, 'inspection');
    const map = <T extends Row>(r: { data: unknown }) => new Map((((r.data as T[] | null) ?? [])).map((x) => [x.id as string, x]));
    const names = map(s); const orders = map(o); const stages = map(st); const lotBy = map(lots); const stockBy = map(stock); const fgBy = map(fb);
    res.json(((q.data as Row[]) ?? []).sort((a, b) => String(b.inspected_at).localeCompare(String(a.inspected_at))).map((x) => {
      const ord = x.order_id ? orders.get(x.order_id) : null; const stg = x.order_stage_id ? stages.get(x.order_stage_id) : null;
      const lot = x.rm_lot_id ? lotBy.get(x.rm_lot_id) : null; const rm = lot ? stockBy.get(lot.rm_stock_id) : null;
      const type = x.rm_lot_id ? 'Inward RM' : x.fg_batch_id ? 'FG batch' : String(x.checkpoint ?? '').toLowerCase().startsWith('final') ? 'Final inspection' : stg?.type === 'outsourced' || x.subject_type === 'outsourced_return' ? 'Outsourced return' : 'Stage QC';
      return {
        id: x.id, at: x.inspected_at, checkpoint: x.checkpoint, subjectType: x.subject_type, type, orderId: x.order_id, rmLotId: x.rm_lot_id, fgBatchId: x.fg_batch_id,
        item: ord?.customer_item_no ?? rm?.part_no ?? (x.fg_batch_id ? fgBy.get(x.fg_batch_id)?.part_no : null) ?? '', description: ord?.description ?? rm?.name ?? '',
        customer: ord?.customer ?? '', stage: stg?.stage_name ?? '', vendor: stg?.vendor_name ?? '', heatNo: lot?.heat_no ?? '', unit: ord?.unit ?? 'Nos',
        inspected: Number(x.qty_inspected), passed: Number(x.qty_passed), failed: Number(x.qty_failed), result: x.result, reason: x.failure_reason ?? '', notes: x.notes ?? '',
        disposition: x.extra?.disposition ?? null, photos: (x.photos ?? []) as FileRef[], inspector: names.get(x.inspector_id)?.name ?? '',
      };
    }));
  } catch (e) { next(e); }
});

// Rework: orders with pieces waiting for a decision, and the decision itself.
qcRoutes.get('/rework', async (req, res, next) => {
  try {
    const r = await ctx(req).db.from('orders').select('*');
    if (r.error) throw fromDb(r.error, 'order');
    res.json(((r.data as Row[]) ?? []).filter((o) => Number(o.extra?.pending_rework ?? 0) > 0 && !['cancelled', 'closed'].includes(o.status)).map((o) => ({
      orderId: o.id, itemCode: o.customer_item_no, description: o.description, customer: o.customer, unit: o.unit, pending: Number(o.extra.pending_rework), status: o.status,
    })));
  } catch (e) { next(e); }
});
const ReworkInput = z.object({
  qty: z.coerce.number().positive('Enter the quantity.'), action: z.enum(['rework', 'scrap']),
  stages: z.array(z.object({ stageId: blank, stageName: z.string().trim().min(1), type: z.enum(['inhouse', 'outsourced']).optional().default('inhouse'), qcAfter: z.boolean().optional().default(true) })).optional().default([]),
  vendorId: blank, returnDate: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal(''), z.null()]).optional().transform((v) => v || null), reason: blank,
}).refine((x) => !(x.action === 'scrap' && !x.reason), { message: 'Enter the reason for scrapping.', path: ['reason'] });
qcRoutes.post('/rework/:orderId', async (req, res, next) => {
  try {
    const r = parse(ReworkInput, req.body);
    if (r.action === 'rework' && !r.vendorId && !r.stages.length) throw new ApiError(400, 'invalid', 'Select the rework stages, or a vendor.');
    const newOrder = await rpc(ctx(req).db, 'decide_rework', {
      p_order_id: req.params.orderId, p_qty: r.qty, p_action: r.action,
      p_stages: r.stages.map((s) => ({ stage_id: s.stageId || null, stage_name: s.stageName, type: s.type, qc_after: s.qcAfter })),
      p_vendor_id: r.vendorId || null, p_return_date: r.returnDate, p_reason: r.reason || null,
    });
    res.status(201).json({ reworkOrder: newOrder });
  } catch (e) { next(e); }
});
