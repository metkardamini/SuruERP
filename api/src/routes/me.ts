import { Router } from 'express';
import { ctx } from '../lib/auth.js';
import { fromDb } from '../lib/errors.js';

export const AREAS = ['poinbox', 'proddash', 'prodqueue', 'qc', 'rminv', 'fgtools', 'procurement', 'inward', 'productdata', 'adminhub', 'history', 'failinsights'] as const;

export const meRoutes = Router();

// Who is signed in and which areas their role may open (drives the menu).
meRoutes.get('/', async (req, res, next) => {
  try {
    const { db, staff } = ctx(req);
    let areas: string[];
    if (staff.role === 'admin') areas = [...AREAS];
    else {
      const r = await db.from('role_permissions').select('area,allowed').eq('role', staff.role);
      if (r.error) throw fromDb(r.error, 'permission');
      areas = (r.data ?? []).filter((x: { allowed: boolean }) => x.allowed).map((x: { area: string }) => x.area);
    }
    res.json({ staff, areas });
  } catch (e) { next(e); }
});
