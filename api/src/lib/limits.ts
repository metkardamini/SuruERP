import type { Request, RequestHandler } from 'express';
import { ApiError } from './errors.js';

// Request limits, counted in memory (one API instance; move to a shared store if a second one is ever added).
// Signed-in calls are counted per person, not per address: everyone in the factory shares one internet address.

/** The caller's own address. Render sits behind Cloudflare, which puts it in this header. */
export const callerIp = (req: Request) => String(req.headers['cf-connecting-ip'] ?? req.ip ?? 'unknown');

export function limit(o: { max: number; seconds: number; by: (req: Request) => string; message: string }): RequestHandler {
  const seen = new Map<string, { n: number; until: number }>();
  return (req, res, next) => {
    const now = Date.now();
    if (seen.size > 5000) for (const [k, v] of seen) if (v.until <= now) seen.delete(k);
    const key = o.by(req);
    let e = seen.get(key);
    if (!e || e.until <= now) { e = { n: 0, until: now + o.seconds * 1000 }; seen.set(key, e); }
    if (++e.n > o.max) {
      res.set('Retry-After', String(Math.ceil((e.until - now) / 1000)));
      return next(new ApiError(429, 'too_many', o.message));
    }
    next();
  };
}
const perPerson = (req: Request) => req.ctx?.staff.id ?? callerIp(req);

export const publicLimit = () => limit({ max: 120, seconds: 60, by: callerIp, message: 'Too many requests. Wait a minute and try again.' });
// A whole shift logs in from one address, so this is generous; the per-person PIN lock is in the database (staff_login).
export const loginLimit = () => limit({ max: 40, seconds: 60, by: callerIp, message: 'Too many login attempts from here. Wait a minute and try again.' });
export const apiLimit = () => limit({ max: 600, seconds: 60, by: perPerson, message: 'Too many requests. Wait a minute and try again.' });
// Each PO reading is paid for.
export const poReadLimit = () => limit({ max: 30, seconds: 600, by: perPerson, message: 'You have uploaded many POs in a short time. Wait 10 minutes, or add the PO by hand.' });
