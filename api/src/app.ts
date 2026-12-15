import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './lib/config.js';
import { ApiError } from './lib/errors.js';
import { requireStaff } from './lib/auth.js';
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
  app.use(helmet());
  app.use(cors({ origin: config.allowedOrigins, credentials: false }));
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => { res.json({ ok: true, service: 'suru-erp-api' }); });
  app.use('/api/public', publicRoutes);
  app.use('/api', requireStaff);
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
  app.use('/api/po-read', poReadRoutes);

  app.use((_req, _res, next) => next(new ApiError(404, 'not_found', 'No such API route.')));
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ApiError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, field: (err as ApiError & { field?: unknown }).field } });
      return;
    }
    if (err && typeof err === 'object' && 'type' in err && (err as { type: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'invalid', message: 'Request body is not valid JSON.' } });
      return;
    }
    console.error(err);
    res.status(500).json({ error: { code: 'server_error', message: 'Something went wrong on the server.' } });
  });
  return app;
}
