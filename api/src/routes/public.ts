import { Router } from 'express';
import { z } from 'zod';
import { dbFor } from '../lib/supabase.js';
import { ApiError, fromDb } from '../lib/errors.js';
import { loginLimit } from '../lib/limits.js';
import { parse } from './admin.js';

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

// Sign in with staff ID + PIN. The database checks the PIN, counts wrong tries and locks (staff_login); only a right PIN
// gives this server the login's hidden password, which it exchanges for a session. The browser never sees that password.
const Login = z.object({ staffId: z.string().trim().min(1, 'Select your name.').max(20), pin: z.string().regex(/^\d{4}$/, 'Enter your 4-digit PIN.') });
publicRoutes.post('/login', loginLimit(), async (req, res, next) => {
  try {
    const b = parse(Login, req.body);
    const db = dbFor();
    const r = await db.rpc('staff_login', { p_staff_id: b.staffId, p_pin: b.pin });
    if (r.error) throw fromDb(r.error, 'login');
    const a = r.data as { ok: boolean; reason?: string; left?: number; minutes?: number; email?: string; secret?: string };
    if (!a.ok && a.reason === 'locked') throw new ApiError(429, 'locked', `Too many wrong PINs. This login is locked for ${a.minutes} minute${a.minutes === 1 ? '' : 's'}. Admin can unlock it by setting a new PIN.`);
    if (!a.ok) throw new ApiError(401, 'wrong_pin', `Wrong PIN. Please try again.${a.left != null && a.left <= 2 ? ` ${a.left} ${a.left === 1 ? 'try' : 'tries'} left before this login is locked.` : ''}`);
    const s = await db.auth.signInWithPassword({ email: a.email!, password: a.secret! });
    if (s.error || !s.data.session) throw new ApiError(503, 'login_failed', 'The login service did not answer. Please try again in a minute.');
    res.set('Cache-Control', 'no-store').json({ accessToken: s.data.session.access_token, refreshToken: s.data.session.refresh_token });
  } catch (e) { next(e); }
});
