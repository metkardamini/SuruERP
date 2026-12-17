import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

declare module 'express-serve-static-core' { interface Request { id?: string } }
const quiet = !!process.env.VITEST;
const write = (level: 'info' | 'error', o: Record<string, unknown>) => {
  if (!quiet) console[level === 'error' ? 'error' : 'log'](JSON.stringify({ at: new Date().toISOString(), level, ...o }));
};

/** One line per request (who, what, result, how long). Never the body, the query or any PIN. */
export const requestLog: RequestHandler = (req, res, next) => {
  req.id = randomUUID().slice(0, 8);
  res.set('X-Request-Id', req.id);
  const t0 = performance.now();
  const path = req.originalUrl.split('?')[0];
  res.on('finish', () => {
    if (path !== '/api/health') write('info', { msg: 'request', id: req.id, method: req.method, path, status: res.statusCode, ms: Math.round(performance.now() - t0), staff: req.ctx?.staff.id });
  });
  next();
};
export const logError = (msg: string, o: Record<string, unknown>) => write('error', { msg, ...o });
