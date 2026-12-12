import express, { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { parse } from './admin.js';

// Files — drawings, product documents, QC photos, dispatch documents and PO copies live in the private
// erp-files bucket (staff read/add; Admin delete). The upload goes through the API with the user's own login,
// so storage rules apply; rows keep only a FileRef. Downloads are short-lived signed links.
export const BUCKET = 'erp-files';
export const MAX_BYTES = 20 * 1024 * 1024;
const KINDS = ['drawing', 'product-doc', 'qc-photo', 'dispatch-doc', 'po', 'vendor-doc', 'logo'] as const;
const TYPES: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', heic: 'image/heic',
  dwg: 'application/acad', dxf: 'application/dxf', step: 'application/step', stp: 'application/step', igs: 'application/iges', iges: 'application/iges',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel', csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword', txt: 'text/plain',
};
export const FileRef = z.object({ path: z.string().min(3), name: z.string().min(1), size: z.number().int().nonnegative(), type: z.string(), uploadedAt: z.string(), uploadedBy: z.string().optional().default('') });
export type FileRef = z.infer<typeof FileRef>;
function typeFor(kind: string, name: string) {
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  const type = TYPES[ext];
  if (!type || (kind === 'qc-photo' && !type.startsWith('image/'))) throw Object.assign(new ApiError(400, 'invalid', kind === 'qc-photo' ? 'Photos must be PNG, JPG, WEBP or HEIC.' : `.${ext || '?'} files are not accepted. Use PDF, images, CAD (DWG, DXF, STEP, IGES), Excel, Word or CSV.`), { field: 'file' });
  return type;
}
const safe = (s: string) => s.normalize('NFKD').replace(/[^\w.\-]+/g, '_').replace(/_+/g, '_').slice(-80) || 'file';

export const fileRoutes = Router();
fileRoutes.post('/', express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res, next) => {
  try {
    const { db, staff } = ctx(req);
    const q = parse(z.object({ kind: z.enum(KINDS, { message: 'Unknown file kind.' }), entity: z.string().trim().min(1, 'Missing what the file belongs to.').max(60), name: z.string().trim().min(1, 'Missing the file name.').max(200) }), req.query);
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || !body.length) throw new ApiError(400, 'invalid', 'The file is empty.');
    const type = typeFor(q.kind, q.name);
    const path = `${q.kind}/${safe(q.entity)}/${Date.now()}-${randomUUID().slice(0, 8)}-${safe(q.name)}`;
    const up = await db.storage.from(BUCKET).upload(path, body, { contentType: type, upsert: false });
    if (up.error) throw new ApiError(/exists/i.test(up.error.message) ? 409 : 403, 'refused', `Upload failed: ${up.error.message}`);
    const ref: FileRef = { path, name: q.name, size: body.length, type, uploadedAt: new Date().toISOString(), uploadedBy: staff.name };
    res.status(201).json(ref);
  } catch (e) {
    if ((e as { type?: string }).type === 'entity.too.large') return next(new ApiError(413, 'too_large', 'The file is larger than 20 MB.'));
    next(e);
  }
});
// Direct upload: the API checks the file (kind, type, size) and hands the browser a short-lived signed upload link for
// a path it chose; the browser sends the file straight to the private bucket. Only the path is kept in the row.
const UploadIn = z.object({ kind: z.enum(KINDS, { message: 'Unknown file kind.' }), entity: z.string().trim().min(1, 'Missing what the file belongs to.').max(60),
  name: z.string().trim().min(1, 'Missing the file name.').max(200), size: z.coerce.number().int().positive('The file is empty.').max(MAX_BYTES, 'The file is larger than 20 MB.') });
fileRoutes.post('/upload-url', async (req, res, next) => {
  try {
    const { db, staff } = ctx(req);
    const q = parse(UploadIn, req.body);
    const type = typeFor(q.kind, q.name);
    const path = `${q.kind}/${safe(q.entity)}/${Date.now()}-${randomUUID().slice(0, 8)}-${safe(q.name)}`;
    const r = await db.storage.from(BUCKET).createSignedUploadUrl(path);
    if (r.error || !r.data) throw new ApiError(403, 'refused', `Upload refused: ${r.error?.message ?? 'no link'}`);
    const file: FileRef = { path, name: q.name, size: q.size, type, uploadedAt: new Date().toISOString(), uploadedBy: staff.name };
    res.status(201).json({ url: r.data.signedUrl, token: r.data.token, file });
  } catch (e) { next(e); }
});
fileRoutes.get('/url', async (req, res, next) => {
  try {
    const { path } = parse(z.object({ path: z.string().min(3).refine((p) => !p.includes('..'), 'Bad path.') }), req.query);
    const r = await ctx(req).db.storage.from(BUCKET).createSignedUrl(path, 600);
    if (r.error || !r.data) throw new ApiError(404, 'not_found', 'File not found, or you cannot open it.');
    res.json({ url: r.data.signedUrl });
  } catch (e) { next(e); }
});

// Drawing register — every drawing revision per Product Code (customer or Suru drawing). A new revision
// supersedes the current one of the same type; the product's drawing numbers follow the current revision.
type Row = Record<string, any>;
const toDrawing = (d: Row) => ({ id: d.id, item: d.item ?? '', type: d.type ?? 'customer', revision: d.revision ?? '', customerRef: d.customer_ref ?? '', suruRef: d.suru_ref ?? '',
  orderId: d.order_id ?? null, file: (d.extra?.file as FileRef) ?? null, notes: d.extra?.notes ?? '', current: d.extra?.status !== 'superseded', createdAt: d.created_at, version: d.version });
export const drawingRoutes = Router();
drawingRoutes.get('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    let qb = db.from('drawings').select('*');
    if (typeof req.query.item === 'string' && req.query.item) qb = qb.eq('item', req.query.item);
    const r = await qb;
    if (r.error) throw fromDb(r.error, 'drawing');
    res.json(((r.data as Row[]) ?? []).map(toDrawing).sort((a, b) => a.item.localeCompare(b.item) || Number(b.current) - Number(a.current) || String(b.createdAt).localeCompare(String(a.createdAt))));
  } catch (e) { next(e); }
});
const DRAWING_FIELD: Record<string, [number, string]> = { no_product: [400, 'item'], no_number: [400, 'drawingNo'], no_revision: [400, 'revision'], no_file: [400, 'file'], duplicate_revision: [409, 'revision'] };
const DrawingIn = z.object({
  item: z.string().trim().min(1, 'Choose the product.'), type: z.enum(['customer', 'suru']).default('customer'), revision: z.string().trim().min(1, 'Enter the revision (e.g. A, 01).').max(20),
  drawingNo: z.string().trim().min(1, 'Enter the drawing number.').max(60), orderId: z.string().trim().optional().default(''), notes: z.string().trim().optional().default(''), file: FileRef.nullable().optional().default(null).refine((f) => !!f, 'Upload the drawing file (BR-PROD-005).'),
});
drawingRoutes.post('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const d = parse(DrawingIn, req.body);
    // One database step: supersedes the current revision of the same type, adds the new one, updates the product's drawing number.
    const r = await db.rpc('register_drawing', { p: d });
    if (r.error) {
      const a = fromDb(r.error, 'drawing');
      const f = DRAWING_FIELD[a.code];
      if (f) { a.status = f[0]; Object.assign(a, { field: f[1] }); }
      throw a;
    }
    res.status(201).json({ id: r.data as string });
  } catch (e) { next(e); }
});
