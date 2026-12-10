import { Router } from 'express';
import { z } from 'zod';
import { parse } from './admin.js';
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

// Change my own PIN (needs the current PIN). Admin resets other people's PINs from Staff Master.
meRoutes.post('/pin', async (req, res, next) => {
  try {
    const { db, staff } = ctx(req);
    const b = parse(z.object({ currentPin: z.string().regex(/^\d{4}$/, 'Enter your current 4-digit PIN.'), newPin: z.string().regex(/^\d{4}$/, 'The new PIN must be exactly 4 digits.') })
      .refine((x) => x.newPin !== x.currentPin, { message: 'The new PIN must be different from the current one.', path: ['newPin'] })
      .refine((x) => !/^(\d)\1{3}$/.test(x.newPin) && !['1234', '4321'].includes(x.newPin), { message: 'Choose a PIN that is harder to guess (not 1111 or 1234).', path: ['newPin'] }), req.body);
    const r = await db.rpc('set_staff_pin', { p_staff_id: staff.id, p_new_pin: b.newPin, p_current_pin: b.currentPin });
    if (r.error) throw fromDb(/incorrect/i.test(r.error.message) ? { ...r.error, message: 'Your current PIN is incorrect.' } : r.error);
    res.status(204).end();
  } catch (e) { next(e); }
});
