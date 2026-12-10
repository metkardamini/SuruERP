import { Router } from 'express';
import { z } from 'zod';
import { FileRef } from './files.js';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { normCode } from '../lib/validate.js';
import { parse } from './admin.js';

// Product master: product register, its Bill of Material (one per Product Code, with revisions) and its
// routing (numbered versions: active → locked, a new version supersedes the active one).
// The Product Code is the key everything links by (norm_code in the database, normCode here).

type Db = ReturnType<typeof ctx>['db'];
const blank = z.string().trim().optional().default('');
const num = z.union([z.number(), z.string()]).optional().nullable().transform((v, k) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) { k.addIssue({ code: 'custom', message: 'Enter a number of zero or more.' }); return z.NEVER; }
  return n;
});
const needVersion = (b: unknown) => {
  const v = Number((b as { version?: unknown })?.version);
  if (!Number.isInteger(v)) throw new ApiError(400, 'invalid', 'version is required (the one you loaded).');
  return v;
};
const noRows = (what: string) => new ApiError(403, 'forbidden', `You do not have permission to change ${what}.`);
const one = <T>(r: { data: unknown }) => ((r.data as T[] | null) ?? [])[0];
async function nextId(db: Db, prefix: string) {
  const r = await db.rpc('next_id', { p_prefix: prefix });
  if (r.error) throw fromDb(r.error, 'record');
  return r.data as string;
}
const today = () => new Date().toISOString();

// ── Shapes ──────────────────────────────────────────────────────────────────────────────────────
type ProductRow = {
  id: string; part_no: string; code_norm: string; name: string | null; material: string | null; type: string | null; uom: string | null;
  weight: number | null; hsn: string | null; customer_drawing_no: string | null; suru_drawing_no: string | null; routing_id: string | null;
  status: string | null; aliases: Alias[]; documents?: unknown[] | null; dims: Record<string, string>; extra: Record<string, unknown>; created_at?: string; updated_at?: string; version: number;
};
type Alias = { customerId: string; aliasName: string; custDrawingNo: string };
const toProduct = (p: ProductRow, flags?: { hasBom: boolean; hasRouting: boolean }) => ({
  id: p.id, code: p.part_no, codeNorm: p.code_norm, name: p.name ?? '', material: p.material ?? '', type: p.type ?? 'single', uom: p.uom ?? 'Nos',
  weight: p.weight, hsn: p.hsn ?? '', customerDrawingNo: p.customer_drawing_no ?? '', suruDrawingNo: p.suru_drawing_no ?? '',
  aliases: p.aliases ?? [], documents: (p.documents ?? []) as FileRef[], dims: { od: '', id: '', length: '', width: '', notes: '', ...(p.dims ?? {}) }, status: p.status ?? 'active',
  updatedAt: p.updated_at ?? null, version: p.version, ...(flags ?? {}),
});

type Material = { stockItemId: string; partNo: string; type: string; qtyPerPiece: number; unit: string };
type Component = { partNo: string; qty: number };
type Consumable = { name: string; qty: number; unit: string };
type BomRow = {
  id: string; part_no: string; code_norm: string; name: string | null; description: string | null; part_type: string | null; base_material: string | null;
  revision: string | null; wastage_pct: number | null; rm_supply: string | null; vendor: string | null; rate: number | null; finished_spec: string | null;
  route: unknown; components: Component[]; consumables: Consumable[]; materials: Material[]; dimensions: Record<string, unknown>;
  revision_history: unknown[]; extra: Record<string, unknown>; updated_at?: string; version: number;
};
const routeOf = (r: unknown) => (typeof r === 'string' ? r : Array.isArray(r) ? '' : ((r as { mode?: string })?.mode ?? ''));
const toBom = (b: BomRow) => ({
  id: b.id, code: b.part_no, name: b.name ?? '', description: b.description ?? '', partType: b.part_type ?? 'single', baseMaterial: b.base_material ?? '',
  revision: b.revision ?? 'REV.01', wastagePct: b.wastage_pct ?? 0, route: routeOf(b.route), vendorId: b.vendor ?? '', rmSupply: b.rm_supply ?? '',
  rate: b.rate, dimensions: String((b.dimensions as { text?: string })?.text ?? ''),
  finished: (b.dimensions as { finished?: unknown })?.finished ?? { weight: '', weightUnit: 'kg', length: '', lengthUnit: 'mm', width: '', widthUnit: 'mm' },
  materials: b.materials ?? [], components: b.components ?? [], consumables: b.consumables ?? [],
  history: (b.revision_history ?? []) as unknown[], lockedByOrder: (b.extra?.lockedByOrder as string) ?? null, updatedAt: b.updated_at ?? null, version: b.version,
});

type Stage = { stageId: string; stageName: string; type: 'inhouse' | 'outsourced'; vendorId: string; estimatedDays: number; hasQCAfter: boolean };
type RoutingRow = {
  id: string; product_code: string; code_norm: string; product_name: string | null; route_version: number; status: string; stages: Stage[];
  notes: string | null; locked_at: string | null; locked_by: string | null; created_at?: string; version: number;
};
const toRouting = (r: RoutingRow) => ({
  id: r.id, code: r.product_code, routeVersion: r.route_version, status: r.status, stages: r.stages ?? [], notes: r.notes ?? '',
  lockedAt: r.locked_at, lockedBy: r.locked_by, createdAt: r.created_at ?? null, version: r.version,
  totalDays: (r.stages ?? []).reduce((s, x) => s + (Number(x.estimatedDays) || 0), 0),
});

// ── Product register ────────────────────────────────────────────────────────────────────────────
export const productRoutes = Router();

const ProductInput = z.object({
  code: z.string().trim().min(1, 'Product code is required.'),
  name: z.string().trim().min(1, 'Product name is required.'),
  material: blank, type: z.enum(['single', 'assembly']).optional().default('single'), uom: z.string().trim().optional().default('Nos'),
  hsn: z.string().trim().optional().default('').refine((v) => !v || /^[0-9]{4,8}$/.test(v), 'HSN code must be 4 to 8 digits.'),
  weight: num, customerDrawingNo: blank, suruDrawingNo: blank,
  dims: z.object({ od: blank, id: blank, length: blank, width: blank, notes: blank }).optional().default({ od: '', id: '', length: '', width: '', notes: '' }),
  aliases: z.array(z.object({ customerId: blank, aliasName: blank, custDrawingNo: blank })).optional().default([]),
  documents: z.array(FileRef).max(30, 'At most 30 documents per product.').optional().default([]),
});
type ProductIn = z.infer<typeof ProductInput>;
const productCols = (p: ProductIn) => ({
  name: p.name, material: p.material || null, type: p.type, uom: p.uom || 'Nos', hsn: p.hsn || null, weight: p.weight,
  customer_drawing_no: p.customerDrawingNo || null, suru_drawing_no: p.suruDrawingNo || null, dims: p.dims,
  has_drawing: !!(p.customerDrawingNo || p.suruDrawingNo),
  aliases: p.aliases.filter((a) => a.customerId || a.aliasName || a.custDrawingNo),
  documents: p.documents,
});

async function flagsByCode(db: Db) {
  const [b, r] = await Promise.all([db.from('bom_entries').select('code_norm'), db.from('routings').select('code_norm,status')]);
  if (b.error) throw fromDb(b.error, 'BOM');
  if (r.error) throw fromDb(r.error, 'routing');
  const boms = new Set((b.data as { code_norm: string }[]).map((x) => x.code_norm));
  const rtgs = new Set((r.data as { code_norm: string; status: string }[]).filter((x) => x.status !== 'superseded').map((x) => x.code_norm));
  return (code: string) => ({ hasBom: boms.has(code), hasRouting: rtgs.has(code) });
}

productRoutes.get('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const p = await db.from('products').select('*').order('part_no');
    if (p.error) throw fromDb(p.error, 'product');
    const flags = await flagsByCode(db);
    res.json((p.data as ProductRow[]).map((x) => toProduct(x, flags(x.code_norm))));
  } catch (e) { next(e); }
});

productRoutes.post('/', async (req, res, next) => {
  try {
    const { db, staff } = ctx(req);
    const p = parse(ProductInput, req.body);
    const exists = await db.from('products').select('id,part_no').eq('code_norm', normCode(p.code));
    if (exists.error) throw fromDb(exists.error, 'product');
    const dup = one<{ id: string; part_no: string }>(exists);
    if (dup) throw Object.assign(new ApiError(409, 'duplicate', `Product code ${p.code} already exists (${dup.part_no}). Product Code is the unique identity — edit that product instead.`), { field: 'code' });
    const id = await nextId(db, 'PT');
    const r = await db.from('products').insert({
      id, part_no: p.code.trim(), status: 'active', ...productCols(p),
      history: [{ at: today(), by: staff.name, action: 'created' }],
    }).select('*');
    if (r.error) throw fromDb(r.error, 'product');
    res.status(201).json(toProduct(one<ProductRow>(r), { hasBom: false, hasRouting: false }));
  } catch (e) { next(e); }
});

productRoutes.put('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const p = parse(ProductInput, req.body);
    const version = needVersion(req.body);
    const cur = one<ProductRow>(await db.from('products').select('*').eq('id', req.params.id));
    if (!cur) throw new ApiError(404, 'not_found', 'Product not found.');
    if (normCode(p.code) !== cur.code_norm) throw Object.assign(new ApiError(400, 'invalid', 'The Product code cannot be changed once saved — it links orders, BOM and routing.'), { field: 'code' });
    const r = await db.from('products').update({ ...productCols(p), version }).eq('id', req.params.id).select('*');
    if (r.error) throw fromDb(r.error, 'product');
    if (!r.data?.length) throw noRows('products');
    const flags = await flagsByCode(db);
    res.json(toProduct(one<ProductRow>(r), flags(cur.code_norm)));
  } catch (e) { next(e); }
});

// One product with everything the product page shows.
productRoutes.get('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const p = one<ProductRow>(await db.from('products').select('*').eq('id', req.params.id));
    if (!p) throw new ApiError(404, 'not_found', 'Product not found.');
    const [b, r, rm, fg] = await Promise.all([
      db.from('bom_entries').select('*').eq('code_norm', p.code_norm),
      db.from('routings').select('*').eq('code_norm', p.code_norm),
      db.from('rm_stock_balance').select('*').eq('code_norm', p.code_norm),
      db.from('fg_stock_balance').select('*').eq('code_norm', p.code_norm),
    ]);
    for (const x of [b, r]) if (x.error) throw fromDb(x.error, 'product');
    const bom = ((b.data as BomRow[]) ?? []).sort((x, y) => String(y.updated_at ?? '').localeCompare(String(x.updated_at ?? '')))[0];
    const routings = ((r.data as RoutingRow[]) ?? []).sort((x, y) => y.route_version - x.route_version).map(toRouting);
    const rmRow = rm.error ? null : one<{ on_hand: number; uom: string }>(rm);
    const fgRow = fg.error ? null : one<{ on_hand: number; allocated: number; available: number; uom: string }>(fg);
    res.json({
      product: toProduct(p, { hasBom: !!bom, hasRouting: routings.some((x) => x.status !== 'superseded') }),
      bom: bom ? toBom(bom) : null, routings,
      stock: { rm: rmRow ? { onHand: Number(rmRow.on_hand), uom: rmRow.uom } : null, fg: fgRow ? { onHand: Number(fgRow.on_hand), allocated: Number(fgRow.allocated), available: Number(fgRow.available), uom: fgRow.uom } : null },
    });
  } catch (e) { next(e); }
});

// ── Bill of Material ────────────────────────────────────────────────────────────────────────────
const UNIT_GROUPS: Record<string, [string, number]> = {
  kg: ['mass', 1], g: ['mass', 0.001], grams: ['mass', 0.001], gm: ['mass', 0.001],
  m: ['len', 1], meters: ['len', 1], mm: ['len', 0.001], cm: ['len', 0.01], feet: ['len', 0.3048], ft: ['len', 0.3048], inch: ['len', 0.0254],
  nos: ['count', 1], pcs: ['count', 1],
};
/** Converts a per-piece quantity into the stock item's own unit; null when the units cannot be compared. */
export function convertUnit(qty: number, from: string, to: string): number | null {
  const f = UNIT_GROUPS[from.trim().toLowerCase()], t = UNIT_GROUPS[to.trim().toLowerCase()];
  if (from.trim().toLowerCase() === to.trim().toLowerCase()) return qty;
  if (!f || !t || f[0] !== t[0]) return null;
  return Math.round(((qty * f[1]) / t[1]) * 10000) / 10000;
}

const BomInput = z.object({
  name: blank, description: z.string().trim().min(1, 'Description is required.'),
  partType: z.enum(['single', 'assembly']).optional().default('single'), baseMaterial: blank, dimensions: blank,
  rate: num, wastagePct: num.refine((v) => v === null || v <= 100, 'Wastage must be between 0 and 100%.'),
  route: z.enum(['', 'inhouse', 'outsourced']).optional().default(''), vendorId: blank, rmSupply: z.enum(['', 'suru', 'vendor']).optional().default(''),
  finished: z.object({ weight: blank, weightUnit: blank, length: blank, lengthUnit: blank, width: blank, widthUnit: blank }).partial().optional().default({}),
  materials: z.array(z.object({ stockItemId: z.string().min(1), qtyPerPiece: z.coerce.number().positive('Quantity per piece must be more than 0.'), unit: z.string().trim().min(1) })).optional().default([]),
  components: z.array(z.object({ partNo: z.string().trim().min(1), qty: z.coerce.number().int().positive('Component quantity must be a whole number above 0.') })).optional().default([]),
  consumables: z.array(z.object({ name: z.string().trim().min(1), qty: z.coerce.number().positive(), unit: z.string().trim().min(1) })).optional().default([]),
  confirmNewRevision: z.boolean().optional().default(false),
});

productRoutes.put('/:id/bom', async (req, res, next) => {
  try {
    const { db, staff } = ctx(req);
    const b = parse(BomInput, req.body);
    const p = one<ProductRow>(await db.from('products').select('*').eq('id', req.params.id));
    if (!p) throw new ApiError(404, 'not_found', 'Product not found.');
    if (b.partType === 'single' && !b.materials.length) throw new ApiError(400, 'invalid', 'Add at least one raw material to the BOM.');
    if (b.partType === 'assembly' && !b.components.length) throw new ApiError(400, 'invalid', 'Add at least one component for the assembly BOM.');
    if (b.route === 'outsourced' && !b.rmSupply) throw Object.assign(new ApiError(400, 'invalid', 'Select whether Suru or the vendor supplies the raw material.'), { field: 'rmSupply' });
    if (b.components.some((c) => normCode(c.partNo) === p.code_norm)) throw new ApiError(400, 'invalid', 'An assembly cannot list itself as a component.');

    // Raw materials: each must be an RM stock item; the quantity is stored in that item's own unit.
    const stock = b.materials.length ? await db.from('rm_stock').select('id,part_no,name,material,grade,uom') : { data: [], error: null };
    if (stock.error) throw fromDb(stock.error, 'raw material');
    const byId = new Map(((stock.data as { id: string; part_no: string; name: string | null; material: string | null; grade: string | null; uom: string | null }[]) ?? []).map((s) => [s.id, s]));
    const materials: Material[] = b.materials.map((m) => {
      const s = byId.get(m.stockItemId);
      if (!s) throw new ApiError(400, 'invalid', `Raw material ${m.stockItemId} is not in RM stock.`);
      const q = s.uom ? convertUnit(m.qtyPerPiece, m.unit, s.uom) : m.qtyPerPiece;
      if (q === null) throw new ApiError(400, 'unit_mismatch', `${s.part_no} is stocked in ${s.uom}; "${m.unit}" cannot be converted. Enter the quantity in ${s.uom}.`);
      return { stockItemId: s.id, partNo: s.part_no, type: s.grade || s.material || s.name || s.part_no, qtyPerPiece: q, unit: s.uom || m.unit };
    });
    if (b.components.length) {
      const prods = await db.from('products').select('code_norm');
      if (prods.error) throw fromDb(prods.error, 'product');
      const known = new Set((prods.data as { code_norm: string }[]).map((x) => x.code_norm));
      const missing = b.components.find((c) => !known.has(normCode(c.partNo)));
      if (missing) throw new ApiError(400, 'invalid', `Component ${missing.partNo} is not in the Product master. Add it as a product first.`);
    }

    const cols = {
      name: b.name || p.name, description: b.description, part_type: b.partType, base_material: b.baseMaterial || null,
      wastage_pct: b.wastagePct ?? 0, rate: b.rate, route: b.route ? { mode: b.route } : [],
      vendor: b.route === 'outsourced' ? b.vendorId || null : null, rm_supply: b.route === 'outsourced' ? b.rmSupply : null,
      dimensions: { text: b.dimensions, finished: b.finished }, materials: b.partType === 'single' ? materials : [],
      components: b.partType === 'assembly' ? b.components : [], consumables: b.consumables,
    };
    const cur = (((await db.from('bom_entries').select('*').eq('code_norm', p.code_norm)).data as BomRow[]) ?? [])[0];
    if (!cur) {
      const id = await nextId(db, 'BOM');
      const r = await db.from('bom_entries').insert({ id, part_no: p.part_no, revision: 'REV.01', revision_history: [], ...cols }).select('*');
      if (r.error) throw fromDb(r.error, 'BOM');
      await db.from('products').update({ has_bom: true }).eq('id', p.id);
      return res.status(201).json(toBom(one<BomRow>(r)));
    }
    const version = needVersion(req.body);
    if (cur.extra?.lockedByOrder && !b.confirmNewRevision) {
      throw new ApiError(409, 'bom_locked', `This BOM is in use by order ${cur.extra.lockedByOrder} in production. Saving creates a new revision; orders already in production are not changed. Confirm to continue.`);
    }
    const n = parseInt(String(cur.revision ?? 'REV.01').replace(/\D/g, ''), 10) || 1;
    const snapshot = { revision: cur.revision ?? 'REV.01', savedAt: today(), savedBy: staff.name, materials: cur.materials, components: cur.components, consumables: cur.consumables, wastagePct: cur.wastage_pct, route: routeOf(cur.route) };
    const r = await db.from('bom_entries').update({
      ...cols, revision: `REV.${String(n + 1).padStart(2, '0')}`, revision_history: [...(cur.revision_history ?? []), snapshot],
      extra: { ...(cur.extra ?? {}), lockedByOrder: null, lockedAt: null }, version,
    }).eq('id', cur.id).select('*');
    if (r.error) throw fromDb(r.error, 'BOM');
    if (!r.data?.length) throw noRows('BOMs');
    res.json(toBom(one<BomRow>(r)));
  } catch (e) { next(e); }
});

// Where used: products whose BOM uses a raw material (by grade / part no.) or a component.
productRoutes.get('/-/where-used', async (req, res, next) => {
  try {
    const q = String(req.query.q ?? '').trim().toLowerCase();
    if (!q) return res.json([]);
    const r = await ctx(req).db.from('bom_entries').select('part_no,name,materials,components');
    if (r.error) throw fromDb(r.error, 'BOM');
    const out = (r.data as BomRow[]).flatMap((b) => {
      const hits = [
        ...(b.materials ?? []).filter((m) => `${m.type} ${m.partNo}`.toLowerCase().includes(q)).map((m) => `${m.qtyPerPiece} ${m.unit} ${m.type}`),
        ...(b.components ?? []).filter((c) => c.partNo.toLowerCase().includes(q)).map((c) => `${c.qty} × ${c.partNo}`),
      ];
      return hits.length ? [{ code: b.part_no, name: b.name ?? '', uses: hits.join(', ') }] : [];
    });
    res.json(out);
  } catch (e) { next(e); }
});

// ── Routing ─────────────────────────────────────────────────────────────────────────────────────
const RoutingInput = z.object({
  stages: z.array(z.object({
    stageId: blank, stageName: z.string().trim().min(1, 'Every stage needs a name.'), type: z.enum(['inhouse', 'outsourced']).optional().default('inhouse'),
    vendorId: blank, estimatedDays: z.coerce.number().int().min(0).optional().default(1), hasQCAfter: z.boolean().optional().default(false),
  })).min(1, 'Add at least one stage.'),
  notes: blank,
});
function checkStages(stages: z.infer<typeof RoutingInput>['stages']) {
  const noVendor = stages.find((s) => s.type === 'outsourced' && !s.vendorId);
  if (noVendor) throw new ApiError(400, 'invalid', `Please select a vendor for outsourced stage: ${noVendor.stageName}.`);
  return stages.map((s) => ({ ...s, vendorId: s.type === 'outsourced' ? s.vendorId : '' }));
}

// Save a new routing version for the product; the previous active one becomes "superseded".
productRoutes.post('/:id/routings', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const body = parse(RoutingInput, req.body);
    const stages = checkStages(body.stages);
    const p = one<ProductRow>(await db.from('products').select('*').eq('id', req.params.id));
    if (!p) throw new ApiError(404, 'not_found', 'Product not found.');
    const all = await db.from('routings').select('*').eq('code_norm', p.code_norm);
    if (all.error) throw fromDb(all.error, 'routing');
    const rows = all.data as RoutingRow[];
    for (const a of rows.filter((x) => x.status === 'active')) {
      const u = await db.from('routings').update({ status: 'superseded' }).eq('id', a.id).select('id');
      if (u.error) throw fromDb(u.error, 'routing');
      if (!u.data?.length) throw noRows('routings');
    }
    const id = await nextId(db, 'RTG');
    const v = rows.reduce((m, x) => Math.max(m, x.route_version), 0) + 1;
    const r = await db.from('routings').insert({ id, product_code: p.part_no, product_name: p.name, route_version: v, status: 'active', stages, notes: body.notes || null }).select('*');
    if (r.error) throw fromDb(r.error, 'routing');
    await db.from('products').update({ routing_id: id }).eq('id', p.id);
    res.status(201).json(toRouting(one<RoutingRow>(r)));
  } catch (e) { next(e); }
});

export const routingRoutes = Router();
routingRoutes.put('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const body = parse(RoutingInput, req.body);
    const version = needVersion(req.body);
    const cur = one<RoutingRow>(await db.from('routings').select('*').eq('id', req.params.id));
    if (!cur) throw new ApiError(404, 'not_found', 'Routing not found.');
    if (cur.status !== 'active') throw new ApiError(409, 'locked', cur.status === 'locked' ? 'This routing is locked and cannot be edited — create a new version instead.' : 'This routing version has been superseded — edit the active version.');
    const r = await db.from('routings').update({ stages: checkStages(body.stages), notes: body.notes || null, version }).eq('id', cur.id).select('*');
    if (r.error) throw fromDb(r.error, 'routing');
    if (!r.data?.length) throw noRows('routings');
    res.json(toRouting(one<RoutingRow>(r)));
  } catch (e) { next(e); }
});
routingRoutes.post('/:id/lock', async (req, res, next) => {
  try {
    const { db, staff } = ctx(req);
    const version = needVersion(req.body);
    const cur = one<RoutingRow>(await db.from('routings').select('*').eq('id', req.params.id));
    if (!cur) throw new ApiError(404, 'not_found', 'Routing not found.');
    if (cur.status !== 'active') throw new ApiError(409, 'locked', 'Only the active routing can be locked.');
    const r = await db.from('routings').update({ status: 'locked', locked_at: today(), locked_by: staff.name, version }).eq('id', cur.id).select('*');
    if (r.error) throw fromDb(r.error, 'routing');
    if (!r.data?.length) throw noRows('routings');
    res.json(toRouting(one<RoutingRow>(r)));
  } catch (e) { next(e); }
});

// RM stock items for the BOM material picker (read only here; the RM inventory module manages them).
export const rmStockRoutes = Router();
rmStockRoutes.get('/', async (req, res, next) => {
  try {
    const r = await ctx(req).db.from('rm_stock').select('id,part_no,name,material,grade,shape,size,size_unit,uom').order('part_no');
    if (r.error) throw fromDb(r.error, 'raw material');
    res.json((r.data as Record<string, string | null>[]).map((s) => ({
      id: s.id, code: s.part_no, name: s.name ?? '', grade: s.grade || s.material || '', shape: s.shape ?? '', size: s.size ? `${s.size} ${s.size_unit ?? 'mm'}` : '', uom: s.uom ?? 'kg',
    })));
  } catch (e) { next(e); }
});
