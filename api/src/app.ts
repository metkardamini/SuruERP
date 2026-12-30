import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './lib/config.js';
import { ApiError } from './lib/errors.js';
import { requireStaff } from './lib/auth.js';
import { emailInboxRoutes } from './routes/emailinbox.js';
import { apiLimit, poReadLimit, publicLimit } from './lib/limits.js';
import { logError, requestLog } from './lib/log.js';
import { publicRoutes } from './routes/public.js';
import { meRoutes } from './routes/me.js';
import { customerRoutes } from './routes/customers.js';
import { poLineRoutes, saleOrderRoutes } from './routes/sales.js';
import { orderRoutes, orderStageRoutes, queueRoutes } from './routes/orders.js';
import { qcRoutes } from './routes/qc.js';
import { grnRoutes, rmItemRoutes, rmOrderRoutes } from './routes/rm.js';
import { dispatchRoutes, fgOrderRoutes, fgRoutes } from './routes/fg.js';
import { toolRoutes } from './routes/tools.js';
import { historyRoutes } from './routes/history.js';
import { drawingRoutes, fileRoutes } from './routes/files.js';
import { jobWorkRoutes } from './routes/jobwork.js';
import { poReadRoutes } from './routes/poread.js';
import { productRoutes, rmStockRoutes, routingRoutes } from './routes/products.js';
import { companyRoutes, permissionRoutes, stageRoutes, staffRoutes, supplierRoutes } from './routes/admin.js';

export function buildApp() {
  const app = express();
  app.use(requestLog);
  app.use(helmet());
  app.use(cors({ origin: config.allowedOrigins, credentials: false, exposedHeaders: ['X-Request-Id', 'Retry-After'] }));
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => { res.json({ ok: true, service: 'suru-erp-api' }); });
  app.use('/api/public', publicLimit(), publicRoutes);
  app.use('/api', requireStaff, apiLimit());
  app.use('/api/me', meRoutes);
  app.use('/api/customers', customerRoutes);
  app.use('/api/staff', staffRoutes);
  app.use('/api/suppliers', supplierRoutes);
  app.use('/api/stages', stageRoutes);
  app.use('/api/company', companyRoutes);
  app.use('/api/permissions', permissionRoutes);
  app.use('/api/products', productRoutes);
  app.use('/api/routings', routingRoutes);
  app.use('/api/rm-stock', rmStockRoutes);
  app.use('/api/sale-orders', saleOrderRoutes);
  app.use('/api/po-lines', poLineRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/order-stages', orderStageRoutes);
  app.use('/api/production-queue', queueRoutes);
  app.use('/api/qc', qcRoutes);
  app.use('/api/rm-items', rmItemRoutes);
  app.use('/api/rm-orders', rmOrderRoutes);
  app.use('/api/grn', grnRoutes);
  app.use('/api/fg', fgRoutes);
  app.use('/api/fg-orders', fgOrderRoutes);
  app.use('/api/dispatches', dispatchRoutes);
  app.use('/api/tools', toolRoutes);
  app.use('/api/history', historyRoutes);
  app.use('/api/files', fileRoutes);
  app.use('/api/drawings', drawingRoutes);
  app.use('/api/job-work', jobWorkRoutes);
  app.use('/api/po-read', poReadLimit(), poReadRoutes);
  app.use('/api/email-inbox', emailInboxRoutes);
  // A screen that crashed in someone's browser reports itself here, so it shows up in the server log.
  app.post('/api/client-errors', (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>; const cut = (v: unknown, n: number) => String(v ?? '').slice(0, n);
    logError('screen crashed', { id: req.id, staff: req.ctx?.staff.id, page: cut(b.page, 200), error: cut(b.message, 500), stack: cut(b.stack, 2000), version: cut(b.version, 20) });
    res.status(204).end();
  });

  app.use((_req, _res, next) => next(new ApiError(404, 'not_found', 'No such API route.')));
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ApiError) {
      if (err.status >= 500) logError(err.message, { id: req.id, code: err.code, detail: err.detail, staff: req.ctx?.staff.id });
      res.status(err.status).json({ error: { code: err.code, message: err.message, field: (err as ApiError & { field?: unknown }).field } });
      return;
    }
    if (err && typeof err === 'object' && 'type' in err && (err as { type: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'invalid', message: 'Request body is not valid JSON.' } });
      return;
    }
    if (err && typeof err === 'object' && 'type' in err && (err as { type: string }).type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'too_large', message: 'That is too much data for one request.' } });
      return;
    }
    logError('unexpected error', { id: req.id, staff: req.ctx?.staff.id, detail: err instanceof Error ? err.stack : String(err) });
    res.status(500).json({ error: { code: 'server_error', message: `Something went wrong on the server. If it happens again, tell Admin this code: ${req.id}.` } });
  });
  return app;
}
