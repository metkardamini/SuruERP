import { Router } from 'express';
import { z } from 'zod';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { isValidEmail, isValidGST, isValidPAN, isValidPhone } from '../lib/validate.js';

// Customers keep the same database rows the original ERP wrote, so both can run side by side during the
// move: `code` and `shipAddress` live in the row's `extra` field, as before.
type Row = {
  id: string; name: string; gst: string | null; pan: string | null; address: string | null; contact: string | null;
  email: string | null; phone: string | null; terms: string | null; credit_limit: number | string | null;
  active: boolean; address_history: unknown[]; extra: Record<string, unknown>; version: number; updated_at?: string;
};

export const toCustomer = (r: Row) => ({
  id: r.id, name: r.name, code: (r.extra?.code as string) ?? '', gst: r.gst ?? '', pan: r.pan ?? '',
  address: r.address ?? '', shipAddress: (r.extra?.shipAddress as string) || r.address || '',
  contact: r.contact ?? '', phone: r.phone ?? '', email: r.email ?? '', terms: r.terms ?? '',
  creditLimit: r.credit_limit == null ? null : Number(r.credit_limit), active: r.active, version: r.version,
});

const blank = z.string().trim().optional().default('');
const CustomerInput = z.object({
  name: z.string().trim().min(1, 'Name is required.'),
  code: blank, gst: z.string().trim().min(1, 'GST number is required.'), pan: blank,
  address: z.string().trim().min(1, 'Billing address is required.'), shipAddress: blank,
  contact: blank, phone: z.string().trim().min(1, 'Phone is required.'), email: blank, terms: blank,
  creditLimit: z.number().nonnegative().nullable().optional().default(null),
  active: z.boolean().optional().default(true),
}).superRefine((c, k) => {
  if (!isValidGST(c.gst)) k.addIssue({ code: 'custom', path: ['gst'], message: "GST number doesn't look right — expected format: 27AAAAA0000A1ZX." });
  if (!isValidPhone(c.phone)) k.addIssue({ code: 'custom', path: ['phone'], message: 'Enter a valid phone number (at least 10 digits).' });
  if (c.pan && !isValidPAN(c.pan)) k.addIssue({ code: 'custom', path: ['pan'], message: "PAN doesn't look right — expected format: AAAAA0000A." });
  if (c.email && !isValidEmail(c.email)) k.addIssue({ code: 'custom', path: ['email'], message: 'Enter a valid email address.' });
});

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) {
    const first = r.error.issues[0];
    throw Object.assign(new ApiError(400, 'invalid', first?.message ?? 'Invalid input.'), { field: first?.path?.[0] });
  }
  return r.data;
}
const columns = (c: z.infer<typeof CustomerInput>) => ({
  name: c.name, gst: c.gst.toUpperCase(), pan: c.pan.toUpperCase() || null, address: c.address,
  contact: c.contact || null, phone: c.phone, email: c.email || null, terms: c.terms || null,
  credit_limit: c.creditLimit, active: c.active,
});

export const customerRoutes = Router();

customerRoutes.get('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const r = await db.from('customers').select('*').order('name');
    if (r.error) throw fromDb(r.error, 'customer');
    res.json((r.data as Row[]).map(toCustomer));
  } catch (e) { next(e); }
});

customerRoutes.post('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const c = parse(CustomerInput, req.body);
    const id = await db.rpc('next_id', { p_prefix: 'CUS' });
    if (id.error) throw fromDb(id.error, 'customer');
    const row = { id: id.data as string, ...columns(c), address_history: [], extra: { code: c.code, shipAddress: c.shipAddress || c.address } };
    const r = await db.from('customers').insert(row).select('*');
    if (r.error) throw fromDb(r.error, 'customer');
    res.status(201).json(toCustomer((r.data as Row[])[0]));
  } catch (e) { next(e); }
});

customerRoutes.put('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const c = parse(CustomerInput, req.body);
    const version = Number(req.body?.version);
    if (!Number.isInteger(version)) throw new ApiError(400, 'invalid', 'version is required (the one you loaded).');
    const cur = await db.from('customers').select('extra,address').eq('id', req.params.id);
    if (cur.error) throw fromDb(cur.error, 'customer');
    const old = (cur.data as Pick<Row, 'extra' | 'address'>[])[0];
    if (!old) throw new ApiError(404, 'not_found', 'Customer not found.');
    const extra = { ...(old.extra ?? {}), code: c.code, shipAddress: c.shipAddress || c.address };
    const r = await db.from('customers').update({ ...columns(c), extra, version }).eq('id', req.params.id).select('*');
    if (r.error) throw fromDb(r.error, 'customer');
    if (!r.data?.length) throw new ApiError(403, 'forbidden', 'You do not have permission to change customers.');
    res.json(toCustomer((r.data as Row[])[0]));
  } catch (e) { next(e); }
});
