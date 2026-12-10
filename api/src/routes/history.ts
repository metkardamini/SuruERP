import { Router } from 'express';
import { ctx } from '../lib/auth.js';
import { fromDb } from '../lib/errors.js';
import { loadPos } from './sales.js';

// Sale Order History — every PO's outcome: all POs with a status summary, deliveries (dispatched shipments),
// completed POs, and what was cancelled (orders) or discarded (PO lines before acceptance).
type Row = Record<string, any>;
const DONE_ORDER = ['dispatched', 'closed'];
export const historyRoutes = Router();

historyRoutes.get('/sale-orders', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const [pos, o, d, l] = await Promise.all([loadPos(db), db.from('orders').select('*').eq('status', 'cancelled'), db.from('dispatches').select('*'), db.from('dispatch_lines').select('*')]);
    if (d.error) throw fromDb(d.error, 'dispatch');
    const summary = pos.map((po) => {
      const c = { pending: 0, discussing: 0, accepted: 0, inProduction: 0, partDispatched: 0, delivered: 0, discarded: 0, closed: 0 };
      let lastDone: string | null = null;
      for (const ln of po.lines) {
        if (ln.status === 'discarded') c.discarded++;
        else if (ln.status === 'short_closed') c.closed++;
        else if (ln.status === 'pending') c.pending++;
        else if (ln.status === 'discussing') c.discussing++;
        else if ((ln.order && DONE_ORDER.includes(ln.order.status)) || ln.qtyDispatched >= ln.qty) c.delivered++;
        else if (ln.qtyDispatched > 0) c.partDispatched++;
        else if (ln.order && ln.order.status !== 'accepted') c.inProduction++;
        else c.accepted++;
      }
      const lines = po.lines.length;
      const complete = lines > 0 && c.delivered + c.discarded + c.closed === lines && c.delivered > 0;
      for (const x of (d.data as Row[]) ?? []) if (['dispatched', 'frozen'].includes(x.status) && ((l.data as Row[]) ?? []).some((y) => y.dispatch_id === x.id && po.lines.some((ln) => ln.id === y.po_item_id))) if (!lastDone || x.dispatched_on > lastDone) lastDone = x.dispatched_on;
      return { id: po.id, poNo: po.poNo, customer: po.customer, poDate: po.poDate, dueDate: po.dueDate, lines, counts: c, complete, completedOn: complete ? lastDone : null };
    });
    const linesBy = new Map<string, Row[]>();
    for (const x of (l.data as Row[]) ?? []) linesBy.set(x.dispatch_id, [...(linesBy.get(x.dispatch_id) ?? []), x]);
    const deliveries = ((d.data as Row[]) ?? []).filter((x) => ['dispatched', 'frozen'].includes(x.status)).sort((a, b) => String(b.dispatched_on).localeCompare(String(a.dispatched_on)))
      .map((x) => ({ id: x.id, customer: x.customer_name ?? '', dispatchedOn: x.dispatched_on, invoiceNo: x.invoice_no ?? '', vehicleNo: x.vehicle_no ?? '', status: x.status,
        lines: (linesBy.get(x.id) ?? []).map((y) => ({ orderId: y.order_id, itemCode: y.part_no ?? '', description: y.description ?? '', qty: Number(y.qty), unit: y.unit ?? 'Nos' })) }));
    const cancelled = [
      ...pos.flatMap((po) => po.lines.filter((ln) => ln.status === 'discarded').map((ln) => ({ type: 'Discarded', ref: po.poNo, itemCode: ln.itemCode, description: ln.description, customer: po.customer, qty: ln.qty, unit: ln.unit,
        date: ln.discardedAt, by: ln.discardedBy ?? '', reason: ln.discardReason ?? '' }))),
      ...((o.data as Row[]) ?? []).map((x) => ({ type: 'Cancelled', ref: x.id, itemCode: x.customer_item_no ?? '', description: x.description ?? '', customer: x.customer ?? '', qty: Number(x.qty), unit: x.unit ?? 'Nos',
        date: x.extra?.cancelledAt ?? x.updated_at ?? null, by: x.extra?.cancelledBy ?? '', reason: x.extra?.cancelReason ?? '' })),
    ].sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
    res.json({ pos: summary, deliveries, cancelled });
  } catch (e) { next(e); }
});

// Recent activity (Home): the latest entries of the activity log.
historyRoutes.get('/activity', async (req, res, next) => {
  try {
    const r = await ctx(req).db.from('activity_log').select('order_id,at,by_name,stage,status,notes');
    if (r.error) throw fromDb(r.error, 'activity');
    res.json(((r.data as Row[]) ?? []).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 8)
      .map((x) => ({ orderId: x.order_id, at: x.at, by: x.by_name ?? '', stage: x.stage ?? '', status: x.status ?? '', notes: x.notes ?? '' })));
  } catch (e) { next(e); }
});
