import { Router } from 'express';
import { z } from 'zod';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { isValidEmail, isValidGST, isValidIFSC, isValidPAN, isValidPhone } from '../lib/validate.js';
import { AREAS } from './me.js';

// Admin masters: staff, vendors, operation (stage) master, organization profile, roles & permissions.
// Every call runs as the signed-in user; the database security rules decide who may change what.

export function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) {
    const first = r.error.issues[0];
    throw Object.assign(new ApiError(400, 'invalid', first?.message ?? 'Invalid input.'), { field: first?.path?.[0] });
  }
  return r.data;
}
const blank = z.string().trim().optional().default('');
const needVersion = (b: unknown) => {
  const v = Number((b as { version?: unknown })?.version);
  if (!Number.isInteger(v)) throw new ApiError(400, 'invalid', 'version is required (the one you loaded).');
  return v;
};
const noRows = (what: string) => new ApiError(403, 'forbidden', `You do not have permission to change ${what}.`);

export const ROLES = ['admin', 'ppc', 'prodmgr', 'staff', 'store', 'purchase', 'qi', 'dispatch'] as const;

// ── Staff ───────────────────────────────────────────────────────────────────────────────────────
export const staffRoutes = Router();
type StaffRow = { id: string; name: string; role: string; stages: string[]; active: boolean; version: number };
const toStaff = (r: StaffRow) => ({ id: r.id, name: r.name, role: r.role, stages: r.stages ?? [], active: r.active, version: r.version });

staffRoutes.get('/', async (req, res, next) => {
  try {
    const r = await ctx(req).db.from('staff').select('id,name,role,stages,active,version').order('id');
    if (r.error) throw fromDb(r.error, 'staff record');
    res.json((r.data as StaffRow[]).map(toStaff));
  } catch (e) { next(e); }
});

const NewStaff = z.object({
  name: z.string().trim().min(1, 'Full name is required.'),
  role: z.enum(ROLES.filter((r) => r !== 'admin') as [string, ...string[]], { message: 'Choose a role.' }),
  pin: z.string().regex(/^\d{4}$/, 'PIN must be 4 digits.'),
  stages: z.array(z.string()).optional().default([]),
});
staffRoutes.post('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const s = parse(NewStaff, req.body);
    const r = await db.rpc('create_staff', { p_name: s.name, p_role: s.role, p_stages: s.role === 'staff' ? s.stages : [], p_pin: s.pin });
    if (r.error) throw fromDb(r.error, 'staff record');
    res.status(201).json({ id: r.data as string });
  } catch (e) { next(e); }
});

staffRoutes.patch('/:id', async (req, res, next) => {
  try {
    const { db, staff: me } = ctx(req);
    const version = needVersion(req.body);
    const body = parse(z.object({ active: z.boolean().optional(), stages: z.array(z.string()).optional() }), req.body);
    if (body.active === false && req.params.id === me.id) throw new ApiError(400, 'invalid', 'You cannot deactivate your own login.');
    const r = await db.from('staff').update({ ...body, version }).eq('id', req.params.id).select('id,name,role,stages,active,version');
    if (r.error) throw fromDb(r.error, 'staff record');
    if (!r.data?.length) throw noRows('staff');
    res.json(toStaff((r.data as StaffRow[])[0]));
  } catch (e) { next(e); }
});

staffRoutes.post('/:id/pin', async (req, res, next) => {
  try {
    const { pin } = parse(z.object({ pin: z.string().regex(/^\d{4}$/, 'PIN must be 4 digits.') }), req.body);
    const r = await ctx(req).db.rpc('set_staff_pin', { p_staff_id: req.params.id, p_new_pin: pin });
    if (r.error) throw fromDb(r.error, 'staff record');
    res.status(204).end();
  } catch (e) { next(e); }
});

// ── Vendors (suppliers) ─────────────────────────────────────────────────────────────────────────
export const supplierRoutes = Router();
type SupRow = {
  id: string; code: string | null; name: string; contact: string | null; phone: string | null; email: string | null; city: string | null;
  materials: string | null; gst: string | null; pan: string | null; msme: string | null; terms: string | null; lead_days: number | null;
  vendor_type: string | null; active: boolean; extra: Record<string, unknown>; version: number;
  supplier_bank_details?: { bank: string | null; account_no: string | null; ifsc: string | null } | { bank: string | null; account_no: string | null; ifsc: string | null }[] | null;
};
const toSupplier = (r: SupRow) => {
  const b = Array.isArray(r.supplier_bank_details) ? r.supplier_bank_details[0] : r.supplier_bank_details;
  return {
    id: r.id, code: r.code ?? '', name: r.name, contact: r.contact ?? '', phone: r.phone ?? '', email: r.email ?? '', city: r.city ?? '',
    materials: r.materials ?? '', gst: r.gst ?? '', pan: r.pan ?? '', msme: r.msme ?? '', terms: r.terms ?? '', leadDays: r.lead_days ?? null,
    vendorType: r.vendor_type ?? '', active: r.active, version: r.version,
    bank: b?.bank ?? '', accountNo: b?.account_no ?? '', ifsc: b?.ifsc ?? '',
  };
};
const SupplierInput = z.object({
  name: z.string().trim().min(1, 'Vendor name is required.'), code: z.string().trim().min(1, 'Code is required.'),
  contact: blank, phone: z.string().trim().min(1, 'Phone is required.'), email: blank, city: blank, materials: blank,
  gst: z.string().trim().min(1, 'GST is required.'), pan: blank, msme: blank, bank: blank, accountNo: blank, ifsc: blank, terms: blank,
  leadDays: z.number().int().nonnegative().nullable().optional().default(null), vendorType: blank,
  active: z.boolean().optional().default(true),
}).superRefine((s, k) => {
  if (!isValidPhone(s.phone)) k.addIssue({ code: 'custom', path: ['phone'], message: 'Enter a valid phone number (at least 10 digits).' });
  if (!isValidGST(s.gst)) k.addIssue({ code: 'custom', path: ['gst'], message: "GST number doesn't look right — expected format: 27AAAAA0000A1ZX." });
  if (s.pan && !isValidPAN(s.pan)) k.addIssue({ code: 'custom', path: ['pan'], message: "PAN doesn't look right — expected format: AAAAA0000A." });
  if (s.email && !isValidEmail(s.email)) k.addIssue({ code: 'custom', path: ['email'], message: 'Enter a valid email address.' });
  if (s.ifsc && !isValidIFSC(s.ifsc)) k.addIssue({ code: 'custom', path: ['ifsc'], message: "IFSC doesn't look right — expected format: ABCD0123456." });
});
type SupIn = z.infer<typeof SupplierInput>;
const supCols = (s: SupIn) => ({
  name: s.name, code: s.code, contact: s.contact || null, phone: s.phone, email: s.email || null, city: s.city || null,
  materials: s.materials || null, gst: s.gst.toUpperCase(), pan: s.pan.toUpperCase() || null, msme: s.msme || null,
  terms: s.terms || null, lead_days: s.leadDays, vendor_type: s.vendorType || null, active: s.active,
});
const SUP_SELECT = '*,supplier_bank_details(bank,account_no,ifsc)';

async function saveBank(db: ReturnType<typeof ctx>['db'], id: string, s: SupIn) {
  if (!s.bank && !s.accountNo && !s.ifsc) return;
  const r = await db.from('supplier_bank_details').upsert({ supplier_id: id, bank: s.bank || null, account_no: s.accountNo || null, ifsc: s.ifsc.toUpperCase() || null }, { onConflict: 'supplier_id' });
  if (r.error) throw fromDb(r.error, 'vendor bank detail');
}

supplierRoutes.get('/', async (req, res, next) => {
  try {
    const r = await ctx(req).db.from('suppliers').select(SUP_SELECT).order('name');
    if (r.error) throw fromDb(r.error, 'vendor');
    res.json((r.data as SupRow[]).map(toSupplier));
  } catch (e) { next(e); }
});
supplierRoutes.post('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const s = parse(SupplierInput, req.body);
    const id = await db.rpc('next_id', { p_prefix: 'SUP' });
    if (id.error) throw fromDb(id.error, 'vendor');
    const r = await db.from('suppliers').insert({ id: id.data as string, ...supCols(s) }).select('*');
    if (r.error) throw fromDb(r.error, 'vendor');
    await saveBank(db, id.data as string, s);
    res.status(201).json(toSupplier({ ...(r.data as SupRow[])[0], supplier_bank_details: { bank: s.bank, account_no: s.accountNo, ifsc: s.ifsc.toUpperCase() } }));
  } catch (e) { next(e); }
});
supplierRoutes.put('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const s = parse(SupplierInput, req.body);
    const version = needVersion(req.body);
    const r = await db.from('suppliers').update({ ...supCols(s), version }).eq('id', req.params.id).select('*');
    if (r.error) throw fromDb(r.error, 'vendor');
    if (!r.data?.length) throw noRows('vendors');
    await saveBank(db, req.params.id, s);
    res.json(toSupplier({ ...(r.data as SupRow[])[0], supplier_bank_details: { bank: s.bank, account_no: s.accountNo, ifsc: s.ifsc.toUpperCase() } }));
  } catch (e) { next(e); }
});

// ── Operation master (stages) ───────────────────────────────────────────────────────────────────
export const stageRoutes = Router();
type StageRow = { id: string; name: string; category: string | null; can_qc_after: boolean; sort_order: number; version: number };
const toStage = (r: StageRow) => ({ id: r.id, name: r.name, category: r.category ?? 'machining', canQcAfter: r.can_qc_after, sortOrder: r.sort_order, version: r.version });
const StageInput = z.object({
  name: z.string().trim().min(1, 'Stage name is required.'),
  category: z.enum(['machining', 'outsource', 'rm', 'custom']).optional().default('machining'),
  canQcAfter: z.boolean().optional().default(true),
});
stageRoutes.get('/', async (req, res, next) => {
  try {
    const r = await ctx(req).db.from('stages_master').select('*').order('sort_order');
    if (r.error) throw fromDb(r.error, 'stage');
    res.json((r.data as StageRow[]).map(toStage));
  } catch (e) { next(e); }
});
stageRoutes.post('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const s = parse(StageInput, req.body);
    const all = await db.from('stages_master').select('name,sort_order');
    if (all.error) throw fromDb(all.error, 'stage');
    const rows = all.data as { name: string; sort_order: number }[];
    if (rows.some((x) => x.name.trim().toLowerCase() === s.name.toLowerCase())) throw Object.assign(new ApiError(409, 'duplicate', `A stage called "${s.name}" already exists.`), { field: 'name' });
    const id = await db.rpc('next_id', { p_prefix: 'STG' });
    if (id.error) throw fromDb(id.error, 'stage');
    const sort = rows.reduce((m, x) => Math.max(m, x.sort_order ?? 0), 0) + 1;
    const r = await db.from('stages_master').insert({ id: id.data as string, name: s.name, category: s.category, can_qc_after: s.canQcAfter, sort_order: sort }).select('*');
    if (r.error) throw fromDb(r.error, 'stage');
    res.status(201).json(toStage((r.data as StageRow[])[0]));
  } catch (e) { next(e); }
});
stageRoutes.put('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const s = parse(StageInput, req.body);
    const version = needVersion(req.body);
    const r = await db.from('stages_master').update({ name: s.name, category: s.category, can_qc_after: s.canQcAfter, version }).eq('id', req.params.id).select('*');
    if (r.error) throw fromDb(r.error, 'stage');
    if (!r.data?.length) throw noRows('stages');
    res.json(toStage((r.data as StageRow[])[0]));
  } catch (e) { next(e); }
});
stageRoutes.delete('/:id', async (req, res, next) => {
  try {
    const r = await ctx(req).db.from('stages_master').delete().eq('id', req.params.id).select('id');
    if (r.error) {
      if (r.error.code === '23503') throw new ApiError(409, 'in_use', 'This stage is used by existing orders, so it cannot be deleted. Rename it instead.');
      throw fromDb(r.error, 'stage');
    }
    if (!r.data?.length) throw noRows('stages');
    res.status(204).end();
  } catch (e) { next(e); }
});
// New order of the list: [id, id, ...] top to bottom.
stageRoutes.post('/reorder', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const { ids } = parse(z.object({ ids: z.array(z.string()).min(1) }), req.body);
    for (let i = 0; i < ids.length; i++) {
      const r = await db.from('stages_master').update({ sort_order: i + 1 }).eq('id', ids[i]).select('id');
      if (r.error) throw fromDb(r.error, 'stage');
      if (!r.data?.length) throw noRows('stages');
    }
    res.status(204).end();
  } catch (e) { next(e); }
});

// ── Organization profile ────────────────────────────────────────────────────────────────────────
export const companyRoutes = Router();
type CoRow = { name: string; short_name: string | null; tagline: string | null; address: string | null; gst: string | null; pan: string | null; phone: string | null; email: string | null; brand_color: string | null; version: number };
const toCompany = (r: CoRow) => ({
  name: r.name ?? '', shortName: r.short_name ?? '', tagline: r.tagline ?? '', address: r.address ?? '', gst: r.gst ?? '', pan: r.pan ?? '',
  phone: r.phone ?? '', email: r.email ?? '', brandColor: r.brand_color ?? '#0C9488', version: r.version,
});
const CompanyInput = z.object({
  name: z.string().trim().min(1, 'Company name is required.'), shortName: blank, tagline: blank, address: blank,
  gst: blank, pan: blank, phone: blank, email: blank,
  brandColor: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Brand color must look like #0C9488.'),
}).superRefine((c, k) => {
  if (c.gst && !isValidGST(c.gst)) k.addIssue({ code: 'custom', path: ['gst'], message: "GST number doesn't look right — expected format: 27AAAAA0000A1ZX." });
  if (c.pan && !isValidPAN(c.pan)) k.addIssue({ code: 'custom', path: ['pan'], message: "PAN doesn't look right — expected format: AAAAA0000A." });
  if (c.phone && !isValidPhone(c.phone)) k.addIssue({ code: 'custom', path: ['phone'], message: 'Enter a valid phone number (at least 10 digits).' });
  if (c.email && !isValidEmail(c.email)) k.addIssue({ code: 'custom', path: ['email'], message: 'Enter a valid email address.' });
});
companyRoutes.get('/', async (req, res, next) => {
  try {
    const r = await ctx(req).db.from('company_settings').select('*').eq('id', 1);
    if (r.error) throw fromDb(r.error, 'organization profile');
    const row = (r.data as CoRow[])[0];
    if (!row) throw new ApiError(404, 'not_found', 'Organization profile not set up.');
    res.json(toCompany(row));
  } catch (e) { next(e); }
});
companyRoutes.put('/', async (req, res, next) => {
  try {
    const c = parse(CompanyInput, req.body);
    const version = needVersion(req.body);
    const r = await ctx(req).db.from('company_settings').update({
      name: c.name, short_name: c.shortName || c.name.charAt(0).toUpperCase(), tagline: c.tagline || null, address: c.address || null,
      gst: c.gst.toUpperCase() || null, pan: c.pan.toUpperCase() || null, phone: c.phone || null, email: c.email || null,
      brand_color: c.brandColor.toUpperCase(), version,
    }).eq('id', 1).select('*');
    if (r.error) throw fromDb(r.error, 'organization profile');
    if (!r.data?.length) throw noRows('the organization profile');
    res.json(toCompany((r.data as CoRow[])[0]));
  } catch (e) { next(e); }
});

// ── Roles & permissions ─────────────────────────────────────────────────────────────────────────
export const permissionRoutes = Router();
permissionRoutes.get('/', async (req, res, next) => {
  try {
    const r = await ctx(req).db.from('role_permissions').select('role,area,allowed');
    if (r.error) throw fromDb(r.error, 'permission');
    const out: Record<string, Record<string, boolean>> = {};
    for (const role of ROLES) out[role] = Object.fromEntries(AREAS.map((a) => [a, role === 'admin']));
    for (const x of r.data as { role: string; area: string; allowed: boolean }[]) if (x.role !== 'admin' && out[x.role]) out[x.role][x.area] = x.allowed;
    res.json(out);
  } catch (e) { next(e); }
});
permissionRoutes.put('/', async (req, res, next) => {
  try {
    const body = parse(z.record(z.string(), z.record(z.string(), z.boolean())), req.body);
    const rows: { role: string; area: string; allowed: boolean }[] = [];
    for (const [role, areas] of Object.entries(body)) {
      if (role === 'admin') continue; // Admin always has full access
      if (!(ROLES as readonly string[]).includes(role)) throw new ApiError(400, 'invalid', `Unknown role: ${role}.`);
      for (const [area, allowed] of Object.entries(areas)) {
        if (!(AREAS as readonly string[]).includes(area)) throw new ApiError(400, 'invalid', `Unknown area: ${area}.`);
        rows.push({ role, area, allowed });
      }
    }
    const r = await ctx(req).db.from('role_permissions').upsert(rows, { onConflict: 'role,area' }).select('role');
    if (r.error) throw fromDb(r.error, 'permission');
    if (rows.length && !r.data?.length) throw noRows('permissions');
    res.status(204).end();
  } catch (e) { next(e); }
});
