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
    { id: 'ST-005', name: 'Demo QC 5', role: 'qi', stages: [], active: true, token: 'tok-qi', version: 1 },
    { id: 'ST-009', name: 'Old Staff', role: 'qi', stages: [], active: false, token: 'tok-inactive', version: 1 },
  ];
  const perms: Row[] = [
    { role: 'staff', area: 'proddash', allowed: true }, { role: 'staff', area: 'prodqueue', allowed: true }, { role: 'staff', area: 'poinbox', allowed: false },
    { role: 'purchase', area: 'procurement', allowed: true },
    { role: 'qi', area: 'qc', allowed: true },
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
      { id: 'PT-0001', part_no: 'DEMO-PRD-001', name: 'Demo Product 1', material: 'SS316', type: 'single', uom: 'Nos', weight: null, hsn: null, customer_drawing_no: null, suru_drawing_no: null, routing_id: null, status: 'active', aliases: [], dims: {}, documents: [], history: [], extra: {}, has_bom: true, has_drawing: false, version: 1 },
      { id: 'PT-0002', part_no: 'DEMO-PRD-002', name: 'Demo Product 2', material: 'EN8', type: 'single', uom: 'Nos', weight: null, hsn: null, customer_drawing_no: 'C-22', suru_drawing_no: null, routing_id: null, status: 'active', aliases: [], dims: {}, documents: [], history: [], extra: {}, has_bom: true, has_drawing: true, version: 1 },
    ],
    // 15 Dec: production needs a BOM, so the demo products come with one (products tests start from none).
    bom_entries: [
      { id: 'BOM-0001', part_no: 'DEMO-PRD-001', name: 'Demo Product 1', description: 'Demo Product 1 from SS316 round', part_type: 'single', base_material: 'SS316', wastage_pct: 0, rate: null, route: [], vendor: null, rm_supply: null,
        dimensions: { text: '', finished: {} }, materials: [{ stockItemId: 'STK-0001', partNo: 'RM-SS316-RND-40', qtyPerPiece: 0.5, unit: 'kg', type: 'SS316' }], components: [], consumables: [], revision: 'REV.01', revision_history: [], extra: {}, version: 1 },
      { id: 'BOM-0002', part_no: 'DEMO-PRD-002', name: 'Demo Product 2', description: 'Demo Product 2 from EN8 round', part_type: 'single', base_material: 'EN8', wastage_pct: 0, rate: null, route: [], vendor: null, rm_supply: null,
        dimensions: { text: '', finished: {} }, materials: [{ stockItemId: 'STK-0002', partNo: 'RM-EN8-RND-25', qtyPerPiece: 0.2, unit: 'kg', type: 'EN8' }], components: [], consumables: [], revision: 'REV.01', revision_history: [], extra: {}, version: 1 },
    ],
    routings: [],
    rm_stock: [
      { id: 'STK-0001', part_no: 'RM-SS316-RND-40', name: 'SS316 round 40', material: 'SS316', grade: 'SS316', shape: 'Round', size: '40', size_unit: 'mm', uom: 'kg', min_qty: 50, max_qty: 500, version: 1 },
      { id: 'STK-0002', part_no: 'RM-EN8-RND-25', name: 'EN8 round 25', material: 'EN8', grade: 'EN8', shape: 'Round', size: '25', size_unit: 'mm', uom: 'kg', min_qty: 20, max_qty: 200, version: 1 },
    ],
    rm_movements: [{ id: 'RMV-1', rm_stock_id: 'STK-0001', rm_lot_id: null, type: 'opening', qty: 120, unit: 'kg', order_id: null, rm_order_id: null, reason: 'Opening stock', moved_at: '2026-12-01T05:00:00Z' }],
    rm_orders: [],
    fg_inventory: [{ id: 'INV-0001', part_no: 'DEMO-PRD-001', name: 'Demo Product 1', uom: 'Nos', min_qty: 5, location: 'FG-R1' }],
    fg_movements: [
      { id: 'FGM-1', fg_item_id: 'INV-0001', fg_batch_id: null, type: 'opening', qty: 40, order_id: null, dispatch_id: null, reason: 'Opening stock', moved_at: '2026-12-01T05:00:00Z' },
      { id: 'FGM-2', fg_item_id: 'INV-0001', fg_batch_id: null, type: 'allocate', qty: 10, order_id: 'ORD-OLD', dispatch_id: null, reason: 'Reserved', moved_at: '2026-12-01T06:00:00Z' },
    ],
    dispatches: [],
    tools: [{ id: 'TL-0001', name: 'Vernier caliper 0-150', qty: 3, inducted_on: '2026-01-10', calibration: { lastOn: '2026-06-01', dueOn: '2027-06-01', result: 'ok' }, version: 1 }, { id: 'TL-0002', name: 'Micrometer 25-50', qty: 1, inducted_on: '2026-01-10', calibration: { lastOn: '2025-06-01', dueOn: '2026-06-01', result: 'ok' }, version: 1 }],
    tool_movements: [],
    drawings: [],
    tool_calibrations: [],
    dispatch_lines: [],
    purchase_orders: [{ id: 'PO-0001', po_no: '4500001', customer_id: 'CUS-001', customer_name: 'Demo Customer 1', po_date: '2026-12-01', due_date: '2026-12-31', plant_no: null, source: 'manual', status: 'open', is_re_received: false, re_received_from_id: null, extra: {}, created_at: '2026-12-01T05:00:00Z', version: 1 }],
    po_items: [
      { id: 'POI-0001', po_id: 'PO-0001', line_no: 10, item_code: 'DEMO-PRD-001', material: null, description: 'Demo Product 1', qty: 20, unit: 'Nos', value: null, delivery_date: '2026-12-31', status: 'pending', qty_dispatched: 0, order_id: null, extra: { price: 0 }, version: 1 },
      { id: 'POI-0002', po_id: 'PO-0001', line_no: 20, item_code: 'DEMO-PRD-002', material: null, description: 'Demo Product 2', qty: 5, unit: 'Nos', value: null, delivery_date: '2026-12-31', status: 'pending', qty_dispatched: 0, order_id: null, extra: { price: 0 }, version: 1 },
    ],
    orders: [],
    order_stages: [],
    activity_log: [],
    qc_inspections: [],
    rm_lots: [{ id: 'LOT-00001', rm_stock_id: 'STK-0001', rm_order_id: null, supplier_id: 'SUP-001', grn_ref: 'GRN-1', heat_no: 'HT-77', tc_status: 'received', received_on: '2026-12-09', qty_received: 100, qty_accepted: 0, qty_rejected: 0, unit: 'kg', status: 'awaiting_inspection', created_at: '2026-12-09T05:00:00Z' }],
    fg_batches: [],
    rejected_items: [],
    email_intake: [],
    company_settings: [{ id: 1, name: 'Suru Industries', short_name: 'S', tagline: 'Precision Manufacturing', address: 'Malegaon MIDC, Sinnar', gst: null, pan: null, phone: null, email: null, brand_color: '#F5C518', version: 1 }],
  };
  const inUse = new Set(['STG-003']); // a stage referenced by an order
  const counters: Record<string, number> = { TL: 2, CUS: 1, SUP: 1, STG: 3, ST: 9, PT: 2, BOM: 0, RTG: 0, PO: 1, POI: 2, ORD: 0, STK: 2, RM: 0, LOT: 1 };
  const pins: Record<string, string> = {};
  const DEMO_PINS: Record<string, string> = { 'ST-001': '1111', 'ST-003': '3333', 'ST-004': '4444', 'ST-005': '5005', 'ST-020': '2020' };
  const pinOf = (id: string) => pins[id] ?? DEMO_PINS[id];
  const logins: Record<string, { n: number; until: number }> = {};
  // Migration 027: the separate mailbox login (not a staff member) that records emailed POs.
  const mailbox: Row = { secret: '', startedAt: null as string | null, lastCheckAt: null, lastOkAt: null, lastError: null, lastCount: 0, connectedBy: null };
  const MAILBOT: Row = { id: 'MAILBOX', name: 'PO email', role: 'mailbot', stages: [], active: true, mailbot: true };
  const unique: Record<string, string[]> = { suppliers: ['code'], stages_master: ['name'] };
  const keyOf: Record<string, string[]> = { role_permissions: ['role', 'area'], supplier_bank_details: ['supplier_id'] };

  const can = (s: Row, area: string) => s.role === 'admin' || perms.some((p) => p.role === s.role && p.area === area && p.allowed);
  // Tables the API may write directly. Everything else is written only by the functions above (migration 026).
  const writers: Record<string, (s: Row) => boolean> = {
    customers: (s) => can(s, 'poinbox') || can(s, 'adminhub'),
    staff: (s) => can(s, 'adminhub'), role_permissions: (s) => s.role === 'admin', company_settings: (s) => can(s, 'adminhub'),
    supplier_bank_details: (s) => s.role === 'admin' || s.role === 'purchase',
    suppliers: (s) => s.role === 'admin' || s.role === 'purchase',
    stages_master: (s) => can(s, 'productdata'),
    rm_stock: (s) => can(s, 'rminv') || can(s, 'inward') || can(s, 'prodqueue'),
    tools: (s) => can(s, 'fgtools'),
    products: (s) => can(s, 'productdata') || can(s, 'poinbox'),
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
  tables.bom_entries.forEach((r) => derive('bom_entries', r));
  tables.po_items.forEach((r) => derive('po_items', r));

  // 025: an in-house order needs a BOM with raw material before production starts (assemblies and vendor-supplied RM excepted).
  const bomOf = (code: string) => tables.bom_entries.find((b) => b.code_norm === normCode(code) && ((b.materials ?? []).length > 0 || b.part_type === 'assembly'));
  const needsBom = (o: Row) => !(o.part_type === 'assembly' || (o.mfg_type === 'outsourced' && o.rm_supply === 'vendor'));
  const log = (order_id: string | null, stage: string | null, status: string, notes: string | null) => tables.activity_log.push({ at: new Date(Date.now() + tables.activity_log.length).toISOString(), by_name: 'Test', order_id, stage, status, notes });
  const advance = (o: Row, seq: number, good: number) => {
    const nxt = tables.order_stages.find((x) => x.order_id === o.id && x.seq === seq + 1);
    if (nxt) nxt.qty_in = good; else o.status = 'awaiting_final_qc';
  };
  const views_fg = () => tables.fg_inventory.map((x) => {
    const ms = tables.fg_movements.filter((m) => m.fg_item_id === x.id);
    const onh = ms.filter((m) => !['allocate', 'deallocate'].includes(m.type)).reduce((n, m) => n + Number(m.qty), 0);
    const al = ms.filter((m) => ['allocate', 'deallocate'].includes(m.type)).reduce((n, m) => n + Number(m.qty), 0);
    return { fg_item_id: x.id, code_norm: normCode(x.part_no), on_hand: onh, allocated: al, available: onh - al };
  });
  const fgItemFor = (code: string) => {
    let f = tables.fg_inventory.find((x) => normCode(x.part_no) === normCode(code));
    if (!f) { f = { id: `INV-${String(tables.fg_inventory.length + 1).padStart(4, '0')}`, part_no: code, name: code, uom: 'Nos', min_qty: null, location: null }; tables.fg_inventory.push(f); }
    return f.id as string;
  };
  const fgMv = (fg_item_id: string, type: string, qty: number, order_id: string | null, reason: string, dispatch_id: string | null = null) =>
    tables.fg_movements.push({ id: `FGM-${tables.fg_movements.length + 1}`, fg_item_id, fg_batch_id: null, type, qty, order_id, dispatch_id, reason, moved_at: new Date(Date.now() + tables.fg_movements.length).toISOString() });
  const mv = (rm_stock_id: string, rm_lot_id: string | null, type: string, qty: number, order_id: string | null, reason: string) =>
    tables.rm_movements.push({ id: `RMV-${tables.rm_movements.length + 1}`, rm_stock_id, rm_lot_id: rm_lot_id ?? null, type, qty, unit: 'kg', order_id, rm_order_id: null, reason, moved_at: new Date(Date.now() + tables.rm_movements.length).toISOString() });
  const files = new Map<string, { body: Buffer; type?: string }>();
  const uploads = new Map<string, string>(); // signed upload tokens → bucket/path (one use each)
  const factory = (token?: string): Db => {
    // Tokens are either the short test names below or a JWT whose `sub` is the staff ID (browser tests).
    let sub = '';
    if (token && token.split('.').length === 3) { try { sub = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub; } catch { /* not a JWT */ } }
    const me: Row | undefined = staff.find((s) => token && (s.token === token || s.id === sub)) ?? (mailbox.secret && (sub === 'MAILBOX' || token === 'tok-mailbot') ? MAILBOT : undefined);
    const err = (message: string, code: string) => ({ data: null, error: { message, code } });
    const pub = (s: Row) => { const { token: _t, ...p } = s; return p; };

    const rpc = async (name: string, args: Row = {}) => {
      if (name === 'login_directory') return { data: staff.filter((s) => s.active).map(({ id, name: n, role }) => ({ id, name: n, role })), error: null };
      if (name === 'login_branding') { const c = tables.company_settings[0]; return { data: [{ name: c.name, short_name: c.short_name, tagline: c.tagline, brand_color: c.brand_color }], error: null }; }
      if (name === 'staff_login') { // migration 026: wrong tries are counted per person; every 5th locks
        const s = staff.find((x) => x.id === args.p_staff_id && x.active); const l = (logins[args.p_staff_id] ??= { n: 0, until: 0 });
        const ok = (d: Row) => ({ data: d, error: null });
        if (!s) return ok({ ok: false, reason: 'wrong_pin' });
        if (l.until > Date.now()) return ok({ ok: false, reason: 'locked', minutes: Math.ceil((l.until - Date.now()) / 60000) });
        if (pinOf(s.id) === args.p_pin) { l.n = 0; return ok({ ok: true, email: `${s.id.toLowerCase()}@staff.suruerp.invalid`, secret: `secret-${s.id}` }); }
        l.n++; if (l.n % 5) return ok({ ok: false, reason: 'wrong_pin', left: 5 - (l.n % 5) });
        const minutes = l.n === 5 ? 15 : l.n === 10 ? 30 : 60; l.until = Date.now() + minutes * 60000; return ok({ ok: false, reason: 'locked', minutes });
      }
      if (!me) return err('JWT expired', 'PGRST301');
      // Migration 027: PO email
      if (name === 'mailbox_status') return { data: !(can(me, 'poinbox') || me.mailbot) ? null : mailbox.secret ? { connected: true, startedAt: mailbox.startedAt, connectedBy: mailbox.connectedBy,
        lastCheckAt: mailbox.lastCheckAt, lastOkAt: mailbox.lastOkAt, lastError: mailbox.lastError, lastCount: mailbox.lastCount } : { connected: false }, error: null };
      if (name === 'connect_mailbox') {
        if (me.mailbot || !can(me, 'adminhub')) return err('NOT_ALLOWED: Only Admin can connect the mailbox.', 'P0001');
        if (String(args.p_secret ?? '').length < 32) return err('INVALID: The mailbox password on the server is missing or too short.', 'P0001');
        if (!mailbox.secret) mailbox.startedAt = new Date().toISOString();
        Object.assign(mailbox, { secret: args.p_secret, connectedBy: me.name });
        return rpc('mailbox_status');
      }
      if (name === 'mailbox_heartbeat') {
        if (!me.mailbot) return err('NOT_ALLOWED: Only the mailbox login can report a mailbox check.', 'P0001');
        Object.assign(mailbox, { lastCheckAt: new Date().toISOString(), lastCount: args.p_count ?? 0, lastError: args.p_ok ? null : args.p_error }, args.p_ok ? { lastOkAt: new Date().toISOString() } : {});
        return { data: null, error: null };
      }
      if (name === 'email_intake_known') return { data: !!me.mailbot && tables.email_intake.some((r) => r.message_id === args.p_message_id), error: null };
      if (name === 'email_intake_record') {
        if (!me.mailbot) return err('NOT_ALLOWED: Only the mailbox login can record emails.', 'P0001');
        if (tables.email_intake.some((r) => r.message_id === args.p_message_id)) return { data: 0, error: null };
        (args.p_rows as Row[]).forEach((r, i) => tables.email_intake.push({ id: `EML-${String(tables.email_intake.length + 1).padStart(5, '0')}`, message_id: args.p_message_id, part: i + 1,
          mail_from: String(args.p_from).trim().toLowerCase(), from_name: args.p_from_name || null, subject: args.p_subject, received_at: args.p_received_at, body_text: String(args.p_body ?? '').slice(0, 2000),
          status: r.status ?? 'needs_attention', doc_type: r.docType ?? 'other', file: r.file ?? null, other_files: r.otherFiles ?? [], read: r.read ?? null, problem: r.problem ?? null,
          po_id: null, decided_by: null, decided_at: null, discard_reason: null, version: 1 }));
        return { data: (args.p_rows as Row[]).length, error: null };
      }
      if (name === 'email_intake_discard' || name === 'email_intake_mark_added') {
        if (!can(me, 'poinbox')) return err('NOT_ALLOWED: You do not have access to the PO inbox.', 'P0001');
        if (name === 'email_intake_discard' && !String(args.p_reason ?? '').trim()) return err('INVALID: Enter the reason.', 'P0001');
        const r = tables.email_intake.find((x) => x.id === args.p_id);
        if (!r) return err('NOT_FOUND: Email document not found.', 'P0001');
        if (!['to_check', 'needs_attention'].includes(r.status)) return err('BAD_STATE: This document was already handled.', 'P0001');
        Object.assign(r, { decided_by: me.name, decided_at: new Date().toISOString() }); r.version++;
        if (name === 'email_intake_discard') { Object.assign(r, { status: 'discarded', discard_reason: String(args.p_reason).trim() }); return { data: null, error: null }; }
        const po = tables.purchase_orders.find((x) => x.id === args.p_po_id);
        if (!po) return err('NOT_FOUND: Purchase order not found.', 'P0001');
        Object.assign(r, { status: 'added', po_id: po.id });
        po.extra = { ...(po.extra ?? {}), email: { intakeId: r.id, from: r.mail_from, subject: r.subject, receivedAt: r.received_at, otherFiles: r.other_files } };
        return { data: null, error: null };
      }
      if (me.mailbot) return err('NOT_ALLOWED: The mailbox login cannot do this.', 'P0001');
      // Migration 026: steps that used to be direct table writes.
      if (['set_po_contact', 'attach_po_file', 'edit_rm_order', 'cancel_rm_order', 'save_dispatch_details', 'delete_draft_dispatch'].includes(name)) {
        const no = (c: string, m: string) => err(`${c}: ${m}`, 'P0001');
        const po = name.includes('po_'); const rmo = name.includes('rm_order'); const table = po ? 'purchase_orders' : rmo ? 'rm_orders' : 'dispatches';
        const may = po ? can(me, 'poinbox') : rmo ? ['procurement', 'inward', 'prodqueue', 'qc'].some((a) => can(me, a)) : ['admin', 'dispatch'].includes(me.role);
        if (!may) return no('NOT_ALLOWED', `You do not have permission to change ${po ? 'purchase orders' : rmo ? 'RM orders' : 'dispatches'}.`);
        const r = tables[table].find((x) => x.id === (args.p_po_id ?? args.p_id));
        if (!r) return no('NOT_FOUND', `${po ? 'Purchase order' : rmo ? 'RM order' : 'Dispatch'} not found.`);
        const st = r.status ?? 'draft'; const p = args.p ?? {};
        if (name === 'edit_rm_order' && st !== 'draft') return no('BAD_STATE', 'Only a draft RM order can be edited.');
        if (name === 'cancel_rm_order' && (!['draft', 'ordered'].includes(st) || tables.rm_lots.some((l) => l.rm_order_id === r.id))) return no('BAD_STATE', 'Only a draft or ordered RM order with nothing received can be cancelled.');
        if (name === 'save_dispatch_details' && !['draft', 'dispatched'].includes(st)) return no('FROZEN', 'A frozen or cancelled dispatch is read-only.');
        if (name === 'delete_draft_dispatch' && st !== 'draft') return no('BAD_STATE', 'Only a draft dispatch can be deleted; reverse a dispatched one instead.');
        const sup = tables.suppliers.find((x) => x.id === args.p_supplier_id);
        if (name === 'edit_rm_order' && !sup) return no('NO_SUPPLIER', 'Supplier not found.');
        if (args.p_version !== undefined && args.p_version !== r.version) return err('stale_row', '40001');
        if (name === 'delete_draft_dispatch') { tables.dispatches = tables.dispatches.filter((x) => x !== r); tables.dispatch_lines = tables.dispatch_lines.filter((x) => x.dispatch_id !== r.id); return { data: null, error: null }; }
        if (name === 'set_po_contact') r.extra = { ...r.extra, contact: args.p_contact };
        if (name === 'attach_po_file') r.extra = { ...r.extra, file: args.p_file };
        if (name === 'cancel_rm_order') { r.status = 'cancelled'; r.extra = { ...r.extra, cancelReason: args.p_reason }; }
        if (name === 'edit_rm_order') Object.assign(r, { supplier_id: sup!.id, supplier_name: sup!.name, qty: args.p_qty, price: args.p_price, expected_date: args.p_expected_date });
        if (name === 'save_dispatch_details') Object.assign(r, { ship_to: p.shipTo || null, invoice_no: p.invoiceNo || null, invoice_date: p.invoiceDate || null, vehicle_no: p.vehicleNo || null, transporter: p.transporter || null, lr_no: p.lrNo || null,
          ...(p.documents ? { documents: p.documents } : {}), ...('channel' in p ? { extra: { ...r.extra, channel: p.channel } } : {}) });
        r.version = (r.version ?? 1) + 1; return { data: null, error: null };
      }
      if (name === 'my_session') return { data: pub(me), error: null };
      if (name === 'can') return { data: can(me, args.p_area), error: null };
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
        if (!/^\d{4}$/.test(args.p_new_pin)) return err('PIN must be exactly 4 digits', 'P0001');
        if (args.p_staff_id === me.id && pinOf(me.id) !== args.p_current_pin) return err('Current PIN is incorrect', 'P0001');
        pins[args.p_staff_id] = args.p_new_pin; delete logins[args.p_staff_id]; return { data: null, error: null };
      }
      // Admin masters (migration 018): same refusals as the database functions.
      if (name === 'save_supplier') {
        const ref = (c: string, m: string) => err(`${c}: ${m}`, 'P0001');
        if (!['admin', 'purchase'].includes(me.role)) return ref('NOT_ALLOWED', 'Only Admin and Purchase can change vendors.');
        if (!args.p_id && me.role !== 'admin') return ref('NOT_ALLOWED', 'Only Admin can add a new vendor.');
        const p = args.p as Row; const t = (k: string) => String(p[k] ?? '').trim();
        if (!t('name')) return ref('INVALID', 'Vendor name is required.');
        if (!t('code')) return ref('INVALID', 'Code is required.');
        const key = (c: unknown) => String(c ?? '').replace(/\s/g, '').toUpperCase();
        if (tables.suppliers.some((x) => key(x.code) === key(p.code) && x.id !== args.p_id)) return ref('DUPLICATE_CODE', `A vendor with code ${t('code')} already exists.`);
        const cols = { code: t('code'), name: t('name'), contact: t('contact') || null, phone: t('phone'), email: t('email') || null, city: t('city') || null, materials: t('materials') || null,
          gst: t('gst').toUpperCase(), pan: t('pan').toUpperCase() || null, msme: t('msme') || null, terms: t('terms') || null, lead_days: p.leadDays ?? null, vendor_type: t('vendorType') || null, active: p.active ?? true };
        let id = args.p_id as string | null;
        if (!id) { id = `SUP-${String(++counters.SUP).padStart(3, '0')}`; tables.suppliers.push({ id, ...cols, extra: {}, version: 1 }); }
        else {
          const row = tables.suppliers.find((x) => x.id === id);
          if (!row) return ref('NOT_FOUND', `Vendor ${id} not found.`);
          if (row.version !== args.p_version) return err('stale_row', '40001');
          Object.assign(row, cols, { version: row.version + 1 });
        }
        const bank = { bank: t('bank') || null, account_no: t('accountNo') || null, ifsc: t('ifsc').toUpperCase() || null };
        tables.supplier_bank_details = tables.supplier_bank_details.filter((b) => b.supplier_id !== id);
        if (bank.bank || bank.account_no || bank.ifsc) tables.supplier_bank_details.push({ supplier_id: id, ...bank, version: 1 });
        return { data: id, error: null };
      }
      if (name === 'update_stage' || name === 'reorder_stages') {
        const ref = (c: string, m: string) => err(`${c}: ${m}`, 'P0001');
        if (!can(me, 'productdata')) return ref('NOT_ALLOWED', 'You do not have permission to change stages.');
        const st = tables.stages_master;
        if (name === 'reorder_stages') {
          const ids = args.p_ids as string[];
          if (ids.length !== st.length || new Set(ids).size !== st.length || !ids.every((i) => st.some((x) => x.id === i))) return ref('INVALID', 'The stage list changed while you were reordering. Reload and try again.');
          ids.forEach((i, n) => { const x = st.find((y) => y.id === i)!; if (x.sort_order !== n + 1) { x.sort_order = n + 1; x.version += 1; } });
          return { data: null, error: null };
        }
        const nm = String(args.p_name ?? '').trim();
        if (!nm) return ref('INVALID', 'Stage name is required.');
        const row = st.find((x) => x.id === args.p_id);
        if (!row) return ref('NOT_FOUND', `Stage ${args.p_id} not found.`);
        if (st.some((x) => x.id !== row.id && x.name.trim().toLowerCase() === nm.toLowerCase())) return ref('DUPLICATE_NAME', `A stage called "${nm}" already exists.`);
        if (row.version !== args.p_version) return err('stale_row', '40001');
        const old = row.name;
        Object.assign(row, { name: nm, category: args.p_category, can_qc_after: args.p_can_qc_after, version: row.version + 1 });
        if (old !== nm) staff.forEach((s) => { if (s.stages.includes(old)) s.stages = s.stages.map((x: string) => (x === old ? nm : x)); });
        return { data: null, error: null };
      }
      // Product data (migration 020): same refusals as the database functions.
      if (['create_product', 'register_drawing', 'save_bom', 'save_routing_version', 'update_routing', 'lock_routing'].includes(name)) {
        const ref = (c: string, m: string) => err(`${c}: ${m}`, 'P0001');
        const pd = can(me, 'productdata') || can(me, 'poinbox');
        const now = new Date(Date.now() + (tick++)).toISOString();
        const isFile = (f: any) => f && typeof f === 'object' && String(f.path ?? '') !== '';
        const id = (prefix: string) => { counters[prefix] = (counters[prefix] ?? 0) + 1; return `${prefix}-${String(counters[prefix]).padStart(prefix === 'PT' ? 4 : 3, '0')}`; };
        const stagesOf = (st: any): Row[] | { error: any } => {
          if (!Array.isArray(st) || !st.length) return { error: ref('INVALID', 'Add at least one stage.') };
          const out: Row[] = [];
          for (const x of st) {
            const n = String(x.stageName ?? '').trim(); if (!n) return { error: ref('INVALID', 'Every stage needs a name.') };
            const type = x.type || 'inhouse'; const v = type === 'outsourced' ? String(x.vendorId ?? '').trim() : '';
            if (type === 'outsourced' && !v) return { error: ref('NO_VENDOR', `Please select a vendor for outsourced stage: ${n}.`) };
            if (v && !tables.suppliers.some((y) => y.id === v)) return { error: ref('NO_VENDOR', `The vendor chosen for ${n} is not in Vendor management.`) };
            out.push({ stageId: x.stageId ?? '', stageName: n, type, vendorId: v, estimatedDays: Number(x.estimatedDays ?? 1), hasQCAfter: !!x.hasQCAfter });
          }
          return out;
        };
        if (name === 'create_product') {
          if (!pd) return ref('NOT_ALLOWED', 'You do not have permission to add products.');
          const p = args.p as Row; const dr = (args.p_drawing ?? {}) as Row; const code = String(p.code ?? '').trim();
          if (!code) return ref('INVALID', 'Product code is required.');
          if (!String(p.name ?? '').trim()) return ref('INVALID', 'Product name is required.');
          if (p.hsn && !/^[0-9]{4,8}$/.test(p.hsn)) return ref('INVALID', 'HSN code should be 4 to 8 digits, numbers only.');
          const ex = tables.products.find((x) => x.code_norm === normCode(code));
          if (ex) return ref('DUPLICATE_CODE', `Product code "${code}" already exists (${ex.part_no}).`);
          if (!isFile(dr.file)) return ref('NO_DRAWING', 'Drawing upload is mandatory for new products (BR-PROD-004).');
          const dt = dr.type || 'customer'; let cust = p.customerDrawingNo || null; let suru = p.suruDrawingNo || null;
          const dno = String(dr.drawingNo ?? '').trim() || (dt === 'customer' ? cust : suru) || code;
          if (dt === 'customer') cust = dno; else suru = dno;
          const pid = id('PT');
          tables.products.push(derive('products', { id: pid, part_no: code, name: p.name.trim(), material: p.material || null, type: p.type || 'single', uom: p.uom || 'Nos', weight: p.weight ?? null,
            hsn: p.hsn || null, customer_drawing_no: cust, suru_drawing_no: suru, routing_id: null, status: 'active', aliases: p.aliases ?? [], dims: p.dims ?? {}, documents: p.documents ?? [],
            history: [{ at: now, by: me.name, action: 'created' }], extra: {}, has_bom: false, has_drawing: true, version: 1 }));
          tables.drawings.push({ id: id('DWG'), item: code, order_id: null, type: dt, revision: String(dr.revision ?? '').trim() || '01', customer_ref: dt === 'customer' ? dno : null, suru_ref: dt === 'suru' ? dno : null,
            file_path: dr.file.path, extra: { status: 'current', notes: 'Uploaded with the new product', file: dr.file }, created_at: now, version: 1 });
          return { data: pid, error: null };
        }
        if (name === 'register_drawing') {
          if (!pd) return ref('NOT_ALLOWED', 'You do not have permission to register drawings.');
          const p = args.p as Row; const prod = tables.products.find((x) => x.code_norm === normCode(p.item));
          if (!prod) return ref('NO_PRODUCT', `Product ${String(p.item ?? '').trim() || '?'} is not in the product master.`);
          const t = p.type || 'customer'; const no = String(p.drawingNo ?? '').trim(); const rev = String(p.revision ?? '').trim();
          if (!no) return ref('NO_NUMBER', 'Enter the drawing number.');
          if (!rev) return ref('NO_REVISION', 'Enter the revision (e.g. A, 01).');
          if (!isFile(p.file)) return ref('NO_FILE', 'Upload the drawing file (BR-PROD-005).');
          const same = tables.drawings.filter((d) => normCode(d.item) === prod.code_norm && (d.type ?? 'customer') === t);
          if (same.some((d) => String(d.revision).toLowerCase() === rev.toLowerCase() && (t === 'customer' ? d.customer_ref : d.suru_ref) === no)) return ref('DUPLICATE_REVISION', `Revision ${rev} of ${no} is already registered.`);
          const did = id('DWG');
          same.filter((d) => d.extra?.status !== 'superseded').forEach((d) => { d.extra = { ...d.extra, status: 'superseded', supersededBy: did }; d.version += 1; });
          tables.drawings.push({ id: did, item: prod.part_no, order_id: p.orderId || null, type: t, revision: rev, customer_ref: t === 'customer' ? no : null, suru_ref: t === 'suru' ? no : null,
            file_path: p.file.path, extra: { status: 'current', notes: String(p.notes ?? '').trim(), file: p.file }, created_at: now, version: 1 });
          Object.assign(prod, t === 'customer' ? { customer_drawing_no: no } : { suru_drawing_no: no }, { has_drawing: true, version: prod.version + 1 });
          return { data: did, error: null };
        }
        if (name === 'save_bom') {
          if (!['admin', 'ppc'].includes(me.role)) return ref('NOT_ALLOWED', 'Only Admin and PPC can create or change a BOM (BR-BOM-001).');
          const prod = tables.products.find((x) => x.id === args.p_product_id); if (!prod) return ref('NOT_FOUND', 'Product not found.');
          const p = args.p as Row; const type = p.partType || 'single'; const w = p.wastagePct == null || p.wastagePct === '' ? 0 : Number(p.wastagePct);
          if (!String(p.description ?? '').trim()) return ref('NO_DESCRIPTION', 'Description is required.');
          if (w < 0 || w > 100) return ref('BAD_WASTAGE', 'Wastage must be between 0 and 100%.');
          if (p.route === 'outsourced' && !['suru', 'vendor'].includes(p.rmSupply)) return ref('NO_RM_SUPPLY', 'Select whether Suru or the vendor supplies the raw material.');
          const conv: Record<string, [string, number]> = { kg: ['m', 1], g: ['m', 0.001], gm: ['m', 0.001], gram: ['m', 0.001], grams: ['m', 0.001], ton: ['m', 1000], m: ['l', 1], meter: ['l', 1], meters: ['l', 1], mm: ['l', 0.001], cm: ['l', 0.01], ft: ['l', 0.3048], feet: ['l', 0.3048], nos: ['c', 1], pcs: ['c', 1] };
          const mats: Row[] = []; const comps: Row[] = [];
          if (type === 'single') {
            if (!(p.materials ?? []).length) return ref('NO_MATERIAL', 'Add at least one raw material to the BOM.');
            for (const m of p.materials) {
              const st = tables.rm_stock.find((x) => x.id === m.stockItemId); if (!st) return ref('NO_MATERIAL', `Raw material ${m.stockItemId} is not in RM stock.`);
              const f = String(m.unit || st.uom).toLowerCase(), t = String(st.uom).toLowerCase();
              let q: number | null = Number(m.qtyPerPiece);
              if (f !== t) { const a = conv[f], b = conv[t]; q = a && b && a[0] === b[0] ? (q * a[1]) / b[1] : null; }
              if (q === null) return ref('UNIT_MISMATCH', `${st.part_no} is stocked in ${st.uom}; "${m.unit}" can't be converted — they're different types of measurement. Enter the quantity in ${st.uom}.`);
              mats.push({ stockItemId: st.id, partNo: st.part_no, type: st.grade || st.material || st.name, shape: st.shape ?? '', size: st.size ?? '', sizeUnit: st.size_unit ?? 'mm', qtyPerPiece: Math.round(q * 10000) / 10000, unit: st.uom, enteredQty: Number(m.qtyPerPiece), enteredUnit: m.unit });
            }
          } else {
            if (!(p.components ?? []).length) return ref('NO_COMPONENT', 'Add at least one component for the assembly BOM.');
            for (const c of p.components) {
              if (normCode(c.partNo) === prod.code_norm) return ref('NO_COMPONENT', 'An assembly cannot list itself as a component.');
              if (!tables.products.some((x) => x.code_norm === normCode(c.partNo))) return ref('NO_COMPONENT', `Component ${c.partNo} is not in the Product master. Add it as a product first.`);
              comps.push({ partNo: String(c.partNo).trim(), qty: Number(c.qty) });
            }
          }
          const cols = { name: String(p.name ?? '').trim() || prod.name, description: p.description.trim(), part_type: type, base_material: p.baseMaterial || null, wastage_pct: w, rate: p.rate ?? null,
            route: p.route ? { mode: p.route } : [], vendor: p.route === 'outsourced' ? p.vendorId || null : null, rm_supply: p.route === 'outsourced' ? p.rmSupply : null,
            dimensions: { text: p.dimensions ?? '', finished: p.finished ?? {} }, materials: mats, components: comps, consumables: p.consumables ?? [] };
          const cur = tables.bom_entries.find((b) => b.code_norm === prod.code_norm);
          if (!cur) {
            const bid = id('BOM');
            tables.bom_entries.push(derive('bom_entries', { id: bid, part_no: prod.part_no, ...cols, revision: 'REV.01', revision_history: [], extra: {}, version: 1 }));
            prod.has_bom = true; prod.version += 1;
            return { data: bid, error: null };
          }
          if (args.p_version == null) return ref('INVALID', 'version is required (the one you loaded).');
          if (cur.extra?.lockedByOrder && !args.p_confirm_new_revision) return ref('BOM_LOCKED', `This BOM is locked — it is already in use by order ${cur.extra.lockedByOrder} in production (BR-BOM-009/010). Saving creates a new revision; orders already in production are not changed. Continue and create a new revision?`);
          if (cur.version !== args.p_version) return err('stale_row', '40001');
          const n = (parseInt(String(cur.revision ?? 'REV.01').replace(/\D/g, ''), 10) || 1) + 1;
          const snap = { revision: cur.revision ?? 'REV.01', savedAt: now, savedBy: me.name, partType: cur.part_type, materials: cur.materials, components: cur.components, consumables: cur.consumables, wastagePct: cur.wastage_pct, rate: cur.rate, route: cur.route, lockedByOrder: cur.extra?.lockedByOrder ?? null };
          Object.assign(cur, cols, { revision: `REV.${String(n).padStart(2, '0')}`, revision_history: [...(cur.revision_history ?? []), snap], extra: { ...(cur.extra ?? {}), lockedByOrder: null, lockedAt: null }, version: cur.version + 1 });
          derive('bom_entries', cur);
          return { data: cur.id, error: null };
        }
        if (!pd) return ref('NOT_ALLOWED', 'You do not have permission to change routings.');
        if (name === 'save_routing_version') {
          const prod = tables.products.find((x) => x.id === args.p_product_id); if (!prod) return ref('NOT_FOUND', 'Product not found.');
          const st = stagesOf(args.p_stages); if ('error' in st) return st.error;
          const all = tables.routings.filter((r) => r.code_norm === prod.code_norm);
          all.filter((r) => r.status === 'active').forEach((r) => { r.status = r.locked_at ? 'locked' : 'superseded'; r.version += 1; });
          const rid = id('RTG');
          tables.routings.push(derive('routings', { id: rid, product_code: prod.part_no, product_name: prod.name, route_version: all.reduce((m, r) => Math.max(m, r.route_version), 0) + 1, status: 'active', stages: st, notes: String(args.p_notes ?? '').trim() || null, locked_at: null, locked_by: null, extra: {}, version: 1 }));
          prod.routing_id = rid; prod.version += 1;
          return { data: rid, error: null };
        }
        const r = tables.routings.find((x) => x.id === args.p_id); if (!r) return ref('NOT_FOUND', 'Routing not found.');
        if (name === 'update_routing') {
          if (r.locked_at || r.status === 'locked') return ref('LOCKED', 'This routing is locked and cannot be edited — create a new version instead.');
          if (r.status !== 'active') return ref('LOCKED', 'This routing version has been superseded — edit the active version.');
          const st = stagesOf(args.p_stages); if ('error' in st) return st.error;
          if (r.version !== args.p_version) return err('stale_row', '40001');
          Object.assign(r, { stages: st, notes: String(args.p_notes ?? '').trim() || null, version: r.version + 1 });
          return { data: null, error: null };
        }
        if (r.status !== 'active' || r.locked_at) return ref('LOCKED', 'Only the active, unlocked routing can be locked.');
        if (r.version !== args.p_version) return err('stale_row', '40001');
        Object.assign(r, { locked_at: now, locked_by: me.name, version: r.version + 1 });
        return { data: null, error: null };
      }
      // Sale Order business functions (the real rules live in the database; these mirror the refusals the API passes on).
      const line = (id: string) => tables.po_items.find((x) => x.id === id);
      const refuse = (c: string, m: string) => err(`${c}: ${m}`, 'P0001');
      // 021: PO + lines together (duplicate rule), version-checked line decisions / acceptance, first opening of a PO.
      if (name === 'create_purchase_order') {
        if (!can(me, 'poinbox')) return refuse('NOT_ALLOWED', 'Only Sale Order roles (Admin, PPC, Production Manager) can add POs.');
        const p = args.p as Row; const no = String(p.poNo ?? '').trim(); const src = p.source ?? 'manual';
        if (!no || !p.customerId || !p.dueDate) return refuse('INVALID', 'Select customer, enter PO number and due date.');
        const cust = tables.customers.find((c) => c.id === p.customerId);
        if (!cust) return refuse('INVALID', 'Customer not found.');
        if (!cust.active) return refuse('INVALID', `${cust.name} is inactive — activate the customer first.`);
        const poDate = p.poDate || '2026-12-13';
        if (p.dueDate < poDate) return refuse('INVALID', 'Due date cannot be before the PO date.');
        const lines = (p.lines ?? []) as Row[];
        if (!lines.length) return refuse('INVALID', 'Add at least one line item.');
        const dupOf = tables.purchase_orders.filter((x) => normCode(x.po_no) === normCode(no) && x.customer_id === cust.id && !x.is_re_received)
          .find((x) => { const its = tables.po_items.filter((i) => i.po_id === x.id); return !its.length || its.some((i) => i.status !== 'discarded'); });
        if (dupOf && src === 'manual') return refuse('DUPLICATE_PO', `PO ${no} already exists for ${cust.name}. If this is an updated/resent version, upload it as a PDF instead — that goes to the Re-received section for review.`);
        const lno = (l: Row, i: number) => (l.lineNo ? Number(l.lineNo) : (i + 1) * 10);
        const missing = lines.map((l, i) => (String(l.itemCode ?? '').trim() ? null : lno(l, i))).filter((x) => x != null);
        if (missing.length) return refuse('INVALID', `Item code is required for line item${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.`);
        const codes = new Set<string>();
        for (const [i, l] of lines.entries()) {
          if (!(Number(l.qty) > 0)) return refuse('INVALID', `Quantity must be more than 0 for line item ${lno(l, i)}.`);
          if (codes.has(normCode(l.itemCode))) return refuse('INVALID', `Item ${String(l.itemCode).trim()} appears twice on this PO — combine the quantities into one line.`);
          codes.add(normCode(l.itemCode));
        }
        counters.PO = (counters.PO ?? 1) + 1; const pid = `PO-${String(counters.PO).padStart(4, '0')}`;
        const c = p.contact ?? {};
        tables.purchase_orders.push(derive('purchase_orders', { id: pid, po_no: no, customer_id: cust.id, customer_name: cust.name, po_date: poDate, due_date: p.dueDate, plant_no: p.plantNo || null,
          source: src, status: 'open', is_re_received: !!dupOf, re_received_from_id: dupOf?.id ?? null, extra: { contact: c.name || c.phone || c.email ? { name: c.name ?? '', phone: c.phone ?? '', email: c.email ?? '' } : null }, version: 1 }));
        lines.forEach((l, i) => {
          counters.POI = (counters.POI ?? 2) + 1; const price = l.price == null || l.price === '' ? null : Number(l.price);
          tables.po_items.push(derive('po_items', { id: `POI-${String(counters.POI).padStart(4, '0')}`, po_id: pid, line_no: lno(l, i), item_code: String(l.itemCode).trim(), description: l.description || null, material: l.material || null,
            qty: Number(l.qty), unit: l.unit || 'Nos', value: price == null ? null : Math.round(price * Number(l.qty) * 100) / 100, delivery_date: l.deliveryDate || p.dueDate, status: 'pending', qty_dispatched: 0, order_id: null,
            extra: { price: price ?? 0, drawingRef: l.drawingRef ?? '', partialDispatch: !!l.partialDispatch }, version: 1 }));
        });
        log(null, 'PO inbox', dupOf ? 'po_re_received' : 'po_added', `PO ${no}`);
        return { data: pid, error: null };
      }
      if (name === 'mark_po_viewed') {
        if (!can(me, 'poinbox')) return refuse('NOT_ALLOWED', 'Only Sale Order roles can open POs.');
        const po = tables.purchase_orders.find((x) => x.id === args.p_po_id);
        if (po && !po.extra?.viewedAt) { po.extra = { ...po.extra, viewedAt: '2026-12-13T06:00:00Z', viewedBy: me.name }; po.version += 1; }
        return { data: null, error: null };
      }
      if (name === 'decide_po_line' || name === 'accept_po_line_checked') {
        if (!can(me, 'poinbox')) return refuse('NOT_ALLOWED', 'Only Sale Order roles can change PO lines.');
        if (name === 'decide_po_line' && args.p_action === 'discard' && !String(args.p_text ?? '').trim()) return refuse('NO_REASON', 'Enter the reason for discarding.');
        const it = line(args.p_po_item_id); if (!it) return refuse('NOT_FOUND', 'PO line not found.');
        if (args.p_version != null && args.p_version !== it.version) return err('stale_row: po_items was changed by someone else', '40001');
        const bump = (r: { data: unknown; error: unknown }) => { if (!r.error) it.version += 1; return r; };
        if (name === 'decide_po_line') {
          const fn = { discuss: 'discuss_po_line', discard: 'discard_po_line', restore: 'restore_po_line' }[args.p_action as string];
          if (!fn) return refuse('INVALID', 'Unknown PO line action.');
          return bump(await rpc(fn, { p_po_item_id: it.id, p_note: args.p_text, p_reason: args.p_text }));
        }
        const before = { ...it.extra };
        if (String(args.p_fg_override_reason ?? '').trim()) it.extra = { ...it.extra, fg_override_reason: String(args.p_fg_override_reason).trim() };
        const r = await rpc('accept_po_line', { ...args, p_po_item_id: it.id });
        if (r.error) { it.extra = before; return r; }   // all or nothing: the override reason does not stay behind
        return bump(r);
      }
      if (['accept_po_line', 'discuss_po_line', 'discard_po_line', 'restore_po_line', 'set_fg_override'].includes(name)) {
        if (!can(me, 'poinbox')) return refuse('NOT_ALLOWED', 'Only Sale Order roles can do this.');
        const it = line(args.p_po_item_id); if (!it) return refuse('NOT_FOUND', 'PO line not found.');
        if (name === 'restore_po_line') { if (it.status !== 'discarded') return refuse('BAD_STATE', 'Only a discarded line can be restored.'); it.status = 'pending'; const { discardReason: _r, discardedAt: _a, discardedBy: _b, ...rest } = it.extra ?? {}; it.extra = rest; return { data: null, error: null }; }
        if (!['pending', 'discussing'].includes(it.status)) return refuse('BAD_STATE', `This PO line is already ${it.status}.`);
        if (name === 'set_fg_override') { it.extra = { ...it.extra, fg_override_reason: args.p_reason }; return { data: null, error: null }; }
        if (name === 'discuss_po_line') { if (it.status !== 'pending') return refuse('BAD_STATE', 'Only a pending line can go to discussion.'); it.status = 'discussing'; it.extra = { ...it.extra, discussion: args.p_note }; return { data: null, error: null }; }
        if (name === 'discard_po_line') { it.status = 'discarded'; it.extra = { ...it.extra, discardReason: args.p_reason, discardedAt: '2026-12-10', discardedBy: me.name }; return { data: null, error: null }; }
        const free = views_fg().filter((b) => b.code_norm === it.code_norm).reduce((n, b) => n + b.available, 0);
        const fgq = Number(args.p_fg_qty ?? 0);
        if (fgq > free) return refuse('FG_SHORT', `Only ${free} available in finished goods for ${it.item_code}.`);
        if (fgq < Math.min(free, it.qty) && !it.extra?.fg_override_reason) return refuse('FG_OVERRIDE_REASON', `${Math.min(free, it.qty)} are free in finished goods. Record a reason (FG override) to manufacture instead of using them.`);
        if (args.p_type === 'inhouse' && fgq < it.qty && !(args.p_stages ?? []).length && !(args.p_components ?? []).length) return refuse('NO_STAGES', 'Select at least one manufacturing stage.');
        if (args.p_type === 'outsourced' && !args.p_vendor_id) return refuse('NO_VENDOR', 'Select a vendor.');
        if (args.p_type === 'outsourced' && !args.p_return_date) return refuse('NO_RETURN_DATE', 'Enter expected return date.');
        if (args.p_type === 'outsourced' && !['suru', 'vendor'].includes(args.p_rm_supply)) return refuse('NO_RM_SUPPLY', 'Select whether Suru or the vendor supplies the raw material.');
        const oid = `ORD-${String(++counters.ORD).padStart(5, '0')}`;
        const po = tables.purchase_orders.find((x) => x.id === it.po_id) ?? {};
        tables.orders.push({ id: oid, process_order_id: `${po.po_no}-${it.line_no}`, po_id: it.po_id, po_item_id: it.id, po_no: po.po_no, customer: po.customer_name, customer_item_no: it.item_code,
          description: it.description, part_type: (args.p_components ?? []).length ? 'assembly' : 'single', assembly_components: args.p_components ?? [], qty: it.qty, unit: it.unit, fg_qty: fgq, mfg_qty: it.qty - fgq, mfg_type: args.p_type, vendor: null, rm_supply: args.p_rm_supply ?? null,
          batch_id: `B-${oid}`, delivery_date: it.delivery_date, due_date: po.due_date, express: !!args.p_express, prod_started: false, qty_dispatched: 0, waiting_on_rm: false,
          linked_from_order: null, status: fgq >= it.qty ? 'ready_for_dispatch' : 'accepted', extra: fgq > 0 ? { fg_from_stock: fgq } : {}, fg_qty_released: 0, created_at: new Date().toISOString(), version: 1 });
        const mfg = it.qty - fgq;
        if (mfg > 0) {
          const st = args.p_type === 'outsourced' ? [{ stage_name: 'Outsourced', type: 'outsourced', vendor_id: args.p_vendor_id, qc_after: true }] : (args.p_stages ?? []);
          st.forEach((x: Row, i: number) => tables.order_stages.push({ id: `OST-${String(tables.order_stages.length + 1).padStart(5, '0')}`, order_id: oid, seq: i + 1, stage_id: x.stage_id ?? null, stage_name: x.stage_name,
            type: x.type ?? 'inhouse', vendor_id: x.vendor_id ?? null, vendor_name: x.vendor_id ? tables.suppliers.find((v) => v.id === x.vendor_id)?.name : null, status: 'Pending',
            qc_after: !!x.qc_after || x.type === 'outsourced', qc_status: null, qty_in: i === 0 ? mfg : 0, qty_good: 0, qty_rejected: 0, qty_rework: 0, started_at: null, finished_at: null,
            sent_on: null, expected_return: x.expected_return ?? args.p_return_date ?? null, returned_on: null, notes: null, assigned_staff_id: null, version: 1 }));
        }
        if (fgq > 0) fgMv(fgItemFor(it.item_code), 'allocate', fgq, oid, 'Reserved at PO acceptance');
        log(oid, null, 'accepted', `${it.item_code} × ${it.qty}`);
        it.status = 'accepted'; it.order_id = oid; return { data: oid, error: null };
      }
      // Production business functions (simplified mirror of migration 016).
      const order = (id: string) => tables.orders.find((x) => x.id === id);
      const stage = (id: string) => tables.order_stages.find((x) => x.id === id);
      const planner = ['admin', 'prodmgr', 'ppc'].includes(me.role);
      const mineStage = (st: Row) => planner || (st.type === 'inhouse' && (me.stages ?? []).includes(st.stage_name));
      // 023: version-checked stage actions + operator + planners' queue order. The wrapped 016 functions below apply the rules;
      // every stage row the step changed gets a new version, as the database's version trigger does.
      if (['start_stage_checked', 'complete_stage_checked', 'send_outsourced_checked', 'receive_outsourced_checked'].includes(name)) {
        const st = stage(args.p_stage_id); if (!st) return refuse('NOT_FOUND', 'Stage not found.');
        if (args.p_version != null && args.p_version !== (st.version ?? 1)) return err('stale_row: order_stages was changed by someone else', '40001');
        let op: Row | undefined;
        if (name === 'start_stage_checked' && args.p_operator_id && (args.p_operator_id !== me.id || me.role !== 'staff')) {
          if (!planner) return refuse('NOT_ALLOWED', 'You can only record your own work.');
          op = staff.find((x) => x.id === args.p_operator_id && x.active && x.role === 'staff');
          if (!op) return refuse('BAD_OPERATOR', 'Select an operator from the production staff.');
          if (!(op.stages ?? []).includes(st.stage_name) && staff.some((x) => x.active && x.role === 'staff' && (x.stages ?? []).includes(st.stage_name))) return refuse('BAD_OPERATOR', `${op.name} is not assigned to ${st.stage_name}.`);
        }
        const before = new Map(tables.order_stages.filter((x) => x.order_id === st.order_id).map((x) => [x.id, JSON.stringify(x)]));
        const inner = name.replace('_checked', '');
        const r = await rpc(inner, inner === 'start_stage' ? { p_stage_id: st.id } : inner === 'complete_stage'
          ? { p_stage_id: st.id, p_good: args.p_good, p_rejected: args.p_rejected, p_rework: args.p_rework, p_reason: args.p_reason, p_notes: args.p_notes }
          : inner === 'send_outsourced' ? { p_stage_id: st.id, p_challan_no: args.p_challan_no, p_expected_return: args.p_expected_return, p_notes: args.p_notes }
            : { p_stage_id: st.id, p_qty: args.p_qty, p_return_challan: args.p_return_challan, p_notes: args.p_notes });
        if (r.error) return r;
        if (name === 'start_stage_checked') { st.assigned_staff_id = op?.id ?? (me.role === 'staff' ? me.id : null); if (op) log(st.order_id, st.stage_name, 'operator', op.name); }
        tables.order_stages.filter((x) => before.has(x.id) && before.get(x.id) !== JSON.stringify(x)).forEach((x) => { x.version = (x.version ?? 1) + 1; });
        return { data: null, error: null };
      }
      if (name === 'set_queue_priority') {
        if (!planner) return refuse('NOT_ALLOWED', 'Only Admin, Production Manager or PPC can change the queue order.');
        const ids: string[] = args.p_order_ids ?? [];
        if (!ids.length) return refuse('INVALID', 'Nothing to order.');
        if (new Set(ids).size !== ids.length) return refuse('INVALID', 'An order is listed twice.');
        if (ids.some((i) => !order(i))) return refuse('NOT_FOUND', 'One of these orders no longer exists. Reload the queue.');
        tables.orders.forEach((o) => { const at = ids.indexOf(o.id); if (at < 0 && o.extra?.queue_rank != null) { const { queue_rank: _q, ...rest } = o.extra; o.extra = rest; o.version += 1; } else if (at >= 0 && o.extra?.queue_rank !== at + 1) { o.extra = { ...o.extra, queue_rank: at + 1 }; o.version += 1; } });
        log(null, 'Production queue', 'queue_reordered', ids.slice(0, 5).join(', '));
        return { data: null, error: null };
      }
      if (name === 'codes_without_bom') return { data: ((args.p_codes ?? []) as string[]).filter((c) => !bomOf(c)), error: null };
      if (name === 'start_production') {
        const o = order(args.p_order_id); if (!o) return refuse('NOT_FOUND', 'Order not found.');
        if (!planner && !can(me, 'prodqueue')) return refuse('NOT_ALLOWED', 'Only production roles can start production.');
        if (o.extra.rm_issued) return refuse('ALREADY_STARTED', 'Raw material has already been issued for this order.');
        if (o.waiting_on_rm) return refuse('WAITING_ON_RM', `Order ${o.id} is waiting for raw material. Procurement must confirm the RM first (BR-MFG-016 / BR-PROC-007).`);
        if (needsBom(o) && !bomOf(o.customer_item_no)) return refuse('NO_BOM', `No bill of material for ${o.customer_item_no}. Production cannot start until PPC adds the BOM (Product data).`);
        const short = o.extra.sim_short as number | undefined;
        if (short && args.p_mode === 'normal') return refuse('RM_SHORTFALL', `Raw material supports only ${o.mfg_qty - short} of ${o.mfg_qty}. Choose Hold, Start partial or Override.`);
        if (short && args.p_mode === 'hold') { o.extra = { ...o.extra, held_from: o.status, hold_reason: args.p_reason }; o.status = 'on_hold'; return { data: { mode: 'hold' }, error: null }; }
        let linked = null;
        if (short && args.p_mode === 'partial') {
          linked = `ORD-${String(++counters.ORD).padStart(5, '0')}`;
          tables.orders.push({ ...structuredClone(o), id: linked, qty: short, mfg_qty: short, fg_qty: 0, status: 'awaiting_rm', waiting_on_rm: true, linked_from_order: o.id, extra: {} });
          tables.order_stages.filter((x) => x.order_id === o.id).forEach((x) => tables.order_stages.push({ ...structuredClone(x), id: `${x.id}-${linked}`, order_id: linked, status: 'Pending', qty_in: x.seq === 1 ? short : 0, version: 1 }));
          o.mfg_qty -= short; const first = tables.order_stages.find((x) => x.order_id === o.id && x.seq === 1); if (first) first.qty_in = o.mfg_qty;
        }
        o.extra = { ...o.extra, rm_issued: true, rm_issue_mode: args.p_mode }; o.prod_started = true; log(o.id, 'Production start', 'rm_issued', args.p_mode);
        return { data: { mode: args.p_mode, linked_order: linked }, error: null };
      }
      if (name === 'start_stage' || name === 'complete_stage') {
        const st = stage(args.p_stage_id); if (!st) return refuse('NOT_FOUND', 'Stage not found.');
        if (!mineStage(st)) return refuse('NOT_ALLOWED', 'You can only work on the stages assigned to you.');
        if (st.type === 'outsourced') return refuse('OUTSOURCED_STAGE', 'This stage is done by a vendor.');
        const o = order(st.order_id)!;
        if (o.status === 'on_hold') return refuse('ON_HOLD', 'The order is on_hold.');
        if (name === 'start_stage') {
          if (st.status !== 'Pending') return refuse('BAD_STATE', `${st.stage_name} is already ${st.status}.`);
          if (tables.order_stages.some((x) => x.order_id === st.order_id && x.seq < st.seq && (!['Completed', 'Skipped'].includes(x.status) || x.qc_status === 'awaiting'))) return refuse('PREVIOUS_STAGE_OPEN', 'Finish the earlier stages (and their QC) first.');
          if (!o.extra.rm_issued) { const r0 = await rpc('start_production', { p_order_id: o.id, p_mode: 'normal' }); if (r0.error) return r0; }
          st.status = 'In Progress'; st.started_at = new Date().toISOString(); o.status = 'in_production'; o.prod_started = true; log(o.id, st.stage_name, 'In Progress', null);
          return { data: null, error: null };
        }
        if (st.status !== 'In Progress') return refuse('BAD_STATE', `Start ${st.stage_name} before completing it.`);
        const g = Number(args.p_good), rj = Number(args.p_rejected ?? 0), rw = Number(args.p_rework ?? 0);
        if (g + rj + rw !== st.qty_in) return refuse('QTY_MISMATCH', `Good + rejected + rework must equal the ${st.qty_in} that reached this stage.`);
        if (rj > 0 && !args.p_reason) return refuse('NO_REASON', 'Enter the reason for the rejected quantity.');
        Object.assign(st, { status: 'Completed', qty_good: g, qty_rejected: rj, qty_rework: rw, finished_at: new Date().toISOString(), qc_status: st.qc_after ? 'awaiting' : st.qc_status });
        if (rw > 0) o.extra = { ...o.extra, pending_rework: Number(o.extra.pending_rework ?? 0) + rw };
        if (!st.qc_after) advance(o, st.seq, g);
        log(o.id, st.stage_name, 'Completed', `good ${g}, rejected ${rj}, rework ${rw}`);
        return { data: null, error: null };
      }
      if (name === 'send_outsourced' || name === 'receive_outsourced') {
        const st = stage(args.p_stage_id); if (!st) return refuse('NOT_FOUND', 'Stage not found.');
        if (name === 'send_outsourced' && !planner && !can(me, 'procurement')) return refuse('NOT_ALLOWED', 'Only planners or procurement can send work to a vendor.');
        if (name === 'receive_outsourced' && !planner && !can(me, 'inward')) return refuse('NOT_ALLOWED', 'Only stores / inward or planners can receive vendor returns.');
        if (name === 'send_outsourced') {
          if (!String(args.p_challan_no ?? '').trim()) return refuse('NO_CHALLAN', 'Enter the job-work challan number sent with the material.');
          if (!(args.p_expected_return ?? st.expected_return)) return refuse('NO_RETURN_DATE', 'Enter the expected return date.');
          if (order(st.order_id)!.status === 'on_hold') return refuse('ON_HOLD', 'The order is on hold. PPC must resume it first.');
          if (st.status !== 'Pending') return refuse('BAD_STATE', 'This stage is already sent.');
          if (tables.order_stages.some((x) => x.order_id === st.order_id && x.seq < st.seq && (!['Completed', 'Skipped'].includes(x.status) || x.qc_status === 'awaiting'))) return refuse('PREVIOUS_STAGE_OPEN', 'Finish the earlier stages (and their QC) first.');
          Object.assign(st, { status: 'In Progress', sent_on: '2026-12-10', challan_no: args.p_challan_no, expected_return: args.p_expected_return ?? st.expected_return });
          order(st.order_id)!.status = 'in_production'; return { data: null, error: null };
        }
        if (st.status !== 'In Progress') return refuse('BAD_STATE', 'This stage is not out with a vendor.');
        if (Number(args.p_qty) > st.qty_in) return refuse('QTY_MISMATCH', `Only ${st.qty_in} were sent to the vendor.`);
        Object.assign(st, { status: 'Completed', qty_good: Number(args.p_qty), returned_on: '2026-12-10', return_challan_no: args.p_return_challan, qc_status: 'awaiting' });
        return { data: null, error: null };
      }
      if (name === 'record_inspection') {
        if (!can(me, 'qc')) return refuse('NOT_ALLOWED', 'Only QC can record inspection results.');
        const p = Number(args.p_passed), f = Number(args.p_failed ?? 0);
        const qci = `QCI-${String(tables.qc_inspections.length + 1).padStart(5, '0')}`;
        const rec = (o: Row | null, extra: Row) => tables.qc_inspections.push({ id: qci, inspected_at: new Date(Date.now() + tables.qc_inspections.length).toISOString(), qty_inspected: p + f, photos: args.p_photos ?? [], qty_passed: p, qty_failed: f,
          result: f === 0 ? 'pass' : p === 0 ? 'fail' : 'partial', failure_reason: args.p_reason, notes: args.p_notes, inspector_id: me.id, order_id: o?.id ?? null, extra: { disposition: f > 0 ? args.p_disposition : null }, ...extra });
        const fail = (o: Row) => { if (f > 0 && args.p_disposition === 'rework') o.extra = { ...o.extra, pending_rework: Number(o.extra.pending_rework ?? 0) + f }; if (f > 0 && args.p_disposition !== 'rework') tables.rejected_items.push({ order_id: o.id, qty: f, reason: args.p_reason }); };
        if (['stage', 'outsourced_return'].includes(args.p_checkpoint)) {
          const st = stage(args.p_subject_id); if (!st) return refuse('NOT_FOUND', 'Stage not found.');
          if (st.qc_status !== 'awaiting') return refuse('BAD_STATE', 'This stage is not waiting for QC.');
          if (p + f !== Number(st.qty_good)) return refuse('QTY_MISMATCH', `Passed + failed must equal the ${st.qty_good} sent for inspection.`);
          const o = order(st.order_id)!; rec(o, { subject_type: 'order_stage', order_stage_id: st.id, checkpoint: `After ${st.stage_name}` });
          st.qc_status = f === 0 ? 'passed' : p === 0 ? 'failed' : 'partial'; fail(o); advance(o, st.seq, p); return { data: qci, error: null };
        }
        if (args.p_checkpoint === 'final') {
          const o = order(args.p_subject_id); if (!o) return refuse('NOT_FOUND', 'Order not found.');
          if (o.status !== 'awaiting_final_qc') return refuse('BAD_STATE', 'This order is not waiting for final inspection.');
          rec(o, { subject_type: 'final', checkpoint: 'Final inspection' }); fail(o);
          o.status = 'ready_for_dispatch'; o.fg_qty = Number(o.fg_qty) + p; o.fg_qty_released = Number(o.fg_qty_released ?? 0) + p;
          if (p > 0) { const fi = fgItemFor(o.customer_item_no); fgMv(fi, 'production_in', p, o.id, 'Final inspection passed'); fgMv(fi, 'allocate', p, o.id, 'Reserved for its order'); }
          return { data: qci, error: null };
        }
        if (args.p_checkpoint === 'fg_release') {
          const o = order(args.p_subject_id); if (!o) return refuse('NOT_FOUND', 'Order not found.');
          const open = Number(o.extra.fg_from_stock ?? 0) - Number(o.extra.fg_stock_released ?? 0);
          if (open <= 0) return refuse('NOTHING_TO_RELEASE', 'No stock FG on this order is waiting for final inspection.');
          if (p + f > open) return refuse('QTY_MISMATCH', `Passed + failed must be between 1 and the ${open} stock FG waiting.`);
          rec(o, { subject_type: 'final', checkpoint: 'Final inspection — FG from stock' });
          o.fg_qty_released = Number(o.fg_qty_released ?? 0) + p; o.extra = { ...o.extra, fg_stock_released: Number(o.extra.fg_stock_released ?? 0) + p + f };
          return { data: qci, error: null };
        }
        if (args.p_checkpoint === 'rm_lot') {
          const l = tables.rm_lots.find((x) => x.id === args.p_subject_id); if (!l) return refuse('NOT_FOUND', 'GRN lot not found.');
          if (p + f !== Number(l.qty_received)) return refuse('QTY_MISMATCH', `Accepted + rejected must equal the ${l.qty_received} received.`);
          if (p > 0 && l.status === 'tc_pending') return refuse('TC_PENDING', 'The test certificate is still pending: material cannot be accepted yet.');
          rec(null, { subject_type: 'rm_lot', rm_lot_id: l.id, checkpoint: 'Inward inspection' }); l.status = f === 0 ? 'passed' : p === 0 ? 'failed' : 'partial'; l.qty_accepted = p; l.qty_rejected = f;
          if (p > 0) mv(l.rm_stock_id, l.id, 'receipt', p, null, 'Passed inward inspection');
          return { data: qci, error: null };
        }
        return refuse('INVALID', 'Unknown inspection checkpoint.');
      }
      if (name === 'decide_rework') {
        if (!can(me, 'qc') && !planner) return refuse('NOT_ALLOWED', 'Only QC or PPC can decide on rework.');
        const o = order(args.p_order_id); if (!o) return refuse('NOT_FOUND', 'Order not found.');
        const pend = Number(o.extra.pending_rework ?? 0);
        if (Number(args.p_qty) > pend) return refuse('QTY_MISMATCH', `Only ${pend} are waiting for a rework decision.`);
        o.extra = { ...o.extra, pending_rework: pend - Number(args.p_qty) };
        if (args.p_action === 'scrap') return { data: null, error: null };
        const nid = `ORD-${String(++counters.ORD).padStart(5, '0')}`;
        tables.orders.push({ ...structuredClone(o), id: nid, qty: Number(args.p_qty), mfg_qty: Number(args.p_qty), fg_qty: 0, status: 'accepted', linked_from_order: o.id, extra: { kind: 'rework', rm_issued: false } });
        (args.p_stages ?? []).forEach((x: Row, i: number) => tables.order_stages.push({ id: `OST-R${i}${nid}`, order_id: nid, seq: i + 1, stage_name: x.stage_name, type: x.type ?? 'inhouse', status: 'Pending', qc_after: !!x.qc_after, qc_status: null, qty_in: i === 0 ? Number(args.p_qty) : 0, qty_good: 0, qty_rejected: 0, qty_rework: 0 }));
        return { data: nid, error: null };
      }
      // Raw material business functions (simplified mirror of 014/016).
      const onHand = (stk: string, lot?: string | null) => tables.rm_movements.filter((m) => m.rm_stock_id === stk && (!lot || m.rm_lot_id === lot)).reduce((n, m) => n + Number(m.qty), 0);
      const rmRole = can(me, 'rminv') || can(me, 'prodqueue');
      if (name === 'adjust_rm_stock') {
        if (!can(me, 'rminv')) return refuse('NOT_ALLOWED', 'Only stores or planners can correct RM stock.');
        if (onHand(args.p_rm_stock_id) + Number(args.p_qty) < 0) return refuse('NEGATIVE_STOCK', `Only ${onHand(args.p_rm_stock_id)} in stock; it cannot go below zero.`);
        mv(args.p_rm_stock_id, args.p_lot_id, args.p_scrap ? 'scrap' : Number(args.p_qty) > 0 && args.p_reason === 'Opening stock' ? 'opening' : 'adjustment', Number(args.p_qty), null, args.p_reason); return { data: null, error: null };
      }
      if (name === 'issue_rm_to_order' || name === 'return_rm') {
        if (!rmRole) return refuse('NOT_ALLOWED', 'You cannot move raw material.');
        if (!order(args.p_order_id)) return refuse('NOT_FOUND', 'Open order not found.');
        const q = Number(args.p_qty);
        if (name === 'issue_rm_to_order') { if (onHand(args.p_rm_stock_id) < q) return refuse('RM_SHORT', `Only ${onHand(args.p_rm_stock_id)} in stock.`); mv(args.p_rm_stock_id, args.p_lot_id, 'issue', -q, args.p_order_id, 'Issued to order'); }
        else { const net = -tables.rm_movements.filter((m) => m.rm_stock_id === args.p_rm_stock_id && m.order_id === args.p_order_id).reduce((n, m) => n + Number(m.qty), 0); if (q > net) return refuse('RETURN_TOO_MUCH', `Only ${net} of this material is with order ${args.p_order_id}.`); mv(args.p_rm_stock_id, null, 'return', q, args.p_order_id, args.p_reason ?? 'Returned'); }
        return { data: null, error: null };
      }
      if (name === 'raise_rm_order') {
        const stk = tables.rm_stock.find((x) => x.id === args.p_rm_stock_id); if (!stk) return refuse('NOT_FOUND', 'RM item not found.');
        const sup = args.p_supplier_id ? tables.suppliers.find((x) => x.id === args.p_supplier_id) : null;
        const id = `RM-${String(++counters.RM).padStart(4, '0')}`;
        tables.rm_orders.push({ id, supplier_id: sup?.id ?? null, supplier_name: sup?.name ?? null, part_no: stk.part_no, material: stk.material, grade: stk.grade, size: stk.size, qty: Number(args.p_qty), unit: stk.uom, expected_date: args.p_expected_date, status: 'draft', linked_order: args.p_linked_order, extra: { note: args.p_note, suggested_supplier_id: 'SUP-001' }, created_at: new Date(Date.now() + counters.RM).toISOString(), version: 1 });
        return { data: id, error: null };
      }
      if (name === 'place_rm_order') {
        if (!can(me, 'procurement')) return refuse('NOT_ALLOWED', 'Only procurement roles can place RM orders.');
        const r = tables.rm_orders.find((x) => x.id === args.p_rm_order_id); if (!r) return refuse('NOT_FOUND', 'RM order not found.');
        if (r.status !== 'draft') return refuse('BAD_STATE', 'Only a draft RM order can be placed.');
        if (!r.supplier_id) return refuse('INVALID', 'Choose a supplier and quantity first.');
        r.status = 'ordered'; r.ordered_on = '2026-12-10'; return { data: null, error: null };
      }
      if (name === 'post_grn') {
        if (!can(me, 'inward')) return refuse('NOT_ALLOWED', 'Only stores / inward can post a GRN.');
        const r = args.p_rm_order_id ? tables.rm_orders.find((x) => x.id === args.p_rm_order_id) : null;
        if (args.p_rm_order_id && (!r || !['ordered', 'partially_received'].includes(r.status))) return refuse('BAD_STATE', `RM order ${args.p_rm_order_id} is ${r?.status ?? 'missing'}.`);
        const id = `LOT-${String(++counters.LOT).padStart(5, '0')}`;
        tables.rm_lots.push({ id, rm_stock_id: args.p_rm_stock_id, rm_order_id: args.p_rm_order_id, supplier_id: r?.supplier_id ?? null, grn_ref: args.p_grn_ref, heat_no: args.p_heat_no, tc_status: args.p_tc_status, received_on: '2026-12-10', qty_received: Number(args.p_qty), qty_accepted: 0, qty_rejected: 0, unit: args.p_unit, status: args.p_tc_status === 'pending' ? 'tc_pending' : 'awaiting_inspection', created_at: new Date(Date.now() + counters.LOT).toISOString() });
        if (r) { const got = tables.rm_lots.filter((l) => l.rm_order_id === r.id).reduce((n, l) => n + l.qty_received, 0); r.status = got >= r.qty ? 'received' : 'partially_received'; }
        return { data: id, error: null };
      }
      if (name === 'record_tc') {
        const l = tables.rm_lots.find((x) => x.id === args.p_lot_id); if (!l) return refuse('NOT_FOUND', 'GRN lot not found.');
        if (l.status !== 'tc_pending') return refuse('BAD_STATE', 'This lot is not waiting for a test certificate.');
        l.status = 'awaiting_inspection'; l.tc_status = 'received'; return { data: null, error: null };
      }
      if (name === 'confirm_rm_for_waiting_order') {
        const o = order(args.p_order_id); if (!o) return refuse('NOT_FOUND', 'Order not found.');
        if (!o.waiting_on_rm) return refuse('BAD_STATE', 'This order is not waiting for raw material.');
        if (o.extra.sim_still_short) return refuse('RM_STILL_SHORT', 'Still short: 5 kg of SS316 round 40. Wait for the GRN to pass inspection.');
        o.waiting_on_rm = false; o.status = 'accepted'; return { data: null, error: null };
      }
      // FG and dispatch business functions (simplified mirror of 016).
      const fgBal = (code: string) => (views_fg().find((b) => b.code_norm === normCode(code)) ?? { on_hand: 0, allocated: 0, available: 0 });
      if (name === 'add_fg') {
        if (!can(me, 'fgtools') && !can(me, 'prodqueue')) return refuse('NOT_ALLOWED', 'You cannot take finished goods into stock.');
        const fi = fgItemFor(args.p_part_no);
        const id = `FGB-${String(tables.fg_batches.length + 1).padStart(5, '0')}`;
        const opening = args.p_source === 'opening';
        tables.fg_batches.push({ id, batch_no: `${args.p_part_no}-${opening ? 'FG' : 'B'}${tables.fg_batches.length + 1}`, fg_item_id: fi, part_no: args.p_part_no, source: args.p_source, order_id: args.p_order_id, heat_no: args.p_heat_no, qty_produced: Number(args.p_qty), qc_status: opening ? 'not_required' : 'pending', bin: args.p_bin, vendor_or_operator: args.p_vendor_or_operator, created_at: new Date().toISOString() });
        if (opening) fgMv(fi, 'opening', Number(args.p_qty), null, args.p_reason);
        return { data: id, error: null };
      }
      if (name === 'adjust_fg_stock') {
        if (!can(me, 'fgtools')) return refuse('NOT_ALLOWED', 'Only FG / tools roles can correct FG stock.');
        const f = tables.fg_inventory.find((x) => x.id === args.p_fg_item_id); if (!f) return refuse('NOT_FOUND', 'FG item not found.');
        const b = fgBal(f.part_no);
        if (b.on_hand + Number(args.p_qty) < 0) return refuse('NEGATIVE_STOCK', `Only ${b.on_hand} in stock; it cannot go below zero.`);
        if (b.on_hand + Number(args.p_qty) < b.allocated) return refuse('RESERVED', `${b.allocated} are reserved for orders; release them first.`);
        fgMv(f.id, args.p_scrap ? 'scrap' : 'adjustment', Number(args.p_qty), null, args.p_reason); return { data: null, error: null };
      }
      if (name === 'create_dispatch') {
        if (!['admin', 'dispatch'].includes(me.role)) return refuse('NOT_ALLOWED', 'Only the dispatch team can create dispatches.');
        let cust: string | null = null;
        for (const l of args.p_lines) {
          const o = order(l.order_id); if (!o) return refuse('NOT_FOUND', 'Order not found.');
          if (!['ready_for_dispatch', 'partially_dispatched'].includes(o.status)) return refuse('BAD_STATE', `Order ${o.id} is not ready for dispatch (${o.status}).`);
          const drafted = tables.dispatch_lines.filter((x) => x.order_id === o.id && tables.dispatches.find((d) => d.id === x.dispatch_id)?.status === 'draft').reduce((n, x) => n + x.qty, 0);
          if (Number(l.qty) + drafted > Number(o.fg_qty_released ?? 0) - Number(o.qty_dispatched)) return refuse('NOT_RELEASED', `Order ${o.id} has only ${Math.max(Number(o.fg_qty_released ?? 0) - o.qty_dispatched - drafted, 0)} passed final inspection and not yet on a shipment.`);
          const c = tables.purchase_orders.find((p) => p.id === o.po_id)?.customer_id ?? null;
          if (cust && c !== cust) return refuse('MIXED_CUSTOMERS', `One shipment goes to one customer: order ${o.id} is for another customer.`);
          cust = c;
        }
        const id = `DSP-${String(tables.dispatches.length + 1).padStart(4, '0')}`;
        const o0 = order(args.p_lines[0].order_id)!;
        tables.dispatches.push({ id, customer_id: cust, customer_name: o0.customer, ship_to: args.p_ship_to, status: 'draft', invoice_no: args.p_invoice_no, invoice_date: args.p_invoice_date, vehicle_no: args.p_vehicle_no, transporter: args.p_transporter, lr_no: args.p_lr_no, documents: [], extra: {}, created_at: new Date(Date.now() + tables.dispatches.length).toISOString(), version: 1 });
        for (const l of args.p_lines) { const o = order(l.order_id)!; tables.dispatch_lines.push({ id: `DSL-${tables.dispatch_lines.length + 1}`, dispatch_id: id, order_id: o.id, po_item_id: o.po_item_id, part_no: o.customer_item_no, description: o.description, qty: Number(l.qty), unit: o.unit }); }
        return { data: id, error: null };
      }
      if (['confirm_dispatch', 'freeze_dispatch', 'reverse_dispatch'].includes(name)) {
        if (!['admin', 'dispatch'].includes(me.role)) return refuse('NOT_ALLOWED', 'Only the dispatch team can do this.');
        const d = tables.dispatches.find((x) => x.id === args.p_dispatch_id); if (!d) return refuse('NOT_FOUND', 'Dispatch not found.');
        const lines = tables.dispatch_lines.filter((x) => x.dispatch_id === d.id);
        if (name === 'confirm_dispatch') {
          if (d.status !== 'draft') return refuse('BAD_STATE', `This dispatch is already ${d.status}.`);
          if (!d.invoice_no) return refuse('NO_INVOICE', 'Enter the invoice number before dispatching.');
          if (!(d.documents ?? []).length) return refuse('NO_DOCUMENTS', 'Upload the dispatch documents (invoice, delivery challan) before confirming the dispatch.');
          for (const l of lines) {
            const o = order(l.order_id)!; const b = fgBal(o.customer_item_no);
            if (b.on_hand < l.qty) return refuse('FG_SHORT', `Only ${b.on_hand} in finished goods for ${o.customer_item_no}.`);
          }
          for (const l of lines) {
            const o = order(l.order_id)!; const fi = fgItemFor(o.customer_item_no);
            fgMv(fi, 'dispatch_out', -l.qty, o.id, 'Dispatched', d.id); fgMv(fi, 'deallocate', -l.qty, o.id, 'Dispatched', d.id);
            o.qty_dispatched = Number(o.qty_dispatched) + l.qty; o.status = o.qty_dispatched >= o.qty ? 'dispatched' : 'partially_dispatched';
            const it = tables.po_items.find((x) => x.id === o.po_item_id); if (it) { it.qty_dispatched += l.qty; if (it.qty_dispatched >= it.qty) it.status = 'dispatched'; }
          }
          d.status = 'dispatched'; d.dispatched_on = '2026-12-10'; return { data: null, error: null };
        }
        if (name === 'freeze_dispatch') {
          if (d.status !== 'dispatched') return refuse('BAD_STATE', 'Only a dispatched shipment can be frozen.');
          if (!(d.documents ?? []).length) return refuse('NO_DOCUMENTS', 'Upload the dispatch documents before freezing.');
          d.status = 'frozen'; d.frozen_at = new Date().toISOString(); return { data: null, error: null };
        }
        if (d.status === 'frozen') return refuse('FROZEN', 'A frozen dispatch is read-only and cannot be reversed.');
        if (d.status !== 'dispatched') return refuse('BAD_STATE', 'Only a dispatched shipment can be reversed.');
        for (const l of lines) { const o = order(l.order_id)!; const fi = fgItemFor(o.customer_item_no); fgMv(fi, 'customer_return', l.qty, o.id, 'Dispatch reversed', d.id); fgMv(fi, 'allocate', l.qty, o.id, 'Dispatch reversed', d.id); o.qty_dispatched -= l.qty; o.status = o.qty_dispatched > 0 ? 'partially_dispatched' : 'ready_for_dispatch'; }
        d.status = 'cancelled'; d.extra = { reverse_reason: args.p_reason }; return { data: null, error: null };
      }
      if (['tool_issue', 'tool_return', 'record_calibration'].includes(name)) {
        if (!can(me, 'fgtools')) return refuse('NOT_ALLOWED', 'Only FG / tools roles can do this.');
        const t = tables.tools.find((x) => x.id === args.p_tool_id); if (!t) return refuse('NOT_FOUND', 'Tool not found.');
        if (name === 'record_calibration') { t.calibration = { lastOn: args.p_calibrated_on, dueOn: args.p_due_on, result: args.p_result, certificateNo: args.p_certificate_no }; tables.tool_calibrations.push({ id: `TLC-${tables.tool_calibrations.length + 1}`, tool_id: t.id, calibrated_on: args.p_calibrated_on, due_on: args.p_due_on, result: args.p_result, certificate_no: args.p_certificate_no }); return { data: 'TLC', error: null }; }
        const holder = staff.find((x) => x.id === args.p_staff_id)?.name ?? args.p_holder_name;
        const out = -tables.tool_movements.filter((m) => m.tool_id === t.id).reduce((n, m) => n + m.qty, 0);
        if (name === 'tool_issue') {
          if (t.calibration?.dueOn < '2026-12-10' || t.calibration?.result === 'failed') return refuse('CALIBRATION_DUE', `Calibration was due on ${t.calibration.dueOn}: the tool cannot be issued.`);
          if (Number(args.p_qty) > t.qty - out) return refuse('TOOL_SHORT', `Only ${t.qty - out} available.`);
          tables.tool_movements.push({ id: `TLM-${tables.tool_movements.length + 1}`, tool_id: t.id, type: 'issue', qty: -Number(args.p_qty), holder_name: holder, staff_id: args.p_staff_id, note: args.p_note, moved_at: new Date().toISOString() });
        } else {
          const held = -tables.tool_movements.filter((m) => m.tool_id === t.id && m.holder_name === holder).reduce((n, m) => n + m.qty, 0);
          if (Number(args.p_qty) > held) return refuse('RETURN_TOO_MUCH', `${holder} holds only ${held}.`);
          tables.tool_movements.push({ id: `TLM-${tables.tool_movements.length + 1}`, tool_id: t.id, type: 'return', qty: Number(args.p_qty), holder_name: holder, staff_id: args.p_staff_id, note: args.p_note, moved_at: new Date(Date.now() + 1).toISOString() });
        }
        return { data: null, error: null };
      }
      if (name === 'job_work_list') {
        if (!can(me, 'procurement') && !['admin', 'ppc'].includes(me.role)) return refuse('NOT_ALLOWED', 'You cannot see job work (it shows vendor rates).');
        return { data: tables.order_stages.filter((x) => x.type === 'outsourced').map((x) => { const o = order(x.order_id)!; const v = tables.suppliers.find((y) => y.id === x.vendor_id);
          return { stageId: x.id, orderId: o.id, poNo: o.po_no, customer: o.customer, itemCode: o.customer_item_no, description: o.description, qty: x.qty_in || o.mfg_qty, unit: o.unit ?? 'Nos', batchId: o.batch_id,
            rmSupply: o.rm_supply, orderStatus: o.status, stageName: x.stage_name, seq: x.seq, status: x.status, qcStatus: x.qc_status, vendorId: x.vendor_id, vendorName: v?.name ?? x.vendor_name, vendorEmail: v?.email ?? null,
            vendorGst: v?.gst ?? null, sentOn: x.sent_on, expectedReturn: x.expected_return, returnedOn: x.returned_on, challanNo: x.challan_no ?? null, returnChallanNo: x.return_challan_no ?? null,
            qtyGood: x.qty_good, qtyRejected: x.qty_rejected, jw: x.extra?.jw ?? {}, version: 1, hsn: null, materials: [], wastagePct: 0 }; }).filter((x) => x.orderStatus !== 'cancelled'), error: null };
      }
      if (name === 'job_work_update') {
        if (!can(me, 'procurement') && !['admin', 'ppc'].includes(me.role)) return refuse('NOT_ALLOWED', 'Only Purchase, PPC or Admin can manage job work.');
        const st = tables.order_stages.find((x) => x.id === args.p_stage_id && x.type === 'outsourced'); if (!st) return refuse('NOT_FOUND', 'Job work stage not found.');
        const o = order(st.order_id)!; const d = args.p_data ?? {}; let jw = { ...(st.extra?.jw ?? {}) }; const qty = st.qty_in || o.mfg_qty;
        const a = args.p_action;
        if (a === 'rate') {
          if (!['per_piece', 'lump'].includes(d.rateType)) return refuse('INVALID', 'Choose per piece or lump sum.');
          if (!(Number(d.rate) > 0)) return refuse('INVALID', 'Enter a rate above 0.');
          if (d.vendorId && d.vendorId !== st.vendor_id) { if (st.sent_on) return refuse('BAD_STATE', 'Material is already at the vendor — the vendor cannot change now.'); const v = tables.suppliers.find((y) => y.id === d.vendorId); if (!v) return refuse('NOT_FOUND', 'Vendor not found.'); st.vendor_id = v.id; st.vendor_name = v.name; }
          jw = { ...jw, rate: Number(d.rate), rateType: d.rateType, amount: d.rateType === 'lump' ? Number(d.rate) : Math.round(Number(d.rate) * qty * 100) / 100 };
          if (jw.poNo) { jw = { ...jw, poStatus: 'generated', poRevised: true }; delete jw.sentAt; delete jw.ackAt; }
        } else if (a === 'po') { if (!jw.rate) return refuse('NO_RATE', 'Set the job work rate first.'); if (!jw.poNo) { counters.JWPO = (counters.JWPO ?? 0) + 1; jw.poNo = `JWPO-${String(counters.JWPO).padStart(3, '0')}`; jw.poDate = '2026-12-10'; } jw.poStatus = 'generated'; delete jw.poRevised; }
        else if (a === 'sent') { if (!jw.poNo) return refuse('NO_PO', 'Generate the job work PO first.'); jw = { ...jw, poStatus: 'sent', sentAt: new Date().toISOString(), sentTo: d.sentTo || null }; }
        else if (a === 'ack') { if (!jw.sentAt) return refuse('BAD_STATE', 'Send the PO to the vendor first.'); jw = { ...jw, poStatus: 'acknowledged', ackAt: new Date().toISOString() }; }
        else if (a === 'challan') { if (!jw.challanNo) { counters.JWC = (counters.JWC ?? 0) + 1; jw.challanNo = `JWC-${String(counters.JWC).padStart(3, '0')}`; jw.challanDate = '2026-12-10'; } }
        else if (a === 'invoice') { if (!jw.poNo) return refuse('NO_PO', 'Generate the job work PO before recording the invoice.'); if (!String(d.no ?? '').trim()) return refuse('INVALID', 'Enter the invoice number.'); jw.invoice = { no: String(d.no).trim(), date: d.date || null, amount: d.amount === '' || d.amount == null ? null : Number(d.amount), file: d.file ?? null, recordedBy: me.name }; }
        else return refuse('INVALID', 'Unknown job work action.');
        st.extra = { ...(st.extra ?? {}), jw }; log(o.id, st.stage_name, 'job_work_' + a, a);
        return { data: jw, error: null };
      }
      if (['allocate_fg', 'deallocate_fg'].includes(name)) {
        if (!can(me, 'poinbox') && !can(me, 'fgtools')) return refuse('NOT_ALLOWED', 'You cannot reserve finished goods.');
        if (!String(args.p_reason ?? '').trim()) return refuse('NO_REASON', 'Enter the reason.');
        const o = order(args.p_order_id); if (!o) return refuse('NOT_FOUND', 'Order not found.');
        const alloc = tables.fg_movements.filter((m) => m.order_id === o.id && ['allocate', 'deallocate'].includes(m.type)).reduce((n, m) => n + m.qty, 0);
        const qty = Number(args.p_qty);
        if (name === 'allocate_fg') {
          const need = o.qty - o.qty_dispatched - alloc; if (!(qty > 0) || qty > need) return refuse('QTY_MISMATCH', `This order needs only ${Math.max(need, 0)} more.`);
          const b = views_fg().find((x) => x.code_norm === normCode(o.customer_item_no)); if (!b || b.available < qty) return refuse('FG_SHORT', `Only ${b?.available ?? 0} free in finished goods.`);
          fgMv(b.fg_item_id, 'allocate', qty, o.id, 'Manual allocation: ' + args.p_reason); o.fg_qty = Number(o.fg_qty) + qty; o.extra = { ...o.extra, fg_from_stock: Number(o.extra?.fg_from_stock ?? 0) + qty };
        } else {
          const free = alloc - Math.max(Number(o.fg_qty_released ?? 0) - o.qty_dispatched, 0); if (!(qty > 0) || qty > free) return refuse('QTY_MISMATCH', `Only ${Math.max(free, 0)} can be released (the rest is cleared for dispatch).`);
          const fi = tables.fg_movements.filter((m) => m.order_id === o.id && m.type === 'allocate').pop()!.fg_item_id;
          fgMv(fi, 'deallocate', -qty, o.id, 'Released: ' + args.p_reason); o.fg_qty = Math.max(Number(o.fg_qty) - qty, 0); o.extra = { ...o.extra, fg_from_stock: Math.max(Number(o.extra?.fg_from_stock ?? 0) - qty, 0) };
        }
        log(o.id, 'FG', name === 'allocate_fg' ? 'fg_allocated' : 'fg_deallocated', `${qty} — ${args.p_reason}`);
        return { data: null, error: null };
      }
      if (['hold_order', 'resume_order', 'cancel_order', 'order_cancel_impact'].includes(name)) {
        if (!planner) return refuse('NOT_ALLOWED', 'Only Admin, Production Manager or PPC can do this.');
        const o = order(args.p_order_id); if (!o) return refuse('NOT_FOUND', 'Order not found.');
        if (name === 'order_cancel_impact') return { data: { order: o.id, status: o.status, qty: o.qty, dispatched: o.qty_dispatched, fg_reserved: o.fg_qty, wip: tables.order_stages.filter((x) => x.order_id === o.id && x.status !== 'Pending').map((x) => ({ stage: x.stage_name, status: x.status, qty_in: x.qty_in })), rm_issued: [], vendor_orders: [], outsourced_out: [], linked_orders: [] }, error: null };
        if (name === 'hold_order') { if (['on_hold', 'cancelled'].includes(o.status)) return refuse('BAD_STATE', `Order is ${o.status}.`); o.extra = { ...o.extra, held_from: o.status, hold_reason: args.p_reason }; o.status = 'on_hold'; log(o.id, null, 'on_hold', args.p_reason); return { data: null, error: null }; }
        if (name === 'resume_order') { if (o.status !== 'on_hold') return refuse('BAD_STATE', 'This order is not on hold.'); o.status = o.extra.held_from ?? 'accepted'; return { data: o.status, error: null }; }
        if (['cancelled', 'dispatched', 'closed'].includes(o.status)) return refuse('BAD_STATE', `This order is ${o.status} and cannot be cancelled.`);
        o.status = 'cancelled'; o.extra = { ...o.extra, cancelReason: args.p_reason, cancelledAt: new Date().toISOString(), cancelledBy: me.name }; tables.order_stages.filter((x) => x.order_id === o.id && ['Pending', 'In Progress'].includes(x.status)).forEach((x) => { x.status = 'Skipped'; });
        const it = tables.po_items.find((x) => x.id === o.po_item_id); if (it) { it.status = 'pending'; it.order_id = null; }
        log(o.id, null, 'cancelled', args.p_reason); return { data: null, error: null };
      }
      return err('unknown rpc', 'P0001');
    };

    const from = (table: string) => {
      const q: Row = { filters: [] as [string, unknown][], op: 'select' };
      const run = async () => {
        if (!me) return err('JWT expired', 'PGRST301');
        const sum = (f: (m: Row) => boolean) => tables.rm_movements.filter(f).reduce((n, m) => n + Number(m.qty), 0);
        const views: Record<string, () => Row[]> = {
          rm_stock_balance: () => tables.rm_stock.map((x) => { const on = sum((m) => m.rm_stock_id === x.id); return { rm_stock_id: x.id, part_no: x.part_no, code_norm: normCode(x.part_no), name: x.name, uom: x.uom, min_qty: x.min_qty, on_hand: on, below_min: on < Number(x.min_qty ?? 0) }; }),
          fg_stock_balance: () => tables.fg_inventory.map((x) => {
            const ms = tables.fg_movements.filter((m) => m.fg_item_id === x.id);
            const onh = ms.filter((m) => !['allocate', 'deallocate'].includes(m.type)).reduce((n, m) => n + Number(m.qty), 0);
            const al = ms.filter((m) => ['allocate', 'deallocate'].includes(m.type)).reduce((n, m) => n + Number(m.qty), 0);
            return { fg_item_id: x.id, part_no: x.part_no, code_norm: normCode(x.part_no), name: x.name, uom: x.uom, min_qty: x.min_qty, on_hand: onh, allocated: al, available: onh - al };
          }),
          order_progress: () => tables.orders.map((o) => {
            const st = tables.order_stages.filter((x) => x.order_id === o.id).sort((a, b) => a.seq - b.seq);
            return { order_id: o.id, status: o.status, qty: o.qty, stages_total: st.length, stages_done: st.filter((x) => ['Completed', 'Skipped'].includes(x.status)).length,
              current_stage: st.find((x) => ['Pending', 'In Progress'].includes(x.status))?.stage_name ?? null, awaiting_qc: st.some((x) => x.qc_status === 'awaiting') };
          }),
          rm_lot_balance: () => tables.rm_lots.map((l) => ({ rm_lot_id: l.id, rm_stock_id: l.rm_stock_id, heat_no: l.heat_no, status: l.status, unit: l.unit, on_hand: sum((m) => m.rm_lot_id === l.id) })),
        };
        if (table === 'email_intake' && q.op === 'select' && !(can(me, 'poinbox') || me.mailbot)) return { data: [], error: null };
        if (me.mailbot && table !== 'email_intake') return { data: q.op === 'select' ? [] : null, error: q.op === 'select' ? null : { message: 'permission denied', code: '42501' } };
        const t = views[table] ? views[table]() : tables[table];
        const match = (r: Row) => q.filters.every(([c, v]: [string, unknown]) => (v instanceof Set ? v.has(r[c]) : r[c] === v));
        const shape = (r: Row) => {
          const o = table === 'staff' ? pub(r) : structuredClone(r);
          if (table === 'suppliers' && String(q.columns ?? '').includes('supplier_bank_details')) o.supplier_bank_details = !['admin', 'purchase'].includes(me.role) ? null : (tables.supplier_bank_details.find((b) => b.supplier_id === r.id) ?? null);
          return o;
        };
        if (q.op === 'select') return { data: (t ?? []).filter(match).sort((a, b) => (q.order ? (a[q.order] > b[q.order] ? 1 : -1) : 0)).map(shape), error: null };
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
        in: (c: string, vs: unknown[]) => { q.filters.push([c, new Set(vs)]); return api; },
        insert: (p: Row) => { q.op = 'insert'; q.payload = p; return api; },
        update: (p: Row) => { q.op = 'update'; q.payload = p; return api; },
        upsert: (p: Row) => { q.op = 'upsert'; q.payload = p; return api; },
        delete: () => { q.op = 'delete'; return api; },
        then: (res: any, rej: any) => run().then(res, rej),
      };
      return api;
    };
    const storage = { from: (bucket: string) => ({
      upload: async (path: string, body: Buffer, o: { contentType?: string } = {}) => {
        if (!me) return err('JWT expired', 'PGRST301');
        if (me.mailbot && !path.startsWith('po/email/')) return err('new row violates row-level security policy', '403');
        if (files.has(`${bucket}/${path}`)) return err('The resource already exists', '409');
        files.set(`${bucket}/${path}`, { body, type: o.contentType }); return { data: { path }, error: null };
      },
      download: async (path: string) => {
        if (!me) return err('JWT expired', 'PGRST301');
        const f = files.get(`${bucket}/${path}`); if (!f || me.mailbot) return err('Object not found', '404');
        return { data: new Blob([new Uint8Array(f.body)], { type: f.type }), error: null };
      },
      createSignedUploadUrl: async (path: string) => {
        if (!me) return err('JWT expired', 'PGRST301');
        if (files.has(`${bucket}/${path}`)) return err('The resource already exists', '409');
        const token = `up-${uploads.size + 1}`; uploads.set(token, `${bucket}/${path}`);
        return { data: { signedUrl: `${process.env.FAKE_STORAGE_URL ?? 'http://localhost:8787'}/_fake-storage/upload?token=${token}`, token, path }, error: null };
      },
      createSignedUrls: async (paths: string[], secs: number) => (!me ? err('JWT expired', 'PGRST301') : { data: paths.map((p) => ({ path: p, signedUrl: files.has(`${bucket}/${p}`) ? `${process.env.FAKE_STORAGE_URL ?? 'http://localhost:8787'}/_fake-storage/file?key=${encodeURIComponent(`${bucket}/${p}`)}&exp=${secs}` : null, error: files.has(`${bucket}/${p}`) ? null : 'Object not found' })), error: null }),
      createSignedUrl: async (path: string, secs: number) => (!me ? err('JWT expired', 'PGRST301') : files.has(`${bucket}/${path}`) ? { data: { signedUrl: `https://files.test/${bucket}/${path}?exp=${secs}` }, error: null } : err('Object not found', '404')),
    }) };
    // Supabase Auth: the hidden password (never the PIN) opens a session; the token is a JWT whose `sub` is the staff ID.
    const auth = { signInWithPassword: async ({ email, password }: { email: string; password: string }) => {
      const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
      if (email === 'mailbox@system.suruerp.invalid') return mailbox.secret && password === mailbox.secret
        ? { data: { session: { access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: 'MAILBOX', role: 'authenticated' })}.c2ln`, refresh_token: 'r-mailbox' } }, error: null }
        : { data: { session: null }, error: { message: 'Invalid login credentials' } };
      const s = staff.find((x) => `${x.id.toLowerCase()}@staff.suruerp.invalid` === email);
      if (!s || password !== `secret-${s.id}`) return { data: { session: null }, error: { message: 'Invalid login credentials' } };
      const b = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url'); const exp = Math.floor(Date.now() / 1000) + 3600;
      return { data: { session: { access_token: `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub: s.id, role: 'authenticated', exp, aud: 'authenticated' })}.c2ln`, refresh_token: `r-${s.id}` } }, error: null };
    } };
    return { rpc, from, storage, auth } as unknown as Db;
  };
  /** What the storage server does with a signed upload link: stores the file once per token. */
  const putSigned = (token: string, body: Buffer, type?: string) => {
    const key = uploads.get(token); if (!key) return false;
    uploads.delete(token); files.set(key, { body, type }); return true;
  };
  return { factory, tables, pins, ALL_AREAS, files, putSigned, mailbox };
}
