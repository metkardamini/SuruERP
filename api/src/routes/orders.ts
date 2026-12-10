import { Router } from 'express';
import { z } from 'zod';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { parse } from './admin.js';

// Production: orders, their stages and the production queue. Every change (start production with the
// RM shortage choice, start / complete a stage, send to and receive from a vendor, hold, resume, cancel)
// is a database business function; this file only reads, shapes and passes the user's choice on.

type Db = ReturnType<typeof ctx>['db'];
const blank = z.string().trim().optional().default('');
const optDate = z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal(''), z.null()]).optional().transform((v) => v || null);

type OrderRow = {
  id: string; process_order_id: string | null; po_id: string | null; po_item_id: string | null; po_no: string | null; customer: string | null; customer_item_no: string | null;
  description: string | null; part_type: string | null; qty: number; unit: string | null; fg_qty: number; fg_qty_released: number | null; mfg_qty: number; mfg_type: string | null;
  vendor: string | null; rm_supply: string | null; batch_id: string | null; delivery_date: string | null; due_date: string | null; express: boolean; prod_started: boolean;
  qty_dispatched: number; waiting_on_rm: boolean; linked_from_order: string | null; status: string; extra: Record<string, unknown>; created_at?: string; version: number;
};
type StageRow = {
  id: string; order_id: string; seq: number; stage_id: string | null; stage_name: string; type: 'inhouse' | 'outsourced'; vendor_id: string | null; vendor_name: string | null;
  status: string; qc_after: boolean; qc_status: string | null; qty_in: number; qty_good: number; qty_rejected: number; qty_rework: number;
  started_at: string | null; finished_at: string | null; sent_on: string | null; expected_return: string | null; returned_on: string | null; notes: string | null;
  challan_no?: string | null; return_challan_no?: string | null;
};
const toStage = (s: StageRow) => ({
  id: s.id, seq: s.seq, stageId: s.stage_id, name: s.stage_name, type: s.type, vendorId: s.vendor_id, vendor: s.vendor_name, status: s.status,
  qcAfter: s.qc_after, qcStatus: s.qc_status, qtyIn: Number(s.qty_in), qtyGood: Number(s.qty_good), qtyRejected: Number(s.qty_rejected), qtyRework: Number(s.qty_rework),
  startedAt: s.started_at, finishedAt: s.finished_at, sentOn: s.sent_on, expectedReturn: s.expected_return, returnedOn: s.returned_on, notes: s.notes ?? '',
  challanNo: s.challan_no ?? null, returnChallanNo: s.return_challan_no ?? null,
});
type StageOut = ReturnType<typeof toStage>;
/** The stage that needs attention next: in progress, waiting for QC, or the first pending one. */
const currentStage = (st: StageOut[]) => st.find((s) => s.status === 'In Progress') ?? st.find((s) => s.qcStatus === 'awaiting') ?? st.find((s) => s.status === 'Pending') ?? null;
const toOrder = (o: OrderRow, stages: StageOut[]) => {
  const rm = (o.extra?.rm_check ?? null) as { short?: { label: string; short: number; unit: string }[]; supported_qty?: number; error?: string } | null;
  const cur = currentStage(stages);
  return {
    id: o.id, processOrderId: o.process_order_id, poId: o.po_id, poItemId: o.po_item_id, poNo: o.po_no ?? '', customer: o.customer ?? '', itemCode: o.customer_item_no ?? '',
    description: o.description ?? '', partType: o.part_type ?? 'single', qty: Number(o.qty), unit: o.unit ?? 'Nos', fgQty: Number(o.fg_qty), mfgQty: Number(o.mfg_qty),
    mfgType: o.mfg_type, vendor: o.vendor, rmSupply: o.rm_supply, batchId: o.batch_id, deliveryDate: o.delivery_date, dueDate: o.due_date, express: o.express,
    prodStarted: o.prod_started, rmIssued: !!o.extra?.rm_issued, qtyDispatched: Number(o.qty_dispatched), waitingOnRm: o.waiting_on_rm, linkedFrom: o.linked_from_order,
    status: o.status, holdReason: (o.extra?.hold_reason as string) ?? null, pendingRework: Number(o.extra?.pending_rework ?? 0),
    rmShort: rm?.short?.length ? rm.short : [], rmSupported: rm?.supported_qty ?? null, rmError: rm?.error ?? null,
    createdAt: o.created_at ?? null, version: o.version, stages, current: cur,
  };
};

async function loadOrders(db: Db, id?: string) {
  let oq = db.from('orders').select('*');
  let sq = db.from('order_stages').select('*');
  if (id) { oq = oq.eq('id', id); sq = sq.eq('order_id', id); }
  const [o, s] = await Promise.all([oq, sq]);
  if (o.error) throw fromDb(o.error, 'order');
  if (s.error) throw fromDb(s.error, 'order stage');
  const by = new Map<string, StageOut[]>();
  for (const st of (s.data as StageRow[]).sort((a, b) => a.seq - b.seq)) by.set(st.order_id, [...(by.get(st.order_id) ?? []), toStage(st)]);
  return (o.data as OrderRow[]).map((x) => toOrder(x, by.get(x.id) ?? []));
}
const rpc = async (db: Db, fn: string, args: Record<string, unknown>) => {
  const r = await db.rpc(fn, args);
  if (r.error) throw fromDb(r.error, 'order');
  return r.data;
};

export const orderRoutes = Router();
orderRoutes.get('/', async (req, res, next) => {
  try {
    const all = await loadOrders(ctx(req).db);
    res.json(all.sort((a, b) => Number(b.express) - Number(a.express) || String(a.dueDate ?? '9').localeCompare(String(b.dueDate ?? '9')) || a.id.localeCompare(b.id)));
  } catch (e) { next(e); }
});
orderRoutes.get('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const o = (await loadOrders(db, req.params.id))[0];
    if (!o) throw new ApiError(404, 'not_found', 'Order not found.');
    const log = await db.from('activity_log').select('at,by_name,stage,status,notes').eq('order_id', o.id);
    res.json({ ...o, log: ((log.data as { at: string; by_name: string | null; stage: string | null; status: string | null; notes: string | null }[] | null) ?? []).sort((a, b) => b.at.localeCompare(a.at)).map((l) => ({ at: l.at, by: l.by_name ?? '', stage: l.stage ?? '', status: l.status ?? '', notes: l.notes ?? '' })) });
  } catch (e) { next(e); }
});

const StartInput = z.object({ mode: z.enum(['normal', 'hold', 'partial', 'override']).optional().default('normal'), reason: blank });
orderRoutes.post('/:id/start', async (req, res, next) => {
  try {
    const s = parse(StartInput, req.body);
    if ((s.mode === 'override' || s.mode === 'hold') && !s.reason) throw Object.assign(new ApiError(400, 'invalid', s.mode === 'hold' ? 'Enter the reason for the hold.' : 'Enter the reason for overriding the RM shortfall.'), { field: 'reason' });
    res.json(await rpc(ctx(req).db, 'start_production', { p_order_id: req.params.id, p_mode: s.mode, p_reason: s.reason || null }));
  } catch (e) { next(e); }
});
const Reason = (msg: string) => z.object({ reason: z.string().trim().min(1, msg) });
orderRoutes.post('/:id/hold', async (req, res, next) => {
  try { await rpc(ctx(req).db, 'hold_order', { p_order_id: req.params.id, p_reason: parse(Reason('Enter the reason for the hold.'), req.body).reason }); res.status(204).end(); } catch (e) { next(e); }
});
orderRoutes.post('/:id/resume', async (req, res, next) => {
  try { res.json({ status: await rpc(ctx(req).db, 'resume_order', { p_order_id: req.params.id, p_note: parse(z.object({ note: blank }), req.body).note || null }) }); } catch (e) { next(e); }
});
orderRoutes.get('/:id/cancel-impact', async (req, res, next) => {
  try { res.json(await rpc(ctx(req).db, 'order_cancel_impact', { p_order_id: req.params.id })); } catch (e) { next(e); }
});
orderRoutes.post('/:id/cancel', async (req, res, next) => {
  try { await rpc(ctx(req).db, 'cancel_order', { p_order_id: req.params.id, p_reason: parse(Reason('Enter a reason for cancelling.'), req.body).reason }); res.status(204).end(); } catch (e) { next(e); }
});

// ── Stage actions ───────────────────────────────────────────────────────────────────────────────
export const orderStageRoutes = Router();
orderStageRoutes.post('/:id/start', async (req, res, next) => {
  try { await rpc(ctx(req).db, 'start_stage', { p_stage_id: req.params.id }); res.status(204).end(); } catch (e) { next(e); }
});
const n0 = z.coerce.number().min(0, 'Quantities cannot be negative.');
const CompleteInput = z.object({ good: n0, rejected: n0.optional().default(0), rework: n0.optional().default(0), reason: blank, notes: blank })
  .refine((c) => !(c.rejected > 0 && !c.reason), { message: 'Enter the reason for the rejected quantity.', path: ['reason'] });
orderStageRoutes.post('/:id/complete', async (req, res, next) => {
  try {
    const c = parse(CompleteInput, req.body);
    await rpc(ctx(req).db, 'complete_stage', { p_stage_id: req.params.id, p_good: c.good, p_rejected: c.rejected, p_rework: c.rework, p_reason: c.reason || null, p_notes: c.notes || null });
    res.status(204).end();
  } catch (e) { next(e); }
});
orderStageRoutes.post('/:id/send', async (req, res, next) => {
  try {
    const c = parse(z.object({ challanNo: z.string().trim().min(1, 'Enter the job-work challan number sent with the material.'), expectedReturn: optDate, notes: blank }), req.body);
    await rpc(ctx(req).db, 'send_outsourced', { p_stage_id: req.params.id, p_challan_no: c.challanNo, p_expected_return: c.expectedReturn, p_notes: c.notes || null });
    res.status(204).end();
  } catch (e) { next(e); }
});
orderStageRoutes.post('/:id/receive', async (req, res, next) => {
  try {
    const c = parse(z.object({ qty: z.coerce.number().positive('Enter the quantity received back.'), returnChallan: blank, notes: blank }), req.body);
    await rpc(ctx(req).db, 'receive_outsourced', { p_stage_id: req.params.id, p_qty: c.qty, p_return_challan: c.returnChallan || null, p_notes: c.notes || null });
    res.status(204).end();
  } catch (e) { next(e); }
});

// Production queue: the next stage of every active order that this person may work on, express first, then due date.
export const queueRoutes = Router();
queueRoutes.get('/', async (req, res, next) => {
  try {
    const { db, staff } = ctx(req);
    const planner = ['admin', 'prodmgr', 'ppc'].includes(staff.role);
    const all = await loadOrders(db);
    const rows = all
      .filter((o) => ['accepted', 'awaiting_rm', 'in_production', 'on_hold'].includes(o.status) && o.mfgQty > 0 && o.current)
      .filter((o) => planner || (o.current!.type === 'inhouse' && staff.stages.includes(o.current!.name)))
      .sort((a, b) => Number(b.express) - Number(a.express) || String(a.dueDate ?? a.deliveryDate ?? '9').localeCompare(String(b.dueDate ?? b.deliveryDate ?? '9')))
      .map((o) => ({ order: { ...o, stages: undefined }, stage: o.current, stageCount: o.stages.length }));
    res.json(rows);
  } catch (e) { next(e); }
});
