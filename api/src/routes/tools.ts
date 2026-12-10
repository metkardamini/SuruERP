import { Router } from 'express';
import { z } from 'zod';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { parse } from './admin.js';

// Tools: tool register, who holds what (from the issue / return ledger), and calibration. Issue refuses a tool
// whose calibration is overdue or failed; all three changes are database business functions.
type Row = Record<string, any>;
type Db = ReturnType<typeof ctx>['db'];
const blank = z.string().trim().optional().default('');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31.');
const rpc = async (db: Db, fn: string, args: Record<string, unknown>) => { const r = await db.rpc(fn, args); if (r.error) throw fromDb(r.error, 'tool'); return r.data; };
const one = (r: { data: unknown }) => ((r.data as Row[] | null) ?? [])[0];

export const toolRoutes = Router();
toolRoutes.get('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [t, m] = await Promise.all([db.from('tools').select('*').order('id'), db.from('tool_movements').select('tool_id,type,qty,holder_name')]);
    if (t.error) throw fromDb(t.error, 'tool');
    const holders = new Map<string, Map<string, number>>();
    for (const x of (m.data as Row[]) ?? []) {
      if (!['issue', 'return'].includes(x.type)) continue;
      const h = holders.get(x.tool_id) ?? new Map(); h.set(x.holder_name, (h.get(x.holder_name) ?? 0) - Number(x.qty)); holders.set(x.tool_id, h);
    }
    const today = new Date().toISOString().slice(0, 10);
    res.json((t.data as Row[]).map((x) => {
      const h = [...(holders.get(x.id) ?? new Map()).entries()].filter(([, q]) => q > 0).map(([name, qty]) => ({ name, qty }));
      const out = h.reduce((n, y) => n + y.qty, 0);
      const cal = x.calibration ?? {};
      return { id: x.id, name: x.name, qty: Number(x.qty ?? 0), out, available: Number(x.qty ?? 0) - out, holders: h, inductedOn: x.inducted_on,
        calibration: cal.dueOn ? { lastOn: cal.lastOn, dueOn: cal.dueOn, result: cal.result, certificateNo: cal.certificateNo ?? '', overdue: cal.dueOn < today || cal.result === 'failed' } : null, version: x.version };
    }));
  } catch (e) { next(e); }
});
const ToolIn = z.object({ name: z.string().trim().min(1, 'Tool name is required.'), qty: z.coerce.number().int().min(1, 'Quantity must be at least 1.'), inductedOn: z.union([date, z.literal(''), z.null()]).optional().transform((v) => v || null) });
toolRoutes.post('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const t = parse(ToolIn, req.body);
    const id = await rpc(db, 'next_id', { p_prefix: 'TL' });
    const r = await db.from('tools').insert({ id, name: t.name, qty: t.qty, inducted_on: t.inductedOn }).select('id');
    if (r.error) throw fromDb(r.error, 'tool');
    res.status(201).json({ id });
  } catch (e) { next(e); }
});
toolRoutes.put('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const t = parse(ToolIn.extend({ version: z.coerce.number().int() }), req.body);
    const m = await db.from('tool_movements').select('type,qty').eq('tool_id', req.params.id);
    const out = ((m.data as Row[]) ?? []).filter((x) => ['issue', 'return'].includes(x.type)).reduce((n, x) => n - Number(x.qty), 0);
    if (t.qty < out) throw Object.assign(new ApiError(400, 'invalid', `${out} are issued out — the total cannot be less than that.`), { field: 'qty' });
    const r = await db.from('tools').update({ name: t.name, qty: t.qty, inducted_on: t.inductedOn, version: t.version }).eq('id', req.params.id).select('id');
    if (r.error) throw fromDb(r.error, 'tool');
    if (!r.data?.length) throw new ApiError(403, 'forbidden', 'You do not have permission to change tools.');
    res.status(204).end();
  } catch (e) { next(e); }
});
toolRoutes.get('/:id/history', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [m, c] = await Promise.all([db.from('tool_movements').select('*').eq('tool_id', req.params.id), db.from('tool_calibrations').select('*').eq('tool_id', req.params.id)]);
    if (m.error) throw fromDb(m.error, 'tool');
    res.json({
      movements: ((m.data as Row[]) ?? []).sort((a, b) => String(b.moved_at ?? b.created_at).localeCompare(String(a.moved_at ?? a.created_at))).map((x) => ({ id: x.id, at: x.moved_at ?? x.created_at, type: x.type, qty: Number(x.qty), holder: x.holder_name ?? '', note: x.note ?? '' })),
      calibrations: ((c.data as Row[]) ?? []).sort((a, b) => String(b.calibrated_on).localeCompare(String(a.calibrated_on))).map((x) => ({ id: x.id, on: x.calibrated_on, due: x.due_on, result: x.result, certificateNo: x.certificate_no ?? '', agency: x.agency ?? '' })),
    });
  } catch (e) { next(e); }
});
const Hand = z.object({ qty: z.coerce.number().positive('Enter the quantity.'), staffId: blank, holderName: blank, note: blank }).refine((x) => x.staffId || x.holderName, { message: 'Choose who receives / returns the tool.', path: ['staffId'] });
toolRoutes.post('/:id/issue', async (req, res, next) => {
  try { const h = parse(Hand, req.body); await rpc(ctx(req).db, 'tool_issue', { p_tool_id: req.params.id, p_qty: h.qty, p_staff_id: h.staffId || null, p_holder_name: h.holderName || null, p_note: h.note || null }); res.status(204).end(); } catch (e) { next(e); }
});
toolRoutes.post('/:id/return', async (req, res, next) => {
  try { const h = parse(Hand, req.body); await rpc(ctx(req).db, 'tool_return', { p_tool_id: req.params.id, p_qty: h.qty, p_staff_id: h.staffId || null, p_holder_name: h.holderName || null, p_note: h.note || null }); res.status(204).end(); } catch (e) { next(e); }
});
toolRoutes.post('/:id/calibration', async (req, res, next) => {
  try {
    const c = parse(z.object({ calibratedOn: date, dueOn: date, certificateNo: blank, agency: blank, result: z.enum(['ok', 'adjusted', 'failed']).optional().default('ok') })
      .refine((x) => x.dueOn >= x.calibratedOn, { message: 'The next due date cannot be before the calibration date.', path: ['dueOn'] }), req.body);
    res.status(201).json({ id: await rpc(ctx(req).db, 'record_calibration', { p_tool_id: req.params.id, p_calibrated_on: c.calibratedOn, p_due_on: c.dueOn, p_certificate_no: c.certificateNo || null, p_agency: c.agency || null, p_result: c.result, p_certificate: null }) });
  } catch (e) { next(e); }
});
