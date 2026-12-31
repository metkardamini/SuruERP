import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { checkMailbox, resetReadAllowance, setMailSourceFactory, type MailSource } from '../src/lib/mailbox.js';
import { overdue } from '../src/routes/emailinbox.js';
import { setPoReader, type ReadPo } from '../src/routes/poread.js';
import { ApiError } from '../src/lib/errors.js';
import { makeFakeDb } from './fakeDb.js';

// Customer POs by email (30 Dec 2026): the mailbox check, the Email list, checking, adding and discarding.
const SECRET = 'm'.repeat(48);
process.env.MAILBOT_SECRET = SECRET; process.env.GMAIL_USER = 'suru.s.industries@gmail.com'; process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';
const settings = { user: 'x', password: 'y', secret: SECRET, label: 'ERP-PO', doneLabel: 'ERP-Done', minutes: 3 };
const app = buildApp();
const admin = { Authorization: 'Bearer tok-admin' };
const shop = { Authorization: 'Bearer tok-staff' };
let fake: ReturnType<typeof makeFakeDb>;

const po = (over: Partial<ReadPo> = {}): ReadPo => ({ documentType: 'purchase_order', documentTypeConfidence: 'high', customer: 'Demo Customer 1 Ltd', poNumber: '4500777', poDate: '20.12.2026', dueDate: '20.01.2027',
  plantNo: '', contact: { name: 'Ms Rao', phone: '', email: '' }, items: [{ lineNo: '10', itemCode: 'DEMO-PRD-001', description: 'Demo shaft', qty: 12, unit: 'PC', price: 500, drawingRef: '', delivDate: '20.01.2027' }], ...over });
let readCount = 0;
beforeEach(() => {
  fake = makeFakeDb(); setDbFactory(fake.factory); resetReadAllowance(); readCount = 0;
  setMailSourceFactory(() => box([]).src); // "check now" after connecting finds an empty label
  fake.tables.customers[0].email = 'purchase@democustomer.co.in';
  setPoReader(async ({ name }) => {
    readCount++;
    if (/broken/i.test(name)) throw new ApiError(502, 'ai_failed', 'service down');
    if (/challan/i.test(name)) return { ...po(), documentType: 'delivery_challan', customer: '', poNumber: '', items: [] };
    if (/maybe/i.test(name)) return po({ documentTypeConfidence: 'low' });
    if (/newcust/i.test(name)) return po({ customer: 'Brand New Pumps', customerGstin: '27AAAAA1111A1Z1', poNumber: 'NP-1' });
    return po();
  });
});
afterEach(() => { setPoReader(null); setMailSourceFactory(null); });

type Att = { filename: string; content: Buffer | string; contentType?: string; cid?: string; contentDisposition?: 'inline' | 'attachment' };
const mail = (o: { id: string; from?: string; subject?: string; date?: Date; text?: string; attachments?: Att[] }) =>
  new MailComposer({ from: o.from ?? 'Ms Rao <rao@democustomer.co.in>', to: 'suru.s.industries@gmail.com', subject: o.subject ?? 'PO 4500777', messageId: o.id,
    date: o.date ?? new Date(Date.now() + 1000), text: o.text ?? 'Please find the PO attached.', attachments: o.attachments ?? [] }).compile().build();

/** A stand-in for the Gmail label: holds messages, remembers which were moved to ERP-Done. */
function box(messages: Buffer[]) {
  const inLabel = new Map(messages.map((m, i) => [i + 1, m]));
  const done: number[] = [];
  const src: MailSource = { open: async () => undefined, close: async () => undefined, list: async () => [...inLabel.keys()],
    fetch: async (uid) => inLabel.get(uid)!, done: async (uid) => { done.push(uid); inLabel.delete(uid); } };
  return { src, done, inLabel };
}
const pdf = (filename: string) => ({ filename, content: Buffer.from('%PDF-1.4 ' + filename), contentType: 'application/pdf' });
const connect = () => request(app).post('/api/email-inbox/connect').set(admin);

describe('connecting the mailbox', () => {
  it('EM1 nothing is read until Admin connects; shop-floor staff cannot connect', async () => {
    const { src, done } = box([await mail({ id: '<a@x>', attachments: [pdf('PO.pdf')] })]);
    expect((await checkMailbox(src, settings)).error).toMatch(/not connected/);
    expect(done).toEqual([]);
    expect((await request(app).post('/api/email-inbox/connect').set(shop)).status).toBe(403);
    const r = await connect(); expect(r.status).toBe(200); expect(r.body.connected).toBe(true);
    expect((await request(app).get('/api/email-inbox').set(shop)).status).toBe(403);
  });
});

describe('the mailbox check', () => {
  beforeEach(async () => { await connect(); });
  it('EM2 one email: the PO waits "to check" with the drawing kept; the challan is not listed (POs only, 31 Dec); logos ignored; mail moved to ERP-Done', async () => {
    const { src, done } = box([await mail({ id: '<m1@x>', attachments: [pdf('PO 4500777.pdf'), pdf('Challan 55.pdf'),
      { filename: 'part-A.dwg', content: 'dwg', contentType: 'application/acad' }, { filename: 'logo.png', content: Buffer.alloc(900), contentType: 'image/png', cid: 'logo@x', contentDisposition: 'inline' }] })]);
    const r = await checkMailbox(src, settings);
    expect(r).toMatchObject({ ok: true, recorded: 1 }); expect(done).toEqual([1]);
    const [p, c] = fake.tables.email_intake; expect(c).toBeUndefined();
    expect(p).toMatchObject({ status: 'to_check', doc_type: 'purchase_order', mail_from: 'rao@democustomer.co.in' });
    expect(p.other_files.map((f: { name: string }) => f.name)).toEqual(['part-A.dwg']);
    expect(readCount).toBe(2); // the logo was not read
    expect(fake.mailbox.lastOkAt).toBeTruthy();
  });
  it('EM3 the same email arriving again is recorded once', async () => {
    const m = await mail({ id: '<dup@x>', attachments: [pdf('PO.pdf')] });
    await checkMailbox(box([m]).src, settings); await checkMailbox(box([m]).src, settings);
    expect(fake.tables.email_intake).toHaveLength(1);
  });
  it('EM4 POs only (31 Dec): no attachment, a spreadsheet, drawings alone are not listed; an unsure PO and a PDF that failed to read are, with a reason', async () => {
    const { src, done } = box([
      await mail({ id: '<n1@x>', text: 'Please send quote' }),
      await mail({ id: '<n2@x>', attachments: [{ filename: 'schedule.xlsx', content: 'x', contentType: 'application/vnd.ms-excel' }] }),
      await mail({ id: '<n3@x>', attachments: [pdf('broken scan.pdf')] }),
      await mail({ id: '<n4@x>', attachments: [pdf('maybe.pdf')] }),
      await mail({ id: '<n5@x>', attachments: [{ filename: 'A.step', content: 's', contentType: 'application/step' }, { filename: 'B.dxf', content: 'd', contentType: 'application/dxf' }] }),
    ]);
    await checkMailbox(src, settings);
    const t = fake.tables.email_intake.map((r) => [r.doc_type, r.status, r.problem]);
    expect(t.map((x) => x[0])).toEqual(['unreadable', 'purchase_order']);
    expect(t.every((x) => x[1] === 'needs_attention' && x[2])).toBe(true);
    expect(done).toHaveLength(5); // every email leaves the label, listed or not
  });
  it('EM5 mail from before the mailbox was connected is left alone', async () => {
    const { src, done } = box([await mail({ id: '<old@x>', date: new Date(Date.now() - 86_400_000), attachments: [pdf('PO.pdf')] })]);
    expect((await checkMailbox(src, settings)).skipped).toBe(1);
    expect(done).toEqual([]); expect(fake.tables.email_intake).toHaveLength(0);
  });
  it('EM6 at most 30 readings in 10 minutes; the rest wait in the label for the next check', async () => {
    const msgs = await Promise.all(Array.from({ length: 16 }, (_, i) => mail({ id: `<r${i}@x>`, attachments: [pdf(`PO ${i}a.pdf`), pdf(`PO ${i}b.pdf`)] })));
    const b = box(msgs.slice(0, 16));
    const r = await checkMailbox(b.src, settings);
    expect(readCount).toBe(30); expect(r.waiting).toBe(1); expect(b.inLabel.size).toBe(1);
  });
  it('EM7 a mailbox failure is reported and shown to the PO inbox', async () => {
    const src: MailSource = { ...box([]).src, open: async () => { throw new Error('Invalid credentials (Failure)'); } };
    expect((await checkMailbox(src, settings)).ok).toBe(false);
    const l = await request(app).get('/api/email-inbox').set(admin);
    expect(l.body.mailbox).toMatchObject({ connected: true, lastError: 'Invalid credentials (Failure)', serverReady: true, label: 'ERP-PO' });
  });
});

describe('people handling what arrived', () => {
  beforeEach(async () => {
    await connect();
    await checkMailbox(box([
      await mail({ id: '<k1@x>', attachments: [pdf('PO 4500777.pdf'), { filename: 'part.dwg', content: 'dwg', contentType: 'application/acad' }] }),
      await mail({ id: '<k2@x>', from: 'unknown@gmail.com', attachments: [pdf('newcust.pdf')] }),
      await mail({ id: '<k3@x>', attachments: [pdf('broken scan.pdf')] }),
    ]).src, settings);
  });
  it("EM8 the list matches the customer by the sender's company address and flags new customers and new senders", async () => {
    const l = await request(app).get('/api/email-inbox').set(admin);
    const [c, n, p] = l.body.items; // newest first
    expect(p).toMatchObject({ docType: 'purchase_order', status: 'to_check', poNo: '4500777', customer: { id: 'CUS-001' }, newCustomer: false, newSender: false, lineCount: 1 });
    expect(n).toMatchObject({ newCustomer: true, newSender: true, customerName: 'Brand New Pumps' });
    expect(c).toMatchObject({ docType: 'unreadable', status: 'needs_attention' });
    // documents recorded before 31 Dec that are not POs are no longer listed
    fake.tables.email_intake.push({ ...fake.tables.email_intake[2], id: 'EML-OLD', message_id: '<old@x>', doc_type: 'delivery_challan' });
    expect((await request(app).get('/api/email-inbox').set(admin)).body.items).toHaveLength(3);
  });
  it('EM9 checking opens the filled PO form; adding links the email, keeps the drawing, and cannot happen twice', async () => {
    const id = fake.tables.email_intake[0].id;
    const ck = await request(app).get(`/api/email-inbox/${id}/check`).set(admin);
    expect(ck.status).toBe(200); expect(ck.body.read).toMatchObject({ poNo: '4500777', customer: { id: 'CUS-001' } }); expect(ck.body.intakeId).toBe(id);
    const body = { customerId: 'CUS-001', poNo: '4500777', dueDate: '2027-01-20', source: 'uploaded', file: ck.body.file, intakeId: id, lines: [{ itemCode: 'DEMO-PRD-001', description: 'Demo shaft', qty: 12 }] };
    const add = await request(app).post('/api/sale-orders').set(admin).send(body);
    expect(add.status).toBe(201);
    expect(fake.tables.email_intake[0]).toMatchObject({ status: 'added', po_id: add.body.id });
    const saved = fake.tables.purchase_orders.find((x) => x.id === add.body.id)!;
    expect(saved.extra.email).toMatchObject({ from: 'rao@democustomer.co.in' }); expect(saved.extra.email.otherFiles[0].name).toBe('part.dwg');
    const again = await request(app).post('/api/sale-orders').set(admin).send({ ...body, poNo: '4500778' });
    expect(again.status).toBe(409); expect(again.body.error.message).toMatch(/already added or discarded/);
  });
  it('EM10 discarding needs a reason and happens once', async () => {
    const id = fake.tables.email_intake[2].id;
    expect((await request(app).post(`/api/email-inbox/${id}/discard`).set(admin).send({ reason: ' ' })).status).toBe(400);
    expect((await request(app).post(`/api/email-inbox/${id}/discard`).set(admin).send({ reason: 'Not a PO' })).status).toBe(204);
    expect(fake.tables.email_intake[2]).toMatchObject({ status: 'discarded', discard_reason: 'Not a PO' });
    expect((await request(app).post(`/api/email-inbox/${id}/discard`).set(admin).send({ reason: 'x' })).status).toBe(409);
  });
  it('EM11 "Read as a PO" reads a document again when a person says it is a PO', async () => {
    const id = fake.tables.email_intake[2].id;
    expect((await request(app).get(`/api/email-inbox/${id}/check`).set(admin)).status).toBe(409);
    setPoReader(async () => po({ poNumber: '4500999' }));
    const r = await request(app).post(`/api/email-inbox/${id}/read`).set(admin);
    expect(r.status).toBe(200); expect(r.body.read.poNo).toBe('4500999'); expect(r.body.intakeId).toBe(id);
  });
});

describe('overdue', () => {
  it('EM12 waiting more than one working day; Sunday does not count', () => {
    const sat = '2027-01-02T10:00:00+05:30';
    expect(overdue(sat, new Date('2027-01-04T09:00:00+05:30'))).toBe(false); // Monday morning: Saturday + 1 working day = Monday 10:00
    expect(overdue(sat, new Date('2027-01-04T11:00:00+05:30'))).toBe(true);
    expect(overdue('2027-01-05T10:00:00+05:30', new Date('2027-01-06T09:59:00+05:30'))).toBe(false);
  });
});
