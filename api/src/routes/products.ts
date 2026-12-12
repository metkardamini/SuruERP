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
  id: r.id, code: r.product_code, routeVersion: r.route_version, status: (r.status === 'active' && r.locked_at ? 'locked' : r.status) as 'active' | 'locked' | 'superseded', stages: r.stages ?? [], notes: r.notes ?? '',
  lockedAt: r.locked_at, lockedBy: r.locked_by, createdAt: r.created_at ?? null, version: r.version,
  totalDays: (r.stages ?? []).reduce((s, x) => s + (Number(x.estimatedDays) || 0), 0),
});

// Business refusals from the database functions (migration 020): HTTP status and the form field to highlight.
const REFUSAL: Record<string, [number, string?]> = {
  duplicate_code: [409, 'code'], no_drawing: [400, 'drawing'], no_description: [400, 'description'], bad_wastage: [400, 'wastagePct'],
  no_material: [400, 'materials'], unit_mismatch: [400, 'materials'], no_component: [400, 'components'], no_rm_supply: [400, 'rmSupply'],
  no_vendor: [400, 'stages'], bom_locked: [409], locked: [409], revision_required: [409],
};
const INVALID_FIELD: [RegExp, string][] = [[/^Product code/, 'code'], [/^Product name/, 'name'], [/^HSN/, 'hsn'], [/number of zero/, 'weight'], [/stage/i, 'stages']];
/** A database refusal as an API error with the field to highlight. */
export function refusal(e: { code?: string; message?: string }, what: string) {
  const a = fromDb(e, what);
  const m = REFUSAL[a.code];
  if (m) { a.status = m[0]; if (m[1]) Object.assign(a, { field: m[1] }); }
  if (a.code === 'invalid') { const f = INVALID_FIELD.find(([re]) => re.test(a.message)); if (f) Object.assign(a, { field: f[1] }); }
  return a;
}
async function call(db: Db, fn: string, args: Record<string, unknown>, what: string) {
  const r = await db.rpc(fn, args);
  if (r.error) throw refusal(r.error, what);
  return r.data as string;
}

// ── Product register ────────────────────────────────────────────────────────────────────────────
export const productRoutes = Router();

const DrawingInput = z.object({ type: z.enum(['customer', 'suru']).optional().default('customer'), drawingNo: blank, revision: blank, file: FileRef.nullable().optional().default(null) });
const ProductInput = z.object({
  code: z.string().trim().min(1, 'Product code is required.'),
  name: z.string().trim().min(1, 'Product name is required.'),
  material: blank, type: z.enum(['single', 'assembly']).optional().default('single'), uom: z.string().trim().optional().default('Nos'),
  hsn: z.string().trim().optional().default('').refine((v) => !v || /^[0-9]{4,8}$/.test(v), 'HSN code should be 4 to 8 digits, numbers only.'),
  weight: num, customerDrawingNo: blank, suruDrawingNo: blank,
  dims: z.object({ od: blank, id: blank, length: blank, width: blank, notes: blank }).optional().default({ od: '', id: '', length: '', width: '', notes: '' }),
  aliases: z.array(z.object({ customerId: blank, aliasName: blank, custDrawingNo: blank })).optional().default([]),
  documents: z.array(FileRef).max(30, 'At most 30 documents per product.').optional().default([]),
  drawing: DrawingInput.optional(),
});
type ProductIn = z.infer<typeof ProductInput>;
const productCols = (p: ProductIn) => {
  const cols = {
    name: p.name, material: p.material || null, type: p.type, uom: p.uom || 'Nos', hsn: p.hsn || null, weight: p.weight,
    customer_drawing_no: p.customerDrawingNo || null, suru_drawing_no: p.suruDrawingNo || null, dims: p.dims,
    aliases: p.aliases.filter((a) => a.customerId || a.aliasName || a.custDrawingNo),
    documents: p.documents,
  };
  return { ...cols, has_drawing: !!(cols.customer_drawing_no || cols.suru_drawing_no) };
};

async function flagsByCode(db: Db) {
  const [b, r] = await Promise.all([db.from('bom_entries').select('code_norm'), db.from('routings').select('code_norm,status')]);
  if (b.error) throw fromDb(b.error, 'BOM');
  if (r.error) throw fromDb(r.error, 'routing');
  const boms = new Set((b.data as { code_norm: string }[]).map((x) => x.code_norm));
  const rtgs = new Set((r.data as { code_norm: string; status: string }[]).filter((x) => x.status !== 'superseded').map((x) => x.code_norm));
  return (code: string) => ({ hasBom: boms.has(code), hasRouting: rtgs.has(code) });
}
async function productById(db: Db, id: string) {
  const r = await db.from('products').select('*').eq('id', id);
  if (r.error) throw fromDb(r.error, 'product');
  const p = one<ProductRow>(r);
  if (!p) throw new ApiError(404, 'not_found', 'Product not found.');
  return p;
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

// New product: the product and its first drawing are saved together (BR-PROD-004: a new product needs its drawing).
productRoutes.post('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const { drawing, ...p } = parse(ProductInput, req.body);
    const id = await call(db, 'create_product', { p: { ...p, aliases: p.aliases.filter((a) => a.customerId || a.aliasName || a.custDrawingNo) }, p_drawing: drawing ?? {} }, 'product');
    res.status(201).json(toProduct(await productById(db, id), { hasBom: false, hasRouting: false }));
  } catch (e) { next(e); }
});

productRoutes.put('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const p = parse(ProductInput, req.body);
    const version = needVersion(req.body);
    const cur = await productById(db, req.params.id);
    if (normCode(p.code) !== cur.code_norm) throw Object.assign(new ApiError(400, 'invalid', 'The Product code cannot be changed once saved — it links orders, BOM and routing.'), { field: 'code' });
    const cols = productCols(p);
    const r = await db.from('products').update({ ...cols, has_drawing: cols.has_drawing || undefined, version }).eq('id', req.params.id).select('*');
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
    const p = await productById(db, req.params.id);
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
// Everything per ONE piece. The database converts quantities into the stock item's unit, keeps the old revision
// in history, and refuses a BOM in use by an order unless the new revision is confirmed (BR-BOM-001..012).
const BomInput = z.object({
  name: blank, description: z.string().trim().min(1, 'Description is required.'),
  partType: z.enum(['single', 'assembly']).optional().default('single'), baseMaterial: blank, dimensions: blank,
  rate: num, wastagePct: num.refine((v) => v === null || v <= 100, 'Wastage must be between 0 and 100%.'),
  route: z.enum(['', 'inhouse', 'outsourced']).optional().default(''), vendorId: blank, rmSupply: z.enum(['', 'suru', 'vendor']).optional().default(''),
  finished: z.object({ weight: blank, weightUnit: blank, length: blank, lengthUnit: blank, width: blank, widthUnit: blank }).partial().optional().default({}),
  materials: z.array(z.object({ stockItemId: z.string().min(1, 'Select an RM stock item first.'), qtyPerPiece: z.coerce.number().positive('Qty per piece must be greater than 0.'), unit: z.string().trim().min(1) })).optional().default([]),
  components: z.array(z.object({ partNo: z.string().trim().min(1, 'Enter a component part number and a valid quantity.'), qty: z.coerce.number().int('Component quantity must be a whole number above 0.').positive('Component quantity must be a whole number above 0.') })).optional().default([]),
  consumables: z.array(z.object({ name: z.string().trim().min(1, 'Enter the consumable name and quantity.'), qty: z.coerce.number().positive('Enter the consumable name and quantity.'), unit: z.string().trim().min(1) })).optional().default([]),
  confirmNewRevision: z.boolean().optional().default(false),
});

productRoutes.put('/:id/bom', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const { confirmNewRevision, ...p } = parse(BomInput, req.body);
    const v = Number((req.body as { version?: unknown })?.version);
    const prod = await productById(db, req.params.id);
    const had = ((await db.from('bom_entries').select('id').eq('code_norm', prod.code_norm)).data ?? []).length > 0;
    const id = await call(db, 'save_bom', { p_product_id: prod.id, p_version: Number.isInteger(v) ? v : null, p, p_confirm_new_revision: confirmNewRevision }, 'BOM');
    res.status(had ? 200 : 201).json(toBom(one<BomRow>(await db.from('bom_entries').select('*').eq('id', id))));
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
// The current version can be edited until it is locked (by hand, or by an order: BR-RTG-006/007); after that a save
// makes the next version and the old one stays as history (BR-RTG-002/008).
const RoutingInput = z.object({
  stages: z.array(z.object({
    stageId: blank, stageName: z.string().trim().min(1, 'Every stage needs a name.'), type: z.enum(['inhouse', 'outsourced']).optional().default('inhouse'),
    vendorId: blank, estimatedDays: z.coerce.number().int().min(0).optional().default(1), hasQCAfter: z.boolean().optional().default(false),
  })).min(1, 'Add at least one stage.'),
  notes: blank,
});
const parseStages = (body: unknown) => {
  const r = parse(RoutingInput, body);
  const nv = r.stages.find((s) => s.type === 'outsourced' && !s.vendorId);
  if (nv) throw Object.assign(new ApiError(400, 'no_vendor', `Please select a vendor for outsourced stage: ${nv.stageName}.`), { field: 'stages' });
  return r;
};
async function routingById(db: Db, id: string) {
  const r = await db.from('routings').select('*').eq('id', id);
  if (r.error) throw fromDb(r.error, 'routing');
  const row = one<RoutingRow>(r);
  if (!row) throw new ApiError(404, 'not_found', 'Routing not found.');
  return toRouting(row);
}

// Save a new routing version for the product; the previous active one is superseded (or kept as locked history).
productRoutes.post('/:id/routings', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const body = parseStages(req.body);
    const id = await call(db, 'save_routing_version', { p_product_id: req.params.id, p_stages: body.stages, p_notes: body.notes }, 'routing');
    res.status(201).json(await routingById(db, id));
  } catch (e) { next(e); }
});

export const routingRoutes = Router();
routingRoutes.put('/:id', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const body = parseStages(req.body);
    const version = needVersion(req.body);
    await call(db, 'update_routing', { p_id: req.params.id, p_version: version, p_stages: body.stages, p_notes: body.notes }, 'routing');
    res.json(await routingById(db, req.params.id));
  } catch (e) { next(e); }
});
routingRoutes.post('/:id/lock', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const version = needVersion(req.body);
    await call(db, 'lock_routing', { p_id: req.params.id, p_version: version }, 'routing');
    res.json(await routingById(db, req.params.id));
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
