export type OrderStage = {
  id: string; seq: number; stageId: string | null; name: string; type: 'inhouse' | 'outsourced'; vendorId: string | null; vendor: string | null; status: string;
  qcAfter: boolean; qcStatus: string | null; qtyIn: number; qtyGood: number; qtyRejected: number; qtyRework: number; startedAt: string | null; finishedAt: string | null;
  sentOn: string | null; expectedReturn: string | null; returnedOn: string | null; notes: string; challanNo: string | null; returnChallanNo: string | null;
  operatorId: string | null; operator: string | null; version: number;
};
export type Order = {
  id: string; processOrderId: string | null; poId: string | null; poItemId: string | null; poNo: string; customer: string; itemCode: string; description: string;
  partType: string; qty: number; unit: string; fgQty: number; mfgQty: number; mfgType: string | null; vendor: string | null; rmSupply: string | null; batchId: string | null;
  deliveryDate: string | null; dueDate: string | null; express: boolean; prodStarted: boolean; rmIssued: boolean; qtyDispatched: number; waitingOnRm: boolean; linkedFrom: string | null;
  status: string; holdReason: string | null; pendingRework: number; rmShort: { label: string; short: number; unit: string }[]; rmSupported: number | null; rmError: string | null;
  createdAt: string | null; version: number; stages: OrderStage[]; current: OrderStage | null; queueRank: number | null;
  progress: { done: number; total: number; pct: number }; daysLeft: number | null; atRisk: boolean; daysInStage: number | null; blocker: Blocker | null;
};
/** BR-WF-003: what holds the order up, who must act, the next action. `blocked` = someone other than the shop floor must act. */
export type Blocker = { blocked: boolean; reason: string; role: string; next: string };
export type OrderDetail = Order & { log: { at: string; by: string; stage: string; status: string; notes: string }[] };
export type QueueRow = { pos: number; order: Omit<Order, 'stages'>; stage: OrderStage; stageCount: number; startBlock?: { code: 'waiting_on_rm' | 'no_bom'; reason: string } | null };

export const STATUS_LABEL: Record<string, string> = {
  accepted: 'Not started', awaiting_rm: 'Waiting on RM', in_production: 'In progress', on_hold: 'On hold', awaiting_final_qc: 'Final inspection',
  ready_for_dispatch: 'Ready to dispatch', partially_dispatched: 'Part dispatched', dispatched: 'Dispatched', closed: 'Closed', cancelled: 'Cancelled',
};
export const STATUS_STYLE: Record<string, React.CSSProperties> = {
  accepted: { background: '#F2F2F7', color: '#555' }, awaiting_rm: { background: '#FFF3E0', color: '#854F0B' }, in_production: { background: '#E6F1FB', color: '#185FA5' },
  on_hold: { background: '#FCEBEB', color: '#791F1F' }, awaiting_final_qc: { background: '#EEEDFE', color: '#534AB7' }, ready_for_dispatch: { background: '#EAF3DE', color: '#27500A' },
  partially_dispatched: { background: '#EAF3DE', color: '#27500A' }, dispatched: { background: '#F2F2F7', color: '#555' }, closed: { background: '#F2F2F7', color: '#888' }, cancelled: { background: '#F2F2F7', color: '#A32D2D' },
};
export const fmtD = (d: string | null) => (d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—');
export const fmtDT = (d: string | null) => (d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
export const stageState = (s: OrderStage) =>
  s.qcStatus === 'awaiting' ? 'Waiting for QC' : s.status === 'In Progress' ? (s.type === 'outsourced' ? `At vendor since ${fmtD(s.sentOn)}` : 'In progress') : s.status === 'Pending' ? (s.qtyIn > 0 ? 'Ready to start' : 'Waiting') : s.status;
