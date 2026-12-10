import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../lib/toast';
import { Buttons, Modal, fmtD } from '../rm/shared';

type Tool = { id: string; name: string; qty: number; out: number; available: number; holders: { name: string; qty: number }[]; inductedOn: string | null;
  calibration: { lastOn: string; dueOn: string; result: string; certificateNo: string; overdue: boolean } | null; version: number };
type History = { movements: { id: string; at: string; type: string; qty: number; holder: string; note: string }[]; calibrations: { id: string; on: string; due: string; result: string; certificateNo: string; agency: string }[] };
const today = () => new Date().toISOString().slice(0, 10);
const refresh = (qc: ReturnType<typeof useQueryClient>) => { for (const k of ['tools', 'tool-history']) void qc.invalidateQueries({ queryKey: [k] }); };
type Kind = 'add' | 'edit' | 'issue' | 'return' | 'cal' | 'history';

// Tools — gauges and tooling: how many we own, who holds them, and calibration. A tool whose calibration
// is overdue or failed cannot be issued until a new calibration is recorded.
export function Tools() {
  const { can } = useAuth();
  const list = useQuery({ queryKey: ['tools'], queryFn: () => api<Tool[]>('/tools') });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<{ kind: Kind; tool: Tool | null } | null>(null);
  const all = list.data ?? [];
  const ql = q.trim().toLowerCase();
  const rows = all.filter((t) => !ql || [t.id, t.name, ...t.holders.map((h) => h.name)].some((v) => v.toLowerCase().includes(ql)));
  const edit = can('fgtools');
  const soon = (d?: string) => !!d && d >= today() && d <= new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div><div style={{ fontSize: 16, fontWeight: 700 }}>Tools</div><div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>Who holds which tool, and calibration. Overdue tools cannot be issued.</div></div>
        {edit && <button className="btn primary sm" onClick={() => setOpen({ kind: 'add', tool: null })}><i className="ti ti-plus" /> Add tool</button>}
      </div>
      <div className="g4" style={{ marginBottom: 14 }}>
        <div className="tile yellow" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Tools</div><div className="tv" style={{ fontSize: 22 }}>{all.length}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Issued out</div><div className="tv" style={{ fontSize: 22 }}>{all.reduce((n, t) => n + t.out, 0)}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Calibration due in 30 days</div><div className="tv" style={{ fontSize: 22 }}>{all.filter((t) => soon(t.calibration?.dueOn)).length}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Overdue / failed</div><div className="tv" style={{ fontSize: 22, color: all.some((t) => t.calibration?.overdue) ? '#A32D2D' : undefined }}>{all.filter((t) => t.calibration?.overdue).length}</div></div>
      </div>
      <input placeholder="Search tool, ID, holder..." value={q} onChange={(e) => setQ(e.target.value)} style={{ padding: '8px 12px', border: '1px solid #D8D8D8', borderRadius: 8, fontSize: 12, width: 300, marginBottom: 10, fontFamily: 'inherit' }} />
      {list.error && <div className="serr show" role="alert">{(list.error as Error).message}</div>}
      <div className="panel">
        <table className="tbl" id="tools-table">
          <thead><tr><th style={{ width: 90 }}>ID</th><th>Tool</th><th style={{ width: 70 }}>Total</th><th style={{ width: 80 }}>Available</th><th>Held by</th><th style={{ width: 150 }}>Calibration due</th><th style={{ width: 290 }} /></tr></thead>
          <tbody>
            {list.isLoading && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
            {!list.isLoading && !rows.length && <tr><td colSpan={7} className="empty">No tools yet.</td></tr>}
            {rows.map((t) => (
              <tr key={t.id}><td className="mono" style={{ fontSize: 11 }}>{t.id}</td><td style={{ fontWeight: 600, fontSize: 12 }}>{t.name}</td><td>{t.qty}</td><td style={{ fontWeight: 700 }}>{t.available}</td>
                <td style={{ fontSize: 11.5 }}>{t.holders.length ? t.holders.map((h) => `${h.name} (${h.qty})`).join(', ') : '—'}</td>
                <td style={{ fontSize: 11.5 }}>{!t.calibration ? <span style={{ color: '#888' }}>Not recorded</span> : <span style={{ fontWeight: 700, color: t.calibration.overdue ? '#A32D2D' : soon(t.calibration.dueOn) ? '#854F0B' : '#27500A' }}>{t.calibration.result === 'failed' ? 'FAILED' : fmtD(t.calibration.dueOn)}{t.calibration.overdue && t.calibration.result !== 'failed' ? ' · overdue' : ''}</span>}</td>
                <td><div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {edit && <button className="btn sm" disabled={!t.available} onClick={() => setOpen({ kind: 'issue', tool: t })}>Issue</button>}
                  {edit && <button className="btn sm" disabled={!t.out} onClick={() => setOpen({ kind: 'return', tool: t })}>Return</button>}
                  {edit && <button className="btn sm" onClick={() => setOpen({ kind: 'cal', tool: t })}>Calibration</button>}
                  <button className="btn sm" onClick={() => setOpen({ kind: 'history', tool: t })}>History</button>
                  {edit && <button className="btn sm" onClick={() => setOpen({ kind: 'edit', tool: t })}>Edit</button>}
                </div></td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {(open?.kind === 'add' || open?.kind === 'edit') && <ToolForm tool={open.tool} onClose={() => setOpen(null)} />}
      {(open?.kind === 'issue' || open?.kind === 'return') && open.tool && <Hand tool={open.tool} kind={open.kind} onClose={() => setOpen(null)} />}
      {open?.kind === 'cal' && open.tool && <Calibrate tool={open.tool} onClose={() => setOpen(null)} />}
      {open?.kind === 'history' && open.tool && <ToolHistory tool={open.tool} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ToolForm({ tool, onClose }: { tool: Tool | null; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ name: tool?.name ?? '', qty: String(tool?.qty ?? 1), inductedOn: tool?.inductedOn ?? '' });
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const go = useMutation({
    mutationFn: () => tool ? api(`/tools/${tool.id}`, { method: 'PUT', body: { ...f, version: tool.version } }) : api<{ id: string }>('/tools', { method: 'POST', body: f }),
    onSuccess: (r) => { refresh(qc); toast(tool ? `${tool.id} saved.` : `Tool ${(r as { id: string }).id} added.`); onClose(); },
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); },
  });
  return (
    <Modal title={tool ? `Edit ${tool.id}` : 'Add tool'} err={err?.msg} onClose={onClose}>
      <div className={'fg' + (err?.field === 'name' ? ' bad' : '')}><label>Tool name <span className="req">*</span></label><input aria-label="Tool name" placeholder="e.g. Vernier caliper 0-150 mm" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
      <div className="fr2"><div className={'fg' + (err?.field === 'qty' ? ' bad' : '')}><label>How many we own <span className="req">*</span></label><input aria-label="Tool qty" type="number" min="1" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></div>
        <div className="fg"><label>Inducted on</label><input aria-label="Tool inducted" type="date" value={f.inductedOn} onChange={(e) => setF({ ...f, inductedOn: e.target.value })} /></div></div>
      <Buttons onClose={onClose} onOk={() => { setErr(null); if (!f.name.trim()) { setErr({ msg: 'Enter the tool name.', field: 'name' }); return; } go.mutate(); }} ok={tool ? 'Save' : 'Add tool'} busy={go.isPending} />
    </Modal>
  );
}

function Hand({ tool, kind, onClose }: { tool: Tool; kind: 'issue' | 'return'; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ holderName: kind === 'return' ? tool.holders[0]?.name ?? '' : '', qty: '1', note: '' });
  const [err, setErr] = useState('');
  const go = useMutation({
    mutationFn: () => api(`/tools/${tool.id}/${kind}`, { method: 'POST', body: { ...f, qty: Number(f.qty) } }),
    onSuccess: () => { refresh(qc); toast(kind === 'issue' ? `${f.qty} × ${tool.name} issued to ${f.holderName}.` : `${f.qty} × ${tool.name} returned by ${f.holderName}.`); onClose(); },
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <Modal title={`${kind === 'issue' ? 'Issue' : 'Return'} — ${tool.name}`} sub={`${tool.id} · available ${tool.available} of ${tool.qty}`} err={err} onClose={onClose}>
      {tool.calibration?.overdue && kind === 'issue' && <div className="serr show" style={{ marginBottom: 10 }}>Calibration is overdue or failed — record a new calibration before issuing.</div>}
      <div className="fr2">
        <div className="fg"><label>{kind === 'issue' ? 'Issue to' : 'Returned by'} <span className="req">*</span></label>
          {kind === 'return' ? <select aria-label="Tool holder" value={f.holderName} onChange={(e) => setF({ ...f, holderName: e.target.value })}>{tool.holders.map((h) => <option key={h.name} value={h.name}>{h.name} ({h.qty})</option>)}</select>
            : <input aria-label="Tool holder" placeholder="Operator / person name" value={f.holderName} onChange={(e) => setF({ ...f, holderName: e.target.value })} />}</div>
        <div className="fg"><label>Quantity</label><input aria-label="Tool hand qty" type="number" min="1" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></div></div>
      <div className="fg"><label>Note</label><input aria-label="Tool note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
      <Buttons onClose={onClose} onOk={() => { setErr(''); if (!f.holderName.trim() || !(Number(f.qty) > 0)) { setErr('Enter who and how many.'); return; } go.mutate(); }} ok={kind === 'issue' ? 'Issue' : 'Record return'} busy={go.isPending} />
    </Modal>
  );
}

function Calibrate({ tool, onClose }: { tool: Tool; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const nextYear = new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10);
  const [f, setF] = useState({ calibratedOn: today(), dueOn: nextYear, certificateNo: '', agency: '', result: 'ok' });
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const go = useMutation({
    mutationFn: () => api(`/tools/${tool.id}/calibration`, { method: 'POST', body: f }),
    onSuccess: () => { refresh(qc); toast(`Calibration recorded for ${tool.name} — next due ${fmtD(f.dueOn)}.`); onClose(); },
    onError: (e) => { const ae = e as ApiError; setErr({ msg: ae.message, field: ae.field }); },
  });
  return (
    <Modal title={`Calibration — ${tool.name}`} sub={tool.calibration ? `Last: ${fmtD(tool.calibration.lastOn)} · due ${fmtD(tool.calibration.dueOn)}` : 'No calibration recorded yet'} err={err?.msg} onClose={onClose}>
      <div className="fr3"><div className="fg"><label>Calibrated on</label><input aria-label="Cal on" type="date" value={f.calibratedOn} onChange={(e) => setF({ ...f, calibratedOn: e.target.value })} /></div>
        <div className={'fg' + (err?.field === 'dueOn' ? ' bad' : '')}><label>Next due</label><input aria-label="Cal due" type="date" value={f.dueOn} onChange={(e) => setF({ ...f, dueOn: e.target.value })} /></div>
        <div className="fg"><label>Result</label><select aria-label="Cal result" value={f.result} onChange={(e) => setF({ ...f, result: e.target.value })}><option value="ok">OK</option><option value="adjusted">Adjusted</option><option value="failed">Failed</option></select></div></div>
      <div className="fr2"><div className="fg"><label>Certificate no.</label><input aria-label="Cal cert" value={f.certificateNo} onChange={(e) => setF({ ...f, certificateNo: e.target.value })} /></div>
        <div className="fg"><label>Agency</label><input aria-label="Cal agency" value={f.agency} onChange={(e) => setF({ ...f, agency: e.target.value })} /></div></div>
      <Buttons onClose={onClose} onOk={() => { setErr(null); go.mutate(); }} ok="Record calibration" busy={go.isPending} />
    </Modal>
  );
}

function ToolHistory({ tool, onClose }: { tool: Tool; onClose: () => void }) {
  const q = useQuery({ queryKey: ['tool-history', tool.id], queryFn: () => api<History>(`/tools/${tool.id}/history`) });
  return (
    <Modal title={`${tool.name} — history`} sub={tool.id} onClose={onClose} wide>
      <div style={{ maxHeight: '64vh', overflowY: 'auto' }}>
        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#888', marginBottom: 6 }}>Issues &amp; returns</div>
        <table className="tbl" style={{ fontSize: 12, marginBottom: 14 }} id="tool-moves"><thead><tr><th>When</th><th>Type</th><th>Qty</th><th>Person</th><th>Note</th></tr></thead>
          <tbody>{!q.data?.movements.length ? <tr><td colSpan={5} className="empty">No issues yet.</td></tr> : q.data.movements.map((m) => <tr key={m.id}><td>{fmtD(m.at)}</td><td>{m.type === 'issue' ? 'Issued' : m.type === 'return' ? 'Returned' : m.type}</td><td>{Math.abs(m.qty)}</td><td>{m.holder}</td><td>{m.note}</td></tr>)}</tbody></table>
        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#888', marginBottom: 6 }}>Calibrations</div>
        <table className="tbl" style={{ fontSize: 12 }}><thead><tr><th>Calibrated</th><th>Due</th><th>Result</th><th>Certificate</th><th>Agency</th></tr></thead>
          <tbody>{!q.data?.calibrations.length ? <tr><td colSpan={5} className="empty">No calibrations.</td></tr> : q.data.calibrations.map((c) => <tr key={c.id}><td>{fmtD(c.on)}</td><td>{fmtD(c.due)}</td><td>{c.result}</td><td>{c.certificateNo || '—'}</td><td>{c.agency || '—'}</td></tr>)}</tbody></table>
      </div>
    </Modal>
  );
}
