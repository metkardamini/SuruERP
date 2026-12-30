import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { useEmailInbox } from './sales/EmailInbox';
import { api } from '../lib/api';
import { useAuth } from '../auth/AuthContext';
import type { Order, QueueRow } from './production/types';
import type { Po } from './sales/types';
import type { RmItem, RmOrder, Lot } from './rm/shared';

type QcItem = { checkpoint: string; subjectId: string; title: string; orderId: string | null; itemCode: string; description: string; customer: string | null; qty: number; unit: string; since: string | null };
type Ready = { orderId: string; customer: string; itemCode: string; description: string; unit: string; qty: number; dispatched: number; canShip: number; dueDate: string | null };
type Disp = { id: string; customer: string; status: string; lines: { qty: number }[] };
type Activity = { orderId: string | null; at: string; by: string; stage: string; status: string; notes: string };
type Tool = { id: string; name: string; calibration: { dueOn: string; overdue: boolean } | null };

const today = () => new Date().toISOString().slice(0, 10);
const DISPATCH_ROLES = ['admin', 'dispatch', 'prodmgr', 'ppc'];
const STATUS_WORD: Record<string, string> = { accepted: 'accepted', on_hold: 'put on hold', cancelled: 'cancelled', rm_issued: 'RM issued', completed: 'completed', dispatched: 'dispatched' };

function Tile({ label, value, sub, tone, to }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'yellow' | 'red'; to: string }) {
  const nav = useNavigate();
  return <div className={'tile' + (tone ? ' ' + tone : '')} role="button" aria-label={label} onClick={() => nav(to)}><div className="tl">{label}</div><div className="tv">{value}</div>{sub != null && <div className="ts">{sub}</div>}</div>;
}
function Panel({ title, link, to, children }: { title: string; link?: string; to?: string; children: ReactNode }) {
  const nav = useNavigate();
  return <div className="panel"><div className="ph"><span className="pt">{title}</span>{link && to && <span className="pl" onClick={() => nav(to)}>{link}</span>}</div>{children}</div>;
}
function Row({ title, sub, badge, to }: { title: ReactNode; sub?: ReactNode; badge?: ReactNode; to: string }) {
  const nav = useNavigate();
  return <div className="row" onClick={() => nav(to)}><div style={{ minWidth: 0, flex: 1, overflow: 'hidden' }}><div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</div>{sub && <div className="ts" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 2 }}>{sub}</div>}</div>{badge}</div>;
}
const Empty = ({ msg }: { msg: string }) => <div className="empty" style={{ padding: '22px 16px' }}>{msg}</div>;
const Badge = ({ text, red }: { text: string; red?: boolean }) => <span className={'badge' + (red ? ' red' : ' amber')} style={{ flexShrink: 0 }}>{text}</span>;
const Sec = ({ children }: { children: ReactNode }) => <div className="sec-label">{children}</div>;
const daysIn = (o: Order) => { const s = o.current?.startedAt; return s ? Math.floor((Date.now() - new Date(s).getTime()) / 864e5) : null; };

/** One list for the Home page, loaded only when `on`. */
const useList = <T,>(key: string, path: string, on: boolean) => useQuery({ queryKey: [key], queryFn: () => api<T>(path), enabled: on });

// Home — what needs attention today, by role (as the original ERP's Home): Admin sees everything; each role sees its own queue.
export function Home() {
  const { me, can } = useAuth();
  const role = me?.staff.role ?? 'admin';
  const isAdmin = role === 'admin';
  // Each list loads only for people who may see it.
  const pos = useList<Po[]>('sale-orders', '/sale-orders', can('poinbox'));
  const orders = useList<Order[]>('orders', '/orders', can('proddash'));
  const queue = useList<QueueRow[]>('production-queue', '/production-queue', can('prodqueue'));
  const qc = useList<QcItem[]>('qc-queue', '/qc/queue', can('qc'));
  const rm = useList<RmItem[]>('rm-items', '/rm-items', can('rminv') && ['admin', 'store'].includes(role));
  const rmo = useList<RmOrder[]>('rm-orders', '/rm-orders', (can('procurement') || can('inward')) && ['admin', 'store', 'purchase'].includes(role));
  const lots = useList<Lot[]>('grn-lots', '/grn/lots', can('inward') && role === 'store');
  const ready = useList<Ready[]>('dispatch-ready', '/dispatches/ready', DISPATCH_ROLES.includes(role) && ['admin', 'dispatch'].includes(role));
  const disp = useList<Disp[]>('dispatches', '/dispatches', role === 'dispatch');
  const act = useList<Activity[]>('activity', '/history/activity', isAdmin);
  const products = useList<unknown[]>('products', '/products', isAdmin);
  const customers = useList<{ active: boolean }[]>('customers', '/customers', isAdmin);
  const vendors = useList<{ active: boolean }[]>('suppliers', '/suppliers', isAdmin);
  const email = useEmailInbox(can('poinbox'));
  const tools = useList<Tool[]>('tools', '/tools', isAdmin && can('fgtools'));

  const t = today();
  const lines = (pos.data ?? []).flatMap((p) => p.lines.map((l) => ({ ...l, po: p })));
  const pendingPos = (pos.data ?? []).filter((p) => p.lines.some((l) => l.status === 'pending'));
  const live = (orders.data ?? []).filter((o) => !['cancelled', 'dispatched', 'closed'].includes(o.status));
  const overdue = live.filter((o) => (o.dueDate ?? o.deliveryDate ?? '9999') < t);
  const readyNow = (ready.data ?? []).filter((r) => r.canShip > 0);
  const drafts = (rmo.data ?? []).filter((r) => r.status === 'draft');
  const placed = (rmo.data ?? []).filter((r) => ['ordered', 'partially_received'].includes(r.status));
  const late = placed.filter((r) => r.expectedDate && r.expectedDate < t);

  const poRows = (n: number) => pendingPos.slice(0, n).map((p) => {
    const pend = p.lines.filter((l) => l.status === 'pending');
    return <Row key={p.id} to="/sale-orders" title={p.customer} sub={`${p.poNo} · ${pend.map((l) => l.itemCode).join(', ')}`} badge={p.dueDate && p.dueDate < t ? <Badge text="Overdue" red /> : <Badge text={`${pend.length} pending`} />} />;
  });

  let body: ReactNode;
  if (role === 'staff') {
    const mine = queue.data ?? [];
    body = <>
      <Sec>Your work today</Sec>
      <div className="g3"><Tile label="In your queue" value={mine.length} sub={(me?.staff.stages ?? []).join(', ') || 'Your stages'} tone="yellow" to="/production-queue" />
        <Tile label="In progress" value={mine.filter((r) => r.stage.status === 'In Progress').length} sub="Started, not finished" to="/production-queue" />
        <Tile label="Express" value={mine.filter((r) => r.order.express).length} sub="Do these first" tone={mine.some((r) => r.order.express) ? 'red' : undefined} to="/production-queue" /></div>
      <Panel title="Next up" link="Production queue →" to="/production-queue">
        {mine.slice(0, 6).map((r) => <Row key={r.stage.id} to="/production-queue" title={`${r.order.itemCode} — ${r.order.description}`} sub={`${r.order.id} · ${r.stage.name} · ${r.stage.qtyIn} ${r.order.unit}`} badge={r.order.express ? <Badge text="Express" red /> : r.stage.status === 'In Progress' ? <Badge text="In progress" /> : undefined} />)}
        {!mine.length && <Empty msg="Nothing waiting at your stages." />}
      </Panel></>;
  } else if (role === 'store') {
    const low = (rm.data ?? []).filter((x) => x.belowMin); const zero = low.filter((x) => x.onHand <= 0);
    const awaiting = (lots.data ?? []).filter((l) => ['awaiting_inspection', 'tc_pending'].includes(l.status));
    body = <>
      <Sec>Your work today</Sec>
      <div className="g3"><Tile label="RM low / zero stock" value={low.length} sub={`${zero.length} at zero`} tone="red" to="/raw-material" />
        <Tile label="Pending GRN" value={placed.length} sub="Ordered, not yet received" tone="yellow" to="/inward" />
        <Tile label="Awaiting inward QC" value={awaiting.length} sub="Received, not yet inspected" to="/inward" /></div>
      <div className="g2">
        <Panel title="Low / zero stock" link="RM stock →" to="/raw-material">{low.slice(0, 5).map((x) => <Row key={x.id} to="/raw-material" title={`${x.code} — ${x.name}`} sub={`On hand ${x.onHand} ${x.uom} · min ${x.minQty ?? '—'}`} badge={<Badge text={x.onHand <= 0 ? 'Zero' : 'Low'} red={x.onHand <= 0} />} />)}{!low.length && <Empty msg="All RM above minimum." />}</Panel>
        <Panel title="Pending GRN" link="Inward & GRN →" to="/inward">{placed.slice(0, 5).map((r) => <Row key={r.id} to="/inward" title={`${r.code} · ${r.qty - r.received} ${r.unit}`} sub={`${r.id} · ${r.supplier || '—'}${r.expectedDate ? ' · due ' + r.expectedDate : ''}`} badge={r.expectedDate && r.expectedDate < t ? <Badge text="Late" red /> : undefined} />)}{!placed.length && <Empty msg="Nothing on order." />}</Panel>
      </div></>;
  } else if (role === 'purchase') {
    body = <>
      <Sec>Procurement queue — needs vendor &amp; rate</Sec>
      <div className="g3"><Tile label="Needs vendor & rate" value={drafts.length} sub="In the queue" tone="yellow" to="/procurement" />
        <Tile label="Sent — awaiting delivery" value={placed.length} sub="Pending GRN" to="/procurement" />
        <Tile label="Overdue delivery" value={late.length} sub="Past expected date" tone="red" to="/procurement" /></div>
      <div className="g2">
        <Panel title="Needs vendor & rate" link="Procurement →" to="/procurement">{drafts.slice(0, 5).map((r) => <Row key={r.id} to="/procurement" title={`${r.code} · ${r.qty} ${r.unit}`} sub={`${r.id}${r.linkedOrder ? ' · for ' + r.linkedOrder : ''}`} badge={r.linkedOrder ? <Badge text="Order waiting" red /> : undefined} />)}{!drafts.length && <Empty msg="Queue is clear." />}</Panel>
        <Panel title="Sent — awaiting delivery" link="Procurement →" to="/procurement">{placed.slice(0, 5).map((r) => <Row key={r.id} to="/procurement" title={`${r.code} · ${r.qty - r.received} ${r.unit}`} sub={`${r.supplier || '—'}${r.expectedDate ? ' · expected ' + r.expectedDate : ''}`} badge={r.expectedDate && r.expectedDate < t ? <Badge text="Overdue" red /> : undefined} />)}{!placed.length && <Empty msg="Nothing on order." />}</Panel>
      </div></>;
  } else if (role === 'qi') {
    const items = qc.data ?? [];
    const groups: [string, string[]][] = [['Inward RM', ['rm_lot']], ['Stage QC & outsourced returns', ['stage', 'outsourced_return']], ['Final inspection & FG release', ['final', 'fg_release', 'fg_batch']]];
    body = <>
      <Sec>Your pending inspections</Sec>
      <div className="g3">{groups.map(([label, ks], i) => <Tile key={label} label={label} value={items.filter((x) => ks.includes(x.checkpoint)).length} tone={i === 0 ? 'yellow' : undefined} to="/qc" />)}</div>
      {groups.map(([label, ks]) => { const g = items.filter((x) => ks.includes(x.checkpoint)); return (
        <div key={label} style={{ marginBottom: 14 }}><Panel title={`${label} · ${g.length}`} link="QC dashboard →" to="/qc">
          {g.slice(0, 4).map((x) => <Row key={x.checkpoint + x.subjectId} to="/qc" title={`${x.itemCode || '—'} — ${x.description}`} sub={`${x.title} · ${x.qty} ${x.unit}${x.customer ? ' · ' + x.customer : ''}`} />)}
          {!g.length && <Empty msg="Nothing pending here." />}</Panel></div>); })}</>;
  } else if (role === 'dispatch') {
    const open = (disp.data ?? []).filter((d) => d.status !== 'frozen');
    const partial = (ready.data ?? []).filter((r) => r.dispatched > 0 && r.dispatched < r.qty);
    body = <>
      <Sec>Ready to dispatch</Sec>
      <div className="g3"><Tile label="Ready now" value={readyNow.length} sub="Passed final inspection" tone="yellow" to="/dispatch" />
        <Tile label="Open shipments" value={open.length} sub="Not yet frozen" to="/dispatch" />
        <Tile label="Partially dispatched" value={partial.length} sub="Balance qty pending" to="/dispatch" /></div>
      <div className="g2">
        <Panel title="Ready to ship" link="Dispatch →" to="/dispatch">{readyNow.slice(0, 5).map((r) => <Row key={r.orderId} to="/dispatch" title={`${r.itemCode} — ${r.description}`} sub={`${r.orderId} · ${r.customer} · ${r.canShip} ${r.unit} can ship`} badge={r.dueDate && r.dueDate < t ? <Badge text="Overdue" red /> : undefined} />)}{!readyNow.length && <Empty msg="Nothing ready yet." />}</Panel>
        <Panel title="Open shipments" link="Dispatch →" to="/dispatch">{open.slice(0, 5).map((d) => <Row key={d.id} to="/dispatch" title={`${d.id} · ${d.customer}`} sub={`${d.lines.reduce((n, l) => n + l.qty, 0)} pcs`} badge={<Badge text={d.status === 'draft' ? 'Draft' : 'Dispatched — freeze pending'} />} />)}{!open.length && <Empty msg="No open shipments." />}</Panel>
      </div></>;
  } else if (role === 'prodmgr') {
    const started = live.filter((o) => o.prodStarted);
    const stalled = started.filter((o) => (daysIn(o) ?? 0) >= 5);
    const blocked = [...stalled, ...live.filter((o) => o.waitingOnRm || o.status === 'on_hold')].filter((o, i, a) => a.findIndex((x) => x.id === o.id) === i);
    body = <>
      <Sec>Production overview</Sec>
      <div className="g3"><Tile label="Queue — waiting to start" value={(queue.data ?? []).filter((r) => r.stage.status === 'Pending').length} sub="Sorted by express, then due date" tone="yellow" to="/production-queue" />
        <Tile label="Stalled 5+ days" value={stalled.length} sub="Same stage 5+ days" tone="red" to="/production" />
        <Tile label="In progress now" value={started.filter((o) => o.stages.some((s) => s.status === 'In Progress' || s.status === 'Sent')).length} sub="Across in-house + outsourced" to="/production" /></div>
      <Panel title="Blocked or at-risk orders" link="Production dashboard →" to="/production">
        {blocked.slice(0, 8).map((o) => <Row key={o.id} to="/production" title={`${o.itemCode} — ${o.description}`} sub={`${o.id} · ${o.status === 'on_hold' ? 'on hold' + (o.holdReason ? ': ' + o.holdReason : '') : o.waitingOnRm ? 'waiting on RM' : `${o.current?.name ?? ''} · ${daysIn(o)}d in stage`}`} badge={<Badge text={o.status === 'on_hold' ? 'On hold' : o.waitingOnRm ? 'RM short' : 'Stalled'} red />} />)}
        {!blocked.length && <Empty msg="Nothing blocked or at risk right now." />}
      </Panel></>;
  } else if (role === 'ppc') {
    const atRisk = live.filter((o) => (o.dueDate ?? '9999') < t || o.waitingOnRm || !!o.rmError);
    body = <>
      <Sec>Your primary queue — PO inbox</Sec>
      <div className="g3"><Tile label="POs" value={(pos.data ?? []).length} sub={`${lines.length} line items total`} tone="yellow" to="/sale-orders" />
        <Tile label="Items pending action" value={lines.filter((l) => l.status === 'pending').length} sub={`Accept or discuss · ${lines.filter((l) => l.status === 'discussing').length} in discussion`} to="/sale-orders" />
        <Tile label="At-risk orders" value={atRisk.length} sub="Overdue, RM short or BOM missing" tone="red" to="/production" /></div>
      <div className="g2">
        <Panel title="At-risk orders" link="Production dashboard →" to="/production">{atRisk.slice(0, 5).map((o) => <Row key={o.id} to="/production" title={`${o.itemCode} — ${o.description}`} sub={`${o.id} · ${o.customer}`} badge={<Badge red text={(o.dueDate ?? '9999') < t ? 'Overdue' : o.rmError ? 'No BOM' : 'RM short'} />} />)}{!atRisk.length && <Empty msg="No orders at risk." />}</Panel>
        <Panel title="PO inbox" link="View all →" to="/sale-orders">{poRows(5)}{!pendingPos.length && <Empty msg="No POs waiting on a decision." />}</Panel>
      </div></>;
  } else {
    const calDue = (tools.data ?? []).filter((x) => x.calibration?.overdue);
    body = <>
      {calDue.length > 0 && <div className="serr show" style={{ marginBottom: 14 }}><i className="ti ti-alert-triangle" /> {calDue.length} tool{calDue.length > 1 ? 's' : ''} overdue for calibration: {calDue.slice(0, 3).map((x) => x.name).join(', ')}</div>}
      <Sec>Orders</Sec>
      <div className="g3"><Tile label="Active orders" value={live.length} sub={`Across ${new Set(live.map((o) => o.poId)).size} open POs`} tone="yellow" to="/production" />
        <Tile label="Overdue" value={overdue.length} sub={overdue.length ? [...new Set(overdue.map((o) => o.customer))].slice(0, 2).join(', ') : 'No overdue orders'} tone="red" to="/production" />
        <Tile label="Ready to dispatch" value={readyNow.length} sub="Passed final inspection" to="/dispatch" /></div>
      <Sec>Pipeline pulse</Sec>
      <div className="g4"><Tile label="PO inbox pending" value={lines.filter((l) => l.status === 'pending').length} sub={`${(pos.data ?? []).length} POs total`} to="/sale-orders" />
        <Tile label="Production queue" value={(queue.data ?? []).filter((r) => r.stage.status === 'Pending').length} sub="Waiting to start" to="/production-queue" />
        <Tile label="QC pending" value={(qc.data ?? []).length} sub="Across all checkpoints" to="/qc" />
        <Tile label="Procurement queue" value={drafts.length} sub="Needs vendor & rate" to="/procurement" /></div>
      <div className="g2">
        <Panel title="PO inbox" link="View all →" to="/sale-orders">{poRows(4)}{!pendingPos.length && <Empty msg="Nothing pending." />}</Panel>
        <Panel title="Recent activity" link="View history →" to="/history">
          {(act.data ?? []).slice(0, 6).map((a, i) => <Row key={i} to={a.orderId ? '/production' : '/history'} title={<span style={{ fontWeight: 500 }}>{[a.orderId, STATUS_WORD[a.status] ?? a.status.replace(/_/g, ' '), a.notes].filter(Boolean).join(' · ')}</span>} badge={<span style={{ fontSize: 10.5, color: '#888', whiteSpace: 'nowrap' }}>{new Date(a.at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>} />)}
          {!act.data?.length && <Empty msg="No recent activity." />}
        </Panel>
      </div>
      <div style={{ height: 14 }} />
      <Sec>Quick access</Sec>
      <div className="g4"><Tile label="Product master" value={<span style={{ fontSize: 17 }}>{products.data?.length ?? '—'}</span>} sub="products" to="/products" />
        <Tile label="Customers" value={<span style={{ fontSize: 17 }}>{customers.data?.filter((c) => c.active).length ?? '—'}</span>} sub="active" to="/customers" />
        <Tile label="Vendors" value={<span style={{ fontSize: 17 }}>{vendors.data?.filter((v) => v.active).length ?? '—'}</span>} sub="active" to="/vendors" />
        <Tile label="Admin hub" value={<span style={{ fontSize: 13, fontWeight: 700 }}>Users · Settings</span>} to="/admin" /></div></>;
  }
  const waiting = (email.data?.items ?? []).filter((x) => x.status === 'to_check' || x.status === 'needs_attention');
  const lateMail = waiting.filter((x) => x.overdue).length;
  return <div className="home">
    {waiting.length > 0 && <Link to="/sale-orders?tab=email" data-testid="email-reminder" style={{ display: 'block', textDecoration: 'none', borderRadius: 8, padding: '10px 14px', marginBottom: 12, fontSize: 13,
      background: lateMail ? '#FCEBEB' : 'var(--accent-soft)', color: lateMail ? '#791F1F' : 'var(--accent-ink)' }}>
      <i className="ti ti-mail" /> <strong>{waiting.length} document{waiting.length === 1 ? '' : 's'} received by email</strong> waiting to be checked{lateMail ? ` — ${lateMail} waiting more than 1 working day` : ''}. Open →</Link>}
    {body}</div>;
}
