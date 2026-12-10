import { Router } from 'express';
import { z } from 'zod';
import { ctx } from '../lib/auth.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { parse } from './admin.js';
import { FileRef } from './files.js';

// Job work — outsourced stages as vendor jobs for Purchase: rate → job work PO → sent → acknowledged → challan →
// at vendor → back → QC, plus the vendor's invoice. All changes are the database function job_work_update.
export const jobWorkRoutes = Router();
jobWorkRoutes.get('/', async (req, res, next) => {
  try {
    const r = await ctx(req).db.rpc('job_work_list');
    if (r.error) throw fromDb(r.error, 'job work');
    res.json(r.data ?? []);
  } catch (e) { next(e); }
});
const bodies: Record<string, z.ZodTypeAny> = {
  rate: z.object({ vendorId: z.string().optional().default(''), rate: z.coerce.number().positive('Enter a rate above 0.'), rateType: z.enum(['per_piece', 'lump'], { message: 'Choose per piece or lump sum.' }) }),
  po: z.object({}), ack: z.object({}), challan: z.object({}),
  sent: z.object({ sentTo: z.string().trim().optional().default('').refine((v) => !v || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), 'Enter a valid email address.') }),
  invoice: z.object({ no: z.string().trim().min(1, 'Enter the invoice number.'), date: z.string().optional().default(''), amount: z.union([z.coerce.number().nonnegative(), z.literal('')]).optional().default(''), file: FileRef.nullable().optional().default(null) }),
};
jobWorkRoutes.post('/:stageId/:action', async (req, res, next) => {
  try {
    const schema = bodies[req.params.action];
    if (!schema) throw new ApiError(404, 'not_found', 'Unknown job work action.');
    const data = parse(schema, req.body ?? {});
    const r = await ctx(req).db.rpc('job_work_update', { p_stage_id: req.params.stageId, p_action: req.params.action, p_data: data });
    if (r.error) throw fromDb(r.error, 'job work');
    res.json(r.data);
  } catch (e) { next(e); }
});
