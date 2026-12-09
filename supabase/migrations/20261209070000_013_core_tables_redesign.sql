-- 013 Database redesign, part 1 (9 Dec 2026): proper tables instead of lists packed inside rows.
-- order stages, QC inspections, RM lots + RM stock ledger, FG batches + FG ledger, dispatches + lines,
-- tool movements + calibrations; balance views; security rules. Every transaction table was empty when this
-- ran (only masters and 2 demo POs exist), so no data had to be copied. The old jsonb list columns stay,
-- marked deprecated, and are no longer written by the new app.

-- ── helpers ──────────────────────────────────────────────────────────────────────────────────────
-- Stages assigned to the signed-in production staff member (empty for everyone else).
create or replace function public.my_stages()
returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce((select s.stages from public.staff s where s.user_id = auth.uid() and s.active), '{}'::text[]);
$$;
revoke all on function public.my_stages() from public, anon;
grant execute on function public.my_stages() to authenticated;

-- Planner = may plan and override production (Admin, Production Manager, PPC).
create or replace function public.is_planner()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select s.role in ('admin','prodmgr','ppc') from public.staff s where s.user_id = auth.uid() and s.active), false);
$$;
revoke all on function public.is_planner() from public, anon;
grant execute on function public.is_planner() to authenticated;

insert into public.id_counters (prefix, next_value, pad) values
  ('OST',0,5),('QCI',0,5),('LOT',0,5),('RMV',0,6),('FGB',0,5),('FGM',0,6),('DSP',0,4),('DSL',0,5),('TLM',0,5),('TLC',0,4)
on conflict (prefix) do nothing;

-- ── order stages ─────────────────────────────────────────────────────────────────────────────────
create table public.order_stages (
  id text primary key default public.next_id('OST'),
  order_id text not null references public.orders(id) on delete cascade,
  seq int not null,
  stage_id text references public.stages_master(id),
  stage_name text not null,
  type text not null default 'inhouse' check (type in ('inhouse','outsourced')),
  vendor_id text references public.suppliers(id),
  vendor_name text,
  responsible_role text,
  status text not null default 'Pending' check (status in ('Pending','In Progress','Completed','Skipped')),
  qc_after boolean not null default false,
  qc_status text check (qc_status in ('awaiting','passed','failed','partial')),
  qty_in numeric not null default 0 check (qty_in >= 0),
  qty_good numeric not null default 0 check (qty_good >= 0),
  qty_rejected numeric not null default 0 check (qty_rejected >= 0),
  qty_rework numeric not null default 0 check (qty_rework >= 0),
  assigned_staff_id text references public.staff(id),
  estimated_days numeric,
  started_at timestamptz, started_by uuid,
  finished_at timestamptz, finished_by uuid,
  sent_on date, expected_return date, returned_on date,
  notes text,
  extra jsonb not null default '{}',
  created_at timestamptz not null default now(), created_by uuid, updated_at timestamptz not null default now(), updated_by uuid, version int not null default 1,
  unique (order_id, seq)
);
create index order_stages_status_idx on public.order_stages (status, stage_name);
create index order_stages_vendor_idx on public.order_stages (vendor_id) where vendor_id is not null;
comment on table public.order_stages is 'One row per manufacturing stage of an order, in order (seq). Replaces orders.stages.';

-- ── RM lots and the RM stock ledger ──────────────────────────────────────────────────────────────
create table public.rm_lots (
  id text primary key default public.next_id('LOT'),
  rm_stock_id text not null references public.rm_stock(id),
  rm_order_id text references public.rm_orders(id),
  supplier_id text references public.suppliers(id),
  grn_ref text,
  heat_no text,
  tc_status text check (tc_status in ('received','pending','not_required')),
  received_on date not null default current_date,
  qty_received numeric not null check (qty_received > 0),
  qty_accepted numeric not null default 0 check (qty_accepted >= 0),
  qty_rejected numeric not null default 0 check (qty_rejected >= 0),
  unit text not null default 'kg',
  piece_len numeric, piece_len_unit text, pieces int,
  location text,
  status text not null default 'awaiting_inspection' check (status in ('awaiting_inspection','tc_pending','passed','failed','partial')),
  extra jsonb not null default '{}',
  created_at timestamptz not null default now(), created_by uuid, updated_at timestamptz not null default now(), updated_by uuid, version int not null default 1,
  check (qty_accepted + qty_rejected <= qty_received)
);
create index rm_lots_stock_idx on public.rm_lots (rm_stock_id, status);
create index rm_lots_order_idx on public.rm_lots (rm_order_id);
create index rm_lots_heat_idx on public.rm_lots (heat_no);

-- Stock ledger: every change to RM stock is a new row; rows are never edited or deleted.
-- qty is signed: + into stock (receipt, return, opening, positive adjustment), − out (issue, scrap, negative adjustment).
create table public.rm_movements (
  id text primary key default public.next_id('RMV'),
  rm_stock_id text not null references public.rm_stock(id),
  rm_lot_id text references public.rm_lots(id),
  type text not null check (type in ('opening','receipt','issue','return','scrap','adjustment')),
  qty numeric not null check (qty <> 0),
  unit text not null default 'kg',
  order_id text references public.orders(id),
  rm_order_id text references public.rm_orders(id),
  ref text,
  reason text,
  moved_at timestamptz not null default now(),
  moved_by uuid default auth.uid(),
  extra jsonb not null default '{}',
  created_at timestamptz not null default now(),
  check ((type in ('opening','receipt','return') and qty > 0) or (type in ('issue','scrap') and qty < 0) or type = 'adjustment')
);
create index rm_movements_stock_idx on public.rm_movements (rm_stock_id, moved_at);
create index rm_movements_lot_idx on public.rm_movements (rm_lot_id);
create index rm_movements_order_idx on public.rm_movements (order_id) where order_id is not null;

-- ── FG batches and the FG stock ledger ───────────────────────────────────────────────────────────
create table public.fg_batches (
  id text primary key default public.next_id('FGB'),
  fg_item_id text not null references public.fg_inventory(id),
  part_no text,
  code_norm text generated always as (public.norm_code(part_no)) stored,
  source text not null default 'in_house' check (source in ('in_house','job_work','purchase','opening','customer_return','rework')),
  vendor_or_operator text,
  order_id text references public.orders(id),
  heat_no text,
  manufactured_on date,
  qty_produced numeric not null check (qty_produced > 0),
  qc_status text not null default 'pending' check (qc_status in ('pending','passed','failed','partial','not_required')),
  bin text,
  extra jsonb not null default '{}',
  created_at timestamptz not null default now(), created_by uuid, updated_at timestamptz not null default now(), updated_by uuid, version int not null default 1
);
create index fg_batches_item_idx on public.fg_batches (fg_item_id, qc_status);
create index fg_batches_code_idx on public.fg_batches (code_norm);
create index fg_batches_order_idx on public.fg_batches (order_id) where order_id is not null;

-- On-hand types move physical stock (signed qty). allocate/deallocate only reserve stock for an order.
create table public.fg_movements (
  id text primary key default public.next_id('FGM'),
  fg_item_id text not null references public.fg_inventory(id),
  fg_batch_id text references public.fg_batches(id),
  type text not null check (type in ('opening','production_in','customer_return','dispatch_out','scrap','adjustment','allocate','deallocate')),
  qty numeric not null check (qty <> 0),
  order_id text references public.orders(id),
  dispatch_id text,
  ref text,
  reason text,
  moved_at timestamptz not null default now(),
  moved_by uuid default auth.uid(),
  extra jsonb not null default '{}',
  created_at timestamptz not null default now(),
  check ((type in ('opening','production_in','customer_return','allocate') and qty > 0) or (type in ('dispatch_out','scrap','deallocate') and qty < 0) or type = 'adjustment')
);
create index fg_movements_item_idx on public.fg_movements (fg_item_id, moved_at);
create index fg_movements_batch_idx on public.fg_movements (fg_batch_id);
create index fg_movements_order_idx on public.fg_movements (order_id) where order_id is not null;

-- ── QC inspections ───────────────────────────────────────────────────────────────────────────────
create table public.qc_inspections (
  id text primary key default public.next_id('QCI'),
  subject_type text not null check (subject_type in ('rm_lot','rm_test','order_stage','outsourced_return','fg_batch','final')),
  rm_lot_id text references public.rm_lots(id),
  rm_stock_id text references public.rm_stock(id),
  order_id text references public.orders(id),
  order_stage_id text references public.order_stages(id),
  fg_batch_id text references public.fg_batches(id),
  checkpoint text not null,
  qty_inspected numeric not null check (qty_inspected > 0),
  qty_passed numeric not null default 0 check (qty_passed >= 0),
  qty_failed numeric not null default 0 check (qty_failed >= 0),
  result text not null check (result in ('pass','fail','partial')),
  failure_reason text,
  notes text,
  photos jsonb not null default '[]',
  inspector_id text references public.staff(id),
  inspected_at timestamptz not null default now(),
  extra jsonb not null default '{}',
  created_at timestamptz not null default now(), created_by uuid, updated_at timestamptz not null default now(), updated_by uuid, version int not null default 1,
  check (qty_passed + qty_failed = qty_inspected),
  check (num_nonnulls(rm_lot_id, rm_stock_id, order_stage_id, fg_batch_id, order_id) >= 1)
);
create index qc_inspections_when_idx on public.qc_inspections (inspected_at desc);
create index qc_inspections_order_idx on public.qc_inspections (order_id) where order_id is not null;
create index qc_inspections_lot_idx on public.qc_inspections (rm_lot_id) where rm_lot_id is not null;
create index qc_inspections_result_idx on public.qc_inspections (result, subject_type);

alter table public.rejected_items add column if not exists qc_inspection_id text references public.qc_inspections(id);

-- ── dispatches ───────────────────────────────────────────────────────────────────────────────────
create table public.dispatches (
  id text primary key default public.next_id('DSP'),
  dispatch_queue_id text references public.dispatch_queues(id),
  customer_id text references public.customers(id),
  customer_name text,
  ship_to text,
  status text not null default 'draft' check (status in ('draft','dispatched','frozen','cancelled')),
  dispatched_on date,
  invoice_no text, invoice_date date,
  vehicle_no text, transporter text, lr_no text,
  documents jsonb not null default '[]',
  frozen_at timestamptz, frozen_by uuid,
  extra jsonb not null default '{}',
  created_at timestamptz not null default now(), created_by uuid, updated_at timestamptz not null default now(), updated_by uuid, version int not null default 1
);
create index dispatches_customer_idx on public.dispatches (customer_id, status);
create table public.dispatch_lines (
  id text primary key default public.next_id('DSL'),
  dispatch_id text not null references public.dispatches(id) on delete cascade,
  order_id text references public.orders(id),
  po_item_id text references public.po_items(id),
  fg_batch_id text references public.fg_batches(id),
  part_no text,
  code_norm text generated always as (public.norm_code(part_no)) stored,
  description text,
  qty numeric not null check (qty > 0),
  unit text,
  extra jsonb not null default '{}',
  created_at timestamptz not null default now(), created_by uuid, updated_at timestamptz not null default now(), updated_by uuid, version int not null default 1
);
create index dispatch_lines_dispatch_idx on public.dispatch_lines (dispatch_id);
create index dispatch_lines_order_idx on public.dispatch_lines (order_id);
create index dispatch_lines_po_item_idx on public.dispatch_lines (po_item_id);
alter table public.fg_movements add constraint fg_movements_dispatch_fk foreign key (dispatch_id) references public.dispatches(id);

-- ── tools ────────────────────────────────────────────────────────────────────────────────────────
create table public.tool_movements (
  id text primary key default public.next_id('TLM'),
  tool_id text not null references public.tools(id),
  type text not null check (type in ('induction','issue','return','scrap','adjustment')),
  qty numeric not null check (qty <> 0),
  holder_name text,
  staff_id text references public.staff(id),
  note text,
  moved_at timestamptz not null default now(),
  moved_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index tool_movements_tool_idx on public.tool_movements (tool_id, moved_at);
create table public.tool_calibrations (
  id text primary key default public.next_id('TLC'),
  tool_id text not null references public.tools(id),
  calibrated_on date not null,
  due_on date not null,
  certificate_no text,
  agency text,
  result text not null default 'ok' check (result in ('ok','adjusted','failed')),
  certificate jsonb,
  extra jsonb not null default '{}',
  created_at timestamptz not null default now(), created_by uuid, updated_at timestamptz not null default now(), updated_by uuid, version int not null default 1,
  check (due_on >= calibrated_on)
);
create index tool_calibrations_due_idx on public.tool_calibrations (tool_id, due_on desc);

-- ── row meta (version/optimistic locking) on the new editable tables ─────────────────────────────
do $$ declare t text; begin
  foreach t in array array['order_stages','rm_lots','fg_batches','qc_inspections','dispatches','dispatch_lines','tool_calibrations'] loop
    execute format('create trigger set_row_meta before insert or update on public.%I for each row execute function public.set_row_meta()', t);
  end loop;
end $$;

-- ── balance views (run with the caller's rights, so they show only what the caller may see) ──────
create view public.rm_lot_balance with (security_invoker = true) as
  select l.id as rm_lot_id, l.rm_stock_id, l.heat_no, l.status, l.unit, coalesce(sum(m.qty), 0) as on_hand
  from public.rm_lots l left join public.rm_movements m on m.rm_lot_id = l.id
  group by l.id;
create view public.rm_stock_balance with (security_invoker = true) as
  select s.id as rm_stock_id, s.part_no, s.code_norm, s.name, s.uom, s.min_qty, s.max_qty,
         coalesce(sum(m.qty), 0) as on_hand,
         coalesce(sum(m.qty), 0) < coalesce(s.min_qty, 0) as below_min
  from public.rm_stock s left join public.rm_movements m on m.rm_stock_id = s.id
  group by s.id;
create view public.fg_stock_balance with (security_invoker = true) as
  select f.id as fg_item_id, f.part_no, f.code_norm, f.name, f.uom, f.min_qty,
         coalesce(sum(m.qty) filter (where m.type not in ('allocate','deallocate')), 0) as on_hand,
         coalesce(sum(m.qty) filter (where m.type in ('allocate','deallocate')), 0) as allocated,
         coalesce(sum(m.qty) filter (where m.type not in ('allocate','deallocate')), 0)
           - coalesce(sum(m.qty) filter (where m.type in ('allocate','deallocate')), 0) as available
  from public.fg_inventory f left join public.fg_movements m on m.fg_item_id = f.id
  group by f.id;
create view public.order_progress with (security_invoker = true) as
  select o.id as order_id, o.status, o.qty,
         count(s.id) as stages_total,
         count(s.id) filter (where s.status in ('Completed','Skipped')) as stages_done,
         (array_agg(s.stage_name order by s.seq) filter (where s.status in ('Pending','In Progress')))[1] as current_stage,
         bool_or(s.qc_status = 'awaiting') as awaiting_qc
  from public.orders o left join public.order_stages s on s.order_id = o.id
  group by o.id;

-- ── security rules ───────────────────────────────────────────────────────────────────────────────
alter table public.order_stages enable row level security;
alter table public.rm_lots enable row level security;
alter table public.rm_movements enable row level security;
alter table public.fg_batches enable row level security;
alter table public.fg_movements enable row level security;
alter table public.qc_inspections enable row level security;
alter table public.dispatches enable row level security;
alter table public.dispatch_lines enable row level security;
alter table public.tool_movements enable row level security;
alter table public.tool_calibrations enable row level security;

-- Order stages: production areas see them; planners plan them; production staff may only change
-- the stages they are assigned to; QC records results on them.
create policy "view" on public.order_stages for select to authenticated using (
  (select public.can('proddash')) or (select public.can('prodqueue')) or (select public.can('poinbox')) or (select public.can('qc')) or (select public.has_role(array['dispatch'])));
create policy "add" on public.order_stages for insert to authenticated with check ((select public.is_planner()));
create policy "change" on public.order_stages for update to authenticated
  using ((select public.is_planner()) or (select public.can('qc')) or ((select public.has_role(array['staff'])) and stage_name = any (public.my_stages())))
  with check ((select public.is_planner()) or (select public.can('qc')) or ((select public.has_role(array['staff'])) and stage_name = any (public.my_stages())));
create policy "remove" on public.order_stages for delete to authenticated using ((select public.is_planner()));

-- RM lots: stores/inward post them, QC passes or fails them.
create policy "view" on public.rm_lots for select to authenticated using (
  (select public.can('rminv')) or (select public.can('inward')) or (select public.can('procurement')) or (select public.can('qc')) or (select public.can('prodqueue')));
create policy "add" on public.rm_lots for insert to authenticated with check ((select public.can('inward')));
create policy "change" on public.rm_lots for update to authenticated using ((select public.can('inward')) or (select public.can('qc'))) with check ((select public.can('inward')) or (select public.can('qc')));

-- RM ledger: add-only.
create policy "view" on public.rm_movements for select to authenticated using (
  (select public.can('rminv')) or (select public.can('inward')) or (select public.can('procurement')) or (select public.can('prodqueue')) or (select public.can('qc')));
create policy "add" on public.rm_movements for insert to authenticated with check (
  ((select public.can('rminv')) or (select public.can('inward')) or (select public.can('prodqueue'))) and moved_by = (select auth.uid()));
revoke update, delete on public.rm_movements from authenticated;

-- FG batches and ledger.
create policy "view" on public.fg_batches for select to authenticated using (
  (select public.can('fgtools')) or (select public.can('poinbox')) or (select public.can('prodqueue')) or (select public.can('qc')) or (select public.has_role(array['dispatch'])));
create policy "add" on public.fg_batches for insert to authenticated with check ((select public.can('fgtools')) or (select public.can('prodqueue')));
create policy "change" on public.fg_batches for update to authenticated using ((select public.can('fgtools')) or (select public.can('qc'))) with check ((select public.can('fgtools')) or (select public.can('qc')));
create policy "view" on public.fg_movements for select to authenticated using (
  (select public.can('fgtools')) or (select public.can('poinbox')) or (select public.can('prodqueue')) or (select public.can('qc')) or (select public.has_role(array['dispatch'])));
create policy "add" on public.fg_movements for insert to authenticated with check (
  ((select public.can('fgtools')) or (select public.can('poinbox')) or (select public.can('prodqueue')) or (select public.has_role(array['dispatch']))) and moved_by = (select auth.uid()));
revoke update, delete on public.fg_movements from authenticated;

-- QC inspections: QC records and corrects them; never deleted.
create policy "view" on public.qc_inspections for select to authenticated using (
  (select public.can('qc')) or (select public.can('failinsights')) or (select public.can('proddash')) or (select public.can('prodqueue')) or (select public.can('inward')) or (select public.can('history')));
create policy "add" on public.qc_inspections for insert to authenticated with check ((select public.can('qc')));
create policy "change" on public.qc_inspections for update to authenticated using ((select public.can('qc'))) with check ((select public.can('qc')));
revoke delete on public.qc_inspections from authenticated;

-- Dispatch: dispatch team and Admin change; production managers and history see.
create policy "view" on public.dispatches for select to authenticated using ((select public.has_role(array['admin','dispatch','prodmgr','ppc'])) or (select public.can('history')));
create policy "add" on public.dispatches for insert to authenticated with check ((select public.has_role(array['admin','dispatch'])));
create policy "change" on public.dispatches for update to authenticated using ((select public.has_role(array['admin','dispatch'])) and status <> 'frozen') with check ((select public.has_role(array['admin','dispatch'])));
create policy "remove" on public.dispatches for delete to authenticated using ((select public.has_role(array['admin','dispatch'])) and status = 'draft');
create policy "view" on public.dispatch_lines for select to authenticated using ((select public.has_role(array['admin','dispatch','prodmgr','ppc'])) or (select public.can('history')));
create policy "add" on public.dispatch_lines for insert to authenticated with check ((select public.has_role(array['admin','dispatch'])) and exists (select 1 from public.dispatches d where d.id = dispatch_id and d.status = 'draft'));
create policy "change" on public.dispatch_lines for update to authenticated using ((select public.has_role(array['admin','dispatch'])) and exists (select 1 from public.dispatches d where d.id = dispatch_id and d.status = 'draft')) with check ((select public.has_role(array['admin','dispatch'])));
create policy "remove" on public.dispatch_lines for delete to authenticated using ((select public.has_role(array['admin','dispatch'])) and exists (select 1 from public.dispatches d where d.id = dispatch_id and d.status = 'draft'));

-- Tools.
create policy "view" on public.tool_movements for select to authenticated using ((select public.can('fgtools')));
create policy "add" on public.tool_movements for insert to authenticated with check ((select public.can('fgtools')) and moved_by = (select auth.uid()));
revoke update, delete on public.tool_movements from authenticated;
create policy "view" on public.tool_calibrations for select to authenticated using ((select public.can('fgtools')) or (select public.can('qc')));
create policy "add" on public.tool_calibrations for insert to authenticated with check ((select public.can('fgtools')) or (select public.can('qc')));
create policy "change" on public.tool_calibrations for update to authenticated using ((select public.can('fgtools')) or (select public.can('qc'))) with check ((select public.can('fgtools')) or (select public.can('qc')));

-- Tightened from the 005 first cut: dispatch may only see/update PO lines for dispatch (qty), not create POs;
-- QC no longer edits orders directly (results go through qc_inspections and order_stages).
drop policy if exists "add" on public.purchase_orders;
create policy "add" on public.purchase_orders for insert to authenticated with check ((select public.can('poinbox')));
drop policy if exists "remove" on public.purchase_orders;
create policy "remove" on public.purchase_orders for delete to authenticated using ((select public.is_planner()));
drop policy if exists "add" on public.po_items;
create policy "add" on public.po_items for insert to authenticated with check ((select public.can('poinbox')));
drop policy if exists "remove" on public.po_items;
create policy "remove" on public.po_items for delete to authenticated using ((select public.is_planner()));
drop policy if exists "add" on public.orders;
create policy "add" on public.orders for insert to authenticated with check ((select public.can('poinbox')));
drop policy if exists "change" on public.orders;
create policy "change" on public.orders for update to authenticated
  using ((select public.can('poinbox')) or (select public.can('prodqueue')) or (select public.has_role(array['dispatch'])))
  with check ((select public.can('poinbox')) or (select public.can('prodqueue')) or (select public.has_role(array['dispatch'])));
drop policy if exists "remove" on public.orders;
create policy "remove" on public.orders for delete to authenticated using ((select public.is_planner()));

-- ── old list columns: kept, no longer written ────────────────────────────────────────────────────
comment on column public.orders.stages is 'DEPRECATED (9 Dec 2026): use public.order_stages.';
comment on column public.fg_inventory.batches is 'DEPRECATED (9 Dec 2026): use public.fg_batches.';
comment on column public.fg_inventory.movements is 'DEPRECATED (9 Dec 2026): use public.fg_movements.';
comment on column public.fg_inventory.allocated is 'DEPRECATED (9 Dec 2026): see public.fg_stock_balance.allocated.';
comment on column public.fg_inventory.opening_stock is 'DEPRECATED (9 Dec 2026): opening stock is an ''opening'' row in public.fg_movements.';
comment on column public.rm_stock.batches is 'DEPRECATED (9 Dec 2026): use public.rm_lots.';
comment on column public.rm_stock.movements is 'DEPRECATED (9 Dec 2026): use public.rm_movements.';
comment on column public.rm_stock.allocated is 'DEPRECATED (9 Dec 2026): derived from orders/rm_movements.';
comment on column public.tools.holders is 'DEPRECATED (9 Dec 2026): derived from public.tool_movements.';
comment on column public.tools.history is 'DEPRECATED (9 Dec 2026): use public.tool_movements and public.tool_calibrations.';
