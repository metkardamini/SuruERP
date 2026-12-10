import type { ReactNode } from 'react';

export type RmItem = {
  id: string; code: string; name: string; material: string; grade: string; shape: string; size: string; sizeUnit: string; standard: string; hsn: string; uom: string;
  lengthPerKg: number | null; minQty: number | null; maxQty: number | null; location: string; rack: string; supplier: string; rate: number | null; needsTesting: boolean;
  version: number; onHand: number; belowMin: boolean;
};
export type RmOrder = {
  id: string; supplierId: string | null; supplier: string; code: string; material: string; grade: string; size: string; qty: number; unit: string; price: number | null;
  orderedOn: string | null; expectedDate: string | null; grnDate: string | null; heatNo: string; tcStatus: string | null; insResult: string | null; status: string;
  linkedOrder: string | null; note: string; rmStockId: string | null; suggestedSupplierId: string | null; received: number; createdAt: string; version: number;
};
export type Lot = {
  id: string; rmStockId: string; code: string; name: string; rmOrderId: string | null; supplier: string; grnRef: string; heatNo: string; tcStatus: string; status: string;
  received: number; accepted: number; rejected: number; unit: string; receivedOn: string | null;
};
export type Vendor = { id: string; name: string; active: boolean };
export type OrderLite = { id: string; itemCode: string; description: string; status: string };

export const fmtD = (d: string | null) => (d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
export const label = (s: RmItem) => [s.grade || s.material, s.shape, s.size ? `${s.size} ${s.sizeUnit}` : ''].filter(Boolean).join(' · ');
export const RM_STATUS: Record<string, { text: string; style: React.CSSProperties }> = {
  draft: { text: 'Draft', style: { background: '#F2F2F7', color: '#555' } }, ordered: { text: 'Ordered', style: { background: '#E6F1FB', color: '#185FA5' } },
  partially_received: { text: 'Part received', style: { background: '#FFF3E0', color: '#854F0B' } }, received: { text: 'Received', style: { background: '#EAF3DE', color: '#27500A' } },
  cancelled: { text: 'Cancelled', style: { background: '#FCEBEB', color: '#791F1F' } },
};
export const LOT_STATUS: Record<string, string> = { awaiting_inspection: 'Waiting for QC', tc_pending: 'TC pending', passed: 'Passed', failed: 'Rejected', partial: 'Part accepted' };

export function Modal({ title, sub, err, onClose, children, wide }: { title: string; sub?: string; err?: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="modal-bg open" role="dialog" aria-label={title}>
      <div className={'modal' + (wide ? ' wide' : '')}>
        <div className="mh"><div><span className="mt">{title}</span>{sub && <div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>{sub}</div>}</div><button type="button" className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err}</div>}
        {children}
      </div>
    </div>
  );
}
export const Buttons = ({ onClose, onOk, ok, busy, danger }: { onClose: () => void; onOk: () => void; ok: string; busy?: boolean; danger?: boolean }) => (
  <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 }}><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className={'btn ' + (danger ? 'danger' : 'primary')} disabled={busy} onClick={onOk}>{ok}</button></div>
);
