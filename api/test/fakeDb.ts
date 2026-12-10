// In-memory stand-in for Supabase, used only by API tests and browser tests (the build machine cannot
// reach Supabase). Mirrors the database rules that matter here: login tokens, who may write each
// table (row-level security), optimistic locking (version), server IDs, unique names/codes.
import type { Db } from '../src/lib/supabase.js';
import { normCode } from '../src/lib/validate.js';

type Row = Record<string, any>;
const ALL_AREAS = ['poinbox', 'proddash', 'prodqueue', 'qc', 'rminv', 'fgtools', 'procurement', 'inward', 'productdata', 'adminhub', 'history', 'failinsights'];

export function makeFakeDb() {
  const staff: Row[] = [
    { id: 'ST-001', name: 'Demo Staff 1', role: 'admin', stages: [], active: true, token: 'tok-admin', version: 1 },
    { id: 'ST-003', name: 'Demo Staff 3', role: 'staff', stages: ['Cutting'], active: true, token: 'tok-staff', version: 1 },
    { id: 'ST-004', name: 'Demo Staff 4', role: 'purchase', stages: [], active: true, token: 'tok-purchase', version: 1 },
    { id: 'ST-009', name: 'Old Staff', role: 'qi', stages: [], active: false, token: 'tok-inactive', version: 1 },
  ];
  const perms: Row[] = [
    { role: 'staff', area: 'proddash', allowed: true }, { role: 'staff', area: 'prodqueue', allowed: true }, { role: 'staff', area: 'poinbox', allowed: false },
    { role: 'purchase', area: 'procurement', allowed: true },
  ];
  const tables: Record<string, Row[]> = {
    customers: [{ id: 'CUS-001', name: 'Demo Customer 1', gst: null, pan: null, address: 'Pune', contact: 'Demo Contact 1', email: null, phone: null, terms: 'Net 30 days', credit_limit: null, active: true, address_history: [], extra: { legacyNote: 'keep me' }, version: 1 }],
    role_permissions: perms,
    staff,
    suppliers: [{ id: 'SUP-001', code: 'SUP-DEMO-001', name: 'Demo Supplier 1', contact: null, phone: '9822000001', email: null, city: 'Nashik', materials: 'EN8 bars', gst: null, pan: null, msme: null, terms: null, lead_days: 7, vendor_type: null, active: true, extra: {}, version: 1 }],
    supplier_bank_details: [],
    stages_master: [
      { id: 'STG-001', name: 'Raw material inward', category: 'rm', can_qc_after: true, sort_order: 1, version: 1 },
      { id: 'STG-002', name: 'Cutting', category: 'machining', can_qc_after: true, sort_order: 2, version: 1 },
      { id: 'STG-003', name: 'CNC machining', category: 'machining', can_qc_after: true, sort_order: 3, version: 1 },
    ],
    products: [
      { id: 'PT-0001', part_no: 'DEMO-PRD-001', name: 'Demo Product 1', material: 'SS316', type: 'single', uom: 'Nos', weight: null, hsn: null, customer_drawing_no: null, suru_drawing_no: null, routing_id: null, status: 'active', aliases: [], dims: {}, documents: [], history: [], extra: {}, has_bom: false, has_drawing: false, version: 1 },
      { id: 'PT-0002', part_no: 'DEMO-PRD-002', name: 'Demo Product 2', material: 'EN8', type: 'single', uom: 'Nos', weight: null, hsn: null, customer_drawing_no: 'C-22', suru_drawing_no: null, routing_id: null, status: 'active', aliases: [], dims: {}, documents: [], history: [], extra: {}, has_bom: false, has_drawing: true, version: 1 },
    ],
    bom_entries: [],
    routings: [],
    rm_stock: [
      { id: 'STK-0001', part_no: 'RM-SS316-RND-40', name: 'SS316 round 40', material: 'SS316', grade: 'SS316', shape: 'Round', size: '40', size_unit: 'mm', uom: 'kg' },
      { id: 'STK-0002', part_no: 'RM-EN8-RND-25', name: 'EN8 round 25', material: 'EN8', grade: 'EN8', shape: 'Round', size: '25', size_unit: 'mm', uom: 'kg' },
    ],
    rm_stock_balance: [{ rm_stock_id: 'STK-0001', part_no: 'RM-SS316-RND-40', code_norm: 'rmss316rnd40', name: 'SS316 round 40', uom: 'kg', on_hand: 120 }],
    fg_stock_balance: [{ fg_item_id: 'INV-0001', part_no: 'DEMO-PRD-001', code_norm: 'demoprd001', name: 'Demo Product 1', uom: 'Nos', on_hand: 40, allocated: 10, available: 30 }],
    purchase_orders: [{ id: 'PO-0001', po_no: '4500001', customer_id: 'CUS-001', customer_name: 'Demo Customer 1', po_date: '2026-12-01', due_date: '2026-12-31', plant_no: null, source: 'manual', status: 'open', is_re_received: false, re_received_from_id: null, extra: {}, created_at: '2026-12-01T05:00:00Z', version: 1 }],
    po_items: [
      { id: 'POI-0001', po_id: 'PO-0001', line_no: 10, item_code: 'DEMO-PRD-001', material: null, description: 'Demo Product 1', qty: 20, unit: 'Nos', value: null, delivery_date: '2026-12-31', status: 'pending', qty_dispatched: 0, order_id: null, extra: { price: 0 }, version: 1 },
      { id: 'POI-0002', po_id: 'PO-0001', line_no: 20, item_code: 'DEMO-PRD-002', material: null, description: 'Demo Product 2', qty: 5, unit: 'Nos', value: null, delivery_date: '2026-12-31', status: 'pending', qty_dispatched: 0, order_id: null, extra: { price: 0 }, version: 1 },
    ],
    orders: [],
    company_settings: [{ id: 1, name: 'Suru Industries', short_name: 'S', tagline: 'Precision Manufacturing', address: 'Malegaon MIDC, Sinnar', gst: null, pan: null, phone: null, email: null, brand_color: '#F5C518', version: 1 }],
  };
  const inUse = new Set(['STG-003']); // a stage referenced by an order
  const counters: Record<string, number> = { CUS: 1, SUP: 1, STG: 3, ST: 9, PT: 2, BOM: 0, RTG: 0, PO: 1, POI: 2, ORD: 0 };
  const pins: Record<string, string> = {};
  const unique: Record<string, string[]> = { suppliers: ['code'], stages_master: ['name'] };
  const keyOf: Record<string, string[]> = { role_permissions: ['role', 'area'], supplier_bank_details: ['supplier_id'] };

  const can = (s: Row, area: string) => s.role === 'admin' || perms.some((p) => p.role === s.role && p.area === area && p.allowed);
  const writers: Record<string, (s: Row) => boolean> = {
    customers: (s) => can(s, 'poinbox') || can(s, 'adminhub'),
    staff: (s) => can(s, 'adminhub'), role_permissions: (s) => can(s, 'adminhub'), company_settings: (s) => can(s, 'adminhub'),
    supplier_bank_details: (s) => can(s, 'adminhub'),
    suppliers: (s) => s.role === 'admin' || s.role === 'purchase',
    stages_master: (s) => can(s, 'productdata'),
    products: (s) => can(s, 'productdata') || can(s, 'poinbox'), bom_entries: (s) => can(s, 'productdata') || can(s, 'poinbox'),
    routings: (s) => can(s, 'productdata') || can(s, 'poinbox'),
    purchase_orders: (s) => can(s, 'poinbox'), po_items: (s) => can(s, 'poinbox'),
  };
  // Generated column code_norm (= norm_code(part_no / product_code)) and timestamps, like the database.
  const derive = (table: string, r: Row) => {
    if (['products', 'bom_entries'].includes(table)) r.code_norm = normCode(r.part_no);
    if (table === 'routings') r.code_norm = normCode(r.product_code);
    if (table === 'po_items') r.code_norm = normCode(r.item_code);
    if (table === 'purchase_orders') r.created_at ??= new Date(Date.now() + (tick++)).toISOString();
    if (['products', 'bom_entries', 'routings'].includes(table)) { r.updated_at = new Date(Date.now() + (tick++)).toISOString(); r.created_at ??= r.updated_at; }
    return r;
  };
  let tick = 0;
  tables.products.forEach((r) => derive('products', r));
  tables.po_items.forEach((r) => derive('po_items', r));

  const factory = (token?: string): Db => {
    // Tokens are either the short test names below or a JWT whose `sub` is the staff ID (browser tests).
    let sub = '';
    if (token && token.split('.').length === 3) { try { sub = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub; } catch { /* not a JWT */ } }
    const me = staff.find((s) => token && (s.token === token || s.id === sub));
    const err = (message: string, code: string) => ({ data: null, error: { message, code } });
    const pub = (s: Row) => { const { token: _t, ...p } = s; return p; };

    const rpc = async (name: string, args: Row = {}) => {
      if (name === 'login_directory') return { data: staff.filter((s) => s.active).map(({ id, name: n, role }) => ({ id, name: n, role })), error: null };
      if (name === 'login_branding') { const c = tables.company_settings[0]; return { data: [{ name: c.name, short_name: c.short_name, tagline: c.tagline, brand_color: c.brand_color }], error: null }; }
      if (!me) return err('JWT expired', 'PGRST301');
      if (name === 'my_session') return { data: pub(me), error: null };
      if (name === 'next_id') { const p = args.p_prefix as string; counters[p] = (counters[p] ?? 0) + 1; return { data: `${p}-${String(counters[p]).padStart(3, '0')}`, error: null }; }
      if (name === 'create_staff') {
        if (!can(me, 'adminhub')) return err('Only Admin can add staff', 'P0001');
        if (!/^\d{4}$/.test(args.p_pin)) return err('PIN must be exactly 4 digits', 'P0001');
        const id = `ST-${String(++counters.ST).padStart(3, '0')}`;
        staff.push({ id, name: args.p_name.trim(), role: args.p_role, stages: args.p_stages ?? [], active: true, version: 1, token: `tok-${id}` });
        pins[id] = args.p_pin; return { data: id, error: null };
      }
      if (name === 'set_staff_pin') {
        if (args.p_staff_id !== me.id && !can(me, 'adminhub')) return err("Only Admin can set another person's PIN", 'P0001');
        if (!staff.some((s) => s.id === args.p_staff_id)) return err('Staff not found', 'P0001');
        pins[args.p_staff_id] = args.p_new_pin; return { data: null, error: null };
      }
      // Sale Order business functions (the real rules live in the database; these mirror the refusals the API passes on).
      const line = (id: string) => tables.po_items.find((x) => x.id === id);
      const refuse = (c: string, m: string) => err(`${c}: ${m}`, 'P0001');
      if (['accept_po_line', 'discuss_po_line', 'discard_po_line', 'restore_po_line', 'set_fg_override'].includes(name)) {
        if (!can(me, 'poinbox')) return refuse('NOT_ALLOWED', 'Only Sale Order roles can do this.');
        const it = line(args.p_po_item_id); if (!it) return refuse('NOT_FOUND', 'PO line not found.');
        if (name === 'restore_po_line') { if (it.status !== 'discarded') return refuse('BAD_STATE', 'Only a discarded line can be restored.'); it.status = 'pending'; return { data: null, error: null }; }
        if (!['pending', 'discussing'].includes(it.status)) return refuse('BAD_STATE', `This PO line is already ${it.status}.`);
        if (name === 'set_fg_override') { it.extra = { ...it.extra, fg_override_reason: args.p_reason }; return { data: null, error: null }; }
        if (name === 'discuss_po_line') { if (it.status !== 'pending') return refuse('BAD_STATE', 'Only a pending line can go to discussion.'); it.status = 'discussing'; it.extra = { ...it.extra, discussion: args.p_note }; return { data: null, error: null }; }
        if (name === 'discard_po_line') { it.status = 'discarded'; it.extra = { ...it.extra, discardReason: args.p_reason }; return { data: null, error: null }; }
        const free = tables.fg_stock_balance.filter((b) => b.code_norm === it.code_norm).reduce((n, b) => n + b.available, 0);
        const fgq = Number(args.p_fg_qty ?? 0);
        if (fgq > free) return refuse('FG_SHORT', `Only ${free} available in finished goods for ${it.item_code}.`);
        if (fgq < Math.min(free, it.qty) && !it.extra?.fg_override_reason) return refuse('FG_OVERRIDE_REASON', `${Math.min(free, it.qty)} are free in finished goods. Record a reason (FG override) to manufacture instead of using them.`);
        if (args.p_type === 'inhouse' && fgq < it.qty && !(args.p_stages ?? []).length) return refuse('NO_STAGES', 'Select at least one manufacturing stage.');
        if (args.p_type === 'outsourced' && !args.p_vendor_id) return refuse('NO_VENDOR', 'Select a vendor.');
        const oid = `ORD-${String(++counters.ORD).padStart(5, '0')}`;
        tables.orders.push({ id: oid, po_item_id: it.id, status: fgq >= it.qty ? 'ready_for_dispatch' : 'accepted', qty: it.qty, qty_dispatched: 0, fg_qty: fgq, mfg_qty: it.qty - fgq, mfg_type: args.p_type, batch_id: `B-${oid}`, extra: {} });
        it.status = 'accepted'; it.order_id = oid; return { data: oid, error: null };
      }
      return err('unknown rpc', 'P0001');
    };

    const from = (table: string) => {
      const q: Row = { filters: [] as [string, unknown][], op: 'select' };
      const run = async () => {
        if (!me) return err('JWT expired', 'PGRST301');
        const t = tables[table];
        const match = (r: Row) => q.filters.every(([c, v]: [string, unknown]) => r[c] === v);
        const shape = (r: Row) => {
          const o = table === 'staff' ? pub(r) : structuredClone(r);
          if (table === 'suppliers' && String(q.columns ?? '').includes('supplier_bank_details')) o.supplier_bank_details = tables.supplier_bank_details.find((b) => b.supplier_id === r.id) ?? null;
          return o;
        };
        if (q.op === 'select') return { data: t.filter(match).sort((a, b) => (q.order ? (a[q.order] > b[q.order] ? 1 : -1) : 0)).map(shape), error: null };
        const w = writers[table]?.(me) ?? false;
        const dup = (row: Row, self?: Row) => (unique[table] ?? []).some((c) => row[c] != null && t.some((r) => r !== self && r[c] === row[c]));
        if (q.op === 'insert') {
          if (!w) return err('new row violates row-level security policy', '42501');
          if (t.some((r) => r.id === q.payload.id) || dup(q.payload)) return err('duplicate key value', '23505');
          const nr = derive(table, { ...q.payload, version: 1 });
          if (table === 'products' && t.some((r) => r.code_norm === nr.code_norm)) return err('duplicate key value', '23505');
          if (table === 'routings' && t.some((r) => r.code_norm === nr.code_norm && r.route_version === nr.route_version)) return err('duplicate key value', '23505');
          t.push(nr); return { data: [shape(nr)], error: null };
        }
        if (q.op === 'upsert') {
          if (!w) return err('new row violates row-level security policy', '42501');
          const rows = Array.isArray(q.payload) ? q.payload : [q.payload];
          const keys = keyOf[table] ?? ['id'];
          const out = rows.map((p: Row) => {
            const hit = t.find((r) => keys.every((k) => r[k] === p[k]));
            if (hit) { Object.assign(hit, p); return hit; }
            const nr = { ...p, version: 1 }; t.push(nr); return nr;
          });
          return { data: out.map(shape), error: null };
        }
        if (q.op === 'update') {
          if (!w) return { data: [], error: null };
          const hits = t.filter(match);
          for (const h of hits) {
            if ('version' in q.payload && q.payload.version !== h.version) return err('stale_row', '40001');
            if (dup({ ...h, ...q.payload }, h)) return err('duplicate key value', '23505');
          }
          hits.forEach((h) => { const v = h.version; Object.assign(h, q.payload); h.version = v + 1; derive(table, h); });
          return { data: hits.map(shape), error: null };
        }
        if (q.op === 'delete') {
          if (!w) return { data: [], error: null };
          const hits = t.filter(match);
          if (table === 'stages_master' && hits.some((h) => inUse.has(h.id))) return err('violates foreign key constraint', '23503');
          tables[table] = t.filter((r) => !hits.includes(r));
          return { data: hits.map(shape), error: null };
        }
        return err('unsupported', 'P0001');
      };
      const api: Row = {
        select: (cols?: string) => { q.columns = cols; return api; },
        order: (c: string) => { q.order = c; return api; },
        eq: (c: string, v: unknown) => { q.filters.push([c, v]); return api; },
        insert: (p: Row) => { q.op = 'insert'; q.payload = p; return api; },
        update: (p: Row) => { q.op = 'update'; q.payload = p; return api; },
        upsert: (p: Row) => { q.op = 'upsert'; q.payload = p; return api; },
        delete: () => { q.op = 'delete'; return api; },
        then: (res: any, rej: any) => run().then(res, rej),
      };
      return api;
    };
    return { rpc, from } as unknown as Db;
  };
  return { factory, tables, pins, ALL_AREAS };
}
