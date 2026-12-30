import express, { Router } from 'express';
import { z } from 'zod';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { normCode } from '../lib/validate.js';
import { parse } from './admin.js';
import { BUCKET, MAX_BYTES, type FileRef } from './files.js';
import { loadPos } from './sales.js';
import type { Db } from '../lib/supabase.js';

// Read a customer PO (PDF or photo) with Claude, as the original ERP's handleUpload did, then match what was read
// against our data: customer (exact / near), Product Codes (code or customer alias), PO number already in the inbox,
// and when each item was last ordered. Nothing is saved as a PO here: the person checks the filled form and saves it.
// The original file is kept (kind "po") and attached to the PO when it is saved.

export const DOC_TYPES = ['purchase_order', 'delivery_challan', 'invoice', 'quotation', 'test_certificate', 'drawing', 'other'] as const;
export type DocType = (typeof DOC_TYPES)[number];
export type ReadPo = {
  documentType?: DocType; documentTypeConfidence?: 'high' | 'low';
  customer: string; customerGstin?: string; customerAddress?: string; poNumber: string; poDate: string; dueDate: string; plantNo: string;
  contact: { name: string; phone: string; email: string };
  items: { lineNo: string; itemCode: string; description: string; qty: number; unit: string; price: number | null; drawingRef: string; delivDate: string }[];
};
export type PoReader = (file: { data: Buffer; mediaType: string; name: string }) => Promise<ReadPo>;

const TYPES: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

const SYSTEM = `You are a PO extraction assistant for Suru Industries, a precision manufacturing company in Nashik, India.
Read the document and record it with the record_purchase_order tool.

FIRST decide what the document is (documentType):
- purchase_order: a customer's order to buy from us (title like "Purchase Order", "PO", "Work Order", "Schedule"; has a PO number, line items with quantities, delivery dates). A revised or amended PO is still purchase_order.
- delivery_challan: goods sent or returned (challan number, vehicle number, goods sent); invoice: a bill with tax totals and an amount due;
  quotation: a quote or enquiry (RFQ); test_certificate: a material test certificate (heat number, chemistry, mechanical results);
  drawing: an engineering drawing; other: anything else.
Set documentTypeConfidence to "low" when you are not sure. When it is NOT a purchase_order, set documentType and leave the other fields empty (items: []).

CRITICAL: Extract ALL line items from ALL pages of the document. Do not stop after the first item. If the document shows a grand total, use it to check you found every item.

KSB PO FORMAT — line items look like:
  00010   05507538   15.08.2026   2.000 PC   567.00   1134.00
  PIPE UNION 1X2,SW
The 5-digit number (00010, 00020...) is the line number. The material code (05507538, IN005120 etc.) is the itemCode.

Rules:
1. Customer: the company that issued the PO (the buyer), e.g. from "Please send invoice to" / "Please deliver to" or the letterhead. Never Suru Industries itself (that is the supplier). For KSB documents the customer is "KSB Limited".
2. Item code: every line has the customer's material / item code (e.g. 05507538, IN005120). Copy it exactly as printed, keeping leading zeros. Never leave it empty if one is printed.
3. Dates: always YYYY-MM-DD. DD.MM.YYYY, DD/MM/YYYY, DD-MM-YYYY and "DD Mon YYYY" are day first (15.08.2026 = 2026-08-15).
4. Due date: the PO's overall delivery date; if there is none, the earliest line delivery date.
5. Quantities and prices are plain numbers (no commas, no currency). Price is the unit price, not the line total.
6. Unit: as printed (PC, NOS, SET, KG...).
7. Drawing reference: the drawing number and revision if printed for the line (e.g. "IW25862-11 REV.12").
8. Contact: the buyer's purchasing contact person, phone and email if printed.
9. Customer GSTIN: the BUYER's GST number (15 characters, e.g. 27AAACK1234A1Z5), never Suru Industries' own GSTIN. Customer address: the buyer's billing / invoice-to address as printed.
10. Leave a field empty ("" or null) when it is not on the document. Never invent values.`;

const TOOL = {
  name: 'record_purchase_order',
  description: 'Record the purchase order read from the document.',
  input_schema: {
    type: 'object',
    properties: {
      documentType: { type: 'string', enum: [...DOC_TYPES] }, documentTypeConfidence: { type: 'string', enum: ['high', 'low'] },
      customer: { type: 'string' }, customerGstin: { type: 'string' }, customerAddress: { type: 'string' }, poNumber: { type: 'string' }, poDate: { type: 'string', description: 'YYYY-MM-DD or empty' },
      dueDate: { type: 'string', description: 'YYYY-MM-DD or empty' }, plantNo: { type: 'string' },
      contact: { type: 'object', properties: { name: { type: 'string' }, phone: { type: 'string' }, email: { type: 'string' } } },
      items: { type: 'array', items: { type: 'object', properties: {
        lineNo: { type: 'string' }, itemCode: { type: 'string' }, description: { type: 'string' }, qty: { type: 'number' }, unit: { type: 'string' },
        price: { type: ['number', 'null'] }, drawingRef: { type: 'string' }, delivDate: { type: 'string', description: 'YYYY-MM-DD or empty' },
      }, required: ['itemCode', 'description', 'qty'] } },
    },
    required: ['documentType', 'customer', 'poNumber', 'items'],
  },
};

/** The real reader: Anthropic's Messages API, run on the server (the key never reaches the browser). */
export const claudeReader: PoReader = async ({ data, mediaType }) => {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new ApiError(503, 'ai_not_set_up', 'Automatic PO reading is not set up yet (the server has no Anthropic API key). Fill in the details by hand — the file is still attached.');
  const block = mediaType === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: mediaType, data: data.toString('base64') } }
    : { type: 'image', source: { type: 'base64', media_type: mediaType, data: data.toString('base64') } };
  let res: Response;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', max_tokens: 8000, system: SYSTEM,
        // Some models refuse a forced tool_choice, so the tool is offered (auto) and the instructions ask for it;
        // a plain JSON answer is accepted too.
        tools: [TOOL],
        messages: [{ role: 'user', content: [block, { type: 'text', text: 'Read this purchase order and record every line item by calling the record_purchase_order tool. If you cannot call the tool, reply with only the same fields as one JSON object.' }] }],
      }),
      signal: AbortSignal.timeout(110_000),
    });
  } catch {
    throw new ApiError(502, 'ai_unreachable', 'Could not reach the PO reading service. Try again, or fill in the details by hand.');
  }
  const json = (await res.json().catch(() => null)) as { content?: { type: string; input?: unknown }[]; error?: { message?: string } } | null;
  if (!res.ok) throw new ApiError(502, 'ai_failed', `PO reading failed (${json?.error?.message ?? res.status}). Fill in the details by hand — the file is still attached.`);
  return pickAnswer(json?.content ?? []);
};
/** The tool call's input, or else a JSON object in the text answer (```json fences allowed). */
export function pickAnswer(content: { type: string; input?: unknown; text?: string }[]): ReadPo {
  const use = content.find((c) => c.type === 'tool_use' && c.input);
  if (use) return use.input as ReadPo;
  const text = content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n');
  const start = text.indexOf('{'); const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { const o = JSON.parse(text.slice(start, end + 1)) as ReadPo; if (o && Array.isArray(o.items)) return o; } catch { /* fall through */ }
  }
  throw new ApiError(502, 'ai_failed', 'The PO could not be read automatically. Fill in the details by hand — the file is still attached.');
}
let reader: PoReader = claudeReader;
/** Tests replace the reader. */
export const setPoReader = (r: PoReader | null) => { reader = r ?? claudeReader; };
/** The reader in use (the mailbox check uses the same one). */
export const readDocument: PoReader = (f) => reader(f);

export const DOC_LABEL: Record<DocType, string> = { purchase_order: 'a purchase order', delivery_challan: 'a delivery challan', invoice: 'an invoice', quotation: 'a quotation or enquiry', test_certificate: 'a test certificate', drawing: 'a drawing', other: 'another kind of document' };

// ---- cleaning what was read ----
const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
/** Any day-first date the model may still return → YYYY-MM-DD, or '' if it isn't a real date. */
export function toIso(v: unknown): string {
  const s = String(v ?? '').trim();
  let y = '', m = '', d = '';
  let x = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (x) [, y, m, d] = x;
  else if ((x = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/))) [, d, m, y] = x;
  else if ((x = s.match(/^(\d{1,2})[\s-]([A-Za-z]{3})[A-Za-z]*[\s-,]+(\d{2,4})$/))) { d = x[1]; m = MONTHS[x[2].toLowerCase()] ?? ''; y = x[3]; }
  if (!y || !m || !d) return '';
  if (y.length === 2) y = '20' + y;
  const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const t = new Date(iso + 'T00:00:00Z');
  return Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== iso ? '' : iso;
}
const num = (v: unknown) => { const n = Number(String(v ?? '').replace(/[,₹\s]/g, '')); return Number.isFinite(n) ? n : null; };
const UNIT: Record<string, string> = { pc: 'Nos', pcs: 'Nos', no: 'Nos', nos: 'Nos', ea: 'Nos', each: 'Nos', set: 'Set', sets: 'Set', kg: 'kg', kgs: 'kg', m: 'm', mtr: 'm' };
const unit = (u: unknown) => UNIT[String(u ?? '').trim().toLowerCase().replace(/\.$/, '')] ?? 'Nos';
const companyWords = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(limited|ltd|pvt|private|india|co|company|inc|llp|the|m s|ms)\b/g, ' ').replace(/\s+/g, ' ').trim();

type Row = Record<string, any>;
/** Original fuzzyMatchCustomer, plus company words (Ltd / Pvt / India) ignored. */
// Free mail services: a sender at these says nothing about which company it is.
const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'outlook.com', 'hotmail.com', 'live.com', 'rediffmail.com', 'icloud.com', 'proton.me', 'protonmail.com', 'zoho.com', 'aol.com']);
export const mailDomain = (email: string) => { const d = (email.split('@')[1] ?? '').trim().toLowerCase(); return d && !FREE_MAIL.has(d) ? d : ''; };
export function matchCustomer(name: string, customers: { id: string; name: string; active?: boolean; gst?: string | null; email?: string | null }[], gstin = '', senderEmail = '') {
  const found = matchByDocument(name, customers, gstin);
  if (found) return found;
  // nothing on the document matched: try the sender's company email address (e.g. anyone @ksb.com)
  const d = mailDomain(senderEmail);
  const byMail = d ? customers.filter((c) => c.active !== false && mailDomain(c.email ?? '') === d) : [];
  if (!byMail.length) return null;
  return { id: byMail[0].id, name: byMail[0].name, confidence: byMail.length === 1 ? ('near' as const) : ('several' as const), others: byMail.slice(1, 3).map((c) => ({ id: c.id, name: c.name })), by: 'email' as const };
}
function matchByDocument(name: string, customers: { id: string; name: string; active?: boolean; gst?: string | null }[], gstin = '') {
  const active = customers.filter((c) => c.active !== false);
  const g = gstin.replace(/\s/g, '').toUpperCase();
  if (/^[0-9]{2}[A-Z0-9]{13}$/.test(g)) {
    const byGst = active.filter((c) => (c.gst ?? '').replace(/\s/g, '').toUpperCase() === g);
    if (byGst.length === 1) return { id: byGst[0].id, name: byGst[0].name, confidence: 'exact' as const, others: [], by: 'gst' as const };
    if (byGst.length > 1) return { id: byGst[0].id, name: byGst[0].name, confidence: 'several' as const, others: byGst.slice(1, 3).map((c) => ({ id: c.id, name: c.name })), by: 'gst' as const };
  }
  const n = name.trim(); if (!n) return null;
  const exact = active.find((c) => c.name.toLowerCase() === n.toLowerCase()) ?? active.find((c) => companyWords(c.name) === companyWords(n) && companyWords(n));
  if (exact) return { id: exact.id, name: exact.name, confidence: 'exact' as const, others: [] };
  const w = companyWords(n);
  const partial = active.filter((c) => { const cn = companyWords(c.name); return !!cn && !!w && (cn.includes(w) || w.includes(cn) || cn.split(' ').some((x) => x.length >= 3 && w.split(' ').includes(x))); });
  if (!partial.length) return null;
  return { id: partial[0].id, name: partial[0].name, confidence: partial.length === 1 ? ('near' as const) : ('several' as const), others: partial.slice(1, 3).map((c) => ({ id: c.id, name: c.name })) };
}


export type Enriched = Awaited<ReturnType<typeof enrichRead>>;
/** What was read, cleaned and matched against our data: customer, Product Codes, duplicate PO, last ordered. */
export async function enrichRead(db: Db, r: ReadPo, senderEmail = '') {
  const [cus, prods, pos] = await Promise.all([db.from('customers').select('id,name,active,gst,email'), db.from('products').select('part_no,code_norm,name,uom,aliases'), loadPos(db)]);
  if (cus.error) throw fromDb(cus.error, 'customer');
  const gstin = String(r.customerGstin ?? '').replace(/\s/g, '').toUpperCase();
  const customer = matchCustomer(String(r.customer ?? ''), (cus.data as Row[]) as { id: string; name: string; active?: boolean; gst?: string | null; email?: string | null }[], gstin, senderEmail);
  const byCode = new Map<string, Row>(); const byAlias = new Map<string, Row>();
  for (const p of (prods.data as Row[]) ?? []) {
    byCode.set(p.code_norm ?? normCode(p.part_no), p);
    for (const a of (p.aliases as Row[]) ?? []) for (const k of [a.aliasName, a.custDrawingNo]) if (k && (!a.customerId || a.customerId === customer?.id)) byAlias.set(normCode(String(k)), p);
  }
  const poNo = String(r.poNumber ?? '').trim();
  // 15 Dec decision: a PO number is unique per customer, not across customers.
  const dup = poNo && customer?.id ? pos.find((p) => p.customerId === customer.id && normCode(p.poNo) === normCode(poNo)) : undefined;
  const allLines = pos.flatMap((p) => p.lines.map((l) => ({ ...l, poNo: p.poNo, poDate: p.poDate, customer: p.customer })));
  const items = (Array.isArray(r.items) ? r.items : []).map((it, i) => {
    const code = String(it.itemCode ?? '').trim();
    const k = normCode(code);
    const viaAlias = !byCode.has(k) && byAlias.has(k);
    const prod = byCode.get(k) ?? byAlias.get(k) ?? null;
    const key = prod ? (prod.code_norm ?? normCode(prod.part_no)) : k;
    const last = allLines.filter((l) => l.itemCode && normCode(l.itemCode) === key).sort((a, b) => String(b.poDate ?? '').localeCompare(String(a.poDate ?? '')))[0];
    return {
      lineNo: String(it.lineNo ?? '').replace(/^0+(?=\d)/, '') || String((i + 1) * 10),
      itemCode: prod ? prod.part_no : code, readCode: code, description: String(it.description ?? '').trim(), qty: num(it.qty) ?? 0, unit: unit(it.unit),
      price: num(it.price), drawingRef: String(it.drawingRef ?? '').trim(), deliveryDate: toIso(it.delivDate),
      product: prod ? { code: prod.part_no, name: prod.name ?? '', viaAlias } : null,
      lastOrdered: last ? { poNo: last.poNo, poDate: last.poDate, customer: last.customer, qty: last.qty, unit: last.unit, price: last.price } : null,
    };
  });
  const poDate = toIso(r.poDate);
  const dueDate = toIso(r.dueDate) || items.map((x) => x.deliveryDate).filter(Boolean).sort()[0] || '';
  const warnings: string[] = [];
  const kind = r.documentType && r.documentType !== 'purchase_order' ? DOC_LABEL[r.documentType] : '';
  if (kind) warnings.push(`This looks like ${kind}, not a purchase order. Check before saving.`);
  if (!items.length) warnings.push('No line items were found — add them by hand.');
  if (!poNo) warnings.push('No PO number was found.');
  if (!dueDate) warnings.push('No due date was found.');
  if (items.some((x) => !x.itemCode)) warnings.push('Some lines have no item code.');
  return { customerName: String(r.customer ?? '').trim(), customerGstin: gstin, customerAddress: String(r.customerAddress ?? '').trim(), customer, poNo, poDate, dueDate, plantNo: String(r.plantNo ?? '').trim(),
    contact: { name: r.contact?.name ?? '', phone: r.contact?.phone ?? '', email: r.contact?.email ?? '' }, items,
    duplicateOf: dup ? { id: dup.id, poNo: dup.poNo, customer: dup.customer, poDate: dup.poDate } : null, warnings,
    documentType: (r.documentType ?? 'purchase_order') as DocType, documentTypeConfidence: r.documentTypeConfidence ?? 'high',
  };
}

export const poReadRoutes = Router();
poReadRoutes.post('/', express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res, next) => {
  try {
    const { db, staff } = ctx(req);
    const { name } = parse(z.object({ name: z.string().trim().min(1, 'Missing the file name.').max(200) }), req.query);
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || !body.length) throw new ApiError(400, 'invalid', 'The file is empty.');
    const ext = (name.split('.').pop() ?? '').toLowerCase();
    const mediaType = TYPES[ext];
    if (!mediaType) throw new ApiError(400, 'invalid', 'Upload the PO as a PDF or a photo (PNG, JPG, WEBP).');
    const can = await db.rpc('can', { p_area: 'poinbox' });
    if (!can.data) throw new ApiError(403, 'forbidden', 'You do not have access to the PO inbox.');

    // keep the original first, so it can be attached even if reading fails
    const path = `po/incoming/${Date.now()}-${Math.random().toString(16).slice(2, 10)}-${name.normalize('NFKD').replace(/[^\w.-]+/g, '_').slice(-80)}`;
    const up = await db.storage.from(BUCKET).upload(path, body, { contentType: mediaType, upsert: false });
    if (up.error) throw new ApiError(403, 'refused', `Upload failed: ${up.error.message}`);
    const file: FileRef = { path, name, size: body.length, type: mediaType, uploadedAt: new Date().toISOString(), uploadedBy: staff.name };

    let read: ReadPo;
    try { read = await reader({ data: body, mediaType, name }); }
    catch (e) { const a = e instanceof ApiError ? e : new ApiError(502, 'ai_failed', 'The PO could not be read automatically. Fill in the details by hand — the file is still attached.'); res.status(200).json({ file, read: null, problem: { code: a.code, message: a.message } }); return; }

    res.json({ file, problem: null, read: await enrichRead(db, read) });
  } catch (e) {
    if ((e as { type?: string }).type === 'entity.too.large') return next(new ApiError(413, 'too_large', 'The file is larger than 20 MB.'));
    next(e);
  }
});
