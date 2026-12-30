import type { FileRef } from '../../lib/api';
export type PoLine = {
  id: string; lineNo: number | null; itemCode: string; description: string; material: string; qty: number; unit: string; price: number | null; value: number | null;
  deliveryDate: string | null; drawingRef: string; status: string; qtyDispatched: number; orderId: string | null; discussion: string | null; discardReason: string | null;
  fgOverrideReason: string | null; partialDispatch: boolean; discardedBy: string | null; discardedAt: string | null; version: number;
  order: { id: string; status: string; fgQty: number; mfgQty: number; mfgType: string | null; batchId: string | null; qtyDispatched: number; rmShort: boolean } | null;
};
export type Po = {
  id: string; poNo: string; customerId: string | null; customer: string; poDate: string | null; dueDate: string | null; plantNo: string; source: string; file?: import('../../lib/api').FileRef | null;
  email?: { from: string; subject: string; receivedAt: string; otherFiles: FileRef[] } | null; isReReceived: boolean; reReceivedFromId: string | null; contact: { name?: string; phone?: string; email?: string } | null; createdAt: string | null; viewed: boolean; version: number; lines: PoLine[];
};
export type RouteStage = { stageId?: string; stageName: string; type?: 'inhouse' | 'outsourced'; vendorId?: string; hasQCAfter?: boolean };
export type Acceptance = {
  line: PoLine; fgAvailable: number; product: { id: string; name: string; type: string } | null;
  routing: { routeVersion: number; status: string; stages: RouteStage[] } | null;
  bom: { revision: string; partType: string; components: { partNo: string; qty: number }[]; rmSupply: string | null; vendorId: string | null } | null;
};
export const ORDER_STATUS: Record<string, string> = {
  accepted: 'Accepted — not started', awaiting_rm: 'Waiting for RM', in_production: 'In production', on_hold: 'On hold', awaiting_final_qc: 'Final inspection',
  ready_for_dispatch: 'Ready for dispatch', partially_dispatched: 'Part dispatched', dispatched: 'Dispatched', closed: 'Closed', cancelled: 'Cancelled',
};
export const fmtD = (d: string | null) => (d ? new Date(d + (d.length === 10 ? 'T00:00:00' : '')).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
