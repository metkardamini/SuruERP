import { useState } from 'react';
import { downloadCsv, stamp } from '../../lib/csv';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type FileRef } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { FileDrop, FileList } from '../../components/Files';
import { dmy, inr, openDoc, type DocSpec } from '../../lib/print';
import { Buttons, Modal, type Vendor, fmtD } from './shared';

type Jw = { rate?: number; rateType?: 'per_piece' | 'lump'; amount?: number; poNo?: string; poDate?: string; poStatus?: string; poRevised?: boolean; sentAt?: string; sentTo?: string;
  ackAt?: string; challanNo?: string; challanDate?: string; invoice?: { no: string; date: string | null; amount: number | null; file: FileRef | null } };
type Material = { type?: string; partNo?: string; shape?: string; size?: string; sizeUnit?: string; qtyPerPiece?: number; unit?: string };
export type Job = { stageId: string; orderId: string; poNo: string; customer: string; itemCode: string; description: string; qty: number; unit: string; batchId: string | null;
  rmSupply: string | null; orderStatus: string; stageName: string; status: string; qcStatus: string | null; vendorId: string | null; vendorName: string | null; vendorEmail: string | null;
  vendorGst: string | null; sentOn: string | null; expectedReturn: string | null; returnedOn: string | null; challanNo: string | null; returnChallanNo: string | null;
  qtyGood: number; qtyRejected: number; jw: Jw; hsn: string | null; materials: Material[]; wastagePct: number };

const today = () => new Date().toISOString().slice(0, 10);
const tone = { amber: { background: '#FAEEDA', color: '#633806' }, grey: { background: '#EDEDF2', color: '#3A3A3C' }, yellow: { background: 'var(--accent-soft)', color: 'var(--accent-ink)' },
  blue: { background: '#E3EEF9', color: '#1E4E7A' }, green: { background: '#EAF3DE', color: '#27500A' }, red: { background: '#FCEBEB', color: '#791F1F' } };
/** Same steps as the original ERP's vendor job status. */
export function jobStatus(j: Job): { key: string; label: string; style: { background: string; color: string } } {
  if (j.returnedOn || j.status === 'Completed') return j.qcStatus === 'fail' || j.qtyRejected > 0 ? { key: 'qc_fail', label: 'Returned — QC failed', style: tone.red } : { key: 'completed', label: '✓ Returned', style: tone.green };
  if (j.sentOn) return { key: 'at_vendor', label: 'At vendor', style: tone.blue };
  if (!j.jw.rate) return { key: 'rate_pending', label: 'Rate pending', style: tone.amber };
  if (!j.jw.poNo) return { key: 'po_ready', label: 'PO ready', style: tone.grey };
  if (j.jw.poRevised) return { key: 'not_sent', label: 'Rate changed — resend PO', style: tone.amber };
  if (!j.jw.sentAt) return { key: 'not_sent', label: 'PO generated — not sent', style: tone.grey };
  if (!j.jw.ackAt) return { key: 'sent', label: 'Sent — awaiting acknowledgement', style: tone.yellow };
  return { key: 'acknowledged', label: 'Acknowledged — send material', style: tone.blue };
}
const overdue = (j: Job) => !!j.expectedReturn && !j.returnedOn && j.expectedReturn < today();

export function poDoc(j: Job): DocSpec {
  const r = j.jw;
  return {
    title: 'JOB WORK ORDER', number: r.poNo ?? '', leftHead: 'Order details', rightHead: 'Vendor',
    left: [['PO date', dmy(r.poDate)], ['Return by', dmy(j.expectedReturn)], ['Our order ref', `${j.orderId}${j.batchId ? ' · ' + j.batchId : ''}`], ['Raw material', j.rmSupply === 'vendor' ? 'Vendor supplies' : 'Suru supplies']],
    right: [['Name', j.vendorName ?? ''], ['GSTIN', j.vendorGst ?? ''], ['Email', j.vendorEmail ?? '']],
    table: { head: ['Item code', 'Description / process', 'HSN', 'Qty', 'Rate', 'Amount'], align: ['left', 'left', 'left', 'right', 'right', 'right'],
      rows: [[j.itemCode, `${j.description} — ${j.stageName}`, j.hsn ?? '—', `${j.qty} ${j.unit}`, r.rateType === 'lump' ? 'Lump sum' : inr(r.rate), inr(r.amount)]],
      foot: ['', '', '', '', 'Total', inr(r.amount)] },
    notes: ['Deliver the processed parts with your delivery challan quoting this job work order number.', 'Parts are inspected on receipt; rejected parts are returned at the vendor\'s cost.', 'GST as applicable.'],
  };
}
export function challanDoc(j: Job): DocSpec {
  const w = 1 + (j.wastagePct || 0) / 100;
  const mats = j.rmSupply === 'vendor' ? [] : j.materials.map((m) => [[m.type, m.shape, m.size ? `${m.size} ${m.sizeUnit ?? ''}` : ''].filter(Boolean).join(' — ') || m.partNo || 'Material', `${((m.qtyPerPiece ?? 0) * j.qty * w).toFixed(2)} ${m.unit ?? ''}`]);
  return {
    title: 'DELIVERY CHALLAN — JOB WORK', number: j.jw.challanNo ?? '', leftHead: 'Challan', rightHead: 'Consignee (job worker)',
    left: [['Date', dmy(j.jw.challanDate)], ['Job work order', j.jw.poNo ?? '—'], ['Our order ref', j.orderId], ['Return by', dmy(j.expectedReturn)]],
    right: [['Name', j.vendorName ?? ''], ['GSTIN', j.vendorGst ?? '']],
    table: { head: ['Description', 'Quantity'], align: ['left', 'right'],
      rows: [[`${j.itemCode} — ${j.description} (for ${j.stageName})`, `${j.qty} ${j.unit}`], ...mats] },
    notes: ['Goods sent for job work and not for sale. To be returned after processing.', 'Please acknowledge receipt and quote this challan number on your return challan.'],
    signatures: ['Sent by', 'Received by (vendor)'],
  };
}

// Job work — every outsourced stage as a vendor job: rate → job work PO → sent → acknowledged → challan → at vendor → back → QC.
export function JobWork() {
  const toast = useToast(); const qc = useQueryClient();
  const list = useQuery({ queryKey: ['job-work'], queryFn: () => api<Job[]>('/job-work') });
  const [f, setF] = useState<'pending' | 'overdue' | 'all'>('pending');
  const [open, setOpen] = useState<{ kind: 'rate' | 'send' | 'invoice'; job: Job } | null>(null);
  const act = useMutation({
    mutationFn: ({ j, a }: { j: Job; a: 'po' | 'ack' | 'challan' }) => api<Jw>(`/job-work/${j.stageId}/${a}`, { method: 'POST', body: {} }),
    onSuccess: async (jw, { j, a }) => {
      void qc.invalidateQueries({ queryKey: ['job-work'] });
      if (a === 'po') { toast(`Job work PO ${jw.poNo} ready.`); if (!(await openDoc(poDoc({ ...j, jw })))) toast('Allow pop-ups to see the document.', 'warn'); }
      else if (a === 'challan') { toast(`Challan ${jw.challanNo} ready — quote it when you send the material.`); if (!(await openDoc(challanDoc({ ...j, jw })))) toast('Allow pop-ups to see the document.', 'warn'); }
      else toast('Marked as acknowledged by the vendor.');
    },
    onError: (e) => toast((e as Error).message, 'warn'),
  });
  const all = list.data ?? [];
  const rows = f === 'pending' ? all.filter((j) => !j.returnedOn) : f === 'overdue' ? all.filter(overdue) : all;
  const tile = (k: typeof f, label: string, v: number, red?: boolean) => (
    <div className={'tile' + (k === 'pending' ? ' yellow' : '')} role="button" aria-label={label} onClick={() => setF(k)} style={{ padding: '12px 14px', cursor: 'pointer', outline: f === k ? '2px solid var(--accent)' : undefined }}>
      <div className="tl" style={{ fontSize: 9 }}>{label}</div><div className="tv" style={{ fontSize: 22, color: red && v ? '#A32D2D' : undefined }}>{v}</div></div>);
  return (
    <div>
      <div className="g4" style={{ marginBottom: 14 }}>
        {tile('all', 'Job work orders', all.length)}{tile('pending', 'Not yet back', all.filter((j) => !j.returnedOn).length)}{tile('overdue', 'Overdue return', all.filter(overdue).length, true)}
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Rate pending</div><div className="tv" style={{ fontSize: 22 }}>{all.filter((j) => !j.jw.rate && !j.sentOn).length}</div></div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}><button className="btn sm" disabled={!all.length} onClick={() => downloadCsv(`job-work-${stamp()}.csv`, ['Order', 'Customer PO', 'Item', 'Process', 'Qty', 'Unit', 'Vendor', 'Rate', 'Rate type', 'Amount', 'Job work PO', 'Challan', 'Sent on', 'Return by', 'Returned', 'Vendor invoice', 'Invoice amount', 'Status'],
        all.map((j) => [j.orderId, j.poNo, j.itemCode, j.stageName, j.qty, j.unit, j.vendorName, j.jw.rate, j.jw.rateType, j.jw.amount, j.jw.poNo, j.jw.challanNo ?? j.challanNo, j.sentOn, j.expectedReturn, j.returnedOn, j.jw.invoice?.no, j.jw.invoice?.amount, jobStatus(j).label]))}><i className="ti ti-download" /> Export</button></div>
      {list.error && <div className="serr show" role="alert">{(list.error as Error).message}</div>}
      <div className="panel" style={{ overflowX: 'auto' }}>
        <table className="tbl" id="jw-table" style={{ minWidth: 1080 }}>
          <thead><tr><th style={{ width: 110 }}>Order</th><th>Item / process</th><th style={{ width: 80 }}>Qty</th><th style={{ width: 150 }}>Vendor</th><th style={{ width: 120 }}>Rate</th><th style={{ width: 100 }}>Return by</th><th style={{ width: 170 }}>Status</th><th style={{ width: 250 }} /></tr></thead>
          <tbody>
            {list.isLoading && <tr><td colSpan={8} className="empty">Loading…</td></tr>}
            {!list.isLoading && !rows.length && <tr><td colSpan={8} className="empty">{all.length ? 'No job work orders match this filter.' : 'No job work orders yet. Accept a PO as Outsourced (or add a vendor stage) to create one.'}</td></tr>}
            {rows.map((j) => { const s = jobStatus(j); return (
              <tr key={j.stageId}>
                <td className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{j.orderId}<div style={{ fontSize: 10, color: '#888', fontWeight: 400 }}>PO {j.poNo}</div></td>
                <td style={{ fontSize: 12 }}><span className="mono" style={{ fontWeight: 600 }}>{j.itemCode}</span> · {j.description}<div style={{ fontSize: 10.5, color: '#888' }}>{j.stageName} · {j.customer}{j.jw.poNo ? ` · ${j.jw.poNo}` : ''}{j.jw.challanNo ? ` · challan ${j.jw.challanNo}` : ''}{j.jw.invoice ? ` · invoice ${j.jw.invoice.no}` : ''}</div></td>
                <td style={{ fontWeight: 600 }}>{j.qty} {j.unit}</td>
                <td style={{ fontSize: 12 }}>{j.vendorName ?? <span style={{ color: '#A32D2D' }}>Not chosen</span>}</td>
                <td style={{ fontSize: 12 }}>{j.jw.rate ? <>{j.jw.rateType === 'lump' ? 'Lump ' : ''}{inr(j.jw.rate)}{j.jw.rateType === 'per_piece' && <div style={{ fontSize: 10.5, color: '#888' }}>{inr(j.jw.amount)} total</div>}</> : '—'}</td>
                <td style={{ fontSize: 12, color: overdue(j) ? '#A32D2D' : undefined, fontWeight: overdue(j) ? 700 : 400 }}>{fmtD(j.expectedReturn)}{j.returnedOn && <div style={{ fontSize: 10.5, color: '#888', fontWeight: 400 }}>back {fmtD(j.returnedOn)}</div>}</td>
                <td><span className="badge" style={{ ...s.style, fontSize: 10 }}>{s.label}</span></td>
                <td><div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {!j.sentOn && <button className="btn sm" onClick={() => setOpen({ kind: 'rate', job: j })}>{j.jw.rate ? 'Edit rate' : 'Set rate'}</button>}
                  {j.jw.rate && (!j.jw.poNo || j.jw.poRevised) && <button className="btn primary sm" disabled={act.isPending} onClick={() => act.mutate({ j, a: 'po' })}>Generate PO</button>}
                  {j.jw.poNo && !j.jw.poRevised && <button className="btn sm" onClick={() => void openDoc(poDoc(j))}>View PO</button>}
                  {j.jw.poNo && !j.jw.sentAt && !j.jw.poRevised && <button className="btn primary sm" onClick={() => setOpen({ kind: 'send', job: j })}>Send to vendor</button>}
                  {j.jw.sentAt && !j.jw.ackAt && <button className="btn sm" disabled={act.isPending} onClick={() => act.mutate({ j, a: 'ack' })}>Acknowledged</button>}
                  {j.jw.poNo && !j.returnedOn && <button className="btn sm" disabled={act.isPending} onClick={() => (j.jw.challanNo ? void openDoc(challanDoc(j)) : act.mutate({ j, a: 'challan' }))}>{j.jw.challanNo ? 'Challan' : 'Make challan'}</button>}
                  {j.jw.poNo && <button className="btn sm" onClick={() => setOpen({ kind: 'invoice', job: j })}>{j.jw.invoice ? 'Invoice' : 'Record invoice'}</button>}
                </div></td>
              </tr>); })}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: 11, color: '#888', marginTop: 8 }}>Sending the material and receiving it back are recorded by production on the order (Production queue / order window) using this challan number; inspection follows in QC.</div>
      {open?.kind === 'rate' && <RateForm job={open.job} onClose={() => setOpen(null)} />}
      {open?.kind === 'send' && <SendPo job={open.job} onClose={() => setOpen(null)} />}
      {open?.kind === 'invoice' && <Invoice job={open.job} onClose={() => setOpen(null)} />}
    </div>
  );
}

function useJw(job: Job, action: string, done: (jw: Jw) => void) {
  const qc = useQueryClient(); const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const m = useMutation({
    mutationFn: (body: unknown) => api<Jw>(`/job-work/${job.stageId}/${action}`, { method: 'POST', body }),
    onSuccess: (jw) => { void qc.invalidateQueries({ queryKey: ['job-work'] }); done(jw); },
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); },
  });
  return { m, err, setErr };
}

function RateForm({ job, onClose }: { job: Job; onClose: () => void }) {
  const toast = useToast();
  const vendors = useQuery({ queryKey: ['suppliers'], queryFn: () => api<Vendor[]>('/suppliers') });
  const [f, setF] = useState({ vendorId: job.vendorId ?? '', rateType: job.jw.rateType ?? 'per_piece', rate: job.jw.rate ? String(job.jw.rate) : '' });
  const { m, err } = useJw(job, 'rate', (jw) => { toast(`Rate saved for ${job.orderId}${jw.poRevised ? ' — generate the PO again and resend it' : ''}.`); onClose(); });
  const total = f.rateType === 'lump' ? Number(f.rate) || 0 : (Number(f.rate) || 0) * job.qty;
  return (
    <Modal title={`Job work rate — ${job.orderId}`} sub={`${job.itemCode} · ${job.stageName} · ${job.qty} ${job.unit}`} err={err?.msg} onClose={onClose}>
      <div className="fg"><label>Vendor</label><select aria-label="JW vendor" value={f.vendorId} onChange={(e) => setF({ ...f, vendorId: e.target.value })}>
        <option value="">Choose…</option>{(vendors.data ?? []).filter((v) => v.active || v.id === job.vendorId).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></div>
      <div className="fr2">
        <div className="fg"><label>Rate type</label><select aria-label="JW rate type" value={f.rateType} onChange={(e) => setF({ ...f, rateType: e.target.value as 'per_piece' | 'lump' })}><option value="per_piece">Per piece</option><option value="lump">Lump sum</option></select></div>
        <div className={'fg' + (err?.field === 'rate' ? ' bad' : '')}><label>{f.rateType === 'lump' ? 'Amount (₹)' : 'Rate per piece (₹)'}</label><input aria-label="JW rate" type="number" min="0" step="0.01" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} /></div>
      </div>
      <div style={{ fontSize: 12, marginBottom: 12 }}>Order value: <strong>{inr(total)}</strong></div>
      <Buttons onClose={onClose} onOk={() => m.mutate({ ...f, rate: Number(f.rate) })} ok="Save rate" busy={m.isPending} />
    </Modal>
  );
}

function SendPo({ job, onClose }: { job: Job; onClose: () => void }) {
  const toast = useToast();
  const [to, setTo] = useState(job.vendorEmail ?? '');
  const { m, err } = useJw(job, 'sent', () => { toast(`${job.jw.poNo} marked as sent to ${job.vendorName}.`); onClose(); });
  const subject = `Job work order ${job.jw.poNo} — ${job.itemCode}`;
  const body = `Dear ${job.vendorName ?? 'Sir/Madam'},\n\nPlease find attached our job work order ${job.jw.poNo} for ${job.qty} ${job.unit} of ${job.itemCode} (${job.description}) — ${job.stageName}.\nRequired back by ${dmy(job.expectedReturn)}.\n\nKindly acknowledge.\n\nRegards`;
  return (
    <Modal title={`Send ${job.jw.poNo} to vendor`} sub={job.vendorName ?? ''} err={err?.msg} onClose={onClose}>
      <ol style={{ fontSize: 12, paddingLeft: 18, margin: '0 0 12px', lineHeight: 1.7 }}>
        <li><a href="#" onClick={(e) => { e.preventDefault(); void openDoc(poDoc(job)); }}>Open the PO</a> and use “Save as PDF”.</li>
        <li><a href={`mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`}>Open an email to the vendor</a> and attach the PDF (or send it on WhatsApp).</li>
        <li>Mark it sent here.</li>
      </ol>
      <div className={'fg' + (err?.field === 'sentTo' ? ' bad' : '')}><label>Vendor email</label><input aria-label="JW send to" type="email" value={to} onChange={(e) => setTo(e.target.value)} /></div>
      <Buttons onClose={onClose} onOk={() => m.mutate({ sentTo: to })} ok="Mark as sent" busy={m.isPending} />
    </Modal>
  );
}

function Invoice({ job, onClose }: { job: Job; onClose: () => void }) {
  const toast = useToast();
  const inv = job.jw.invoice;
  const [f, setF] = useState({ no: inv?.no ?? '', date: inv?.date ?? today(), amount: inv?.amount != null ? String(inv.amount) : job.jw.amount ? String(job.jw.amount) : '' });
  const [file, setFile] = useState<FileRef | null>(inv?.file ?? null);
  const { m, err } = useJw(job, 'invoice', () => { toast(`Vendor invoice ${f.no} recorded for ${job.orderId}.`); onClose(); });
  const diff = job.jw.amount && f.amount && Math.abs(Number(f.amount) - job.jw.amount) > 0.5;
  return (
    <Modal title={`Vendor invoice — ${job.orderId}`} sub={`${job.vendorName ?? ''} · PO ${job.jw.poNo} · PO value ${inr(job.jw.amount)}`} err={err?.msg} onClose={onClose}>
      <div className="fr3">
        <div className={'fg' + (err?.field === 'no' ? ' bad' : '')}><label>Invoice no. <span className="req">*</span></label><input aria-label="JW invoice no" value={f.no} onChange={(e) => setF({ ...f, no: e.target.value })} /></div>
        <div className="fg"><label>Date</label><input aria-label="JW invoice date" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></div>
        <div className="fg"><label>Amount (₹)</label><input aria-label="JW invoice amount" type="number" min="0" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></div>
      </div>
      {diff && <div style={{ background: '#FFF3E0', borderRadius: 8, padding: '6px 10px', fontSize: 11.5, marginBottom: 10 }}>The invoice differs from the PO value ({inr(job.jw.amount)}). Check before passing it for payment.</div>}
      <div className="fg"><label>Invoice copy</label>{file ? <FileList files={[file]} onRemove={() => setFile(null)} /> : <FileDrop kind="vendor-doc" entity={job.orderId} multiple={false} label="Upload the invoice" onUploaded={setFile} />}</div>
      <Buttons onClose={onClose} onOk={() => m.mutate({ ...f, amount: f.amount === '' ? '' : Number(f.amount), file })} ok="Save invoice" busy={m.isPending} />
    </Modal>
  );
}
