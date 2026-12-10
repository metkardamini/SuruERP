-- 016 Database redesign, part 2b (10 Dec 2026): the rest of the business steps as all-or-nothing functions.
-- Builds on 013 (tables), 014 (first functions) and 015 (owner rights). Every function here:
--   * checks who is calling (can() / has_role() / is_planner() / my_stages()),
--   * checks the State Transition Matrix and quantity rules,
--   * writes activity_log,
--   * refuses with "CODE: plain message" (SQLSTATE P0001) so the API can show it as-is.
-- Functions run with owner rights (security definer, search_path = '') for the same reason as 015: one step
-- touches tables the caller cannot write directly. Internal helpers (names starting with _) cannot be called
-- by users. Nothing is dropped (no table, column, constraint or function): existing functions keep their arguments
-- and are re-created in place.

-- ── new columns, counters, ledger types ──────────────────────────────────────────────────────────
alter table public.fg_batches add column if not exists batch_no text;                 -- BR-BATCH-001 batch ID
create index if not exists fg_batches_batch_no_idx on public.fg_batches (batch_no);
alter table public.order_stages add column if not exists challan_no text;             -- job-work challan sent with the material
alter table public.order_stages add column if not exists return_challan_no text;      -- vendor's challan on return
create index if not exists orders_linked_from_idx on public.orders (linked_from_order) where linked_from_order is not null;
create index if not exists rm_orders_linked_order_idx on public.rm_orders (linked_order) where linked_order is not null;
-- covering indexes for the foreign keys of 013 that had none (performance advisor, 10 Dec)
create index if not exists dispatch_lines_fg_batch_idx on public.dispatch_lines (fg_batch_id) where fg_batch_id is not null;
create index if not exists dispatches_queue_idx on public.dispatches (dispatch_queue_id) where dispatch_queue_id is not null;
create index if not exists fg_movements_dispatch_idx on public.fg_movements (dispatch_id) where dispatch_id is not null;
create index if not exists order_stages_staff_idx on public.order_stages (assigned_staff_id) where assigned_staff_id is not null;
create index if not exists order_stages_stage_idx on public.order_stages (stage_id);
create index if not exists qc_inspections_fg_batch_idx on public.qc_inspections (fg_batch_id) where fg_batch_id is not null;
create index if not exists qc_inspections_inspector_idx on public.qc_inspections (inspector_id);
create index if not exists qc_inspections_stage_idx on public.qc_inspections (order_stage_id) where order_stage_id is not null;
create index if not exists qc_inspections_rm_stock_idx on public.qc_inspections (rm_stock_id) where rm_stock_id is not null;
create index if not exists rejected_items_qci_idx on public.rejected_items (qc_inspection_id) where qc_inspection_id is not null;
create index if not exists rm_lots_supplier_idx on public.rm_lots (supplier_id);
create index if not exists rm_movements_rm_order_idx on public.rm_movements (rm_order_id) where rm_order_id is not null;
create index if not exists tool_movements_staff_idx on public.tool_movements (staff_id) where staff_id is not null;

comment on column public.fg_batches.batch_no is 'Batch ID per BR-BATCH-001/002/003: {PRODUCTCODE}-B{n}-{DDMonYYYY}, or -FG for stock taken in without production.';

-- Batch numbers run per Product Code for all time (BR-BATCH-002). Only the functions below write here.
create table if not exists public.batch_counters (
  code_norm text primary key,
  last_no int not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.batch_counters enable row level security;
revoke all on public.batch_counters from anon, authenticated;
comment on table public.batch_counters is 'Last batch number used per Product Code (BR-BATCH-002). Written only by _next_batch_id().';

-- Components used up by an assembly and a dispatch reversed before freeze are FG 'adjustment' rows with
-- extra.kind = 'assembly_out' / 'dispatch_reversal' (the ledger's type list is left as it is).

insert into public.id_counters (prefix, next_value, pad) values ('RM',0,4),('RTG',0,4),('PT',0,4),('INV',0,4),('REJ',0,4)
on conflict (prefix) do nothing;

-- ── BR-INV-001: stock can never go below zero, whoever writes the ledger ─────────────────────────
create or replace function public._check_stock_not_negative()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v numeric; a numeric;
begin
  if tg_table_name = 'rm_movements' then
    perform 1 from public.rm_stock where id = new.rm_stock_id for update;
    select coalesce(sum(qty),0) into v from public.rm_movements where rm_stock_id = new.rm_stock_id;
    if v < 0 then raise exception 'NEGATIVE_STOCK: Raw material % would go below zero (only % would be left). Negative stock is not allowed.', new.rm_stock_id, v using errcode = 'P0001'; end if;
    if new.rm_lot_id is not null then
      select coalesce(sum(qty),0) into v from public.rm_movements where rm_lot_id = new.rm_lot_id;
      if v < 0 then raise exception 'NEGATIVE_STOCK: Lot % would go below zero.', new.rm_lot_id using errcode = 'P0001'; end if;
    end if;
  else
    perform 1 from public.fg_inventory where id = new.fg_item_id for update;
    select coalesce(sum(qty) filter (where type not in ('allocate','deallocate')),0),
           coalesce(sum(qty) filter (where type in ('allocate','deallocate')),0) into v, a
      from public.fg_movements where fg_item_id = new.fg_item_id;
    if v < 0 then raise exception 'NEGATIVE_STOCK: Finished goods % would go below zero. Negative stock is not allowed.', new.fg_item_id using errcode = 'P0001'; end if;
    if a < 0 then raise exception 'NEGATIVE_STOCK: More would be released than is reserved for %.', new.fg_item_id using errcode = 'P0001'; end if;
    if new.type = 'allocate' and a > v then raise exception 'FG_SHORT: Only % of % is free to reserve.', v - (a - new.qty), new.fg_item_id using errcode = 'P0001'; end if;
  end if;
  return null;
end $$;
revoke all on function public._check_stock_not_negative() from public, anon, authenticated;
create trigger no_negative_stock after insert on public.rm_movements for each row execute function public._check_stock_not_negative();
create trigger no_negative_stock after insert on public.fg_movements for each row execute function public._check_stock_not_negative();

-- ── small helpers (internal) ─────────────────────────────────────────────────────────────────────
create or replace function public._today() returns date language sql stable set search_path = '' as $$
  select (now() at time zone 'Asia/Kolkata')::date $$;

create or replace function public._my_staff_id() returns text language sql stable security definer set search_path = '' as $$
  select s.id from public.staff s where s.user_id = auth.uid() $$;
create or replace function public._my_name() returns text language sql stable security definer set search_path = '' as $$
  select s.name from public.staff s where s.user_id = auth.uid() $$;

-- Batch ID (BR-BATCH-001/002/003): PRODUCTCODE-B{n}-10Dec2026, or PRODUCTCODE-B{n}-FG for stock not made in the ERP.
create or replace function public._next_batch_id(p_code text, p_fg boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare c text := public.norm_code(coalesce(p_code,'PART')); n int;
begin
  insert into public.batch_counters as b (code_norm, last_no) values (c, 1)
  on conflict (code_norm) do update set last_no = b.last_no + 1, updated_at = now()
  returning b.last_no into n;
  return upper(c) || '-B' || n || '-' || case when p_fg then 'FG' else to_char(public._today(), 'DDMonYYYY') end;
end $$;

-- Unit conversion within one family (mass / length / count). Returns null when the units cannot be converted.
create or replace function public._convert_qty(p_qty numeric, p_from text, p_to text) returns numeric
language plpgsql immutable set search_path = '' as $$
declare f text := lower(trim(coalesce(p_from,''))); t text := lower(trim(coalesce(p_to,''))); mf numeric; mt numeric; ff text; ft text;
begin
  if f = t or f = '' or t = '' then return p_qty; end if;
  select u.m, u.fam into mf, ff from (values ('kg',1::numeric,'mass'),('kgs',1,'mass'),('kilogram',1,'mass'),('kilograms',1,'mass'),('g',0.001,'mass'),('gm',0.001,'mass'),('gms',0.001,'mass'),
    ('gram',0.001,'mass'),('grams',0.001,'mass'),('ton',1000,'mass'),('tons',1000,'mass'),('tonne',1000,'mass'),('mt',1000,'mass'),
    ('mm',0.001,'len'),('cm',0.01,'len'),('m',1,'len'),('mtr',1,'len'),('mtrs',1,'len'),('meter',1,'len'),('metre',1,'len'),('meters',1,'len'),('ft',0.3048,'len'),('feet',0.3048,'len'),
    ('nos',1,'count'),('no',1,'count'),('no.',1,'count'),('pcs',1,'count'),('pc',1,'count'),('piece',1,'count'),('pieces',1,'count'),('ea',1,'count'),('each',1,'count')) u(n, m, fam) where u.n = f;
  select u.m, u.fam into mt, ft from (values ('kg',1::numeric,'mass'),('kgs',1,'mass'),('kilogram',1,'mass'),('kilograms',1,'mass'),('g',0.001,'mass'),('gm',0.001,'mass'),('gms',0.001,'mass'),
    ('gram',0.001,'mass'),('grams',0.001,'mass'),('ton',1000,'mass'),('tons',1000,'mass'),('tonne',1000,'mass'),('mt',1000,'mass'),
    ('mm',0.001,'len'),('cm',0.01,'len'),('m',1,'len'),('mtr',1,'len'),('mtrs',1,'len'),('meter',1,'len'),('metre',1,'len'),('meters',1,'len'),('ft',0.3048,'len'),('feet',0.3048,'len'),
    ('nos',1,'count'),('no',1,'count'),('no.',1,'count'),('pcs',1,'count'),('pc',1,'count'),('piece',1,'count'),('pieces',1,'count'),('ea',1,'count'),('each',1,'count')) u(n, m, fam) where u.n = t;
  if ff is null or ft is null or ff <> ft then return null; end if;
  return p_qty * mf / mt;
end $$;

-- RM needed for p_qty pieces of a Product Code, from its BOM (qty per piece × (1 + wastage %) × qty, converted to the
-- stock item's unit), with what is on hand and how many pieces the stock supports. No rows = no BOM / no materials.
create or replace function public._rm_requirement(p_code_norm text, p_qty numeric)
returns table (rm_stock_id text, label text, unit text, per_piece numeric, required numeric, on_hand numeric, supported numeric)
language plpgsql stable set search_path = '' as $$
#variable_conflict use_column
declare b public.bom_entries; m jsonb; s public.rm_stock; pp numeric; w numeric;
begin
  select * into b from public.bom_entries be where be.code_norm = p_code_norm order by be.updated_at desc limit 1;
  if b.id is null then return; end if;
  w := 1 + coalesce(b.wastage_pct, 0) / 100;
  for m in select * from jsonb_array_elements(coalesce(b.materials, '[]'::jsonb)) loop
    s := null;
    if coalesce(m->>'stockItemId','') <> '' then select * into s from public.rm_stock r where r.id = m->>'stockItemId'; end if;
    if s.id is null and coalesce(m->>'partNo','') <> '' then select * into s from public.rm_stock r where r.code_norm = public.norm_code(m->>'partNo') limit 1; end if;
    if s.id is null then perform public._refuse('BOM_RM_UNKNOWN', 'The BOM of ' || p_code_norm || ' names a raw material that is not in RM stock (' || coalesce(m->>'partNo', m->>'stockItemId', '?') || '). PPC must correct the BOM.'); end if;
    pp := public._convert_qty(coalesce(nullif(m->>'qtyPerPiece','')::numeric, 1), m->>'unit', s.uom);
    if pp is null then perform public._refuse('UNIT_MISMATCH', 'The BOM gives ' || coalesce(s.name, s.part_no) || ' in ' || coalesce(m->>'unit','?') || ' but it is stocked in ' || coalesce(s.uom,'?') || '. Re-enter the BOM quantity in ' || coalesce(s.uom,'?') || '.'); end if;
    rm_stock_id := s.id; label := coalesce(s.name, s.part_no); unit := s.uom; per_piece := pp * w;
    required := round(pp * w * p_qty, 3);
    select coalesce(sum(mv.qty), 0) into on_hand from public.rm_movements mv where mv.rm_stock_id = s.id;
    supported := case when pp * w > 0 then floor(on_hand / (pp * w)) else p_qty end;
    return next;
  end loop;
end $$;

-- Preview of the RM check (no stock moves): what is short for the order's manufacturing quantity.
create or replace function public._rm_check(p_code_norm text, p_qty numeric) returns jsonb
language plpgsql stable set search_path = '' as $$
declare r record; v_short jsonb := '[]'; v_sup numeric := null; n int := 0;
begin
  for r in select * from public._rm_requirement(p_code_norm, p_qty) loop
    n := n + 1;
    v_sup := least(coalesce(v_sup, r.supported), r.supported);
    if r.on_hand < r.required then
      v_short := v_short || jsonb_build_object('rm_stock_id', r.rm_stock_id, 'label', r.label, 'unit', r.unit, 'required', r.required, 'on_hand', r.on_hand, 'short', round(r.required - r.on_hand, 3));
    end if;
  end loop;
  if n = 0 then return jsonb_build_object('no_bom', true, 'checked_at', now()); end if;
  return jsonb_build_object('checked_at', now(), 'supported_qty', least(greatest(v_sup, 0), p_qty), 'short', v_short);
end $$;

-- RM lots and heat numbers issued to an order, for scrap traceability (BR-SCR-001/002).
create or replace function public._rm_trace(p_order_id text) returns text language sql stable set search_path = '' as $$
  select string_agg(distinct coalesce(l.id || coalesce(' heat ' || l.heat_no, ''), m.rm_stock_id), ', ')
  from public.rm_movements m left join public.rm_lots l on l.id = m.rm_lot_id
  where m.order_id = p_order_id and m.type = 'issue' $$;

-- Issue RM to an order, oldest lot first (FIFO, SCN-049). Stock without a lot (opening balance) is used last.
create or replace function public._issue_fifo(p_rm_stock_id text, p_order_id text, p_qty numeric, p_lot_id text, p_reason text)
returns void language plpgsql set search_path = '' as $$
declare v_left numeric := p_qty; v_onhand numeric; lot record; v_take numeric; v_unit text;
begin
  perform 1 from public.rm_stock where id = p_rm_stock_id for update;
  select uom into v_unit from public.rm_stock where id = p_rm_stock_id;
  select coalesce(sum(qty),0) into v_onhand from public.rm_movements where rm_stock_id = p_rm_stock_id;
  if v_onhand < p_qty then perform public._refuse('RM_SHORT', 'Only ' || v_onhand || ' ' || coalesce(v_unit,'') || ' in stock.'); end if;
  for lot in select l.id, coalesce(sum(m.qty),0) as on_hand from public.rm_lots l left join public.rm_movements m on m.rm_lot_id = l.id
             where l.rm_stock_id = p_rm_stock_id and (p_lot_id is null or l.id = p_lot_id)
             group by l.id, l.received_on, l.created_at having coalesce(sum(m.qty),0) > 0
             order by l.received_on, l.created_at loop
    exit when v_left <= 0;
    v_take := least(v_left, lot.on_hand);
    insert into public.rm_movements (rm_stock_id, rm_lot_id, type, qty, unit, order_id, reason) values (p_rm_stock_id, lot.id, 'issue', -v_take, coalesce(v_unit,'kg'), p_order_id, p_reason);
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
    if p_lot_id is not null then perform public._refuse('RM_SHORT', 'Not enough left in lot ' || p_lot_id || '.'); end if;
    insert into public.rm_movements (rm_stock_id, type, qty, unit, order_id, reason) values (p_rm_stock_id, 'issue', -v_left, coalesce(v_unit,'kg'), p_order_id, p_reason);
  end if;
end $$;

-- Draft RM order (procurement completes vendor + rate and places it). Suggests a vendor (BR-PROC-001).
create or replace function public._draft_rm_order(p_rm_stock_id text, p_qty numeric, p_linked_order text, p_supplier_id text, p_expected date, p_note text)
returns text language plpgsql set search_path = '' as $$
declare s public.rm_stock; v_id text; v_sugg text; v_sup public.suppliers;
begin
  select * into s from public.rm_stock where id = p_rm_stock_id;
  if s.id is null then perform public._refuse('NOT_FOUND', 'RM item not found.'); end if;
  -- suggested vendor: last supplier of this item, else a supplier whose materials list mentions its grade/material
  select r.supplier_id into v_sugg from public.rm_orders r where r.code_norm = s.code_norm and r.supplier_id is not null order by r.created_at desc limit 1;
  if v_sugg is null then
    select sp.id into v_sugg from public.suppliers sp where sp.active and coalesce(sp.materials,'') <> ''
      and (sp.materials ilike '%' || coalesce(nullif(s.grade,''), nullif(s.material,''), s.name) || '%') order by sp.id limit 1;
  end if;
  if p_supplier_id is not null then select * into v_sup from public.suppliers where id = p_supplier_id;
    if v_sup.id is null then perform public._refuse('NOT_FOUND', 'Supplier not found.'); end if; end if;
  v_id := public.next_id('RM');
  insert into public.rm_orders (id, supplier_id, supplier_name, part_no, material, grade, shape, size, size_unit, qty, unit, expected_date, status, linked_order, linked_orders, extra)
  values (v_id, v_sup.id, v_sup.name, s.part_no, coalesce(s.material, s.name), s.grade, s.shape, s.size, s.size_unit, ceil(p_qty * 10) / 10, coalesce(s.uom,'kg'),
          p_expected, 'draft', p_linked_order, case when p_linked_order is null then '{}'::text[] else array[p_linked_order] end,
          jsonb_build_object('suggested_supplier_id', v_sugg, 'note', p_note, 'raised_by', public._my_name()));
  return v_id;
end $$;

-- Copy of an order for part of its quantity (RM shortfall remainder, rework, replacement). Stages are copied from
-- the parent unless given. The parent's quantity is reduced by the same amount, so each order delivers what it carries.
create or replace function public._create_linked_order(p_parent text, p_qty numeric, p_kind text, p_stages jsonb, p_status text, p_waiting boolean)
returns text language plpgsql set search_path = '' as $$
declare o public.orders; v_id text; s jsonb; i int := 0; r record;
begin
  select * into o from public.orders where id = p_parent for update;
  v_id := public.next_id('ORD');
  insert into public.orders (id, process_order_id, po_id, po_item_id, po_no, customer, customer_item_no, description, part_type, qty, unit, fg_qty, mfg_qty,
                             mfg_type, vendor, rm_supply, batch_id, delivery_date, due_date, express, prod_started, waiting_on_rm, linked_from_order, status,
                             assembly_components, acceptance_criteria, extra)
  values (v_id, o.process_order_id, o.po_id, o.po_item_id, o.po_no, o.customer, o.customer_item_no, o.description, o.part_type, p_qty, o.unit, 0, p_qty,
          o.mfg_type, o.vendor, o.rm_supply, public._next_batch_id(o.customer_item_no, false), o.delivery_date, o.due_date, o.express, false, p_waiting, o.id, p_status,
          o.assembly_components, o.acceptance_criteria,
          jsonb_build_object('kind', p_kind, 'parent_batch', o.batch_id, 'rm_issued', p_kind in ('rework','replacement_none')));
  if p_stages is null then
    for r in select * from public.order_stages where order_id = o.id and status <> 'Skipped' order by seq loop
      i := i + 1;
      insert into public.order_stages (order_id, seq, stage_id, stage_name, type, vendor_id, vendor_name, responsible_role, qc_after, qty_in, assigned_staff_id, estimated_days)
      values (v_id, i, r.stage_id, r.stage_name, r.type, r.vendor_id, r.vendor_name, r.responsible_role, r.qc_after, case when i = 1 then p_qty else 0 end, r.assigned_staff_id, r.estimated_days);
    end loop;
  else
    for s in select * from jsonb_array_elements(p_stages) loop
      i := i + 1;
      insert into public.order_stages (order_id, seq, stage_id, stage_name, type, vendor_id, vendor_name, qc_after, qty_in, expected_return)
      values (v_id, i, s->>'stage_id', coalesce(s->>'stage_name', (select m.name from public.stages_master m where m.id = s->>'stage_id')),
              coalesce(s->>'type','inhouse'), s->>'vendor_id', (select sp.name from public.suppliers sp where sp.id = s->>'vendor_id'),
              coalesce((s->>'qc_after')::boolean, false) or coalesce(s->>'type','inhouse') = 'outsourced' or i = jsonb_array_length(p_stages),
              case when i = 1 then p_qty else 0 end, nullif(s->>'expected_return','')::date);
    end loop;
  end if;
  update public.orders set qty = greatest(qty - p_qty, 0), mfg_qty = greatest(mfg_qty - p_qty, 0),
         extra = extra || jsonb_build_object('original_qty', coalesce((extra->>'original_qty')::numeric, qty)),
         linked_shortfall_order = case when p_kind = 'shortfall' then v_id else linked_shortfall_order end
   where id = o.id;
  return v_id;
end $$;

-- Put an order on hold (internal; callers check the role). BR-PO-014..016.
create or replace function public._hold_order(p_order_id text, p_reason text) returns void
language plpgsql set search_path = '' as $$
declare o public.orders;
begin
  if coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for putting the order on hold.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  if o.id is null then perform public._refuse('NOT_FOUND', 'Order not found.'); end if;
  if o.status in ('on_hold','cancelled','dispatched','closed') then perform public._refuse('BAD_STATE', 'This order is ' || o.status || ' and cannot be put on hold.'); end if;
  update public.orders set status = 'on_hold', extra = extra || jsonb_build_object('held_from', o.status, 'hold_reason', p_reason, 'held_at', now(), 'held_by', public._my_name()) where id = o.id;
  perform public._log(o.id, null, 'on_hold', p_reason);
end $$;

-- Order must be open and not on hold before any production / QC / dispatch step (BR-PO-016).
create or replace function public._assert_order_active(o public.orders) returns void
language plpgsql set search_path = '' as $$
begin
  if o.id is null then perform public._refuse('NOT_FOUND', 'Order not found.'); end if;
  if o.status = 'on_hold' then perform public._refuse('ON_HOLD', 'Order ' || o.id || ' is on hold (' || coalesce(o.extra->>'hold_reason','') || '). PPC must resume it first.'); end if;
  if o.status in ('cancelled','closed') then perform public._refuse('BAD_STATE', 'Order ' || o.id || ' is ' || o.status || '.'); end if;
end $$;

-- Moves quantity to the next open stage, or marks the order as waiting for final inspection.
create or replace function public._advance(p_order_id text, p_from_seq int, p_qty numeric) returns void
language plpgsql set search_path = '' as $$
declare v_next text;
begin
  select id into v_next from public.order_stages where order_id = p_order_id and seq > p_from_seq and status <> 'Skipped' order by seq limit 1;
  if v_next is null then
    update public.orders set status = 'awaiting_final_qc' where id = p_order_id and status not in ('on_hold','cancelled','closed');
  else
    update public.order_stages set qty_in = p_qty where id = v_next;
  end if;
end $$;

-- FG reserved for an order (net of releases), and FG still needed by it.
create or replace function public._order_alloc(p_order_id text) returns numeric language sql stable set search_path = '' as $$
  select coalesce(sum(qty),0) from public.fg_movements where order_id = p_order_id and type in ('allocate','deallocate') $$;

create or replace function public._fg_item_for(p_code text, p_name text, p_unit text) returns text
language plpgsql set search_path = '' as $$
declare v text;
begin
  select f.id into v from public.fg_inventory f where f.code_norm = public.norm_code(p_code) order by f.created_at limit 1;
  if v is null then
    v := public.next_id('INV');
    insert into public.fg_inventory (id, part_no, name, uom) values (v, p_code, coalesce(p_name, (select p.name from public.products p where p.code_norm = public.norm_code(p_code))), coalesce(p_unit,'Nos'));
  end if;
  return v;
end $$;

-- ── Sale Orders ──────────────────────────────────────────────────────────────────────────────────
-- Accept a PO line (re-created, same arguments). An FG override reason (BR-FG-004/005) is recorded first with set_fg_override().
--   p_type 'fg' (all from finished-goods stock), 'inhouse' (stages), 'outsourced' (one vendor stage).
--   p_stages: [{"stage_id":"STG-002","stage_name":"Cutting","qc_after":false,"type":"inhouse|outsourced","vendor_id":"SUP-001","expected_return":"2026-12-20"}]
--   p_components (assembly): [{"partNo":"C-1","qty":2}] = qty of each component per assembly.
create or replace function public.accept_po_line(
  p_po_item_id text, p_type text, p_stages jsonb default '[]', p_fg_qty numeric default 0,
  p_vendor_id text default null, p_return_date date default null, p_rm_supply text default null,
  p_express boolean default false, p_components jsonb default '[]', p_criteria jsonb default '{}')
returns text language plpgsql security definer set search_path = '' as $$
declare p_fg_override_reason text; it public.po_items; po public.purchase_orders; v_order text; v_mfg numeric; v_fg_item text; v_avail numeric := 0; v_natural numeric;
        s jsonb; i int := 0; v_vendor text; v_assembly boolean; v_rmc jsonb := null; v_stype text; v_route jsonb := '[]'; v_pt text; v_rtg text;
begin
  if not public.can('poinbox') then perform public._refuse('NOT_ALLOWED', 'Only Sale Order roles (Admin, PPC, Production Manager) can accept PO lines.'); end if;
  select * into it from public.po_items where id = p_po_item_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'PO line not found.'); end if;
  if it.status not in ('pending','discussing') then perform public._refuse('BAD_STATE', 'This PO line is already ' || it.status || '.'); end if;
  p_fg_override_reason := it.extra->>'fg_override_reason';
  if coalesce(trim(it.item_code),'') = '' then perform public._refuse('NO_PRODUCT_CODE', 'The PO line has no item code (Product Code).'); end if;
  if coalesce(it.qty,0) <= 0 then perform public._refuse('INVALID', 'The PO line has no quantity.'); end if;
  if p_type not in ('fg','inhouse','outsourced') then perform public._refuse('INVALID', 'Choose FG stock, in-house or outsourced.'); end if;
  p_fg_qty := coalesce(p_fg_qty, 0); p_stages := coalesce(p_stages, '[]'); p_components := coalesce(p_components, '[]');
  v_assembly := jsonb_array_length(p_components) > 0;
  if p_fg_qty < 0 or p_fg_qty > it.qty then perform public._refuse('INVALID', 'FG quantity must be between 0 and the PO quantity.'); end if;
  if p_type = 'fg' and p_fg_qty <> it.qty then perform public._refuse('INVALID', 'FG-only acceptance must cover the full PO quantity.'); end if;
  v_mfg := it.qty - p_fg_qty;
  -- BR-FG-001/003/009: FG check by Product Code (any customer), first come first served.
  select b.fg_item_id, b.available into v_fg_item, v_avail from public.fg_stock_balance b where b.code_norm = it.code_norm order by b.available desc limit 1;
  v_avail := coalesce(v_avail, 0);
  if p_fg_qty > v_avail then perform public._refuse('FG_SHORT', 'Only ' || v_avail || ' available in finished goods for ' || it.item_code || '.'); end if;
  v_natural := least(v_avail, it.qty);
  -- BR-FG-004/005: using less FG than is free is an override and needs a reason.
  if p_fg_qty < v_natural and coalesce(trim(p_fg_override_reason),'') = '' then
    perform public._refuse('FG_OVERRIDE_REASON', v_natural || ' are free in finished goods. Record a reason (FG override) to manufacture instead of using them.'); end if;
  if p_type = 'inhouse' and v_mfg > 0 and jsonb_array_length(p_stages) = 0 and not v_assembly then
    perform public._refuse('NO_STAGES', 'Select at least one manufacturing stage (BR-MFG-002).'); end if;
  if p_type = 'outsourced' then
    if p_vendor_id is null then perform public._refuse('NO_VENDOR', 'Select a vendor.'); end if;
    if p_return_date is null then perform public._refuse('NO_RETURN_DATE', 'Enter expected return date.'); end if;
    if coalesce(p_rm_supply,'') not in ('suru','vendor') then perform public._refuse('NO_RM_SUPPLY', 'Select whether Suru or the vendor supplies the raw material.'); end if;
    select name into v_vendor from public.suppliers where id = p_vendor_id;
    if v_vendor is null then perform public._refuse('NOT_FOUND', 'Vendor not found.'); end if;
  end if;
  for s in select * from jsonb_array_elements(p_stages) loop
    if coalesce(s->>'type','inhouse') = 'outsourced' and not exists (select 1 from public.suppliers sp where sp.id = s->>'vendor_id') then
      perform public._refuse('NO_VENDOR', 'Select the vendor for outsourced stage ' || coalesce(s->>'stage_name', s->>'stage_id', '?') || '.'); end if;
  end loop;
  select * into po from public.purchase_orders where id = it.po_id;

  v_order := public.next_id('ORD');
  insert into public.orders (id, process_order_id, po_id, po_item_id, po_no, customer, customer_item_no, description, part_type, qty, unit, fg_qty, mfg_qty, mfg_type,
                             vendor, rm_supply, batch_id, delivery_date, due_date, express, prod_started, status, assembly_components, acceptance_criteria,
                             fg_override, fg_override_reason, fulfilment_plan, extra)
  values (v_order, coalesce(po.po_no,'PO') || '-' || coalesce(it.line_no::text,'1') || '-' || upper(it.code_norm), it.po_id, it.id, po.po_no, po.customer_name, it.item_code,
          coalesce(it.description, it.material), case when v_assembly then 'assembly' else 'single' end, it.qty, it.unit, p_fg_qty, v_mfg, p_type, v_vendor,
          case when p_type = 'outsourced' then p_rm_supply end, public._next_batch_id(it.item_code, v_mfg = 0), it.delivery_date, po.due_date,
          coalesce(p_express,false), v_mfg = 0 or p_type = 'outsourced',
          case when v_mfg = 0 then 'ready_for_dispatch' else 'accepted' end, p_components, coalesce(p_criteria,'{}'),
          p_fg_qty < v_natural, nullif(trim(p_fg_override_reason),''),
          jsonb_build_object('poQty', it.qty, 'fgToUse', p_fg_qty, 'fgFree', v_avail, 'mfgQty', v_mfg, 'mfgType', p_type, 'checkedAt', now()),
          jsonb_build_object('fg_from_stock', p_fg_qty));

  if p_type = 'inhouse' and v_mfg > 0 then
    for s in select * from jsonb_array_elements(p_stages) loop
      i := i + 1;
      v_stype := coalesce(s->>'type','inhouse');
      insert into public.order_stages (order_id, seq, stage_id, stage_name, type, vendor_id, vendor_name, qc_after, qty_in, expected_return)
      values (v_order, i, s->>'stage_id', coalesce(s->>'stage_name', (select m.name from public.stages_master m where m.id = s->>'stage_id')), v_stype,
              case when v_stype = 'outsourced' then s->>'vendor_id' end, (select sp.name from public.suppliers sp where sp.id = s->>'vendor_id' and v_stype = 'outsourced'),
              coalesce((s->>'qc_after')::boolean, false) or v_stype = 'outsourced',   -- vendor work is always inspected on return (BR-QC-001)
              case when i = 1 then v_mfg else 0 end, coalesce(nullif(s->>'expected_return','')::date, case when v_stype = 'outsourced' then p_return_date end));
      v_route := v_route || jsonb_build_object('seq', i, 'stageId', s->>'stage_id', 'stageName', coalesce(s->>'stage_name', (select m.name from public.stages_master m where m.id = s->>'stage_id')),
                                               'type', v_stype, 'vendorId', coalesce(s->>'vendor_id',''), 'estimatedDays', 1, 'responsibleRole', '', 'hasQCAfter', coalesce((s->>'qc_after')::boolean, false));
    end loop;
  elsif p_type = 'outsourced' and v_mfg > 0 then
    insert into public.order_stages (order_id, seq, stage_name, type, vendor_id, vendor_name, expected_return, qty_in, qc_after)
    values (v_order, 1, 'Outsourced — ' || v_vendor, 'outsourced', p_vendor_id, v_vendor, p_return_date, v_mfg, true);
    v_route := jsonb_build_array(jsonb_build_object('seq', 1, 'stageName', 'Outsourced', 'type', 'outsourced', 'vendorId', p_vendor_id, 'hasQCAfter', true));
  end if;

  if p_fg_qty > 0 then
    insert into public.fg_movements (fg_item_id, type, qty, order_id, reason) values (v_fg_item, 'allocate', p_fg_qty, v_order, 'Reserved at PO acceptance');
  end if;

  -- Product Master entry for a new Product Code (minimal; PPC completes it).
  if not exists (select 1 from public.products p where p.code_norm = it.code_norm) then
    v_pt := public.next_id('PT');
    insert into public.products (id, part_no, name, type, uom, status, history)
    values (v_pt, it.item_code, coalesce(it.description, it.material, it.item_code), case when v_assembly then 'assembly' else 'single' end, coalesce(it.unit,'Nos'), 'active',
            jsonb_build_array(jsonb_build_object('at', now(), 'by', 'System', 'action', 'Auto-created from PO acceptance ' || coalesce(po.po_no,''))));
  end if;
  -- Routing history (BR-RTG-002): stages chosen here become the product's routing if it has none; the routing locks now (BR-RTG-006).
  if jsonb_array_length(v_route) > 0 then
    insert into public.product_process_history (code_norm, history)
    values (it.code_norm, jsonb_build_array(jsonb_build_object('order', v_order, 'type', p_type, 'stages', v_route, 'vendor', v_vendor, 'at', now(), 'by', public._my_name())))
    on conflict (code_norm) do update set history = public.product_process_history.history || excluded.history;
    if not exists (select 1 from public.routings r where r.code_norm = it.code_norm and r.status = 'active') then
      v_rtg := public.next_id('RTG');
      insert into public.routings (id, product_code, product_name, route_version, status, stages, notes)
      values (v_rtg, it.item_code, coalesce(it.description, it.material), 1, 'active', v_route, 'Auto-created from PO acceptance');
      update public.products set routing_id = v_rtg where code_norm = it.code_norm and routing_id is null;
    end if;
    update public.routings set locked_at = now(), locked_by = public._my_name() where code_norm = it.code_norm and status = 'active' and locked_at is null;
  end if;

  -- RM shortfall flag (preview only: nothing is deducted until production starts, BR-MFG-006 / SCN-054).
  if v_mfg > 0 and not v_assembly and not (p_type = 'outsourced' and p_rm_supply = 'vendor') then
    begin
      v_rmc := public._rm_check(it.code_norm, v_mfg);
    exception when others then   -- a BOM problem (unknown RM, unit mismatch) is shown on the order; production start refuses until PPC fixes the BOM
      v_rmc := jsonb_build_object('checked_at', now(), 'error', sqlerrm);
    end;
    update public.orders set extra = extra || jsonb_build_object('rm_check', v_rmc) where id = v_order;
  end if;

  update public.po_items set status = 'accepted', order_id = v_order, extra = extra || jsonb_build_object('oid', v_order, 'acceptedAt', now()) where id = it.id;
  perform public._log(v_order, null, 'accepted', 'PO ' || coalesce(po.po_no,'') || ' line ' || coalesce(it.line_no::text,'') || ': ' || it.item_code || ' × ' || it.qty || ' (' || p_type
                      || case when p_fg_qty > 0 then ', ' || p_fg_qty || ' from FG' else '' end || case when p_fg_qty < v_natural then ', FG override: ' || p_fg_override_reason else '' end || ')');
  if v_rmc is not null and jsonb_array_length(coalesce(v_rmc->'short','[]')) > 0 then
    perform public._log(v_order, 'Acceptance', 'rm_shortfall_flagged', 'RM supports ' || (v_rmc->>'supported_qty') || ' of ' || v_mfg || ': '
      || (select string_agg((x->>'short') || ' ' || coalesce(x->>'unit','') || ' of ' || (x->>'label'), ', ') from jsonb_array_elements(v_rmc->'short') x));
  end if;
  return v_order;
end $$;

-- FG override (BR-FG-004/005, BR-WF-008): reason for not using free finished goods on a PO line, recorded before acceptance.
create or replace function public.set_fg_override(p_po_item_id text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare it public.po_items;
begin
  if not public.can('poinbox') then perform public._refuse('NOT_ALLOWED', 'Only Sale Order roles can record an FG override.'); end if;
  if coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for manufacturing instead of using FG stock.'); end if;
  select * into it from public.po_items where id = p_po_item_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'PO line not found.'); end if;
  if it.status not in ('pending','discussing') then perform public._refuse('BAD_STATE', 'This PO line is already ' || it.status || '.'); end if;
  update public.po_items set extra = extra || jsonb_build_object('fg_override_reason', p_reason, 'fg_override_by', public._my_name(), 'fg_override_at', now()) where id = it.id;
  perform public._log(null, 'PO acceptance', 'fg_override', it.item_code || ' — ' || p_reason);
end $$;

-- Discussion Required (BR-PO-009/012): the line waits; it can still be accepted or discarded.
create or replace function public.discuss_po_line(p_po_item_id text, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare it public.po_items;
begin
  if not public.can('poinbox') then perform public._refuse('NOT_ALLOWED', 'Only Sale Order roles can mark PO lines for discussion.'); end if;
  if coalesce(trim(p_note),'') = '' then perform public._refuse('NO_REASON', 'Enter what needs to be discussed with the customer.'); end if;
  select * into it from public.po_items where id = p_po_item_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'PO line not found.'); end if;
  if it.status <> 'pending' then perform public._refuse('BAD_STATE', 'Only a pending line can go to discussion (this one is ' || it.status || ').'); end if;
  update public.po_items set status = 'discussing', extra = extra || jsonb_build_object('discussion', p_note, 'discussionAt', now(), 'discussionBy', public._my_name()) where id = it.id;
  perform public._log(null, 'PO review', 'po_line_discussion', it.item_code || ' — ' || p_note);
end $$;

-- Hold / resume (BR-PO-014..017, Matrix "Hold → Resume → Previous State").
create or replace function public.hold_order(p_order_id text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_planner() then perform public._refuse('NOT_ALLOWED', 'Only Admin, Production Manager or PPC can put an order on hold.'); end if;
  perform public._hold_order(p_order_id, p_reason);
end $$;

create or replace function public.resume_order(p_order_id text, p_note text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_to text;
begin
  if not public.is_planner() then perform public._refuse('NOT_ALLOWED', 'Only Admin, Production Manager or PPC can resume an order.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Order not found.'); end if;
  if o.status <> 'on_hold' then perform public._refuse('BAD_STATE', 'This order is not on hold.'); end if;
  v_to := coalesce(o.extra->>'held_from', 'accepted');
  update public.orders set status = v_to, extra = (extra - 'held_from') || jsonb_build_object('resumed_at', now(), 'resumed_by', public._my_name(), 'last_hold_reason', extra->>'hold_reason') where id = o.id;
  perform public._log(o.id, null, 'resumed', 'Back to ' || v_to || coalesce(' — ' || p_note, ''));
  return v_to;
end $$;

-- What cancelling would touch (BR-CAN-002/003): FG reserved, WIP, RM issued, vendor orders, dispatched, linked orders.
create or replace function public.order_cancel_impact(p_order_id text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare o public.orders;
begin
  if not public.is_planner() then perform public._refuse('NOT_ALLOWED', 'Only Admin, Production Manager or PPC can see cancellation impact.'); end if;
  select * into o from public.orders where id = p_order_id;
  if not found then perform public._refuse('NOT_FOUND', 'Order not found.'); end if;
  return jsonb_build_object(
    'order', o.id, 'status', o.status, 'qty', o.qty, 'dispatched', o.qty_dispatched,
    'fg_reserved', public._order_alloc(o.id),
    'wip', coalesce((select jsonb_agg(jsonb_build_object('stage', s.stage_name, 'status', s.status, 'qty_in', s.qty_in, 'qty_good', s.qty_good) order by s.seq)
                     from public.order_stages s where s.order_id = o.id and (s.status in ('In Progress','Completed') or s.qty_in > 0)), '[]'),
    'rm_issued', coalesce((select jsonb_agg(jsonb_build_object('rm_stock_id', x.rm_stock_id, 'qty', x.q)) from (select m.rm_stock_id, -sum(m.qty) q from public.rm_movements m
                     where m.order_id = o.id and m.type in ('issue','return') group by m.rm_stock_id having sum(m.qty) <> 0) x), '[]'),
    'vendor_orders', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'status', r.status, 'qty', r.qty, 'unit', r.unit)) from public.rm_orders r
                     where (r.linked_order = o.id or o.id = any (r.linked_orders)) and coalesce(r.status,'draft') not in ('cancelled')), '[]'),
    'outsourced_out', coalesce((select jsonb_agg(jsonb_build_object('stage', s.stage_name, 'vendor', s.vendor_name, 'qty', s.qty_in)) from public.order_stages s
                     where s.order_id = o.id and s.type = 'outsourced' and s.status = 'In Progress'), '[]'),
    'linked_orders', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status, 'qty', c.qty, 'kind', c.extra->>'kind')) from public.orders c where c.linked_from_order = o.id), '[]'));
end $$;

-- Cancel an order (re-created: now also handles partly dispatched orders, linked orders and draft RM orders).
create or replace function public._cancel_order(p_order_id text, p_reason text) returns numeric
language plpgsql set search_path = '' as $$
declare o public.orders; v_alloc record; c record; v_disp numeric;
begin
  select * into o from public.orders where id = p_order_id for update;
  v_disp := o.qty_dispatched;
  update public.order_stages set status = 'Skipped', notes = coalesce(notes || ' · ', '') || 'Order cancelled' where order_id = o.id and status in ('Pending','In Progress');
  for v_alloc in select m.fg_item_id, sum(m.qty) q from public.fg_movements m where m.order_id = o.id and m.type in ('allocate','deallocate') group by m.fg_item_id having sum(m.qty) > 0 loop
    insert into public.fg_movements (fg_item_id, type, qty, order_id, reason) values (v_alloc.fg_item_id, 'deallocate', -v_alloc.q, o.id, 'Order cancelled: ' || p_reason);
  end loop;
  update public.rm_orders set status = 'cancelled', extra = extra || jsonb_build_object('cancelReason', 'Order ' || o.id || ' cancelled') where linked_order = o.id and coalesce(status,'draft') = 'draft';
  update public.orders set status = 'cancelled', waiting_on_rm = false,
         extra = extra || jsonb_build_object('cancelReason', p_reason, 'cancelledAt', now(), 'cancelledBy', public._my_name(), 'cancelled_balance', o.qty - o.qty_dispatched) where id = o.id;
  perform public._log(o.id, null, 'cancelled', p_reason || case when o.qty_dispatched > 0 then ' (balance ' || (o.qty - o.qty_dispatched) || ' cancelled after ' || o.qty_dispatched || ' dispatched)' else '' end);
  for c in select id from public.orders where linked_from_order = o.id and status not in ('cancelled','dispatched','closed') loop
    v_disp := v_disp + public._cancel_order(c.id, 'Parent order ' || o.id || ' cancelled: ' || p_reason);
  end loop;
  return v_disp;
end $$;

create or replace function public.cancel_order(p_order_id text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_disp numeric;
begin
  if not public.is_planner() then perform public._refuse('NOT_ALLOWED', 'Only Admin, Production Manager or PPC can cancel orders.'); end if;
  if coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter a reason for cancelling.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Order not found.'); end if;
  if o.status in ('cancelled','dispatched','closed') then perform public._refuse('BAD_STATE', 'This order is ' || o.status || ' and cannot be cancelled.'); end if;
  v_disp := public._cancel_order(o.id, p_reason);
  if o.po_item_id is not null and o.linked_from_order is null then
    if v_disp = 0 and not exists (select 1 from public.orders x where x.po_item_id = o.po_item_id and x.id <> o.id and x.status not in ('cancelled')) then
      update public.po_items set status = 'pending', order_id = null, extra = extra - 'oid' where id = o.po_item_id;
    else
      update public.po_items set status = 'short_closed', extra = extra || jsonb_build_object('cancelled_balance', (select pi.qty - pi.qty_dispatched from public.po_items pi where pi.id = o.po_item_id), 'cancelReason', p_reason)
       where id = o.po_item_id and status <> 'dispatched';
    end if;
  end if;
end $$;

-- ── Production ───────────────────────────────────────────────────────────────────────────────────
-- Production start (BR-MFG-006, BR-MFG-014..019): issues RM per the BOM, oldest lot first. When stock is short the caller
-- must choose: 'hold' (whole order on hold, reason), 'partial' (start what stock supports; a linked order is created for the
-- rest, waiting on RM, with draft RM orders), or 'override' (commit to the full quantity, reason, draft RM orders for the gap).
create or replace function public.start_production(p_order_id text, p_mode text default 'normal', p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.orders; r record; v_short boolean := false; v_sup numeric := null; v_n int := 0; v_issue numeric; v_gap numeric;
        v_linked text := null; v_drafts text[] := '{}'; v_rows jsonb := '[]'; v_first text; v_shortqty numeric; v_detail text;
begin
  if not (public.is_planner() or public.can('prodqueue')) then perform public._refuse('NOT_ALLOWED', 'Only production roles can start production.'); end if;
  p_mode := coalesce(p_mode, 'normal');
  if p_mode not in ('normal','hold','partial','override') then perform public._refuse('INVALID', 'Choose hold, start partial or override.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  perform public._assert_order_active(o);
  if o.waiting_on_rm then perform public._refuse('WAITING_ON_RM', 'Order ' || o.id || ' is waiting for raw material. Procurement must confirm the RM first (BR-MFG-016 / BR-PROC-007).'); end if;
  if o.status not in ('accepted','awaiting_rm','in_production') then perform public._refuse('BAD_STATE', 'Order ' || o.id || ' is ' || o.status || '.'); end if;
  if coalesce((o.extra->>'rm_issued')::boolean, false) then perform public._refuse('ALREADY_STARTED', 'Raw material has already been issued for this order.'); end if;
  if o.mfg_qty <= 0 then perform public._refuse('NOTHING_TO_PROCESS', 'Nothing to manufacture on this order.'); end if;

  if not (o.part_type = 'assembly' or (o.mfg_type = 'outsourced' and o.rm_supply = 'vendor')) then
    for r in select * from public._rm_requirement(o.code_norm, o.mfg_qty) loop
      v_n := v_n + 1;
      v_sup := least(coalesce(v_sup, r.supported), r.supported);
      if r.on_hand < r.required then v_short := true; end if;
      v_rows := v_rows || to_jsonb(r);
    end loop;
  end if;
  v_sup := least(greatest(coalesce(v_sup, o.mfg_qty), 0), o.mfg_qty);

  if v_short then
    select string_agg(round(x.required - x.on_hand, 3) || ' ' || coalesce(x.unit,'') || ' of ' || x.label, ', ') into v_detail
      from jsonb_to_recordset(v_rows) as x(label text, unit text, required numeric, on_hand numeric) where x.on_hand < x.required;
    if p_mode = 'normal' then
      perform public._refuse('RM_SHORTFALL', 'Raw material supports only ' || v_sup || ' of ' || o.mfg_qty || ' (short: ' || v_detail || '). Choose Hold, Start partial or Override.'); end if;
    if p_mode = 'hold' then
      perform public._hold_order(o.id, p_reason);
      perform public._log(o.id, 'Production start', 'rm_shortfall_hold', v_detail);
      return jsonb_build_object('mode', 'hold', 'supported', v_sup, 'short', v_detail);
    end if;
    if p_mode = 'override' and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for overriding the RM shortfall (BR-MFG-014).'); end if;
    if p_mode = 'partial' and v_sup <= 0 then perform public._refuse('NOTHING_SUPPORTED', 'Stock does not support even one piece. Choose Hold or Override.'); end if;
  elsif p_mode = 'hold' then
    perform public._refuse('INVALID', 'There is no RM shortfall; start normally or use Hold order.');
  else
    p_mode := 'normal';   -- partial / override only mean something when stock is short
  end if;

  if p_mode = 'partial' then
    v_shortqty := o.mfg_qty - v_sup;
    v_linked := public._create_linked_order(o.id, v_shortqty, 'shortfall', null, 'awaiting_rm', true);
    update public.orders set extra = extra || jsonb_build_object('waiting_on_rm_detail', v_detail) where id = v_linked;
    update public.orders set extra = extra || jsonb_build_object('rm_shortfall_detail', v_detail) where id = o.id;
    select id into v_first from public.order_stages where order_id = o.id and status = 'Pending' order by seq limit 1;
    update public.order_stages set qty_in = v_sup where id = v_first and qty_in > v_sup;
  end if;

  for r in select * from jsonb_to_recordset(v_rows) as x(rm_stock_id text, label text, unit text, per_piece numeric, required numeric, on_hand numeric) loop
    v_issue := case when p_mode = 'partial' then least(round(r.per_piece * v_sup, 3), r.on_hand) else least(r.required, r.on_hand) end;
    if v_issue > 0 then perform public._issue_fifo(r.rm_stock_id, o.id, v_issue, null, 'Production start (' || p_mode || ')'); end if;
    v_gap := case when p_mode = 'partial' then round(r.per_piece * (o.mfg_qty - v_sup), 3) else round(r.required - v_issue, 3) end;
    if v_gap > 0 and p_mode in ('partial','override') and r.on_hand < r.required then
      v_drafts := v_drafts || public._draft_rm_order(r.rm_stock_id, greatest(v_gap, r.required - r.on_hand), coalesce(v_linked, o.id), null, null,
                                                     'Auto-created: shortfall for order ' || coalesce(v_linked, o.id));
    end if;
  end loop;
  if v_linked is not null then
    update public.rm_orders set linked_order = v_linked, linked_orders = array_append(array_remove(linked_orders, o.id), v_linked)
     where linked_order = o.id and coalesce(status,'draft') in ('draft','ordered','partially_received');
  end if;
  update public.bom_entries set extra = extra || jsonb_build_object('lockedAt', now(), 'lockedBy', public._my_name(), 'lockedByOrder', o.id)
   where code_norm = o.code_norm and not (extra ? 'lockedAt');   -- BR-BOM-009
  update public.orders set prod_started = true,
         extra = extra || jsonb_build_object('rm_issued', true, 'rm_issue_mode', p_mode, 'rm_no_bom', v_n = 0 and not (part_type = 'assembly' or (mfg_type = 'outsourced' and rm_supply = 'vendor')),
                                             'rm_override_reason', case when p_mode = 'override' then p_reason end)
   where id = o.id;
  perform public._log(o.id, 'Production start',
    case when not v_short then case when v_n = 0 then 'rm_not_needed_or_no_bom' else 'rm_issued' end when p_mode = 'partial' then 'started_partial' else 'rm_shortfall_override' end,
    case when p_mode = 'partial' then 'Started ' || v_sup || ' of ' || o.mfg_qty || '; ' || (o.mfg_qty - v_sup) || ' moved to ' || v_linked || ' (waiting on RM)'
         when p_mode = 'override' and v_short then 'Committed full ' || o.mfg_qty || ': ' || p_reason
         when v_n = 0 then 'No BOM materials: record RM consumption manually' else 'RM issued FIFO' end);
  return jsonb_build_object('mode', p_mode, 'supported', v_sup, 'linked_order', v_linked, 'draft_rm_orders', to_jsonb(v_drafts));
end $$;

-- Start a stage (re-created): also refuses held / waiting orders and outsourced stages, and issues RM on the first start.
create or replace function public.start_stage(p_stage_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare st public.order_stages; o public.orders;
begin
  select * into st from public.order_stages where id = p_stage_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Stage not found.'); end if;
  if not (public.is_planner() or (st.type = 'inhouse' and st.stage_name = any (public.my_stages()))) then
    perform public._refuse('NOT_ALLOWED', 'You can only work on the stages assigned to you.'); end if;
  if st.type = 'outsourced' then perform public._refuse('OUTSOURCED_STAGE', 'This stage is done by a vendor: send it with the job-work challan instead.'); end if;
  if st.status <> 'Pending' then perform public._refuse('BAD_STATE', st.stage_name || ' is already ' || st.status || '.'); end if;
  select * into o from public.orders where id = st.order_id for update;
  if o.status in ('cancelled','on_hold') then perform public._refuse(case when o.status = 'on_hold' then 'ON_HOLD' else 'BAD_STATE' end, 'The order is ' || o.status || '.'); end if;
  if o.waiting_on_rm then perform public._refuse('WAITING_ON_RM', 'This order is waiting for raw material (BR-MFG-016).'); end if;
  if exists (select 1 from public.order_stages p where p.order_id = st.order_id and p.seq < st.seq and (p.status not in ('Completed','Skipped') or p.qc_status = 'awaiting')) then
    perform public._refuse('PREVIOUS_STAGE_OPEN', 'Finish the earlier stages (and their QC) first.'); end if;
  if st.qty_in <= 0 then perform public._refuse('NOTHING_TO_PROCESS', 'No quantity has reached this stage.'); end if;
  if not coalesce((o.extra->>'rm_issued')::boolean, false) then perform public.start_production(o.id, 'normal', null); end if;
  update public.order_stages set status = 'In Progress', started_at = now(), started_by = auth.uid() where id = st.id;
  update public.orders set prod_started = true, status = 'in_production' where id = st.order_id and status in ('accepted','awaiting_rm','in_production');
  perform public._log(st.order_id, st.stage_name, 'In Progress', null);
end $$;

-- Complete a stage (re-created, same arguments). Good moves on (or waits for QC), rejected is scrapped with RM traceability,
-- rework waits for a rework decision. Surplus pieces (BR-MFG-008..011) are taken into FG with add_fg(source 'in_house', order, reason).
create or replace function public.complete_stage(p_stage_id text, p_good numeric, p_rejected numeric default 0, p_rework numeric default 0,
                                                 p_reason text default null, p_notes text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare st public.order_stages; o public.orders; v_total numeric;
begin
  select * into st from public.order_stages where id = p_stage_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Stage not found.'); end if;
  if not (public.is_planner() or (st.type = 'inhouse' and st.stage_name = any (public.my_stages()))) then
    perform public._refuse('NOT_ALLOWED', 'You can only work on the stages assigned to you.'); end if;
  if st.type = 'outsourced' then perform public._refuse('OUTSOURCED_STAGE', 'Record the vendor''s return instead.'); end if;
  if st.status <> 'In Progress' then perform public._refuse('BAD_STATE', 'Start ' || st.stage_name || ' before completing it.'); end if;
  select * into o from public.orders where id = st.order_id for update;
  perform public._assert_order_active(o);
  p_good := coalesce(p_good,0); p_rejected := coalesce(p_rejected,0); p_rework := coalesce(p_rework,0);
  if p_good < 0 or p_rejected < 0 or p_rework < 0 then perform public._refuse('INVALID', 'Quantities cannot be negative.'); end if;
  v_total := p_good + p_rejected + p_rework;
  if v_total <> st.qty_in then
    perform public._refuse('QTY_MISMATCH', 'Good + rejected + rework must equal the ' || st.qty_in || ' that reached this stage (extra pieces are surplus: add them to FG with a reason).'); end if;
  if p_rejected > 0 and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for the rejected quantity.'); end if;
  update public.order_stages set status = 'Completed', qty_good = p_good, qty_rejected = p_rejected, qty_rework = p_rework,
         finished_at = now(), finished_by = auth.uid(), notes = coalesce(p_notes, notes),
         qc_status = case when qc_after then 'awaiting' else qc_status end
   where id = st.id;
  if p_rejected > 0 then
    insert into public.rejected_items (id, order_id, item_code, description, stage_name, qty, unit, reason, party, customer, rejected_on, notes, rm_batch_summary, extra)
    values (public.next_id('REJ'), o.id, o.customer_item_no, o.description, st.stage_name, p_rejected, o.unit, p_reason, 'In-house', o.customer, public._today(), p_notes,
            public._rm_trace(o.id), jsonb_build_object('disposition','scrap','batch', o.batch_id));
  end if;
  if p_rework > 0 then
    update public.orders set extra = extra || jsonb_build_object('pending_rework', coalesce((extra->>'pending_rework')::numeric,0) + p_rework) where id = o.id;
    perform public._log(o.id, st.stage_name, 'rework_decision_pending', p_rework || ' ' || coalesce(o.unit,'') || coalesce(' — ' || p_reason, ''));
  end if;
  if p_good = 0 and p_rejected > 0 and p_rework = 0 then perform public._log(o.id, st.stage_name, 'critical_qc_failure', '100% rejected at ' || st.stage_name); end if;
  if not st.qc_after then perform public._advance(st.order_id, st.seq, p_good); end if;
  perform public._log(st.order_id, st.stage_name, 'Completed', 'good ' || p_good || ', rejected ' || p_rejected || ', rework ' || p_rework);
end $$;

-- Send an outsourced stage to its vendor with the job-work challan; RM is issued first when Suru supplies it.
create or replace function public.send_outsourced(p_stage_id text, p_challan_no text, p_expected_return date default null, p_notes text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare st public.order_stages; o public.orders;
begin
  if not (public.is_planner() or public.can('procurement')) then perform public._refuse('NOT_ALLOWED', 'Only planners or procurement can send work to a vendor.'); end if;
  select * into st from public.order_stages where id = p_stage_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Stage not found.'); end if;
  if st.type <> 'outsourced' then perform public._refuse('INVALID', 'This is an in-house stage.'); end if;
  if st.status <> 'Pending' then perform public._refuse('BAD_STATE', 'This stage is already ' || st.status || '.'); end if;
  if coalesce(trim(p_challan_no),'') = '' then perform public._refuse('NO_CHALLAN', 'Enter the job-work challan number sent with the material.'); end if;
  select * into o from public.orders where id = st.order_id for update;
  perform public._assert_order_active(o);
  if o.waiting_on_rm then perform public._refuse('WAITING_ON_RM', 'This order is waiting for raw material.'); end if;
  if exists (select 1 from public.order_stages p where p.order_id = st.order_id and p.seq < st.seq and (p.status not in ('Completed','Skipped') or p.qc_status = 'awaiting')) then
    perform public._refuse('PREVIOUS_STAGE_OPEN', 'Finish the earlier stages (and their QC) first.'); end if;
  if st.qty_in <= 0 then perform public._refuse('NOTHING_TO_PROCESS', 'No quantity has reached this stage.'); end if;
  if coalesce(p_expected_return, st.expected_return) is null then perform public._refuse('NO_RETURN_DATE', 'Enter the expected return date.'); end if;
  if not coalesce((o.extra->>'rm_issued')::boolean, false) then perform public.start_production(o.id, 'normal', null); end if;
  update public.order_stages set status = 'In Progress', started_at = now(), started_by = auth.uid(), sent_on = public._today(), challan_no = p_challan_no,
         expected_return = coalesce(p_expected_return, expected_return), notes = coalesce(p_notes, notes) where id = st.id;
  update public.orders set prod_started = true, status = 'in_production' where id = o.id and status in ('accepted','awaiting_rm','in_production');
  perform public._log(o.id, st.stage_name, 'sent_to_vendor', st.qty_in || ' ' || coalesce(o.unit,'') || ' to ' || coalesce(st.vendor_name,'vendor') || ', challan ' || p_challan_no);
end $$;

-- Vendor returns the work: the received quantity waits for vendor QC (record_inspection 'outsourced_return').
create or replace function public.receive_outsourced(p_stage_id text, p_qty numeric, p_return_challan text default null, p_notes text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare st public.order_stages; o public.orders;
begin
  if not (public.is_planner() or public.can('inward')) then perform public._refuse('NOT_ALLOWED', 'Only stores / inward or planners can receive vendor returns.'); end if;
  select * into st from public.order_stages where id = p_stage_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Stage not found.'); end if;
  if st.type <> 'outsourced' or st.status <> 'In Progress' then perform public._refuse('BAD_STATE', 'This stage is not out with a vendor.'); end if;
  select * into o from public.orders where id = st.order_id for update;
  perform public._assert_order_active(o);
  if coalesce(p_qty,0) <= 0 then perform public._refuse('INVALID', 'Enter the quantity received back.'); end if;
  if p_qty > st.qty_in then perform public._refuse('QTY_MISMATCH', 'Only ' || st.qty_in || ' were sent to the vendor.'); end if;
  update public.order_stages set status = 'Completed', qty_good = p_qty, finished_at = now(), finished_by = auth.uid(), returned_on = public._today(),
         return_challan_no = p_return_challan, qc_status = 'awaiting', notes = coalesce(p_notes, notes),
         extra = extra || jsonb_build_object('not_returned', st.qty_in - p_qty) where id = st.id;
  perform public._log(o.id, st.stage_name, 'received_from_vendor', p_qty || ' of ' || st.qty_in || coalesce(', challan ' || p_return_challan, '')
                      || case when p_qty < st.qty_in then ' (' || (st.qty_in - p_qty) || ' not returned)' else '' end);
end $$;

-- ── QC ───────────────────────────────────────────────────────────────────────────────────────────
-- Failed quantity: 'scrap' (rejected_items; optional replacement order) or 'rework' (waits for decide_rework).
create or replace function public._fail_disposition(o public.orders, p_stage_name text, p_vendor text, p_failed numeric, p_reason text, p_notes text,
                                                    p_qci text, p_disposition text, p_replace boolean, p_party text)
returns void language plpgsql set search_path = '' as $$
declare v_new text;
begin
  if p_failed <= 0 then return; end if;
  if p_disposition = 'rework' then
    update public.orders set extra = extra || jsonb_build_object('pending_rework', coalesce((extra->>'pending_rework')::numeric,0) + p_failed) where id = o.id;
    perform public._log(o.id, p_stage_name, 'rework_decision_pending', p_failed || ' ' || coalesce(o.unit,'') || ' failed QC: ' || p_reason);
  else
    insert into public.rejected_items (id, order_id, item_code, description, stage_name, qty, unit, reason, party, customer, vendor, rejected_on, notes, qc_inspection_id, rm_batch_summary, extra)
    values (public.next_id('REJ'), o.id, o.customer_item_no, o.description, p_stage_name, p_failed, o.unit, p_reason, p_party, o.customer, p_vendor, public._today(), p_notes, p_qci,
            public._rm_trace(o.id), jsonb_build_object('disposition','scrap','batch', o.batch_id));
    if coalesce(p_replace,false) then
      v_new := public._create_linked_order(o.id, p_failed, 'replacement', null, 'accepted', false);
      perform public._log(o.id, p_stage_name, 'replacement_order', p_failed || ' to be remade on ' || v_new);
    end if;
  end if;
end $$;

create or replace function public._inspect_stage(p_stage_id text, p_passed numeric, p_failed numeric, p_reason text, p_notes text,
                                                 p_disposition text, p_replace boolean, p_photos jsonb)
returns text language plpgsql set search_path = '' as $$
declare st public.order_stages; o public.orders; v_qci text;
begin
  if not public.can('qc') then perform public._refuse('NOT_ALLOWED', 'Only QC can record inspection results.'); end if;
  select * into st from public.order_stages where id = p_stage_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Stage not found.'); end if;
  if coalesce(st.qc_status,'') <> 'awaiting' then perform public._refuse('BAD_STATE', 'This stage is not waiting for QC.'); end if;
  select * into o from public.orders where id = st.order_id for update;
  perform public._assert_order_active(o);
  p_passed := coalesce(p_passed,0); p_failed := coalesce(p_failed,0);
  if p_passed < 0 or p_failed < 0 or p_passed + p_failed <> st.qty_good then
    perform public._refuse('QTY_MISMATCH', 'Passed + failed must equal the ' || st.qty_good || ' sent for inspection.'); end if;
  if p_failed > 0 and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the failure reason.'); end if;
  if p_disposition not in ('scrap','rework') then perform public._refuse('INVALID', 'Failed quantity must be scrapped or reworked (BR-QC-006).'); end if;
  insert into public.qc_inspections (subject_type, order_id, order_stage_id, checkpoint, qty_inspected, qty_passed, qty_failed, result, failure_reason, notes, photos, inspector_id, extra)
  values (case when st.type = 'outsourced' then 'outsourced_return' else 'order_stage' end, o.id, st.id, 'After ' || st.stage_name,
          p_passed + p_failed, p_passed, p_failed, case when p_failed = 0 then 'pass' when p_passed = 0 then 'fail' else 'partial' end, p_reason, p_notes,
          coalesce(p_photos,'[]'), public._my_staff_id(), jsonb_build_object('disposition', case when p_failed > 0 then p_disposition end))
  returning id into v_qci;
  update public.order_stages set qc_status = case when p_failed = 0 then 'passed' when p_passed = 0 then 'failed' else 'partial' end where id = st.id;
  perform public._fail_disposition(o, st.stage_name, st.vendor_name, p_failed, p_reason, p_notes, v_qci, p_disposition, p_replace,
                                   case when st.type = 'outsourced' then 'Outsourced' else 'In-house' end);
  if p_passed = 0 and p_failed > 0 then perform public._log(o.id, st.stage_name, 'critical_qc_failure', '100% failed QC after ' || st.stage_name); end if;
  perform public._advance(o.id, st.seq, p_passed);
  perform public._log(o.id, st.stage_name, 'QC ' || case when p_failed = 0 then 'passed' else 'passed ' || p_passed || ' / failed ' || p_failed || ' (' || p_disposition || ')' end, p_reason);
  return v_qci;
end $$;

create or replace function public.inspect_stage(p_stage_id text, p_passed numeric, p_failed numeric, p_reason text default null, p_notes text default null)
returns text language plpgsql security definer set search_path = '' as $$
begin return public._inspect_stage(p_stage_id, p_passed, p_failed, p_reason, p_notes, 'scrap', false, '[]'); end $$;

-- Final inspection: passed goes into FG (batch with the order's batch ID), is reserved for the order up to what it still needs and
-- released for dispatch; any extra is surplus left free in FG (BR-MFG-010/011).
create or replace function public._final_inspection(p_order_id text, p_passed numeric, p_failed numeric, p_reason text, p_notes text, p_bin text,
                                                    p_disposition text, p_replace boolean, p_photos jsonb)
returns text language plpgsql set search_path = '' as $$
declare o public.orders; v_made numeric; v_fg text; v_batch text; v_qci text; v_last record; v_need numeric; v_alloc numeric;
begin
  if not public.can('qc') then perform public._refuse('NOT_ALLOWED', 'Only QC can record the final inspection.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Order not found.'); end if;
  if o.status = 'on_hold' then perform public._assert_order_active(o); end if;
  if o.status <> 'awaiting_final_qc' then perform public._refuse('BAD_STATE', 'This order is not waiting for final inspection.'); end if;
  select seq, qty_good, qc_after into v_last from public.order_stages where order_id = o.id and status <> 'Skipped' order by seq desc limit 1;
  v_made := case when v_last.qc_after then (select q.qty_passed from public.qc_inspections q join public.order_stages s on s.id = q.order_stage_id
                                            where s.order_id = o.id and s.seq = v_last.seq order by q.inspected_at desc, q.created_at desc limit 1) else v_last.qty_good end;
  p_passed := coalesce(p_passed,0); p_failed := coalesce(p_failed,0);
  if p_passed < 0 or p_failed < 0 or p_passed + p_failed <> coalesce(v_made,0) then
    perform public._refuse('QTY_MISMATCH', 'Passed + failed must equal the ' || coalesce(v_made,0) || ' produced.'); end if;
  if p_failed > 0 and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the failure reason.'); end if;
  if p_disposition not in ('scrap','rework') then perform public._refuse('INVALID', 'Failed quantity must be scrapped or reworked (BR-QC-006).'); end if;
  v_fg := public._fg_item_for(o.customer_item_no, o.description, o.unit);
  if p_passed > 0 then
    insert into public.fg_batches (fg_item_id, part_no, batch_no, source, order_id, manufactured_on, qty_produced, qc_status, bin, heat_no)
    values (v_fg, o.customer_item_no, o.batch_id, case when o.mfg_type = 'outsourced' then 'job_work' when o.extra->>'kind' = 'rework' then 'rework' else 'in_house' end,
            o.id, public._today(), p_passed, 'passed', p_bin,
            (select string_agg(distinct l.heat_no, ', ') from public.rm_movements m join public.rm_lots l on l.id = m.rm_lot_id where m.order_id = o.id and m.type = 'issue'))
    returning id into v_batch;
  end if;
  insert into public.qc_inspections (subject_type, order_id, fg_batch_id, checkpoint, qty_inspected, qty_passed, qty_failed, result, failure_reason, notes, photos, inspector_id, extra)
  values ('final', o.id, v_batch, 'Final inspection', p_passed + p_failed, p_passed, p_failed,
          case when p_failed = 0 then 'pass' when p_passed = 0 then 'fail' else 'partial' end, p_reason, p_notes, coalesce(p_photos,'[]'), public._my_staff_id(),
          jsonb_build_object('disposition', case when p_failed > 0 then p_disposition end)) returning id into v_qci;
  v_need := greatest(o.qty - o.qty_dispatched - public._order_alloc(o.id), 0);
  v_alloc := least(p_passed, v_need);
  if p_passed > 0 then
    insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id, reason) values (v_fg, v_batch, 'production_in', p_passed, o.id, 'Final inspection passed');
    if v_alloc > 0 then insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id, reason) values (v_fg, v_batch, 'allocate', v_alloc, o.id, 'Reserved for its order'); end if;
    if p_passed > v_alloc then perform public._log(o.id, 'Final inspection', 'surplus_to_fg', (p_passed - v_alloc) || ' ' || coalesce(o.unit,'') || ' surplus added to free FG stock'); end if;
  end if;
  perform public._fail_disposition(o, 'Final inspection', null, p_failed, p_reason, p_notes, v_qci, p_disposition, p_replace, 'In-house');
  if p_passed = 0 and p_failed > 0 then perform public._log(o.id, 'Final inspection', 'critical_qc_failure', '100% failed final inspection'); end if;
  update public.orders set status = case when p_passed > 0 or o.qty_dispatched > 0 or o.fg_qty_released > o.qty_dispatched then 'ready_for_dispatch' else 'awaiting_final_qc' end,
         fg_qty = fg_qty + v_alloc, fg_qty_released = fg_qty_released + v_alloc where id = o.id;
  perform public._log(o.id, 'Final inspection', 'passed ' || p_passed || ' / failed ' || p_failed, p_reason);
  return v_qci;
end $$;

create or replace function public.final_inspection(p_order_id text, p_passed numeric, p_failed numeric, p_reason text default null, p_notes text default null, p_bin text default null)
returns text language plpgsql security definer set search_path = '' as $$
begin return public._final_inspection(p_order_id, p_passed, p_failed, p_reason, p_notes, p_bin, 'scrap', false, '[]'); end $$;

-- QC of an FG batch taken in through add_fg / build_assembly (BR-FG-007): passed enters FG stock; if the batch belongs to an
-- order it is reserved for that order and released for dispatch.
create or replace function public._inspect_fg_batch(p_batch_id text, p_passed numeric, p_failed numeric, p_reason text, p_notes text, p_photos jsonb)
returns text language plpgsql set search_path = '' as $$
declare b public.fg_batches; o public.orders; v_qci text; v_alloc numeric := 0;
begin
  if not public.can('qc') then perform public._refuse('NOT_ALLOWED', 'Only QC can inspect finished goods.'); end if;
  select * into b from public.fg_batches where id = p_batch_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'FG batch not found.'); end if;
  if b.qc_status <> 'pending' then perform public._refuse('BAD_STATE', 'This batch has already been inspected.'); end if;
  p_passed := coalesce(p_passed,0); p_failed := coalesce(p_failed,0);
  if p_passed < 0 or p_failed < 0 or p_passed + p_failed <> b.qty_produced then
    perform public._refuse('QTY_MISMATCH', 'Passed + failed must equal the ' || b.qty_produced || ' in the batch.'); end if;
  if p_failed > 0 and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the failure reason.'); end if;
  if b.order_id is not null then select * into o from public.orders where id = b.order_id for update; perform public._assert_order_active(o); end if;
  insert into public.qc_inspections (subject_type, fg_batch_id, order_id, checkpoint, qty_inspected, qty_passed, qty_failed, result, failure_reason, notes, photos, inspector_id)
  values ('fg_batch', b.id, b.order_id, 'FG batch ' || coalesce(b.batch_no, b.id), b.qty_produced, p_passed, p_failed,
          case when p_failed = 0 then 'pass' when p_passed = 0 then 'fail' else 'partial' end, p_reason, p_notes, coalesce(p_photos,'[]'), public._my_staff_id()) returning id into v_qci;
  update public.fg_batches set qc_status = case when p_failed = 0 then 'passed' when p_passed = 0 then 'failed' else 'partial' end where id = b.id;
  if p_passed > 0 then
    insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id, reason)
    values (b.fg_item_id, b.id, case when b.source = 'customer_return' then 'customer_return' else 'production_in' end, p_passed, b.order_id, 'FG batch passed QC');
    if o.id is not null then
      v_alloc := least(p_passed, greatest(o.qty - o.qty_dispatched - public._order_alloc(o.id), 0));
      if v_alloc > 0 then
        insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id, reason) values (b.fg_item_id, b.id, 'allocate', v_alloc, o.id, 'Reserved for its order');
        update public.orders set fg_qty = fg_qty + v_alloc, fg_qty_released = fg_qty_released + v_alloc,
               status = case when status in ('accepted','in_production','awaiting_final_qc') then 'ready_for_dispatch' else status end where id = o.id;
      end if;
    end if;
  end if;
  if p_failed > 0 then
    insert into public.rejected_items (id, order_id, item_code, description, stage_name, qty, unit, reason, party, customer, fg_batch_id, rejected_on, notes, qc_inspection_id, extra)
    values (public.next_id('REJ'), b.order_id, b.part_no, (select f.name from public.fg_inventory f where f.id = b.fg_item_id), 'FG inspection', p_failed,
            (select f.uom from public.fg_inventory f where f.id = b.fg_item_id), p_reason, 'In-house', o.customer, b.id, public._today(), p_notes, v_qci,
            jsonb_build_object('disposition','scrap','batch', b.batch_no));
  end if;
  if p_passed = 0 then perform public._log(b.order_id, 'FG inspection', 'critical_qc_failure', '100% failed: batch ' || coalesce(b.batch_no, b.id)); end if;
  perform public._log(b.order_id, 'FG inspection', 'passed ' || p_passed || ' / failed ' || p_failed, coalesce(b.batch_no, b.id));
  return v_qci;
end $$;

-- Final inspection of FG taken from stock for an order (BR-FG-007: mandatory even for FG). Passed is released for dispatch;
-- failed is taken out of stock as scrap and the order needs that quantity again.
create or replace function public.release_fg_for_dispatch(p_order_id text, p_passed numeric, p_failed numeric default 0, p_reason text default null, p_notes text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_open numeric; v_qci text; v_fg text;
begin
  if not public.can('qc') then perform public._refuse('NOT_ALLOWED', 'Only QC can release finished goods for dispatch.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  perform public._assert_order_active(o);
  p_passed := coalesce(p_passed,0); p_failed := coalesce(p_failed,0);
  v_open := coalesce((o.extra->>'fg_from_stock')::numeric,0) - coalesce((o.extra->>'fg_stock_released')::numeric,0);
  if v_open <= 0 then perform public._refuse('NOTHING_TO_RELEASE', 'No stock FG on this order is waiting for final inspection.'); end if;
  if p_passed < 0 or p_failed < 0 or p_passed + p_failed = 0 or p_passed + p_failed > v_open then
    perform public._refuse('QTY_MISMATCH', 'Passed + failed must be between 1 and the ' || v_open || ' stock FG waiting.'); end if;
  if p_failed > 0 and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the failure reason.'); end if;
  select m.fg_item_id into v_fg from public.fg_movements m where m.order_id = o.id and m.type = 'allocate' order by m.moved_at limit 1;
  insert into public.qc_inspections (subject_type, order_id, checkpoint, qty_inspected, qty_passed, qty_failed, result, failure_reason, notes, inspector_id)
  values ('final', o.id, 'Final inspection — FG from stock', p_passed + p_failed, p_passed, p_failed,
          case when p_failed = 0 then 'pass' when p_passed = 0 then 'fail' else 'partial' end, p_reason, p_notes, public._my_staff_id()) returning id into v_qci;
  if p_failed > 0 then
    insert into public.fg_movements (fg_item_id, type, qty, order_id, reason) values
      (v_fg, 'deallocate', -p_failed, o.id, 'Failed final inspection'), (v_fg, 'scrap', -p_failed, o.id, 'Failed final inspection: ' || p_reason);
    insert into public.rejected_items (id, order_id, item_code, description, stage_name, qty, unit, reason, party, customer, rejected_on, notes, qc_inspection_id, extra)
    values (public.next_id('REJ'), o.id, o.customer_item_no, o.description, 'Final inspection (FG stock)', p_failed, o.unit, p_reason, 'In-house', o.customer, public._today(), p_notes, v_qci,
            jsonb_build_object('disposition','scrap'));
  end if;
  update public.orders set fg_qty_released = fg_qty_released + p_passed, fg_qty = fg_qty - p_failed,
         extra = extra || jsonb_build_object('fg_stock_released', coalesce((extra->>'fg_stock_released')::numeric,0) + p_passed + p_failed,
                                             'fg_from_stock', coalesce((extra->>'fg_from_stock')::numeric,0) - p_failed)
   where id = o.id;
  perform public._log(o.id, 'Final inspection', 'fg_released', p_passed || ' released for dispatch' || case when p_failed > 0 then ', ' || p_failed || ' scrapped: ' || p_reason else '' end);
  return v_qci;
end $$;

-- One entry point for every QC checkpoint (BR-QC-001). p_checkpoint:
--   'stage' / 'outsourced_return' (subject = order_stages.id), 'final' (subject = orders.id), 'fg_release' (subject = orders.id),
--   'fg_batch' (subject = fg_batches.id), 'rm_lot' (subject = rm_lots.id).
-- p_disposition for failed production quantity: 'scrap' (default) or 'rework'; p_replace = remake scrapped quantity on a new order.
create or replace function public.record_inspection(p_checkpoint text, p_subject_id text, p_passed numeric, p_failed numeric default 0,
                                                    p_reason text default null, p_notes text default null, p_disposition text default 'scrap',
                                                    p_replace boolean default false, p_photos jsonb default '[]', p_bin text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare v_qci text;
begin
  if not public.can('qc') then perform public._refuse('NOT_ALLOWED', 'Only QC can record inspection results.'); end if;
  p_disposition := coalesce(p_disposition, 'scrap');
  case p_checkpoint
    when 'stage', 'outsourced_return' then v_qci := public._inspect_stage(p_subject_id, p_passed, p_failed, p_reason, p_notes, p_disposition, p_replace, p_photos);
    when 'final' then v_qci := public._final_inspection(p_subject_id, p_passed, p_failed, p_reason, p_notes, p_bin, p_disposition, p_replace, p_photos);
    when 'fg_release' then v_qci := public.release_fg_for_dispatch(p_subject_id, p_passed, p_failed, p_reason, p_notes);
    when 'fg_batch' then v_qci := public._inspect_fg_batch(p_subject_id, p_passed, p_failed, p_reason, p_notes, p_photos);
    when 'rm_lot' then
      v_qci := public.inspect_rm_lot(p_subject_id, p_passed, p_failed, p_reason, p_notes);
      update public.qc_inspections set photos = coalesce(p_photos,'[]') where id = v_qci;
    else perform public._refuse('INVALID', 'Unknown inspection checkpoint ' || coalesce(p_checkpoint,'') || '.');
  end case;
  return v_qci;
end $$;

-- Rework decision (Matrix: Rework → QC/PPC → In Production). Pending rework quantity becomes a linked rework order with its own
-- batch (BR-RWK-001/002), in-house stages or a vendor (BR-RWK-003), and QC after its last stage (BR-RWK-005); or it is scrapped.
create or replace function public.decide_rework(p_order_id text, p_qty numeric, p_action text, p_stages jsonb default '[]', p_vendor_id text default null,
                                                p_return_date date default null, p_reason text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_pending numeric; v_new text := null; v_stages jsonb;
begin
  if not (public.can('qc') or public.is_planner()) then perform public._refuse('NOT_ALLOWED', 'Only QC or PPC can decide on rework.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  perform public._assert_order_active(o);
  v_pending := coalesce((o.extra->>'pending_rework')::numeric, 0);
  if coalesce(p_qty,0) <= 0 or p_qty > v_pending then perform public._refuse('QTY_MISMATCH', 'Only ' || v_pending || ' are waiting for a rework decision.'); end if;
  if p_action = 'scrap' then
    if coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for scrapping.'); end if;
    perform public._fail_disposition(o, 'Rework decision', null, p_qty, p_reason, null, null, 'scrap', false, 'In-house');
  elsif p_action = 'rework' then
    if p_vendor_id is not null then
      if p_return_date is null then perform public._refuse('NO_RETURN_DATE', 'Enter expected return date.'); end if;
      if not exists (select 1 from public.suppliers where id = p_vendor_id) then perform public._refuse('NOT_FOUND', 'Vendor not found.'); end if;
      v_stages := jsonb_build_array(jsonb_build_object('stage_name', 'Rework — ' || (select name from public.suppliers where id = p_vendor_id), 'type', 'outsourced',
                                                       'vendor_id', p_vendor_id, 'expected_return', p_return_date, 'qc_after', true));
    else
      if jsonb_array_length(coalesce(p_stages,'[]')) = 0 then perform public._refuse('NO_STAGES', 'Select the rework stages, or a vendor.'); end if;
      v_stages := p_stages;
    end if;
    v_new := public._create_linked_order(o.id, p_qty, 'rework', v_stages, 'accepted', false);
    perform public._log(o.id, 'Rework decision', 'rework_order', p_qty || ' ' || coalesce(o.unit,'') || ' to rework order ' || v_new || coalesce(' — ' || p_reason, ''));
  else
    perform public._refuse('INVALID', 'Choose rework or scrap.');
  end if;
  update public.orders set extra = extra || jsonb_build_object('pending_rework', v_pending - p_qty) where id = o.id;
  return v_new;
end $$;

-- ── Raw material ─────────────────────────────────────────────────────────────────────────────────
-- Raise a draft RM order: manually (floor "order raw material now", SCN-040) or for a shortfall. Procurement places it.
create or replace function public.raise_rm_order(p_rm_stock_id text, p_qty numeric, p_linked_order text default null, p_supplier_id text default null,
                                                 p_expected_date date default null, p_note text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare v_id text;
begin
  if not (public.can('procurement') or public.can('prodqueue') or public.can('rminv')) then perform public._refuse('NOT_ALLOWED', 'You cannot raise RM orders.'); end if;
  if coalesce(p_qty,0) <= 0 then perform public._refuse('INVALID', 'Enter the quantity needed.'); end if;
  if p_linked_order is not null and not exists (select 1 from public.orders where id = p_linked_order and status not in ('cancelled','closed')) then
    perform public._refuse('NOT_FOUND', 'Open order ' || p_linked_order || ' not found.'); end if;
  v_id := public._draft_rm_order(p_rm_stock_id, p_qty, p_linked_order, p_supplier_id, p_expected_date, p_note);
  perform public._log(p_linked_order, 'Procurement', 'rm_order_raised', v_id || ' × ' || p_qty || coalesce(' — ' || p_note, ''));
  return v_id;
end $$;

-- Place an RM order (re-created, same argument): draft → ordered. Procurement fills vendor, rate and expected date on the draft first.
create or replace function public.place_rm_order(p_rm_order_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.rm_orders; v_sup public.suppliers;
begin
  if not public.can('procurement') then perform public._refuse('NOT_ALLOWED', 'Only procurement roles can place RM orders.'); end if;
  select * into r from public.rm_orders where id = p_rm_order_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'RM order not found.'); end if;
  if coalesce(r.status,'draft') <> 'draft' then perform public._refuse('BAD_STATE', 'Only a draft RM order can be placed.'); end if;
  if r.supplier_id is null or coalesce(r.qty,0) <= 0 then perform public._refuse('INVALID', 'Choose a supplier and quantity first.'); end if;
  select * into v_sup from public.suppliers where id = r.supplier_id;
  update public.rm_orders set status = 'ordered', ordered_on = public._today(), supplier_name = coalesce(v_sup.name, supplier_name) where id = r.id;
  perform public._log(r.linked_order, null, 'rm_order_placed', r.id || ' ' || coalesce(r.material,'') || ' × ' || r.qty || ' ' || coalesce(r.unit,'') || ' from ' || coalesce(v_sup.name, r.supplier_name, ''));
end $$;

-- Test certificate arrived for a lot that was waiting for it: the lot can now be inspected.
create or replace function public.record_tc(p_lot_id text, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare l public.rm_lots;
begin
  if not (public.can('inward') or public.can('qc')) then perform public._refuse('NOT_ALLOWED', 'Only stores / inward or QC can record a test certificate.'); end if;
  select * into l from public.rm_lots where id = p_lot_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'GRN lot not found.'); end if;
  if l.status <> 'tc_pending' then perform public._refuse('BAD_STATE', 'This lot is not waiting for a test certificate.'); end if;
  update public.rm_lots set tc_status = 'received', status = 'awaiting_inspection', extra = extra || jsonb_build_object('tc_note', p_note, 'tc_at', now()) where id = l.id;
  if l.rm_order_id is not null then update public.rm_orders set tc_status = 'received' where id = l.rm_order_id; end if;
  perform public._log(null, 'RM inward', 'tc_received', l.id);
end $$;

-- Issue RM to an order by hand (re-created on the shared FIFO helper; same rules as before).
create or replace function public.issue_rm_to_order(p_rm_stock_id text, p_order_id text, p_qty numeric, p_lot_id text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not (public.can('rminv') or public.can('prodqueue')) then perform public._refuse('NOT_ALLOWED', 'You cannot issue raw material.'); end if;
  if coalesce(p_qty,0) <= 0 then perform public._refuse('INVALID', 'Enter the quantity to issue.'); end if;
  if not exists (select 1 from public.orders where id = p_order_id and status not in ('cancelled','closed')) then perform public._refuse('NOT_FOUND', 'Open order not found.'); end if;
  if not exists (select 1 from public.rm_stock where id = p_rm_stock_id) then perform public._refuse('NOT_FOUND', 'RM item not found.'); end if;
  perform public._issue_fifo(p_rm_stock_id, p_order_id, p_qty, p_lot_id, 'Issued to order');
  perform public._log(p_order_id, 'RM issue', 'issued', p_rm_stock_id || ' × ' || p_qty);
end $$;

-- BR-PROC-007: RM for an order waiting on raw material is allocated only on explicit confirmation. Confirming issues it to the
-- order (so nobody else can use it) and the order becomes startable.
create or replace function public.confirm_rm_for_waiting_order(p_order_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders; r record; v_short text;
begin
  if not (public.can('procurement') or public.is_planner()) then perform public._refuse('NOT_ALLOWED', 'Only procurement or planners can allocate RM to a waiting order.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  perform public._assert_order_active(o);
  if not o.waiting_on_rm then perform public._refuse('BAD_STATE', 'This order is not waiting for raw material.'); end if;
  select string_agg(round(x.required - x.on_hand, 3) || ' ' || coalesce(x.unit,'') || ' of ' || x.label, ', ') into v_short
    from public._rm_requirement(o.code_norm, o.mfg_qty) x where x.on_hand < x.required;
  if v_short is not null then perform public._refuse('RM_STILL_SHORT', 'Still short: ' || v_short || '. Wait for the GRN to pass inspection.'); end if;
  for r in select * from public._rm_requirement(o.code_norm, o.mfg_qty) loop
    if r.required > 0 then perform public._issue_fifo(r.rm_stock_id, o.id, r.required, null, 'Allocated on confirmation (BR-PROC-007)'); end if;
  end loop;
  update public.orders set waiting_on_rm = false, status = 'accepted', extra = extra || jsonb_build_object('rm_issued', true, 'rm_issue_mode', 'confirmed', 'rm_confirmed_by', public._my_name()) where id = o.id;
  perform public._log(o.id, 'Procurement', 'rm_confirmed', 'RM allocated; order can start');
end $$;

-- Return unused RM from an order to stock (back into the lots it came from, latest issue first).
create or replace function public.return_rm(p_rm_stock_id text, p_order_id text, p_qty numeric, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_net numeric; v_left numeric := p_qty; lot record; v_take numeric; v_unit text;
begin
  if not (public.can('rminv') or public.can('prodqueue')) then perform public._refuse('NOT_ALLOWED', 'You cannot return raw material.'); end if;
  if coalesce(p_qty,0) <= 0 then perform public._refuse('INVALID', 'Enter the quantity returned.'); end if;
  perform 1 from public.rm_stock where id = p_rm_stock_id for update;
  select uom into v_unit from public.rm_stock where id = p_rm_stock_id;
  select coalesce(-sum(qty),0) into v_net from public.rm_movements where rm_stock_id = p_rm_stock_id and order_id = p_order_id and type in ('issue','return');
  if p_qty > v_net then perform public._refuse('RETURN_TOO_MUCH', 'Only ' || v_net || ' ' || coalesce(v_unit,'') || ' of this material is with order ' || p_order_id || '.'); end if;
  for lot in select m.rm_lot_id, -sum(m.qty) net, max(m.moved_at) last_at from public.rm_movements m
             where m.rm_stock_id = p_rm_stock_id and m.order_id = p_order_id and m.type in ('issue','return')
             group by m.rm_lot_id having -sum(m.qty) > 0 order by max(m.moved_at) desc loop
    exit when v_left <= 0;
    v_take := least(v_left, lot.net);
    insert into public.rm_movements (rm_stock_id, rm_lot_id, type, qty, unit, order_id, reason) values (p_rm_stock_id, lot.rm_lot_id, 'return', v_take, coalesce(v_unit,'kg'), p_order_id, coalesce(p_reason, 'Returned from order'));
    v_left := v_left - v_take;
  end loop;
  perform public._log(p_order_id, 'RM return', 'returned', p_rm_stock_id || ' × ' || p_qty || coalesce(' — ' || p_reason, ''));
end $$;

-- Manual stock corrections (BR-INV-007, SCN-026/056): reason mandatory, never below zero, logged with before/after.
create or replace function public.adjust_rm_stock(p_rm_stock_id text, p_qty numeric, p_reason text, p_lot_id text default null, p_scrap boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare v_before numeric; v_unit text;
begin
  if not (public.can('rminv') and (public.is_planner() or public.has_role(array['store','purchase']))) then perform public._refuse('NOT_ALLOWED', 'Only stores or planners can correct RM stock.'); end if;
  if coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for the stock correction.'); end if;
  if coalesce(p_qty,0) = 0 then perform public._refuse('INVALID', 'Enter the quantity to add (+) or remove (−).'); end if;
  if p_scrap and p_qty > 0 then perform public._refuse('INVALID', 'Scrap removes stock: enter a negative quantity.'); end if;
  perform 1 from public.rm_stock where id = p_rm_stock_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'RM item not found.'); end if;
  select uom into v_unit from public.rm_stock where id = p_rm_stock_id;
  select coalesce(sum(qty),0) into v_before from public.rm_movements where rm_stock_id = p_rm_stock_id;
  if v_before + p_qty < 0 then perform public._refuse('NEGATIVE_STOCK', 'Only ' || v_before || ' ' || coalesce(v_unit,'') || ' in stock; it cannot go below zero.'); end if;
  insert into public.rm_movements (rm_stock_id, rm_lot_id, type, qty, unit, reason, extra)
  values (p_rm_stock_id, p_lot_id, case when p_scrap then 'scrap' else 'adjustment' end, p_qty, coalesce(v_unit,'kg'), p_reason, jsonb_build_object('before', v_before, 'after', v_before + p_qty));
  perform public._log(null, 'RM stock', case when p_scrap then 'rm_scrapped' else 'rm_adjusted' end, p_rm_stock_id || ': ' || v_before || ' → ' || (v_before + p_qty) || ' — ' || p_reason);
end $$;

create or replace function public.adjust_fg_stock(p_fg_item_id text, p_qty numeric, p_reason text, p_batch_id text default null, p_scrap boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare v_before numeric; v_alloc numeric;
begin
  if not public.can('fgtools') then perform public._refuse('NOT_ALLOWED', 'Only FG / tools roles can correct FG stock.'); end if;
  if coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for the stock correction.'); end if;
  if coalesce(p_qty,0) = 0 then perform public._refuse('INVALID', 'Enter the quantity to add (+) or remove (−).'); end if;
  if p_scrap and p_qty > 0 then perform public._refuse('INVALID', 'Scrap removes stock: enter a negative quantity.'); end if;
  perform 1 from public.fg_inventory where id = p_fg_item_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'FG item not found.'); end if;
  select on_hand, allocated into v_before, v_alloc from public.fg_stock_balance where fg_item_id = p_fg_item_id;
  if v_before + p_qty < 0 then perform public._refuse('NEGATIVE_STOCK', 'Only ' || v_before || ' in stock; it cannot go below zero.'); end if;
  if v_before + p_qty < v_alloc then perform public._refuse('RESERVED', v_alloc || ' are reserved for orders; release them first.'); end if;
  insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, reason, extra)
  values (p_fg_item_id, p_batch_id, case when p_scrap then 'scrap' else 'adjustment' end, p_qty, p_reason, jsonb_build_object('before', v_before, 'after', v_before + p_qty));
  perform public._log(null, 'FG stock', case when p_scrap then 'fg_scrapped' else 'fg_adjusted' end, p_fg_item_id || ': ' || v_before || ' → ' || (v_before + p_qty) || ' — ' || p_reason);
end $$;

-- ── Finished goods ───────────────────────────────────────────────────────────────────────────────
-- Take finished goods into stock. 'opening' (pre-ERP stock) enters stock at once with a -FG batch ID and needs a reason.
-- Every other source (job work, purchase, customer return, rework, surplus from an order) waits for FG QC (record_inspection 'fg_batch').
create or replace function public.add_fg(p_part_no text, p_qty numeric, p_source text, p_order_id text default null, p_heat_no text default null,
                                         p_vendor_or_operator text default null, p_bin text default null, p_reason text default null, p_manufactured_on date default null)
returns text language plpgsql security definer set search_path = '' as $$
declare v_fg text; v_batch text; o public.orders; v_no text;
begin
  if not (public.can('fgtools') or public.can('prodqueue')) then perform public._refuse('NOT_ALLOWED', 'You cannot take finished goods into stock.'); end if;
  if coalesce(trim(p_part_no),'') = '' then perform public._refuse('NO_PRODUCT_CODE', 'Enter the Product Code.'); end if;
  if coalesce(p_qty,0) <= 0 then perform public._refuse('INVALID', 'Enter the quantity.'); end if;
  if p_source not in ('in_house','job_work','purchase','opening','customer_return','rework') then perform public._refuse('INVALID', 'Unknown FG source.'); end if;
  if p_source in ('opening','customer_return') and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason / reference (audit, BR-INV-007).'); end if;
  if p_order_id is not null then
    select * into o from public.orders where id = p_order_id for update;
    perform public._assert_order_active(o);
    if o.code_norm <> public.norm_code(p_part_no) then perform public._refuse('WRONG_PRODUCT', 'Order ' || o.id || ' is for ' || o.customer_item_no || ', not ' || p_part_no || '.'); end if;
    if p_source = 'in_house' and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Surplus from an order needs a reason (BR-MFG-011).'); end if;
  end if;
  v_fg := public._fg_item_for(p_part_no, null, null);
  v_no := case when o.id is not null then o.batch_id else public._next_batch_id(p_part_no, p_source = 'opening') end;
  insert into public.fg_batches (fg_item_id, part_no, batch_no, source, vendor_or_operator, order_id, heat_no, manufactured_on, qty_produced, qc_status, bin, extra)
  values (v_fg, p_part_no, v_no, p_source, p_vendor_or_operator, case when p_source = 'in_house' then null else o.id end, p_heat_no, coalesce(p_manufactured_on, public._today()), p_qty,
          case when p_source = 'opening' then 'not_required' else 'pending' end, p_bin, jsonb_build_object('reason', p_reason, 'from_order', o.id))
  returning id into v_batch;
  if p_source = 'opening' then
    insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, reason) values (v_fg, v_batch, 'opening', p_qty, p_reason);
  end if;
  perform public._log(o.id, 'FG', case when p_source = 'in_house' and o.id is not null then 'surplus' else 'fg_' || p_source end,
                      v_no || ' × ' || p_qty || ' ' || p_part_no || coalesce(' — ' || p_reason, ''));
  return v_batch;
end $$;

-- Reserve free FG for an order by hand (BR-INV-004..006: reason required). It still needs QC release before dispatch.
create or replace function public.allocate_fg(p_order_id text, p_qty numeric, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_fg text; v_avail numeric; v_need numeric;
begin
  if not (public.can('poinbox') or public.can('fgtools')) then perform public._refuse('NOT_ALLOWED', 'You cannot reserve finished goods.'); end if;
  if coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for the manual allocation (BR-INV-006).'); end if;
  select * into o from public.orders where id = p_order_id for update;
  perform public._assert_order_active(o);
  if o.status in ('dispatched') then perform public._refuse('BAD_STATE', 'This order is already dispatched.'); end if;
  select b.fg_item_id, b.available into v_fg, v_avail from public.fg_stock_balance b where b.code_norm = o.code_norm order by b.available desc limit 1;
  v_need := o.qty - o.qty_dispatched - public._order_alloc(o.id);
  if coalesce(p_qty,0) <= 0 or p_qty > v_need then perform public._refuse('QTY_MISMATCH', 'This order needs only ' || greatest(v_need,0) || ' more.'); end if;
  if v_fg is null or v_avail < p_qty then perform public._refuse('FG_SHORT', 'Only ' || coalesce(v_avail,0) || ' free in finished goods.'); end if;
  insert into public.fg_movements (fg_item_id, type, qty, order_id, reason) values (v_fg, 'allocate', p_qty, o.id, 'Manual allocation: ' || p_reason);
  update public.orders set fg_qty = fg_qty + p_qty, extra = extra || jsonb_build_object('fg_from_stock', coalesce((extra->>'fg_from_stock')::numeric,0) + p_qty) where id = o.id;
  perform public._log(o.id, 'FG', 'fg_allocated', p_qty || ' reserved — ' || p_reason);
end $$;

-- Release an order's reservation back to free stock (SCN-053). Quantity already released for dispatch cannot be taken back here.
create or replace function public.deallocate_fg(p_order_id text, p_qty numeric, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_free numeric; v_fg text; v_stock_open numeric;
begin
  if not (public.can('poinbox') or public.can('fgtools')) then perform public._refuse('NOT_ALLOWED', 'You cannot release finished goods reservations.'); end if;
  if coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for releasing the reservation.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Order not found.'); end if;
  v_free := public._order_alloc(o.id) - greatest(o.fg_qty_released - o.qty_dispatched, 0);
  if coalesce(p_qty,0) <= 0 or p_qty > v_free then perform public._refuse('QTY_MISMATCH', 'Only ' || greatest(v_free,0) || ' can be released (the rest is cleared for dispatch).'); end if;
  select m.fg_item_id into v_fg from public.fg_movements m where m.order_id = o.id and m.type = 'allocate' order by m.moved_at desc limit 1;
  insert into public.fg_movements (fg_item_id, type, qty, order_id, reason) values (v_fg, 'deallocate', -p_qty, o.id, 'Released: ' || p_reason);
  v_stock_open := coalesce((o.extra->>'fg_from_stock')::numeric,0) - coalesce((o.extra->>'fg_stock_released')::numeric,0);
  update public.orders set fg_qty = greatest(fg_qty - p_qty, 0),
         extra = extra || jsonb_build_object('fg_from_stock', coalesce((extra->>'fg_from_stock')::numeric,0) - least(p_qty, greatest(v_stock_open,0))) where id = o.id;
  perform public._log(o.id, 'FG', 'fg_deallocated', p_qty || ' released — ' || p_reason);
end $$;

-- Assembly batch (BR-ASM-002..006): assemblable = smallest component availability; partial allowed; the batch waits for FG QC.
create or replace function public.build_assembly(p_order_id text, p_qty numeric, p_notes text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare o public.orders; c jsonb; v_per numeric; v_fg text; v_avail numeric; v_can numeric := null; v_done numeric; v_left numeric; v_batch text; v_res numeric; v_out numeric; v_fga text;
begin
  if not (public.is_planner() or public.can('prodqueue')) then perform public._refuse('NOT_ALLOWED', 'Only production roles can build assemblies.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  perform public._assert_order_active(o);
  if o.part_type <> 'assembly' or jsonb_array_length(coalesce(o.assembly_components,'[]')) = 0 then perform public._refuse('NOT_ASSEMBLY', 'This order has no assembly components (BR-ASM-001).'); end if;
  v_done := coalesce((o.extra->>'assembled')::numeric, 0);
  v_left := o.mfg_qty - v_done;
  if v_left <= 0 then perform public._refuse('BAD_STATE', 'All ' || o.mfg_qty || ' are already assembled.'); end if;
  for c in select * from jsonb_array_elements(o.assembly_components) loop
    v_per := coalesce(nullif(c->>'qty','')::numeric, nullif(c->>'qtyPer','')::numeric, 1);
    select b.fg_item_id, b.available into v_fg, v_avail from public.fg_stock_balance b where b.code_norm = public.norm_code(c->>'partNo') order by b.available desc limit 1;
    v_avail := coalesce(v_avail,0) + case when v_fg is null then 0 else (select coalesce(sum(m.qty),0) from public.fg_movements m where m.order_id = o.id and m.fg_item_id = v_fg and m.type in ('allocate','deallocate')) end;
    v_can := least(coalesce(v_can, floor(v_avail / v_per)), floor(v_avail / v_per));
  end loop;
  v_can := least(greatest(v_can, 0), v_left);
  if v_can <= 0 then
    update public.orders set extra = extra || jsonb_build_object('assembly_status', 'Awaiting Components') where id = o.id;
    perform public._refuse('COMPONENTS_SHORT', 'Awaiting components: no complete assembly can be built now.'); end if;
  if coalesce(p_qty,0) <= 0 or p_qty > v_can then perform public._refuse('COMPONENTS_SHORT', 'Components are available for only ' || v_can || ' assemblies.'); end if;
  for c in select * from jsonb_array_elements(o.assembly_components) loop
    v_per := coalesce(nullif(c->>'qty','')::numeric, nullif(c->>'qtyPer','')::numeric, 1);
    v_out := v_per * p_qty;
    select b.fg_item_id into v_fg from public.fg_stock_balance b where b.code_norm = public.norm_code(c->>'partNo') order by b.available desc limit 1;
    select coalesce(sum(m.qty),0) into v_res from public.fg_movements m where m.order_id = o.id and m.fg_item_id = v_fg and m.type in ('allocate','deallocate');
    if v_res > 0 then insert into public.fg_movements (fg_item_id, type, qty, order_id, reason) values (v_fg, 'deallocate', -least(v_res, v_out), o.id, 'Used in assembly'); end if;
    insert into public.fg_movements (fg_item_id, type, qty, order_id, reason, extra) values (v_fg, 'adjustment', -v_out, o.id, 'Used in assembly ' || o.batch_id, '{"kind":"assembly_out"}');
  end loop;
  v_fga := public._fg_item_for(o.customer_item_no, o.description, o.unit);
  insert into public.fg_batches (fg_item_id, part_no, batch_no, source, order_id, manufactured_on, qty_produced, qc_status, extra)
  values (v_fga, o.customer_item_no, o.batch_id, 'in_house', o.id, public._today(), p_qty, 'pending', jsonb_build_object('assembly', true, 'notes', p_notes)) returning id into v_batch;
  update public.orders set prod_started = true, status = case when status in ('accepted','in_production') then 'in_production' else status end,
         extra = extra || jsonb_build_object('assembled', v_done + p_qty, 'assembly_status', case when v_done + p_qty >= o.mfg_qty then 'Complete' else 'Partial' end)
   where id = o.id;
  perform public._log(o.id, 'Assembly', 'assembly_batch', p_qty || ' assembled (' || (v_done + p_qty) || ' of ' || o.mfg_qty || '), batch ' || v_batch || ' waiting for QC');
  return v_batch;
end $$;

-- ── Dispatch ─────────────────────────────────────────────────────────────────────────────────────
-- Draft shipment for one customer; may carry several orders / POs (BR-DSP-002). p_lines: [{"order_id":"ORD-00001","qty":5,"fg_batch_id":null}]
create or replace function public.create_dispatch(p_lines jsonb, p_ship_to text default null, p_invoice_no text default null, p_invoice_date date default null,
                                                  p_vehicle_no text default null, p_transporter text default null, p_lr_no text default null, p_queue_id text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare l jsonb; o public.orders; v_id text; v_cust text; v_custname text; v_qty numeric; v_drafted numeric; n int := 0;
begin
  if not public.has_role(array['admin','dispatch']) then perform public._refuse('NOT_ALLOWED', 'Only the dispatch team can create dispatches.'); end if;
  if jsonb_array_length(coalesce(p_lines,'[]')) = 0 then perform public._refuse('EMPTY', 'Add at least one line.'); end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    select * into o from public.orders where id = l->>'order_id' for update;
    perform public._assert_order_active(o);
    if o.status not in ('ready_for_dispatch','partially_dispatched') then perform public._refuse('BAD_STATE', 'Order ' || o.id || ' is not ready for dispatch (' || o.status || ').'); end if;
    v_qty := coalesce(nullif(l->>'qty','')::numeric, 0);
    if v_qty <= 0 then perform public._refuse('INVALID', 'Enter the quantity for order ' || o.id || '.'); end if;
    select coalesce(sum(dl.qty),0) into v_drafted from public.dispatch_lines dl join public.dispatches d on d.id = dl.dispatch_id where dl.order_id = o.id and d.status = 'draft';
    if v_qty + v_drafted > o.fg_qty_released - o.qty_dispatched then
      perform public._refuse('NOT_RELEASED', 'Order ' || o.id || ' has only ' || greatest(o.fg_qty_released - o.qty_dispatched - v_drafted, 0) || ' passed final inspection and not yet on a shipment.'); end if;
    if v_cust is null then
      select p.customer_id, p.customer_name into v_cust, v_custname from public.purchase_orders p where p.id = o.po_id;
      v_custname := coalesce(v_custname, o.customer);
    elsif v_cust is distinct from (select p.customer_id from public.purchase_orders p where p.id = o.po_id) then
      perform public._refuse('MIXED_CUSTOMERS', 'One shipment goes to one customer: order ' || o.id || ' is for another customer.');
    end if;
  end loop;
  insert into public.dispatches (dispatch_queue_id, customer_id, customer_name, ship_to, status, invoice_no, invoice_date, vehicle_no, transporter, lr_no)
  values (p_queue_id, v_cust, v_custname, p_ship_to, 'draft', p_invoice_no, p_invoice_date, p_vehicle_no, p_transporter, p_lr_no) returning id into v_id;
  for l in select * from jsonb_array_elements(p_lines) loop
    select * into o from public.orders where id = l->>'order_id';
    insert into public.dispatch_lines (dispatch_id, order_id, po_item_id, fg_batch_id, part_no, description, qty, unit)
    values (v_id, o.id, o.po_item_id, nullif(l->>'fg_batch_id',''), o.customer_item_no, o.description, (l->>'qty')::numeric, o.unit);
    n := n + 1;
  end loop;
  perform public._log(null, 'Dispatch', 'dispatch_created', v_id || ' for ' || coalesce(v_custname,'') || ' (' || n || ' lines)');
  return v_id;
end $$;

-- Confirm a draft dispatch (re-created): also refuses held orders and quantity not released by final inspection (BR-FG-007).
create or replace function public.confirm_dispatch(p_dispatch_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.dispatches; ln record; v_fg text; v_avail numeric; v_po_qty numeric; v_done numeric; o public.orders; v_res numeric;
begin
  if not public.has_role(array['admin','dispatch']) then perform public._refuse('NOT_ALLOWED', 'Only the dispatch team can confirm dispatches.'); end if;
  select * into d from public.dispatches where id = p_dispatch_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Dispatch not found.'); end if;
  if d.status <> 'draft' then perform public._refuse('BAD_STATE', 'This dispatch is already ' || d.status || '.'); end if;
  if not exists (select 1 from public.dispatch_lines where dispatch_id = d.id) then perform public._refuse('EMPTY', 'Add at least one line.'); end if;
  if coalesce(trim(d.invoice_no),'') = '' then perform public._refuse('NO_INVOICE', 'Enter the invoice number before dispatching.'); end if;
  for ln in select * from public.dispatch_lines where dispatch_id = d.id order by created_at, id loop
    select * into o from public.orders where id = ln.order_id for update;
    if o.id is not null and o.status = 'on_hold' then perform public._assert_order_active(o); end if;
    if o.id is null or o.status not in ('ready_for_dispatch','partially_dispatched') then
      perform public._refuse('BAD_STATE', 'Order ' || coalesce(ln.order_id,'?') || ' is not ready for dispatch.'); end if;
    if ln.qty > o.qty - o.qty_dispatched then perform public._refuse('OVER_DISPATCH', 'Order ' || o.id || ' has only ' || (o.qty - o.qty_dispatched) || ' left to dispatch.'); end if;
    v_fg := public._fg_item_for(o.customer_item_no, o.description, o.unit);
    select b.on_hand into v_avail from public.fg_stock_balance b where b.fg_item_id = v_fg;
    if coalesce(v_avail,0) < ln.qty then perform public._refuse('FG_SHORT', 'Only ' || coalesce(v_avail,0) || ' in finished goods for ' || o.customer_item_no || '.'); end if;
    if ln.qty > o.fg_qty_released - o.qty_dispatched then
      perform public._refuse('NOT_RELEASED', 'Only ' || greatest(o.fg_qty_released - o.qty_dispatched, 0) || ' of order ' || o.id || ' have passed final inspection (BR-FG-007).'); end if;
    v_res := least(ln.qty, public._order_alloc(o.id));
    insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id, dispatch_id, reason) values (v_fg, ln.fg_batch_id, 'dispatch_out', -ln.qty, o.id, d.id, 'Dispatched');
    if v_res > 0 then insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id, dispatch_id, reason) values (v_fg, ln.fg_batch_id, 'deallocate', -v_res, o.id, d.id, 'Dispatched'); end if;
    update public.orders set qty_dispatched = qty_dispatched + ln.qty,
           status = case when qty_dispatched + ln.qty >= qty then 'dispatched' else 'partially_dispatched' end where id = o.id;
    if o.po_item_id is not null then
      update public.po_items set qty_dispatched = qty_dispatched + ln.qty where id = o.po_item_id returning qty, qty_dispatched into v_po_qty, v_done;
      if v_done >= v_po_qty then update public.po_items set status = 'dispatched' where id = o.po_item_id; end if;
    end if;
    perform public._log(o.id, 'Dispatch', 'dispatched', ln.qty || ' on ' || d.id || ' (invoice ' || d.invoice_no || ')');
  end loop;
  update public.dispatches set status = 'dispatched', dispatched_on = coalesce(dispatched_on, public._today()) where id = d.id;
end $$;

-- Reverse a dispatch before it is frozen (BR-DSP-008, SCN-019): stock comes back, reserved again for the orders; the shipment returns to draft.
create or replace function public.reverse_dispatch(p_dispatch_id text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.dispatches; ln record; o public.orders; v_fg text;
begin
  if not public.has_role(array['admin','dispatch']) then perform public._refuse('NOT_ALLOWED', 'Only the dispatch team can reverse dispatches.'); end if;
  if coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for reversing this dispatch.'); end if;
  select * into d from public.dispatches where id = p_dispatch_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Dispatch not found.'); end if;
  if d.status = 'frozen' then perform public._refuse('FROZEN', 'A frozen dispatch is read-only and cannot be reversed (BR-DSP-007).'); end if;
  if d.status <> 'dispatched' then perform public._refuse('BAD_STATE', 'Only a dispatched shipment can be reversed.'); end if;
  for ln in select * from public.dispatch_lines where dispatch_id = d.id loop
    select * into o from public.orders where id = ln.order_id for update;
    select m.fg_item_id into v_fg from public.fg_movements m where m.dispatch_id = d.id and m.order_id = o.id and m.type = 'dispatch_out' limit 1;
    insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id, dispatch_id, reason, extra) values
      (v_fg, ln.fg_batch_id, 'adjustment', ln.qty, o.id, d.id, 'Dispatch reversed: ' || p_reason, '{"kind":"dispatch_reversal"}');
    insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id, dispatch_id, reason) values
      (v_fg, ln.fg_batch_id, 'allocate', ln.qty, o.id, d.id, 'Dispatch reversed: ' || p_reason);
    update public.orders set qty_dispatched = qty_dispatched - ln.qty,
           status = case when qty_dispatched - ln.qty > 0 then 'partially_dispatched' else 'ready_for_dispatch' end where id = o.id;
    if o.po_item_id is not null then
      update public.po_items set qty_dispatched = qty_dispatched - ln.qty, status = case when status = 'dispatched' then 'accepted' else status end where id = o.po_item_id;
    end if;
    perform public._log(o.id, 'Dispatch', 'dispatch_reversed', ln.qty || ' back from ' || d.id || ' — ' || p_reason);
  end loop;
  update public.dispatches set status = 'draft', dispatched_on = null,
         extra = extra || jsonb_build_object('reversals', coalesce(extra->'reversals','[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', now(), 'by', public._my_name(), 'reason', p_reason)))
   where id = d.id;
end $$;

-- ── Tools ────────────────────────────────────────────────────────────────────────────────────────
create or replace view public.tool_balance with (security_invoker = true) as
  select t.id as tool_id, t.name, t.qty as total_qty,
         coalesce(-sum(m.qty) filter (where m.type in ('issue','return')), 0) as issued_out,
         t.qty - coalesce(-sum(m.qty) filter (where m.type in ('issue','return')), 0) as available,
         (select c.due_on from public.tool_calibrations c where c.tool_id = t.id order by c.calibrated_on desc, c.created_at desc limit 1) as calibration_due,
         (select c.result from public.tool_calibrations c where c.tool_id = t.id order by c.calibrated_on desc, c.created_at desc limit 1) as calibration_result
  from public.tools t left join public.tool_movements m on m.tool_id = t.id
  group by t.id;

create or replace function public.tool_issue(p_tool_id text, p_qty numeric, p_staff_id text default null, p_holder_name text default null, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare t public.tools; v_out numeric; c public.tool_calibrations; v_holder text;
begin
  if not public.can('fgtools') then perform public._refuse('NOT_ALLOWED', 'Only FG / tools roles can issue tools.'); end if;
  select * into t from public.tools where id = p_tool_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Tool not found.'); end if;
  if coalesce(p_qty,0) <= 0 then perform public._refuse('INVALID', 'Enter the quantity to issue.'); end if;
  v_holder := coalesce((select s.name from public.staff s where s.id = p_staff_id), nullif(trim(p_holder_name),''));
  if v_holder is null then perform public._refuse('NO_HOLDER', 'Choose who receives the tool.'); end if;
  select * into c from public.tool_calibrations where tool_id = t.id order by calibrated_on desc, created_at desc limit 1;
  if c.id is not null and (c.due_on < public._today() or c.result = 'failed') then
    perform public._refuse('CALIBRATION_DUE', 'Calibration ' || case when c.result = 'failed' then 'failed' else 'was due on ' || to_char(c.due_on, 'DD Mon YYYY') end || ': the tool cannot be issued.'); end if;
  select coalesce(-sum(qty),0) into v_out from public.tool_movements where tool_id = t.id and type in ('issue','return');
  if p_qty > t.qty - v_out then perform public._refuse('TOOL_SHORT', 'Only ' || (t.qty - v_out) || ' available.'); end if;
  insert into public.tool_movements (tool_id, type, qty, holder_name, staff_id, note) values (t.id, 'issue', -p_qty, v_holder, p_staff_id, p_note);
  perform public._log(null, 'Tools', 'tool_issued', t.id || ' × ' || p_qty || ' to ' || v_holder);
end $$;

create or replace function public.tool_return(p_tool_id text, p_qty numeric, p_staff_id text default null, p_holder_name text default null, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare t public.tools; v_held numeric; v_holder text;
begin
  if not public.can('fgtools') then perform public._refuse('NOT_ALLOWED', 'Only FG / tools roles can take tools back.'); end if;
  select * into t from public.tools where id = p_tool_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Tool not found.'); end if;
  if coalesce(p_qty,0) <= 0 then perform public._refuse('INVALID', 'Enter the quantity returned.'); end if;
  v_holder := coalesce((select s.name from public.staff s where s.id = p_staff_id), nullif(trim(p_holder_name),''));
  select coalesce(-sum(qty),0) into v_held from public.tool_movements where tool_id = t.id and type in ('issue','return')
    and (holder_name = v_holder or (p_staff_id is not null and staff_id = p_staff_id));
  if p_qty > v_held then perform public._refuse('RETURN_TOO_MUCH', coalesce(v_holder,'This person') || ' holds only ' || v_held || '.'); end if;
  insert into public.tool_movements (tool_id, type, qty, holder_name, staff_id, note) values (t.id, 'return', p_qty, v_holder, p_staff_id, p_note);
  perform public._log(null, 'Tools', 'tool_returned', t.id || ' × ' || p_qty || ' from ' || v_holder);
end $$;

create or replace function public.record_calibration(p_tool_id text, p_calibrated_on date, p_due_on date, p_certificate_no text default null,
                                                     p_agency text default null, p_result text default 'ok', p_certificate jsonb default null)
returns text language plpgsql security definer set search_path = '' as $$
declare v_id text;
begin
  if not (public.can('fgtools') or public.can('qc')) then perform public._refuse('NOT_ALLOWED', 'Only FG / tools or QC can record calibrations.'); end if;
  if not exists (select 1 from public.tools where id = p_tool_id) then perform public._refuse('NOT_FOUND', 'Tool not found.'); end if;
  if p_calibrated_on is null or p_due_on is null then perform public._refuse('INVALID', 'Enter the calibration date and the next due date.'); end if;
  if p_due_on < p_calibrated_on then perform public._refuse('INVALID', 'The next due date cannot be before the calibration date.'); end if;
  if coalesce(p_result,'ok') not in ('ok','adjusted','failed') then perform public._refuse('INVALID', 'Result must be ok, adjusted or failed.'); end if;
  insert into public.tool_calibrations (tool_id, calibrated_on, due_on, certificate_no, agency, result, certificate)
  values (p_tool_id, p_calibrated_on, p_due_on, p_certificate_no, p_agency, coalesce(p_result,'ok'), p_certificate) returning id into v_id;
  update public.tools set calibration = jsonb_build_object('lastOn', p_calibrated_on, 'dueOn', p_due_on, 'certificateNo', p_certificate_no, 'result', coalesce(p_result,'ok')) where id = p_tool_id;
  perform public._log(null, 'Tools', 'calibration_recorded', p_tool_id || ' on ' || p_calibrated_on || ', due ' || p_due_on || ' (' || coalesce(p_result,'ok') || ')');
  return v_id;
end $$;

-- ── permissions ──────────────────────────────────────────────────────────────────────────────────
do $$ declare f text; begin
  -- internal helpers: only the business functions (running as owner) may call them
  foreach f in array array['_today()','_my_staff_id()','_my_name()','_next_batch_id(text,boolean)','_convert_qty(numeric,text,text)','_rm_requirement(text,numeric)',
    '_rm_check(text,numeric)','_rm_trace(text)','_issue_fifo(text,text,numeric,text,text)','_draft_rm_order(text,numeric,text,text,date,text)',
    '_create_linked_order(text,numeric,text,jsonb,text,boolean)','_hold_order(text,text)','_assert_order_active(public.orders)','_advance(text,integer,numeric)',
    '_order_alloc(text)','_fg_item_for(text,text,text)','_cancel_order(text,text)','_fail_disposition(public.orders,text,text,numeric,text,text,text,text,boolean,text)',
    '_inspect_stage(text,numeric,numeric,text,text,text,boolean,jsonb)','_final_inspection(text,numeric,numeric,text,text,text,text,boolean,jsonb)',
    '_inspect_fg_batch(text,numeric,numeric,text,text,jsonb)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
  end loop;
  -- business functions: signed-in users; each checks the role itself
  foreach f in array array['accept_po_line(text,text,jsonb,numeric,text,date,text,boolean,jsonb,jsonb)','set_fg_override(text,text)','discuss_po_line(text,text)','hold_order(text,text)',
    'resume_order(text,text)','order_cancel_impact(text)','cancel_order(text,text)','start_production(text,text,text)','start_stage(text)',
    'complete_stage(text,numeric,numeric,numeric,text,text)','send_outsourced(text,text,date,text)','receive_outsourced(text,numeric,text,text)',
    'inspect_stage(text,numeric,numeric,text,text)','final_inspection(text,numeric,numeric,text,text,text)','release_fg_for_dispatch(text,numeric,numeric,text,text)',
    'record_inspection(text,text,numeric,numeric,text,text,text,boolean,jsonb,text)','decide_rework(text,numeric,text,jsonb,text,date,text)',
    'raise_rm_order(text,numeric,text,text,date,text)','place_rm_order(text)','record_tc(text,text)','issue_rm_to_order(text,text,numeric,text)',
    'confirm_rm_for_waiting_order(text)','return_rm(text,text,numeric,text)','adjust_rm_stock(text,numeric,text,text,boolean)','adjust_fg_stock(text,numeric,text,text,boolean)',
    'add_fg(text,numeric,text,text,text,text,text,text,date)','allocate_fg(text,numeric,text)','deallocate_fg(text,numeric,text)','build_assembly(text,numeric,text)',
    'create_dispatch(jsonb,text,text,date,text,text,text,text)','confirm_dispatch(text)','reverse_dispatch(text,text)',
    'tool_issue(text,numeric,text,text,text)','tool_return(text,numeric,text,text,text)','record_calibration(text,date,date,text,text,text,jsonb)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end $$;
