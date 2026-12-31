import { Router } from 'express';
import { z } from 'zod';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { poReadLimit } from '../lib/limits.js';
import { checkNow, mailboxReady, mailSettings } from '../lib/mailbox.js';
import { normCode } from '../lib/validate.js';
import type { Db } from '../lib/supabase.js';
import { parse } from './admin.js';
import { BUCKET, type FileRef } from './files.js';
import { DOC_LABEL, enrichRead, mailDomain, matchCustomer, readDocument, type DocType, type ReadPo } from './poread.js';
import { loadPos } from './sales.js';

// Sale Orders → Email: what arrived by email. A PO waits in "To check" until a person adds it (the PO form opens filled
// in); anything else waits in "Needs attention". Matching to customers is done when someone looks, so a customer added
// later is found. A document waiting more than one working day (Sundays don't count) is shown as overdue.
type Row = Record<string, any>;
const LABEL: Record<string, string> = { ...DOC_LABEL, none: 'no attachment', unreadable: 'could not be read' };
const READABLE: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

/** Received more than one working day ago (Sundays are not working days). */
export function overdue(receivedAt: string | null, now = new Date()) {
  if (!receivedAt) return false;
  const d = new Date(receivedAt);
  let worked = 0; const t = new Date(d);
  while (worked < 1) { t.setDate(t.getDate() + 1); if (t.getDay() !== 0) worked++; }
  return now > t;
}

async function inbox(db: Db) {
  const [rows, cus, pos, st] = await Promise.all([
    db.from('email_intake').select('*').in('doc_type', ['purchase_order', 'unreadable']).order('received_at'), db.from('customers').select('id,name,active,gst,email'), loadPos(db), db.rpc('mailbox_status'),
  ]);
  if (rows.error) throw fromDb(rows.error, 'email');
  if (cus.error) throw fromDb(cus.error, 'customer');
  const customers = (cus.data as Row[]) as { id: string; name: string; active?: boolean; gst?: string | null; email?: string | null }[];
  const all = (rows.data as Row[]) ?? [];
  const knownSenders = new Set(all.filter((r) => r.status === 'added').map((r) => r.mail_from));
  const knownDomains = new Set(customers.map((c) => mailDomain(c.email ?? '')).filter(Boolean));
  const items = all.map((r) => {
    const read = (r.read ?? null) as ReadPo | null;
    const isPo = r.doc_type === 'purchase_order' && !!read;
    const customer = isPo ? matchCustomer(String(read!.customer ?? ''), customers, String(read!.customerGstin ?? '').replace(/\s/g, '').toUpperCase(), r.mail_from) : null;
    // documents that are not POs: say whose they are from the sender's company address (e.g. anyone @ksb.com)
    const bySender = isPo ? null : matchCustomer('', customers, '', r.mail_from);
    const customerLabel = isPo ? (customer?.name || String(read!.customer ?? '').trim()) : (bySender?.name || mailDomain(r.mail_from));
    const poNo = isPo ? String(read!.poNumber ?? '').trim() : '';
    const dup = poNo && customer?.id ? pos.find((p) => p.customerId === customer.id && normCode(p.poNo) === normCode(poNo)) : undefined;
    const open = r.status === 'to_check' || r.status === 'needs_attention';
    return {
      id: r.id, status: r.status, docType: r.doc_type, docLabel: LABEL[r.doc_type] ?? r.doc_type, receivedAt: r.received_at, from: r.mail_from, fromName: r.from_name ?? '',
      subject: r.subject ?? '', bodyText: r.body_text ?? '', file: (r.file ?? null) as FileRef | null, otherFiles: (r.other_files ?? []) as FileRef[], problem: r.problem ?? null,
      poNo, customerName: isPo ? String(read!.customer ?? '').trim() : '', lineCount: isPo && Array.isArray(read!.items) ? read!.items.length : 0,
      customer, customerLabel, senderCustomer: bySender ? { id: bySender.id, name: bySender.name } : null, newCustomer: isPo && !customer, duplicateOf: dup ? { id: dup.id, poNo: dup.poNo } : null,
      // first PO from this address, and the address is not a customer's company domain: confirm before accepting
      newSender: !knownSenders.has(r.mail_from) && !knownDomains.has(mailDomain(r.mail_from)),
      overdue: open && overdue(r.received_at), poId: r.po_id ?? null, decidedBy: r.decided_by ?? null, decidedAt: r.decided_at ?? null, discardReason: r.discard_reason ?? null,
    };
  }).sort((x, y) => String(y.receivedAt ?? '').localeCompare(String(x.receivedAt ?? '')) || y.id.localeCompare(x.id)); // newest first
  return { mailbox: { ...((st.data as Row | null) ?? { connected: false }), serverReady: mailboxReady(), label: mailSettings().label, doneLabel: mailSettings().doneLabel }, items };
}

async function load(db: Db, id: string) {
  const r = await db.from('email_intake').select('*').eq('id', id);
  if (r.error) throw fromDb(r.error, 'email');
  const row = ((r.data as Row[]) ?? [])[0];
  if (!row) throw new ApiError(404, 'not_found', 'Email document not found.');
  return row;
}
const mustBeOpen = (row: Row) => {
  if (row.status !== 'to_check' && row.status !== 'needs_attention') throw new ApiError(409, 'bad_state', 'This document was already handled.');
};
async function needInbox(db: Db) {
  const can = await db.rpc('can', { p_area: 'poinbox' });
  if (!can.data) throw new ApiError(403, 'forbidden', 'You do not have access to the PO inbox.');
}

export const emailInboxRoutes = Router();
emailInboxRoutes.get('/', async (req, res, next) => {
  try { const { db } = ctx(req); await needInbox(db); res.json(await inbox(db)); } catch (e) { next(e); }
});

// Open a PO for checking: the PO form, filled in from what was read (the same as Upload PO).
emailInboxRoutes.get('/:id/check', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const row = await load(db, String(req.params.id)); mustBeOpen(row);
    if (!row.read || row.doc_type !== 'purchase_order') throw new ApiError(409, 'not_read', 'This document was not read as a purchase order. Use "Read as a PO" first.');
    res.json({ file: row.file ?? null, read: await enrichRead(db, row.read as ReadPo, row.mail_from), problem: null, intakeId: row.id });
  } catch (e) { next(e); }
});

// "Read as a PO": a person says the document is a PO (or reading failed before). It is read again and opened for checking.
emailInboxRoutes.post('/:id/read', poReadLimit(), async (req, res, next) => {
  try {
    const { db } = ctx(req);
    await needInbox(db);
    const row = await load(db, String(req.params.id)); mustBeOpen(row);
    const file = row.file as FileRef | null;
    const type = READABLE[(file?.name.split('.').pop() ?? '').toLowerCase()];
    if (!file || !type) throw new ApiError(400, 'invalid', 'Only a PDF or a photo can be read. Add this PO by hand instead.');
    const dl = await db.storage.from(BUCKET).download(file.path);
    if (dl.error || !dl.data) throw new ApiError(404, 'not_found', 'The file could not be found.');
    let read: ReadPo;
    try { read = await readDocument({ data: Buffer.from(await dl.data.arrayBuffer()), mediaType: type, name: file.name }); }
    catch (e) { const a = e instanceof ApiError ? e : new ApiError(502, 'ai_failed', 'It could not be read automatically.'); res.json({ file, read: null, problem: { code: a.code, message: a.message }, intakeId: row.id }); return; }
    res.json({ file, read: await enrichRead(db, { ...read, documentType: 'purchase_order' as DocType }, row.mail_from), problem: null, intakeId: row.id });
  } catch (e) { next(e); }
});

emailInboxRoutes.post('/:id/discard', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const { reason } = parse(z.object({ reason: z.string().trim().min(1, 'Enter the reason.').max(300) }), req.body);
    const r = await db.rpc('email_intake_discard', { p_id: String(req.params.id), p_reason: reason });
    if (r.error) throw fromDb(r.error, 'email document');
    res.status(204).end();
  } catch (e) { next(e); }
});

// Admin: connect the mailbox (creates the mailbox login with the password Render generated), then check at once.
emailInboxRoutes.post('/connect', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const s = mailSettings();
    if (!s.secret) throw new ApiError(503, 'not_set_up', 'The server is not set up for email yet (MAILBOT_SECRET is missing on Render).');
    const r = await db.rpc('connect_mailbox', { p_secret: s.secret });
    if (r.error) throw fromDb(r.error, 'mailbox');
    void checkNow();
    res.json(r.data);
  } catch (e) { next(e); }
});

// Check now (instead of waiting for the next regular check).
emailInboxRoutes.post('/check', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    await needInbox(db);
    if (!mailboxReady()) throw new ApiError(503, 'not_set_up', 'The server is not set up for email yet (the Gmail details are missing on Render).');
    res.json(await checkNow());
  } catch (e) { next(e); }
});
