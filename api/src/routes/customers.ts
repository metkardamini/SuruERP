import { Router } from 'express';
import { z } from 'zod';
import { BUCKET, FileRef } from './files.js';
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
  logo: (r.extra?.logo as FileRef | undefined) ?? null, logoUrl: null as string | null,
  country: (r.extra?.country as string) || 'India', taxId: (r.extra?.taxId as string) ?? '',
});

/** GST applies only to customers in India (30 Dec 2026); others may give their own tax ID instead. */
export const isIndia = (country: string) => /^(india|in|bharat)$/i.test(country.trim()) || country.trim() === '';

const blank = z.string().trim().optional().default('');
const CustomerInput = z.object({
  name: z.string().trim().min(1, 'Name is required.'),
  code: blank, gst: blank, pan: blank,
  country: z.string().trim().max(60).optional().default('India'), taxId: z.string().trim().max(40).optional().default(''),
  address: z.string().trim().min(1, 'Billing address is required.'), shipAddress: blank,
  contact: blank, phone: z.string().trim().min(1, 'Phone is required.'), email: blank, terms: blank,
  creditLimit: z.number().nonnegative().nullable().optional().default(null),
  active: z.boolean().optional().default(true),
  // customer logo (PNG / JPG / WEBP, uploaded through /api/files kind 'logo'); undefined keeps the current one, null removes it
  logo: FileRef.nullable().optional().refine((f) => !f || f.type.startsWith('image/'), 'The logo must be an image (PNG, JPG or WEBP).'),
}).superRefine((c, k) => {
  if (isIndia(c.country) && !c.gst) k.addIssue({ code: 'custom', path: ['gst'], message: 'GST number is required for customers in India.' });
  else if (isIndia(c.country) && !isValidGST(c.gst)) k.addIssue({ code: 'custom', path: ['gst'], message: "GST number doesn't look right — expected format: 27AAAAA0000A1ZX." });
  if (!isValidPhone(c.phone)) k.addIssue({ code: 'custom', path: ['phone'], message: 'Enter a valid phone number (at least 10 digits).' });
  if (isIndia(c.country) && c.pan && !isValidPAN(c.pan)) k.addIssue({ code: 'custom', path: ['pan'], message: "PAN doesn't look right — expected format: AAAAA0000A." });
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
  name: c.name, gst: isIndia(c.country) ? c.gst.toUpperCase() : null, pan: isIndia(c.country) ? c.pan.toUpperCase() || null : null, address: c.address,
  contact: c.contact || null, phone: c.phone, email: c.email || null, terms: c.terms || null,
  credit_limit: c.creditLimit, active: c.active,
});

/** Short-lived links (1 hour) for the customers' logos, made in one call. A logo that can't be signed shows initials instead. */
export async function withLogoUrls<T extends { logo: FileRef | null; logoUrl: string | null }>(db: ReturnType<typeof ctx>['db'], list: T[]): Promise<T[]> {
  const paths = list.map((c) => c.logo?.path).filter((x): x is string => !!x);
  if (!paths.length) return list;
  const r = await db.storage.from(BUCKET).createSignedUrls(paths, 3600);
  const by = new Map(((r.data ?? []) as { path: string | null; signedUrl: string | null }[]).filter((x) => x.path && x.signedUrl).map((x) => [x.path as string, x.signedUrl as string]));
  return list.map((c) => ({ ...c, logoUrl: c.logo ? by.get(c.logo.path) ?? null : null }));
}

export const customerRoutes = Router();

customerRoutes.get('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const r = await db.from('customers').select('*').order('name');
    if (r.error) throw fromDb(r.error, 'customer');
    res.json(await withLogoUrls(db, (r.data as Row[]).map(toCustomer)));
  } catch (e) { next(e); }
});

customerRoutes.post('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const c = parse(CustomerInput, req.body);
    const id = await db.rpc('next_id', { p_prefix: 'CUS' });
    if (id.error) throw fromDb(id.error, 'customer');
    const row = { id: id.data as string, ...columns(c), address_history: [], extra: { code: c.code, shipAddress: c.shipAddress || c.address, country: isIndia(c.country) ? 'India' : c.country, taxId: isIndia(c.country) ? '' : c.taxId, ...(c.logo ? { logo: c.logo } : {}) } };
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
    const extra: Record<string, unknown> = { ...(old.extra ?? {}), code: c.code, shipAddress: c.shipAddress || c.address,
      country: isIndia(c.country) ? 'India' : c.country, taxId: isIndia(c.country) ? '' : c.taxId };
    if (c.logo !== undefined) { if (c.logo) extra.logo = c.logo; else delete extra.logo; }
    const r = await db.from('customers').update({ ...columns(c), extra, version }).eq('id', req.params.id).select('*');
    if (r.error) throw fromDb(r.error, 'customer');
    if (!r.data?.length) throw new ApiError(403, 'forbidden', 'You do not have permission to change customers.');
    res.json(toCustomer((r.data as Row[])[0]));
  } catch (e) { next(e); }
});
