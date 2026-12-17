import { Router } from 'express';
import { z } from 'zod';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { parse } from './admin.js';
import { normCode } from '../lib/validate.js';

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
  challan_no?: string | null; return_challan_no?: string | null; assigned_staff_id?: string | null; version?: number;
};
const toStage = (s: StageRow) => ({
  id: s.id, seq: s.seq, stageId: s.stage_id, name: s.stage_name, type: s.type, vendorId: s.vendor_id, vendor: s.vendor_name, status: s.status,
  qcAfter: s.qc_after, qcStatus: s.qc_status, qtyIn: Number(s.qty_in), qtyGood: Number(s.qty_good), qtyRejected: Number(s.qty_rejected), qtyRework: Number(s.qty_rework),
  startedAt: s.started_at, finishedAt: s.finished_at, sentOn: s.sent_on, expectedReturn: s.expected_return, returnedOn: s.returned_on, notes: s.notes ?? '',
  challanNo: s.challan_no ?? null, returnChallanNo: s.return_challan_no ?? null, operatorId: s.assigned_staff_id ?? null, operator: null as string | null, version: s.version ?? 1,
});
type StageOut = ReturnType<typeof toStage>;
/** The stage that needs attention next: in progress, waiting for QC, or the first pending one. */
const currentStage = (st: StageOut[]) => st.find((s) => s.status === 'In Progress') ?? st.find((s) => s.qcStatus === 'awaiting') ?? st.find((s) => s.status === 'Pending') ?? null;
type Progress = { order_id: string; stages_total: number; stages_done: number; current_stage: string | null; awaiting_qc: boolean | null };
const today = () => new Date().toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const ACTIVE = ['accepted', 'awaiting_rm', 'in_production', 'on_hold', 'awaiting_final_qc'];

/** BR-WF-003 / BR-DB-002: what is holding the order up, who must act, and the next action. `blocked` = someone other than the shop floor must act. */
export function blockerOf(o: { status: string; holdReason: string | null; waitingOnRm: boolean; rmError: string | null; pendingRework: number; unit: string; current: StageOut | null; stages: StageOut[]; mfgQty: number }) {
  const cur = o.current;
  if (o.status === 'on_hold') return { blocked: true, reason: `On hold${o.holdReason ? `: ${o.holdReason}` : ''}`, role: 'PPC', next: 'Resume the order' };
  if (o.waitingOnRm || o.status === 'awaiting_rm') return { blocked: true, reason: 'Waiting for raw material', role: 'Procurement', next: 'Confirm the raw material when it arrives' };
  if (o.rmError && o.mfgQty > 0) return { blocked: true, reason: `BOM problem: ${o.rmError}`, role: 'Admin / PPC', next: 'Correct the BOM' };
  if (o.pendingRework > 0) return { blocked: true, reason: `${o.pendingRework} ${o.unit} waiting for a rework decision`, role: 'QC / PPC', next: 'Decide scrap or rework' };
  if (cur?.qcStatus === 'awaiting') return { blocked: true, reason: `Waiting for QC after ${cur.name}`, role: 'QC', next: `Inspect ${cur.name}` };
  if (o.status === 'awaiting_final_qc') return { blocked: true, reason: 'Waiting for final inspection', role: 'QC', next: 'Final inspection' };
  if (cur?.type === 'outsourced' && cur.status === 'In Progress') {
    const late = !!cur.expectedReturn && cur.expectedReturn < today();
    return { blocked: late, reason: late ? `Vendor late: ${cur.vendor ?? 'vendor'} was due back ${cur.expectedReturn}` : `At ${cur.vendor ?? 'vendor'}${cur.expectedReturn ? `, due back ${cur.expectedReturn}` : ''}`, role: 'Procurement', next: late ? 'Chase the vendor' : 'Receive back from the vendor' };
  }
  if (cur?.type === 'outsourced') return { blocked: false, reason: `Ready to send to ${cur.vendor ?? 'vendor'}`, role: 'PPC / Procurement', next: 'Send with the job-work challan' };
  if (cur?.status === 'In Progress') return { blocked: false, reason: `${cur.name} in progress`, role: 'Production', next: `Complete ${cur.name}` };
  if (cur) return { blocked: false, reason: `Waiting to start ${cur.name}`, role: 'Production', next: `Start ${cur.name}` };
  return null;
}

const toOrder = (o: OrderRow, stages: StageOut[], prog?: Progress) => {
  const rm = (o.extra?.rm_check ?? null) as { short?: { label: string; short: number; unit: string }[]; supported_qty?: number; error?: string } | null;
  const cur = currentStage(stages);
  const out = {
    id: o.id, processOrderId: o.process_order_id, poId: o.po_id, poItemId: o.po_item_id, poNo: o.po_no ?? '', customer: o.customer ?? '', itemCode: o.customer_item_no ?? '',
    description: o.description ?? '', partType: o.part_type ?? 'single', qty: Number(o.qty), unit: o.unit ?? 'Nos', fgQty: Number(o.fg_qty), mfgQty: Number(o.mfg_qty),
    mfgType: o.mfg_type, vendor: o.vendor, rmSupply: o.rm_supply, batchId: o.batch_id, deliveryDate: o.delivery_date, dueDate: o.due_date, express: o.express,
    prodStarted: o.prod_started, rmIssued: !!o.extra?.rm_issued, qtyDispatched: Number(o.qty_dispatched), waitingOnRm: o.waiting_on_rm, linkedFrom: o.linked_from_order,
    status: o.status, holdReason: (o.extra?.hold_reason as string) ?? null, pendingRework: Number(o.extra?.pending_rework ?? 0),
    rmShort: rm?.short?.length ? rm.short : [], rmSupported: rm?.supported_qty ?? null, rmError: rm?.error ?? null,
    createdAt: o.created_at ?? null, version: o.version, stages, current: cur, queueRank: o.extra?.queue_rank == null ? null : Number(o.extra.queue_rank),
  };
  // Stage progress from the database's order_progress view (BR-MFG-007); falls back to the stages themselves.
  const total = Number(prog?.stages_total ?? stages.length), done = Number(prog?.stages_done ?? stages.filter((x) => ['Completed', 'Skipped'].includes(x.status)).length);
  const pct = total ? Math.round((done / total) * 100) : 0;
  const due = out.deliveryDate ?? out.dueDate;
  const daysLeft = due ? daysBetween(today(), due) : null;
  // Original isOrderAtRisk: ≤3 days left and <80 % done, or ≤1 day left and not finished (past due counts).
  const live = ACTIVE.includes(o.status) && o.status !== 'on_hold';
  const atRisk = live && daysLeft != null && ((daysLeft <= 3 && pct < 80) || (daysLeft <= 1 && pct < 100));
  // Days the order has sat at its current stage (original daysInCurrentStage): since the previous stage finished, else since acceptance.
  const idx = cur ? stages.indexOf(cur) : -1;
  const entered = idx > 0 ? stages[idx - 1].finishedAt : out.createdAt;
  const daysInStage = cur && entered ? Math.max(0, daysBetween(entered.slice(0, 10), today())) : null;
  return { ...out, progress: { done, total, pct }, daysLeft, atRisk, daysInStage, blocker: blockerOf(out) };
};

async function loadOrders(db: Db, id?: string) {
  let oq = db.from('orders').select('*');
  let sq = db.from('order_stages').select('*');
  let pq = db.from('order_progress').select('*');
  if (id) { oq = oq.eq('id', id); sq = sq.eq('order_id', id); pq = pq.eq('order_id', id); }
  const [o, s, p, people] = await Promise.all([oq, sq, pq, db.from('staff').select('id,name')]);
  const names = new Map(((people.data as { id: string; name: string }[] | null) ?? []).map((x) => [x.id, x.name]));
  if (o.error) throw fromDb(o.error, 'order');
  if (s.error) throw fromDb(s.error, 'order stage');
  const progress = new Map(((p.data as Progress[] | null) ?? []).map((x) => [x.order_id, x]));
  const by = new Map<string, StageOut[]>();
  for (const st of (s.data as StageRow[]).sort((a, b) => a.seq - b.seq)) by.set(st.order_id, [...(by.get(st.order_id) ?? []), { ...toStage(st), operator: st.assigned_staff_id ? names.get(st.assigned_staff_id) ?? null : null }]);
  return (o.data as OrderRow[]).map((x) => toOrder(x, by.get(x.id) ?? [], progress.get(x.id)));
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
// Every action carries the stage version the user loaded: if someone else moved the stage on meanwhile the database
// refuses it (409 stale). The *_checked functions (migration 023) wrap the 016 stage functions, which apply the rules.
const version = z.coerce.number({ message: 'version is required (the one you loaded).' }).int('version is required (the one you loaded).');
/** Points a database refusal at the form field it is about, so the screen can mark it. */
const FIELD: Record<string, string> = { bad_operator: 'operatorId', no_reason: 'reason', no_challan: 'challanNo', no_return_date: 'expectedReturn' };
const stageRpc = async (db: Db, fn: string, args: Record<string, unknown>, qtyField?: string) => {
  const r = await db.rpc(fn, args);
  if (r.error) {
    const e = fromDb(r.error, 'stage');
    const field = FIELD[e.code] ?? (e.code === 'qty_mismatch' ? qtyField : undefined);
    if (e.code === 'bad_operator') e.status = 400;
    throw field ? Object.assign(e, { field }) : e;
  }
};
export const orderStageRoutes = Router();
orderStageRoutes.post('/:id/start', async (req, res, next) => {
  try {
    const c = parse(z.object({ version, operatorId: z.string().trim().nullish().transform((v) => v || null) }), req.body);
    await stageRpc(ctx(req).db, 'start_stage_checked', { p_stage_id: req.params.id, p_version: c.version, p_operator_id: c.operatorId });
    res.status(204).end();
  } catch (e) { next(e); }
});
// Original ERP checks (subStage): whole numbers ≥ 0, rejected pieces need a reason.
const n0 = z.coerce.number({ message: 'Enter the good quantity.' }).int('Quantities are whole pieces.').min(0, 'Quantities cannot be negative.');
const CompleteInput = z.object({ version, good: n0, rejected: n0.optional().default(0), rework: n0.optional().default(0), reason: blank, notes: blank })
  .refine((c) => !(c.rejected > 0 && !c.reason), { message: 'Enter the reason for the rejected quantity.', path: ['reason'] });
orderStageRoutes.post('/:id/complete', async (req, res, next) => {
  try {
    const c = parse(CompleteInput, req.body);
    await stageRpc(ctx(req).db, 'complete_stage_checked', { p_stage_id: req.params.id, p_version: c.version, p_good: c.good, p_rejected: c.rejected, p_rework: c.rework, p_reason: c.reason || null, p_notes: c.notes || null }, 'good');
    res.status(204).end();
  } catch (e) { next(e); }
});
const SendInput = z.object({
  version, challanNo: z.string().trim().min(1, 'Enter the job-work challan number sent with the material.'),
  expectedReturn: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter expected return date.'), z.literal(''), z.null()]).optional().transform((v) => v || null),
  notes: blank,
});
orderStageRoutes.post('/:id/send', async (req, res, next) => {
  try {
    const c = parse(SendInput, req.body);
    await stageRpc(ctx(req).db, 'send_outsourced_checked', { p_stage_id: req.params.id, p_version: c.version, p_challan_no: c.challanNo, p_expected_return: c.expectedReturn, p_notes: c.notes || null });
    res.status(204).end();
  } catch (e) { next(e); }
});
orderStageRoutes.post('/:id/receive', async (req, res, next) => {
  try {
    const c = parse(z.object({ version, qty: z.coerce.number({ message: 'Enter the quantity received back.' }).positive('Enter the quantity received back.'), returnChallan: blank, notes: blank }), req.body);
    await stageRpc(ctx(req).db, 'receive_outsourced_checked', { p_stage_id: req.params.id, p_version: c.version, p_qty: c.qty, p_return_challan: c.returnChallan || null, p_notes: c.notes || null }, 'qty');
    res.status(204).end();
  } catch (e) { next(e); }
});

// ── Production queue ────────────────────────────────────────────────────────────────────────────
// The next stage of every active order this person may work on. Production staff see only their own in-house stages.
// Orders waiting on raw material are left out until procurement confirms the RM (BR-MFG-016, SCN-036); they show on the
// dashboard's "Partial / Waiting on RM" tab. Order: the planners' own order (set_queue_priority) where they set one;
// orders without a place are slotted in by express first, then due date (original reconcileProdQueueOrder).
type Ord = Awaited<ReturnType<typeof loadOrders>>[number];
const defaultSort = (a: Ord, b: Ord) => Number(b.express) - Number(a.express)
  || String(a.deliveryDate ?? a.dueDate ?? '9').localeCompare(String(b.deliveryDate ?? b.dueDate ?? '9')) || a.id.localeCompare(b.id);
export function queueOrder(list: Ord[]): Ord[] {
  const ranked = list.filter((o) => o.queueRank != null).sort((a, b) => a.queueRank! - b.queueRank!);
  const def = [...list].sort(defaultSort);
  const out = [...ranked];
  for (const o of def) {
    if (o.queueRank != null) continue;
    // Insert before the first ranked order that comes after it in the default order.
    const after = def.slice(def.indexOf(o) + 1).find((x) => out.includes(x));
    if (after) out.splice(out.indexOf(after), 0, o); else out.push(o);
  }
  return out;
}
export const queueRoutes = Router();
queueRoutes.get('/', async (req, res, next) => {
  try {
    const { db, staff } = ctx(req);
    const planner = ['admin', 'prodmgr', 'ppc'].includes(staff.role);
    const all = await loadOrders(db);
    // 15 Dec decision: orders waiting on raw material stay in the queue with Start greyed out (and the reason), as do
    // orders whose product has no bill of material yet — production cannot start until the BOM is declared.
    const eligible = all
      .filter((o) => ['accepted', 'awaiting_rm', 'in_production', 'on_hold'].includes(o.status) && o.mfgQty > 0 && o.current)
      .filter((o) => planner || (o.current!.type === 'inhouse' && staff.stages.includes(o.current!.name)));
    const notStarted = eligible.filter((o) => !o.rmIssued && !(o.partType === 'assembly' || (o.mfgType === 'outsourced' && o.rmSupply === 'vendor')));
    const noBom = new Set<string>();
    if (notStarted.length) {
      const r = await db.rpc('codes_without_bom', { p_codes: [...new Set(notStarted.map((o) => o.itemCode))] });
      if (r.error) throw fromDb(r.error, 'bill of material');
      for (const c of (r.data as string[] | null) ?? []) noBom.add(normCode(c));
    }
    const startBlock = (o: (typeof eligible)[number]) => {
      if (o.rmIssued) return null;
      if (o.waitingOnRm || o.status === 'awaiting_rm') return { code: 'waiting_on_rm', reason: 'Waiting for raw material — Procurement must confirm the RM first.' };
      if (notStarted.includes(o) && noBom.has(normCode(o.itemCode))) return { code: 'no_bom', reason: `No bill of material for ${o.itemCode} — PPC must add the BOM before production can start.` };
      return null;
    };
    res.json(queueOrder(eligible).map((o, i) => ({ pos: i + 1, order: { ...o, stages: undefined }, stage: o.current, stageCount: o.stages.length, startBlock: startBlock(o) })));
  } catch (e) { next(e); }
});
queueRoutes.post('/priority', async (req, res, next) => {
  try {
    const c = parse(z.object({ orderIds: z.array(z.string().trim().min(1)).min(1, 'Nothing to order.') }), req.body);
    await rpc(ctx(req).db, 'set_queue_priority', { p_order_ids: c.orderIds });
    res.status(204).end();
  } catch (e) { next(e); }
});
// Who can be named as the operator of a stage (original openStage): active production staff assigned to it, or all
// production staff when nobody is assigned to that stage.
queueRoutes.get('/operators', async (req, res, next) => {
  try {
    const stage = String(req.query.stage ?? '');
    const r = await ctx(req).db.from('staff').select('id,name,role,stages,active');
    if (r.error) throw fromDb(r.error, 'staff');
    const prod = ((r.data as { id: string; name: string; role: string; stages: string[] | null; active: boolean }[]) ?? []).filter((x) => x.active && x.role === 'staff');
    const qualified = prod.filter((x) => (x.stages ?? []).includes(stage));
    res.json({ qualified: qualified.length > 0, staff: (qualified.length ? qualified : prod).map((x) => ({ id: x.id, name: x.name })).sort((a, b) => a.name.localeCompare(b.name)) });
  } catch (e) { next(e); }
});
