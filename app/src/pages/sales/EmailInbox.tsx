import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, openFile, type FileRef } from '../../lib/api';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../lib/toast';
import { AddPo, type PoRead } from './AddPo';
import { FilterDropdown } from '../../components/FilterDropdown';

// Sale Orders → Email: customer POs that arrived in the Gmail label. A PO waits in "To check" until a person opens it
// (the PO form, filled in) and presses Add; anything else waits in "Needs attention". Nothing is added automatically.
export type EmailItem = {
  id: string; status: 'to_check' | 'needs_attention' | 'added' | 'discarded'; docType: string; docLabel: string; receivedAt: string | null; from: string; fromName: string;
  subject: string; bodyText: string; file: FileRef | null; otherFiles: FileRef[]; problem: string | null; poNo: string; customerName: string; lineCount: number;
  customer: { id: string; name: string; confidence: string; by?: string } | null; customerLabel: string; senderCustomer: { id: string; name: string } | null; newCustomer: boolean; duplicateOf: { id: string; poNo: string } | null; newSender: boolean;
  overdue: boolean; poId: string | null; decidedBy: string | null; decidedAt: string | null; discardReason: string | null;
};
export type Mailbox = { connected: boolean; serverReady: boolean; label: string; doneLabel: string; startedAt?: string; lastCheckAt?: string | null; lastOkAt?: string | null; lastError?: string | null; connectedBy?: string | null };
export type EmailInboxData = { mailbox: Mailbox; items: EmailItem[] };
export const useEmailInbox = (on = true) => useQuery({ queryKey: ['email-inbox'], queryFn: () => api<EmailInboxData>('/email-inbox'), enabled: on, refetchInterval: 60_000 });

const when = (d: string | null | undefined) => (d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const ago = (d: string | null | undefined) => { if (!d) return 'never'; const m = Math.round((Date.now() - new Date(d).getTime()) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
const READABLE = /\.(pdf|png|jpe?g|webp)$/i;
type View = 'to_check' | 'done';
type Check = { file: FileRef | null; read: PoRead | null; problem: { message: string } | null; intakeId: string; newSender: boolean };

export function EmailInbox() {
  const { can } = useAuth();
  const q = useEmailInbox();
  const qc = useQueryClient(); const toast = useToast();
  const [view, setView] = useState<View>('to_check');
  const [checking, setChecking] = useState<Check | null>(null);
  const [discarding, setDiscarding] = useState<EmailItem | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const all = q.data?.items ?? [];
  // Excel-style filters (31 Dec): each lists only what is in the rows, and follows the other filters.
  const [fCust, setFCust] = useState<string[] | null>(null); const [fFrom, setFFrom] = useState<string[] | null>(null); const [fDay, setFDay] = useState<string[] | null>(null);
  const [d1, setD1] = useState(''); const [d2, setD2] = useState('');
  const day = (d: string | null) => (d ? new Date(new Date(d).getTime() + 330 * 60000).toISOString().slice(0, 10) : ''); // India date
  const dayLabel = (d: string) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '(no date)');
  const isOpen = (x: EmailItem) => x.status === 'to_check' || x.status === 'needs_attention';
  const inTab = all.filter((x) => (view === 'done' ? !isOpen(x) : isOpen(x)));
  const custOf = (x: EmailItem) => x.customerLabel || '(not known)';
  const pass = (x: EmailItem, skip: 'c' | 'f' | 'd' | '') => (skip === 'c' || !fCust || fCust.includes(custOf(x))) && (skip === 'f' || !fFrom || fFrom.includes(x.from))
    && (skip === 'd' || ((!fDay || fDay.includes(day(x.receivedAt))) && (!d1 || day(x.receivedAt) >= d1) && (!d2 || day(x.receivedAt) <= d2)));
  const opts = (skip: 'c' | 'f' | 'd', key: (x: EmailItem) => string, label: (x: EmailItem) => string, newestFirst = false) => {
    const m = new Map<string, { value: string; label: string; count: number }>();
    for (const x of inTab.filter((y) => pass(y, skip))) { const k = key(x); const o = m.get(k) ?? { value: k, label: label(x), count: 0 }; o.count++; m.set(k, o); }
    return [...m.values()].sort((p, q2) => (newestFirst ? q2.value.localeCompare(p.value) : p.label.localeCompare(q2.label)));
  };
  const filtered = !!(fCust || fFrom || fDay || d1 || d2);
  const clear = () => { setFCust(null); setFFrom(null); setFDay(null); setD1(''); setD2(''); };
  const items = all.filter((x) => pass(x, ''));
  const n = (s: string) => items.filter((x) => x.status === s).length;
  const shown = items.filter((x) => (view === 'done' ? !isOpen(x) : isOpen(x)));

  const openIt = async (it: EmailItem, reread: boolean) => {
    setErr(''); setBusy(it.id);
    try {
      const r = await api<Omit<Check, 'newSender'>>(`/email-inbox/${it.id}/${reread ? 'read' : 'check'}`, reread ? { method: 'POST' } : undefined);
      setChecking({ ...r, newSender: it.newSender });
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const connect = useMutation({ mutationFn: () => api<Mailbox>('/email-inbox/connect', { method: 'POST' }),
    onSuccess: () => { toast('Mailbox connected. It is checked every few minutes.'); setTimeout(() => void qc.invalidateQueries({ queryKey: ['email-inbox'] }), 3000); void qc.invalidateQueries({ queryKey: ['email-inbox'] }); },
    onError: (e) => setErr((e as Error).message) });
  const checkNow = useMutation({ mutationFn: () => api<{ recorded: number; ok: boolean; error?: string } | null>('/email-inbox/check', { method: 'POST' }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['email-inbox'] }); toast(!r ? 'A check is already running.' : r.ok ? `Checked: ${r.recorded} new document${r.recorded === 1 ? '' : 's'}.` : `The check failed: ${r.error}`); },
    onError: (e) => setErr((e as Error).message) });

  const mb = q.data?.mailbox;
  return (
    <div>
      <MailboxStrip mb={mb} isAdmin={can('adminhub')} onConnect={() => connect.mutate()} connecting={connect.isPending} onCheck={() => checkNow.mutate()} checking={checkNow.isPending} />
      {(err || q.error) && <div className="serr show" role="alert">{err || (q.error as Error).message}</div>}
      <div style={{ display: 'flex', gap: 6, margin: '10px 0' }} role="tablist">
        {([['to_check', `To check (${n('to_check') + n('needs_attention')})`], ['done', 'Done']] as [View, string][]).map(([v, label]) => (
          <button key={v} role="tab" aria-selected={view === v} className={'btn sm' + (view === v ? ' dark' : '')} onClick={() => setView(v)}>{label}</button>))}
      </div>
      <div className="filters" data-testid="email-filters" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10, fontSize: 12 }}>
        <FilterDropdown label="Customer" options={opts('c', custOf, custOf)} selected={fCust} onChange={setFCust} />
        <FilterDropdown label="Received" options={opts('d', (x) => day(x.receivedAt), (x) => dayLabel(day(x.receivedAt)), true)} selected={fDay} onChange={setFDay} active={!!(d1 || d2)}
          extra={<div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}><span style={{ fontWeight: 600 }}>Custom range</span>
            <input aria-label="Received from" type="date" value={d1} onChange={(e) => setD1(e.target.value)} /> to <input aria-label="Received to" type="date" value={d2} onChange={(e) => setD2(e.target.value)} /></div>} />
        <FilterDropdown label="From" options={opts('f', (x) => x.from, (x) => (x.fromName ? `${x.fromName} <${x.from}>` : x.from))} selected={fFrom} onChange={setFFrom} />
        {filtered && <button className="btn sm" onClick={clear}>Clear filters</button>}
        {filtered && <span style={{ color: '#666' }}>Showing {shown.length} of {inTab.length}</span>}
      </div>
      <div className="panel" style={{ overflowX: 'auto' }}>
        {q.isLoading ? <div className="empty">Loading…</div> : !shown.length ? <div className="empty" style={{ padding: 16 }}>{view === 'to_check' ? 'No emailed POs waiting.' : 'Nothing handled yet.'}</div> : (
          <table className="tbl" id="email-inbox"><thead><tr><th>Customer</th><th style={{ width: 120 }}>Received</th><th>From</th><th>Document</th><th style={{ width: 230 }}>{view === 'done' ? 'Result' : 'Action'}</th></tr></thead>
            <tbody>{shown.map((it) => (
              <tr key={it.id} data-email-id={it.id}>
                <td style={{ fontSize: 12 }}>
                  {it.docType !== 'purchase_order' ? <div style={{ color: '#666' }}>{it.customerLabel || '—'}</div> : it.customer ? <><div style={{ fontWeight: 600 }}>{it.customer.name}</div>{it.customer.confidence !== 'exact' && <div style={{ fontSize: 11, color: '#854F0B' }}>{it.customer.by === 'email' ? 'Matched by email address — check' : 'Close match — check'}</div>}</>
                    : <><span className="badge red">New customer</span><div style={{ fontSize: 11, color: '#666', marginTop: 2 }}>{it.customerName}</div></>}
                  {it.duplicateOf && <div><span className="badge" style={{ background: '#F3E8FB', color: '#6B2FA0' }}>Re-received PO</span></div>}
                  {it.newSender && it.status === 'to_check' && <div style={{ fontSize: 11, color: '#A32D2D', marginTop: 3 }}><i className="ti ti-alert-triangle" /> First PO from this sender</div>}
                </td>
                <td style={{ fontSize: 12 }}>{when(it.receivedAt)}{it.overdue && <div><span className="badge red">Waiting over 1 day</span></div>}</td>
                <td style={{ fontSize: 12 }}><div style={{ fontWeight: 600 }}>{it.fromName || it.from}</div>{it.fromName && <div style={{ color: '#888', fontSize: 11 }}>{it.from}</div>}
                  <div style={{ color: '#666', fontSize: 11, marginTop: 2 }}>{it.subject || '(no subject)'}</div></td>
                <td style={{ fontSize: 12 }}>
                  {it.docType === 'purchase_order' ? <div><strong>PO {it.poNo || '(no number read)'}</strong> · {it.lineCount} line{it.lineCount === 1 ? '' : 's'}</div> : <div><span className="badge amber">{it.docLabel}</span></div>}
                  {it.problem && it.status === 'needs_attention' && <div style={{ color: '#854F0B', fontSize: 11, marginTop: 3 }}><i className="ti ti-alert-triangle" /> {it.problem}</div>}
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 3 }}>
                    {it.file && <a href="#" onClick={(e) => { e.preventDefault(); void openFile(it.file!); }} style={{ fontSize: 11 }}><i className="ti ti-file" /> {it.file.name}</a>}
                    {it.otherFiles.map((f) => <a key={f.path} href="#" onClick={(e) => { e.preventDefault(); void openFile(f); }} style={{ fontSize: 11 }}><i className="ti ti-ruler" /> {f.name}</a>)}
                  </div>
                  {it.docType === 'none' && it.bodyText && <details style={{ fontSize: 11, marginTop: 3 }}><summary>Email text</summary><div style={{ whiteSpace: 'pre-wrap', color: '#555' }}>{it.bodyText}</div></details>}
                </td>
                <td>
                  {it.status === 'to_check' && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button className="btn sm primary" disabled={busy === it.id} onClick={() => void openIt(it, false)}>{busy === it.id ? 'Opening…' : 'Review PO'}</button>
                    <button className="btn sm" onClick={() => setDiscarding(it)}>Discard</button></div>}
                  {it.status === 'needs_attention' && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {it.docType === 'purchase_order' && <button className="btn sm primary" disabled={busy === it.id} onClick={() => void openIt(it, false)}>{busy === it.id ? 'Opening…' : 'Review PO'}</button>}
                    {it.docType !== 'purchase_order' && it.file && READABLE.test(it.file.name) && <button className="btn sm" disabled={busy === it.id} onClick={() => void openIt(it, true)}>{busy === it.id ? 'Reading…' : 'Read as a PO'}</button>}
                    <button className="btn sm" onClick={() => setDiscarding(it)}>Discard</button></div>}
                  {it.status === 'added' && <div style={{ fontSize: 12 }}>Added as {it.poId ? <Link to={`/sale-orders/${it.poId}`}>PO {it.poNo || it.poId}</Link> : 'a PO'}<div style={{ fontSize: 11, color: '#888' }}>{it.decidedBy} · {when(it.decidedAt)}</div></div>}
                  {it.status === 'discarded' && <div style={{ fontSize: 12 }}>Discarded: {it.discardReason}<div style={{ fontSize: 11, color: '#888' }}>{it.decidedBy} · {when(it.decidedAt)}</div></div>}
                </td>
              </tr>))}</tbody></table>)}
      </div>
      {checking && <AddPo onClose={() => { setChecking(null); void qc.invalidateQueries({ queryKey: ['email-inbox'] }); }} read={checking.read} file={checking.file} problem={checking.problem?.message ?? null}
        intakeId={checking.intakeId} note={checking.newSender ? 'This is the first PO from this email address. Confirm with the customer before accepting any line.' : undefined} />}
      {discarding && <Discard item={discarding} onClose={() => setDiscarding(null)} />}
    </div>
  );
}

function MailboxStrip({ mb, isAdmin, onConnect, connecting, onCheck, checking }: { mb?: Mailbox; isAdmin: boolean; onConnect: () => void; connecting: boolean; onCheck: () => void; checking: boolean }) {
  if (!mb) return null;
  const box = { borderRadius: 8, padding: '8px 12px', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } as const;
  if (!mb.serverReady) return <div data-testid="mailbox-strip" style={{ ...box, background: '#F2F2F7', color: '#555' }}><span><i className="ti ti-mail-off" /> Email is not set up on the server yet. POs can still be uploaded or added by hand.</span></div>;
  if (!mb.connected) return <div data-testid="mailbox-strip" style={{ ...box, background: '#FFF3E0', color: '#854F0B' }}><span><i className="ti ti-mail" /> The mailbox is ready to connect. Only mail arriving after connecting is read.</span>
    {isAdmin ? <button className="btn sm primary" onClick={onConnect} disabled={connecting}>{connecting ? 'Connecting…' : 'Connect mailbox'}</button> : <span>Ask Admin to connect it.</span>}</div>;
  return (
    <div data-testid="mailbox-strip" style={{ ...box, background: mb.lastError ? '#FCEBEB' : 'var(--accent-soft)', color: mb.lastError ? '#791F1F' : 'var(--accent-ink)' }}>
      <span><i className="ti ti-mail-check" /> Reading the Gmail label <strong>{mb.label}</strong> every few minutes · last checked {ago(mb.lastCheckAt)}
        {mb.lastError && <> · <strong>Last check failed:</strong> {mb.lastError}</>}</span>
      <button className="btn sm" onClick={onCheck} disabled={checking}>{checking ? 'Checking…' : 'Check now'}</button>
    </div>
  );
}

function Discard({ item, onClose }: { item: EmailItem; onClose: () => void }) {
  const qc = useQueryClient(); const toast = useToast();
  const [text, setText] = useState(''); const [err, setErr] = useState('');
  const go = useMutation({ mutationFn: () => api(`/email-inbox/${item.id}/discard`, { method: 'POST', body: { reason: text } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['email-inbox'] }); toast('Moved to Done. The email stays in Gmail.'); onClose(); },
    onError: (e) => setErr((e as Error).message) });
  return (
    <div className="modal-bg open" role="dialog" aria-label="Discard emailed document">
      <form className="modal" onSubmit={(e) => { e.preventDefault(); setErr(''); if (!text.trim()) { setErr('Enter the reason.'); return; } go.mutate(); }}>
        <div className="mh"><span className="mt">Discard — {item.file?.name ?? item.subject}</span><button type="button" className="xb" onClick={onClose}>✕</button></div>
        {err && <div className="serr show" role="alert">{err}</div>}
        <div className={'fg' + (err ? ' bad' : '')}><label>Reason <span className="req">*</span></label>
          <textarea aria-label="Reason" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Not a PO; duplicate of an earlier email; spam" /></div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn danger" disabled={go.isPending}>Discard</button>
        </div>
      </form>
    </div>
  );
}
