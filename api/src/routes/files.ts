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
const safe = (s: string) => s.normalize('NFKD').replace(/[^\w.\-]+/g, '_').replace(/_+/g, '_').slice(-80) || 'file';

export const fileRoutes = Router();
fileRoutes.post('/', express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res, next) => {
  try {
    const { db, staff } = ctx(req);
    const q = parse(z.object({ kind: z.enum(KINDS, { message: 'Unknown file kind.' }), entity: z.string().trim().min(1, 'Missing what the file belongs to.').max(60), name: z.string().trim().min(1, 'Missing the file name.').max(200) }), req.query);
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || !body.length) throw new ApiError(400, 'invalid', 'The file is empty.');
    const ext = (q.name.split('.').pop() ?? '').toLowerCase();
    const type = TYPES[ext];
    if (!type || (q.kind === 'qc-photo' && !type.startsWith('image/'))) throw new ApiError(400, 'invalid', q.kind === 'qc-photo' ? 'Photos must be PNG, JPG, WEBP or HEIC.' : `.${ext || '?'} files are not accepted. Use PDF, images, CAD (DWG, DXF, STEP, IGES), Excel, Word or CSV.`);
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
const DrawingIn = z.object({
  item: z.string().trim().min(1, 'Choose the product.'), type: z.enum(['customer', 'suru']).default('customer'), revision: z.string().trim().min(1, 'Enter the revision (e.g. A, 01).').max(20),
  drawingNo: z.string().trim().min(1, 'Enter the drawing number.').max(60), orderId: z.string().trim().optional().default(''), notes: z.string().trim().optional().default(''), file: FileRef.nullable().optional().default(null),
});
drawingRoutes.post('/', async (req, res, next) => {
  try {
    const { db } = ctx(req);
    const d = parse(DrawingIn, req.body);
    const p = await db.from('products').select('id,part_no,version').eq('part_no', d.item);
    const prod = ((p.data as Row[]) ?? [])[0];
    if (!prod) throw Object.assign(new ApiError(400, 'invalid', `Product ${d.item} is not in the product master.`), { field: 'item' });
    const old = await db.from('drawings').select('*').eq('item', d.item);
    const same = ((old.data as Row[]) ?? []).filter((x) => (x.type ?? 'customer') === d.type);
    if (same.some((x) => String(x.revision).toLowerCase() === d.revision.toLowerCase() && (d.type === 'customer' ? x.customer_ref : x.suru_ref) === d.drawingNo))
      throw Object.assign(new ApiError(409, 'duplicate', `Revision ${d.revision} of ${d.drawingNo} is already registered.`), { field: 'revision' });
    const idr = await db.rpc('next_id', { p_prefix: 'DWG' });
    if (idr.error) throw fromDb(idr.error, 'drawing');
    const ins = await db.from('drawings').insert({ id: idr.data, item: d.item, order_id: d.orderId || null, type: d.type, revision: d.revision,
      customer_ref: d.type === 'customer' ? d.drawingNo : null, suru_ref: d.type === 'suru' ? d.drawingNo : null, file_path: d.file?.path ?? null,
      extra: { status: 'current', notes: d.notes, file: d.file } }).select('id');
    if (ins.error) throw fromDb(ins.error, 'drawing');
    if (!ins.data?.length) throw new ApiError(403, 'forbidden', 'You do not have permission to register drawings.');
    for (const x of same.filter((y) => y.extra?.status !== 'superseded'))
      await db.from('drawings').update({ extra: { ...x.extra, status: 'superseded', supersededBy: idr.data }, version: x.version }).eq('id', x.id);
    await db.from('products').update({ [d.type === 'customer' ? 'customer_drawing_no' : 'suru_drawing_no']: d.drawingNo, has_drawing: true, version: prod.version }).eq('id', prod.id);
    res.status(201).json({ id: idr.data });
  } catch (e) { next(e); }
});
