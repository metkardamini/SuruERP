import { Router } from 'express';
import { dbFor } from '../lib/supabase.js';
import { fromDb } from '../lib/errors.js';

// Open to signed-out visitors: only what the login screen needs (names and roles, company branding).
export const publicRoutes = Router();

publicRoutes.get('/login-directory', async (_req, res, next) => {
  try {
    const r = await dbFor().rpc('login_directory');
    if (r.error) throw fromDb(r.error);
    res.json(r.data ?? []);
  } catch (e) { next(e); }
});

publicRoutes.get('/branding', async (_req, res, next) => {
  try {
    const r = await dbFor().rpc('login_branding');
    if (r.error) throw fromDb(r.error);
    const row = Array.isArray(r.data) ? r.data[0] : r.data;
    res.json({ name: row?.name ?? 'Suru Industries', shortName: row?.short_name ?? 'S', tagline: row?.tagline ?? '', brandColor: row?.brand_color ?? '#F5C518' });
  } catch (e) { next(e); }
});
