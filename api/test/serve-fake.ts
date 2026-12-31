// Runs the real API against the in-memory database, for browser tests of the React app.
import express from 'express';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';
import { setPoReader } from '../src/routes/poread.js';
import { ApiError } from '../src/lib/errors.js';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { setMailSourceFactory, type MailSource } from '../src/lib/mailbox.js';

const fake = makeFakeDb();
setDbFactory(fake.factory);
// FAKE_PM=1 adds a Production Manager (Product data area, but not a BOM editor: BR-BOM-001) for tests that need one.
if (process.env.FAKE_PM) {
  fake.tables.staff.push({ id: 'ST-020', name: 'Demo PM 20', role: 'prodmgr', stages: [], active: true, token: 'tok-pm', version: 1 });
  fake.tables.role_permissions.push({ role: 'prodmgr', area: 'productdata', allowed: true }, { role: 'prodmgr', area: 'proddash', allowed: true });
}
// FAKE_RERECEIVED=1 adds a revised copy of PO 4500001 as it would arrive by upload (PDF reading comes on 19 Dec).
if (process.env.FAKE_RERECEIVED) {
  void fake.factory('tok-admin').rpc('create_purchase_order', { p: { poNo: '45-00001', customerId: 'CUS-001', dueDate: '2027-01-15', source: 'uploaded',
    lines: [{ itemCode: 'DEMO-PRD-001', description: 'Demo Product 1', qty: 25, deliveryDate: '2026-12-31' }, { itemCode: 'NEW-77', description: 'New bush', qty: 4 }] } });
}
// Stand-in for Claude reading a PO (no API key in tests): a file named *unreadable* fails like a bad scan.
setPoReader(async ({ name }) => {
  if (/maybe/i.test(name)) return { documentType: 'purchase_order', documentTypeConfidence: 'low', customer: 'Demo Customer 1', poNumber: '4500901', poDate: '', dueDate: '', plantNo: '', contact: { name: '', phone: '', email: '' }, items: [] };
  if (/challan/i.test(name)) return { documentType: 'delivery_challan', customer: '', poNumber: '', poDate: '', dueDate: '', plantNo: '', contact: { name: '', phone: '', email: '' }, items: [] };
  if (/unreadable/i.test(name)) throw new ApiError(502, 'ai_failed', 'The PO could not be read automatically. Fill in the details by hand — the file is still attached.');
  if (/newcustomer/i.test(name)) return { customer: 'KSB Limited', customerGstin: '27AAACK9999B1Z3', customerAddress: 'Mumbai-Pune Road, Pimpri, Pune 411018', poNumber: '4508095751', poDate: '15.12.2026', dueDate: '20.01.2027', plantNo: 'P14',
    contact: { name: 'Mr Joshi', phone: '9822000000', email: 'joshi@ksb.example' }, items: [{ lineNo: '00010', itemCode: '05507538', description: 'PIPE UNION 1X2,SW', qty: 2, unit: 'PC', price: 567, drawingRef: '', delivDate: '20.01.2027' }] };
  if (/sameksb/i.test(name)) return { customer: 'K.S.B. LTD (PUNE)', customerGstin: '27AAACK9999B1Z3', customerAddress: '', poNumber: '4508095752', poDate: '16.12.2026', dueDate: '', plantNo: '',
    contact: { name: '', phone: '', email: '' }, items: [{ lineNo: '10', itemCode: '05507538', description: 'PIPE UNION', qty: 4, unit: 'PC', price: 567, drawingRef: '', delivDate: '25.01.2027' }] };
  return { customer: 'DEMO CUSTOMER 1 LTD', poNumber: /revised/i.test(name) ? '45-00001' : '4500888', poDate: '12.12.2026', dueDate: '', plantNo: 'PL-7',
    contact: { name: 'Ms Rao', phone: '9800000000', email: 'rao@demo.in' },
    items: [{ lineNo: '00010', itemCode: '0DEMO-PRD-001', description: 'Demo shaft', qty: 30, unit: 'PC', price: 1250, drawingRef: 'D-1 REV 2', delivDate: '31.12.2026' },
      { lineNo: '00020', itemCode: 'NEW-888', description: 'New sleeve', qty: 6, unit: 'NOS', price: 300, drawingRef: '', delivDate: '15.01.2027' }] };
});
// FAKE_EMAIL=1 (30 Dec): the Gmail label holds four emails — a PO with a drawing, a PO from a new customer, a challan, a mail with nothing attached.
if (process.env.FAKE_EMAIL) {
  Object.assign(process.env, { MAILBOT_SECRET: 's'.repeat(48), GMAIL_USER: 'suru.s.industries@gmail.com', GMAIL_APP_PASSWORD: 'abcdefghijklmnop' });
  fake.tables.customers[0].email = 'purchase@demo.in';
  const at = Date.now() + 60_000;
  const mails = await Promise.all([
    { id: '<e1@demo.in>', from: 'Ms Rao <rao@demo.in>', subject: 'PO 4500888', files: [['PO-4500888.pdf', 'application/pdf'], ['shaft-D1.dwg', 'application/acad']] },
    { id: '<e2@ksb.example>', from: 'Mr Joshi <joshi@ksb.example>', subject: 'Purchase Order 4508095751', files: [['newcustomer-PO.pdf', 'application/pdf']] },
    { id: '<e3@demo.in>', from: 'Ms Rao <rao@demo.in>', subject: 'Material sent', files: [['Challan-55.pdf', 'application/pdf']] },
    { id: '<e4@demo.in>', from: 'Ms Rao <rao@demo.in>', subject: 'PO follows', files: [] },
    { id: '<e5@demo.in>', from: 'Ms Rao <rao@demo.in>', subject: 'Order 4500901', files: [['maybe-order.pdf', 'application/pdf']] },
  ].map((m, i) => new MailComposer({ from: m.from, to: 'suru.s.industries@gmail.com', subject: m.subject, messageId: m.id, date: new Date(at + i * 1000), text: 'Please see attached. PO will follow.',
    attachments: m.files.map(([filename, contentType]) => ({ filename, contentType, content: Buffer.from('%PDF-1.4 ' + filename) })) }).compile().build()));
  const label = new Map(mails.map((m, i) => [i + 1, m]));
  const src: MailSource = { open: async () => undefined, close: async () => undefined, list: async () => [...label.keys()], fetch: async (uid) => label.get(uid)!, done: async (uid) => { label.delete(uid); } };
  setMailSourceFactory(() => src);
}
const port = Number(process.env.PORT ?? 8787);
const server = express();
// Stand-in for Supabase Storage's signed upload link: the browser PUTs the file here with the one-use token.
server.use('/_fake-storage', (req, res, next) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'PUT, OPTIONS', 'Access-Control-Allow-Headers': '*' });
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});
server.put('/_fake-storage/upload', express.raw({ type: () => true, limit: '25mb' }), (req, res) => {
  // the browser sends multipart form data (as Supabase expects): keep only the file part, like Storage does
  let body = req.body as Buffer; let type = req.get('content-type');
  const m = /multipart\/form-data;\s*boundary=(.+)$/i.exec(type ?? '');
  if (m) {
    const sep = Buffer.from('--' + m[1]);
    const parts: Buffer[] = []; let at = body.indexOf(sep);
    while (at >= 0) { const next = body.indexOf(sep, at + sep.length); if (next < 0) break; parts.push(body.subarray(at + sep.length + 2, next - 2)); at = next; }
    const file = parts.find((x) => /filename=/i.test(x.subarray(0, x.indexOf('\r\n\r\n')).toString()));
    if (file) { const head = file.subarray(0, file.indexOf('\r\n\r\n')).toString(); body = file.subarray(file.indexOf('\r\n\r\n') + 4); type = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1] ?? type; }
  }
  const ok = fake.putSigned(String(req.query.token ?? ''), body, type);
  res.status(ok ? 200 : 400).json(ok ? { Key: 'ok' } : { error: 'invalid token' });
});
// Stand-in for a signed download link: serves the stored file (customer logos in <img>).
server.get('/_fake-storage/file', (req, res) => {
  const f = fake.files.get(String(req.query.key ?? ''));
  if (!f) return res.status(404).end();
  res.set({ 'Content-Type': f.type ?? 'application/octet-stream', 'Access-Control-Allow-Origin': '*' }).send(f.body);
});
server.use(buildApp());
server.listen(port, () => {
  console.log(`fake-db API on :${port}`);
  // FAKE_QUEUE_BLOCKS=1 (15 Dec decisions): ORD-00001 has no BOM; ORD-00002 started partially, so ORD-00003 waits on raw material.
  if (process.env.FAKE_QUEUE_BLOCKS) void (async () => {
    fake.tables.bom_entries.splice(fake.tables.bom_entries.findIndex((b) => b.part_no === 'DEMO-PRD-002'), 1);
    const call = (path: string, body: object) => fetch(`http://localhost:${port}/api/${path}`, { method: 'POST', headers: { Authorization: 'Bearer tok-admin', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    await call('po-lines/POI-0002/accept', { type: 'inhouse', stages: [{ stageName: 'Cutting' }] });
    await call('po-lines/POI-0001/accept', { type: 'inhouse', stages: [{ stageName: 'Cutting' }], fgOverrideReason: 'Customer wants a fresh batch' });
    fake.tables.orders.find((o) => o.id === 'ORD-00002')!.extra.sim_short = 5;
    await call('orders/ORD-00002/start', { mode: 'partial' });
  })();
});
