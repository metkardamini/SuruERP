// Runs the real API against the in-memory database, for browser tests of the React app.
import express from 'express';
import { buildApp } from '../src/app.js';
import { setDbFactory } from '../src/lib/supabase.js';
import { makeFakeDb } from './fakeDb.js';

const fake = makeFakeDb();
setDbFactory(fake.factory);
// FAKE_PM=1 adds a Production Manager (Product data area, but not a BOM editor: BR-BOM-001) for tests that need one.
if (process.env.FAKE_PM) {
  fake.tables.staff.push({ id: 'ST-020', name: 'Demo PM 20', role: 'prodmgr', stages: [], active: true, token: 'tok-pm', version: 1 });
  fake.tables.role_permissions.push({ role: 'prodmgr', area: 'productdata', allowed: true }, { role: 'prodmgr', area: 'proddash', allowed: true });
}
// FAKE_RERECEIVED=1 adds a revised copy of PO 4500001 as it would arrive by upload (PDF reading comes on 19 Dec).
if (process.env.FAKE_RERECEIVED) {
  void fake.factory('tok-admin').rpc('create_purchase_order', { p: { poNo: '45-00001', customerId: 'CUS-001', dueDate: '2027-01-15', source: 'uploaded',
    lines: [{ itemCode: 'DEMO-PRD-001', description: 'Demo Product 1', qty: 25, deliveryDate: '2026-12-31' }, { itemCode: 'NEW-77', description: 'New bush', qty: 4 }] } });
}
const port = Number(process.env.PORT ?? 8787);
const server = express();
// Stand-in for Supabase Storage's signed upload link: the browser PUTs the file here with the one-use token.
server.use('/_fake-storage', (req, res, next) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'PUT, OPTIONS', 'Access-Control-Allow-Headers': '*' });
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});
server.put('/_fake-storage/upload', express.raw({ type: () => true, limit: '25mb' }), (req, res) => {
  const ok = fake.putSigned(String(req.query.token ?? ''), req.body as Buffer, req.get('content-type'));
  res.status(ok ? 200 : 400).json(ok ? { Key: 'ok' } : { error: 'invalid token' });
});
server.use(buildApp());
server.listen(port, () => console.log(`fake-db API on :${port}`));
