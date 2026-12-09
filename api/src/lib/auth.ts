import type { NextFunction, Request, Response } from 'express';
import { dbFor, type Db } from './supabase.js';
import { ApiError, fromDb } from './errors.js';

export type Staff = { id: string; name: string; role: string; stages: string[]; active: boolean };
export type Ctx = { db: Db; staff: Staff };
declare module 'express-serve-static-core' { interface Request { ctx?: Ctx } }

/** Every /api route except /api/public needs a signed-in, active staff member. */
export async function requireStaff(req: Request, _res: Response, next: NextFunction) {
  try {
    const h = req.headers.authorization ?? '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : '';
    if (!token) throw new ApiError(401, 'signed_out', 'Please sign in.');
    const db = dbFor(token);
    const me = await db.rpc('my_session');
    if (me.error) throw fromDb(me.error.code ? me.error : { ...me.error, code: 'PGRST301' });
    const staff = me.data as Staff | null;
    if (!staff || !staff.active) throw new ApiError(403, 'inactive', 'This login is not active. Please contact your Admin.');
    req.ctx = { db, staff };
    next();
  } catch (e) { next(e); }
}

export const ctx = (req: Request): Ctx => { if (!req.ctx) throw new ApiError(401, 'signed_out', 'Please sign in.'); return req.ctx; };
