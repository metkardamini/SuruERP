-- 014 Database redesign, part 2 (9 Dec 2026): business steps as all-or-nothing functions.
-- Each function runs with the caller's rights (row-level security still applies), checks the role and the
-- state rules, writes the activity log, and refuses with "CODE: plain message" (error code P0001).

insert into public.id_counters (prefix, next_value, pad) values ('ORD',0,5) on conflict (prefix) do nothing;

-- ── helpers ──────────────────────────────────────────────────────────────────────────────────────
create or replace function public._refuse(p_code text, p_msg text) returns void
language plpgsql set search_path = '' as $$
begin raise exception '%: %', p_code, p_msg using errcode = 'P0001'; end $$;

create or replace function public._log(p_order text, p_stage text, p_status text, p_notes text) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.activity_log (user_id, by_name, order_id, stage, status, notes)
  values (auth.uid(), (select s.name from public.staff s where s.user_id = auth.uid()), p_order, p_stage, p_status, p_notes);
end $$;

-- ── Sale Orders ──────────────────────────────────────────────────────────────────────────────────
-- Accept a PO line: the line is marked accepted and its production order (with stages) is created together.
-- p_type: 'fg' (all from finished-goods stock), 'inhouse' (stages), 'outsourced' (one vendor stage).
-- p_stages: [{"stage_id":"STG-002","stage_name":"Cutting","qc_after":false}, ...] for in-house work.
create or replace function public.accept_po_line(
  p_po_item_id text, p_type text, p_stages jsonb default '[]', p_fg_qty numeric default 0,
  p_vendor_id text default null, p_return_date date default null, p_rm_supply text default null,
  p_express boolean default false, p_components jsonb default '[]', p_criteria jsonb default '{}')
returns text language plpgsql security invoker set search_path = '' as $$
declare it public.po_items; po public.purchase_orders; v_order text; v_mfg numeric; v_fg_item text; v_avail numeric;
        s jsonb; i int := 0; v_vendor text;
begin
  if not public.can('poinbox') then perform public._refuse('NOT_ALLOWED', 'Only Sale Order roles can accept PO lines.'); end if;
  select * into it from public.po_items where id = p_po_item_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'PO line not found.'); end if;
  if it.status not in ('pending','discussing') then perform public._refuse('BAD_STATE', 'This PO line is already ' || it.status || '.'); end if;
  if coalesce(trim(it.item_code),'') = '' then perform public._refuse('NO_PRODUCT_CODE', 'The PO line has no item code.'); end if;
  if p_type not in ('fg','inhouse','outsourced') then perform public._refuse('INVALID', 'Choose FG stock, in-house or outsourced.'); end if;
  p_fg_qty := coalesce(p_fg_qty, 0);
  if p_fg_qty < 0 or p_fg_qty > it.qty then perform public._refuse('INVALID', 'FG quantity must be between 0 and the PO quantity.'); end if;
  if p_type = 'fg' and p_fg_qty <> it.qty then perform public._refuse('INVALID', 'FG-only acceptance must cover the full PO quantity.'); end if;
  v_mfg := it.qty - p_fg_qty;
  if p_type = 'inhouse' and v_mfg > 0 and jsonb_array_length(coalesce(p_stages,'[]')) = 0 then perform public._refuse('NO_STAGES', 'Select at least one manufacturing stage.'); end if;
  if p_type = 'outsourced' then
    if p_vendor_id is null then perform public._refuse('NO_VENDOR', 'Select a vendor.'); end if;
    if p_return_date is null then perform public._refuse('NO_RETURN_DATE', 'Enter expected return date.'); end if;
    if coalesce(p_rm_supply,'') not in ('suru','vendor') then perform public._refuse('NO_RM_SUPPLY', 'Select whether Suru or the vendor supplies the raw material.'); end if;
    select name into v_vendor from public.suppliers where id = p_vendor_id;
    if v_vendor is null then perform public._refuse('NOT_FOUND', 'Vendor not found.'); end if;
  end if;
  select * into po from public.purchase_orders where id = it.po_id;

  if p_fg_qty > 0 then
    select b.fg_item_id, b.available into v_fg_item, v_avail from public.fg_stock_balance b where b.code_norm = it.code_norm order by b.available desc limit 1;
    if v_fg_item is null or v_avail < p_fg_qty then
      perform public._refuse('FG_SHORT', 'Only ' || coalesce(v_avail,0) || ' available in finished goods for ' || it.item_code || '.'); end if;
  end if;

  v_order := public.next_id('ORD');
  insert into public.orders (id, po_id, po_item_id, po_no, customer, customer_item_no, description, qty, unit, fg_qty, mfg_qty, mfg_type,
                             vendor, rm_supply, delivery_date, due_date, express, prod_started, status, assembly_components, acceptance_criteria)
  values (v_order, it.po_id, it.id, po.po_no, po.customer_name, it.item_code, it.description, it.qty, it.unit, p_fg_qty, v_mfg,
          case when p_type = 'fg' then 'fg' else p_type end, v_vendor, p_rm_supply, it.delivery_date, po.due_date, coalesce(p_express,false), false,
          case when v_mfg = 0 then 'ready_for_dispatch' else 'accepted' end, coalesce(p_components,'[]'), coalesce(p_criteria,'{}'));

  if p_type = 'inhouse' and v_mfg > 0 then
    for s in select * from jsonb_array_elements(p_stages) loop
      i := i + 1;
      insert into public.order_stages (order_id, seq, stage_id, stage_name, type, qc_after, qty_in)
      values (v_order, i, s->>'stage_id', coalesce(s->>'stage_name', (select m.name from public.stages_master m where m.id = s->>'stage_id')),
              'inhouse', coalesce((s->>'qc_after')::boolean, false), case when i = 1 then v_mfg else 0 end);
    end loop;
    insert into public.product_process_history (code_norm, history) values (it.code_norm, jsonb_build_array(jsonb_build_object('stages', p_stages, 'at', now())))
    on conflict (code_norm) do update set history = (public.product_process_history.history || excluded.history);
  elsif p_type = 'outsourced' and v_mfg > 0 then
    insert into public.order_stages (order_id, seq, stage_name, type, vendor_id, vendor_name, expected_return, qty_in)
    values (v_order, 1, 'Outsourced — ' || v_vendor, 'outsourced', p_vendor_id, v_vendor, p_return_date, v_mfg);
  end if;

  if p_fg_qty > 0 then
    insert into public.fg_movements (fg_item_id, type, qty, order_id, reason) values (v_fg_item, 'allocate', p_fg_qty, v_order, 'Allocated at PO acceptance');
  end if;

  update public.po_items set status = 'accepted', order_id = v_order, extra = extra || jsonb_build_object('oid', v_order, 'acceptedAt', now()) where id = it.id;
  perform public._log(v_order, null, 'accepted', 'PO ' || po.po_no || ' line ' || coalesce(it.line_no::text,'') || ': ' || it.item_code || ' × ' || it.qty || ' (' || p_type || case when p_fg_qty > 0 then ', ' || p_fg_qty || ' from FG' else '' end || ')');
  return v_order;
end $$;

create or replace function public.discard_po_line(p_po_item_id text, p_reason text default null)
returns void language plpgsql security invoker set search_path = '' as $$
declare it public.po_items;
begin
  if not public.can('poinbox') then perform public._refuse('NOT_ALLOWED', 'Only Sale Order roles can discard PO lines.'); end if;
  select * into it from public.po_items where id = p_po_item_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'PO line not found.'); end if;
  if it.status not in ('pending','discussing') then perform public._refuse('BAD_STATE', 'Only a pending line can be discarded (this one is ' || it.status || ').'); end if;
  update public.po_items set status = 'discarded', extra = extra || jsonb_build_object('discardedAt', current_date, 'discardedBy', (select s.name from public.staff s where s.user_id = auth.uid()), 'discardReason', p_reason) where id = it.id;
  perform public._log(null, null, 'po_line_discarded', it.item_code || coalesce(' — ' || p_reason, ''));
end $$;

create or replace function public.restore_po_line(p_po_item_id text)
returns void language plpgsql security invoker set search_path = '' as $$
declare it public.po_items;
begin
  if not public.can('poinbox') then perform public._refuse('NOT_ALLOWED', 'Only Sale Order roles can restore PO lines.'); end if;
  select * into it from public.po_items where id = p_po_item_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'PO line not found.'); end if;
  if it.status <> 'discarded' then perform public._refuse('BAD_STATE', 'Only a discarded line can be restored.'); end if;
  update public.po_items set status = 'pending', extra = extra - 'discardedAt' - 'discardedBy' - 'discardReason' where id = it.id;
  perform public._log(null, null, 'po_line_restored', it.item_code);
end $$;

-- Cancel an order (any state before dispatch): stages stop, FG reservations are released, the PO line goes back to pending.
create or replace function public.cancel_order(p_order_id text, p_reason text)
returns void language plpgsql security invoker set search_path = '' as $$
declare o public.orders; v_alloc record;
begin
  if not public.is_planner() then perform public._refuse('NOT_ALLOWED', 'Only Admin, Production Manager or PPC can cancel orders.'); end if;
  if coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter a reason for cancelling.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Order not found.'); end if;
  if o.status in ('cancelled','dispatched','closed') or o.qty_dispatched > 0 then perform public._refuse('BAD_STATE', 'This order is ' || o.status || ' and cannot be cancelled.'); end if;
  update public.order_stages set status = 'Skipped', notes = coalesce(notes || ' · ', '') || 'Order cancelled' where order_id = o.id and status in ('Pending','In Progress');
  for v_alloc in select m.fg_item_id, sum(m.qty) q from public.fg_movements m where m.order_id = o.id and m.type in ('allocate','deallocate') group by m.fg_item_id having sum(m.qty) > 0 loop
    insert into public.fg_movements (fg_item_id, type, qty, order_id, reason) values (v_alloc.fg_item_id, 'deallocate', -v_alloc.q, o.id, 'Order cancelled');
  end loop;
  update public.orders set status = 'cancelled', extra = extra || jsonb_build_object('cancelReason', p_reason, 'cancelledAt', now()) where id = o.id;
  if o.po_item_id is not null then update public.po_items set status = 'pending', order_id = null, extra = extra - 'oid' where id = o.po_item_id; end if;
  perform public._log(o.id, null, 'cancelled', p_reason);
end $$;

-- ── Production stages ────────────────────────────────────────────────────────────────────────────
create or replace function public.start_stage(p_stage_id text)
returns void language plpgsql security invoker set search_path = '' as $$
declare st public.order_stages; o public.orders; n int;
begin
  select * into st from public.order_stages where id = p_stage_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Stage not found.'); end if;
  if st.status <> 'Pending' then perform public._refuse('BAD_STATE', st.stage_name || ' is already ' || st.status || '.'); end if;
  select * into o from public.orders where id = st.order_id;
  if o.status in ('cancelled','on_hold') then perform public._refuse('BAD_STATE', 'The order is ' || o.status || '.'); end if;
  if exists (select 1 from public.order_stages p where p.order_id = st.order_id and p.seq < st.seq and (p.status not in ('Completed','Skipped') or p.qc_status = 'awaiting')) then
    perform public._refuse('PREVIOUS_STAGE_OPEN', 'Finish the earlier stages (and their QC) first.'); end if;
  if st.qty_in <= 0 then perform public._refuse('NOTHING_TO_PROCESS', 'No quantity has reached this stage.'); end if;
  update public.order_stages set status = 'In Progress', started_at = now(), started_by = auth.uid(),
         sent_on = case when type = 'outsourced' then current_date else sent_on end
   where id = st.id;
  get diagnostics n = row_count;
  if n = 0 then perform public._refuse('NOT_ALLOWED', 'You can only work on the stages assigned to you.'); end if;
  update public.orders set prod_started = true, status = 'in_production' where id = st.order_id and status in ('accepted','awaiting_rm','in_production');
  perform public._log(st.order_id, st.stage_name, 'In Progress', null);
end $$;

-- Complete a stage with good / rejected / rework quantities. Good quantity moves to the next stage, or waits for QC
-- when the stage has QC after it. Rejected quantity is recorded in rejected_items.
create or replace function public.complete_stage(p_stage_id text, p_good numeric, p_rejected numeric default 0, p_rework numeric default 0,
                                                 p_reason text default null, p_notes text default null)
returns void language plpgsql security invoker set search_path = '' as $$
declare st public.order_stages; o public.orders; n int;
begin
  select * into st from public.order_stages where id = p_stage_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Stage not found.'); end if;
  if st.status <> 'In Progress' then perform public._refuse('BAD_STATE', 'Start ' || st.stage_name || ' before completing it.'); end if;
  p_good := coalesce(p_good,0); p_rejected := coalesce(p_rejected,0); p_rework := coalesce(p_rework,0);
  if p_good < 0 or p_rejected < 0 or p_rework < 0 then perform public._refuse('INVALID', 'Quantities cannot be negative.'); end if;
  if p_good + p_rejected + p_rework <> st.qty_in then
    perform public._refuse('QTY_MISMATCH', 'Good + rejected + rework must equal the ' || st.qty_in || ' that reached this stage.'); end if;
  if p_rejected > 0 and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for the rejected quantity.'); end if;
  update public.order_stages set status = 'Completed', qty_good = p_good, qty_rejected = p_rejected, qty_rework = p_rework,
         finished_at = now(), finished_by = auth.uid(), notes = coalesce(p_notes, notes),
         qc_status = case when qc_after then 'awaiting' else qc_status end,
         returned_on = case when type = 'outsourced' then current_date else returned_on end
   where id = st.id;
  get diagnostics n = row_count;
  if n = 0 then perform public._refuse('NOT_ALLOWED', 'You can only work on the stages assigned to you.'); end if;
  select * into o from public.orders where id = st.order_id;
  if p_rejected > 0 then
    insert into public.rejected_items (id, order_id, item_code, description, stage_name, qty, unit, reason, customer, vendor, rejected_on, notes)
    values (public.next_id('REJ'), o.id, o.customer_item_no, o.description, st.stage_name, p_rejected, o.unit, p_reason, o.customer, st.vendor_name, current_date, p_notes);
  end if;
  if not st.qc_after then
    update public.order_stages set qty_in = p_good where order_id = st.order_id and seq = st.seq + 1;
    if not exists (select 1 from public.order_stages x where x.order_id = st.order_id and x.seq > st.seq) then
      update public.orders set status = 'awaiting_final_qc' where id = st.order_id;
    end if;
  end if;
  perform public._log(st.order_id, st.stage_name, 'Completed', 'good ' || p_good || ', rejected ' || p_rejected || ', rework ' || p_rework);
end $$;

-- QC after a stage (or final inspection): passed quantity moves on, failed quantity is rejected.
create or replace function public.inspect_stage(p_stage_id text, p_passed numeric, p_failed numeric, p_reason text default null, p_notes text default null)
returns text language plpgsql security invoker set search_path = '' as $$
declare st public.order_stages; o public.orders; v_qci text; v_me text;
begin
  if not public.can('qc') then perform public._refuse('NOT_ALLOWED', 'Only QC can record inspection results.'); end if;
  select * into st from public.order_stages where id = p_stage_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Stage not found.'); end if;
  if coalesce(st.qc_status,'') <> 'awaiting' then perform public._refuse('BAD_STATE', 'This stage is not waiting for QC.'); end if;
  p_passed := coalesce(p_passed,0); p_failed := coalesce(p_failed,0);
  if p_passed < 0 or p_failed < 0 or p_passed + p_failed <> st.qty_good then
    perform public._refuse('QTY_MISMATCH', 'Passed + failed must equal the ' || st.qty_good || ' sent for inspection.'); end if;
  if p_failed > 0 and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the failure reason.'); end if;
  select * into o from public.orders where id = st.order_id;
  select s.id into v_me from public.staff s where s.user_id = auth.uid();
  insert into public.qc_inspections (subject_type, order_id, order_stage_id, checkpoint, qty_inspected, qty_passed, qty_failed, result, failure_reason, notes, inspector_id)
  values (case when st.type = 'outsourced' then 'outsourced_return' else 'order_stage' end, o.id, st.id, 'After ' || st.stage_name,
          p_passed + p_failed, p_passed, p_failed, case when p_failed = 0 then 'pass' when p_passed = 0 then 'fail' else 'partial' end, p_reason, p_notes, v_me)
  returning id into v_qci;
  update public.order_stages set qc_status = case when p_failed = 0 then 'passed' when p_passed = 0 then 'failed' else 'partial' end where id = st.id;
  if p_failed > 0 then
    insert into public.rejected_items (id, order_id, item_code, description, stage_name, qty, unit, reason, customer, vendor, rejected_on, notes, qc_inspection_id)
    values (public.next_id('REJ'), o.id, o.customer_item_no, o.description, st.stage_name, p_failed, o.unit, p_reason, o.customer, st.vendor_name, current_date, p_notes, v_qci);
  end if;
  update public.order_stages set qty_in = p_passed where order_id = st.order_id and seq = st.seq + 1;
  if not exists (select 1 from public.order_stages x where x.order_id = st.order_id and x.seq > st.seq) then
    update public.orders set status = 'awaiting_final_qc' where id = st.order_id;
  end if;
  perform public._log(o.id, st.stage_name, 'QC ' || case when p_failed = 0 then 'passed' else 'passed ' || p_passed || ' / failed ' || p_failed end, p_reason);
  return v_qci;
end $$;

-- Final inspection: passed quantity goes into finished goods (batch + ledger) and is reserved for the order.
create or replace function public.final_inspection(p_order_id text, p_passed numeric, p_failed numeric, p_reason text default null, p_notes text default null, p_bin text default null)
returns text language plpgsql security invoker set search_path = '' as $$
declare o public.orders; v_made numeric; v_fg text; v_batch text; v_me text; v_qci text; v_last record;
begin
  if not public.can('qc') then perform public._refuse('NOT_ALLOWED', 'Only QC can record the final inspection.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Order not found.'); end if;
  if o.status <> 'awaiting_final_qc' then perform public._refuse('BAD_STATE', 'This order is not waiting for final inspection.'); end if;
  select seq, qty_good, qc_after, qc_status, qty_in into v_last from public.order_stages where order_id = o.id order by seq desc limit 1;
  v_made := case when v_last.qc_after then (select q.qty_passed from public.qc_inspections q join public.order_stages s on s.id = q.order_stage_id where s.order_id = o.id and s.seq = v_last.seq order by q.inspected_at desc limit 1) else v_last.qty_good end;
  p_passed := coalesce(p_passed,0); p_failed := coalesce(p_failed,0);
  if p_passed < 0 or p_failed < 0 or p_passed + p_failed <> coalesce(v_made,0) then
    perform public._refuse('QTY_MISMATCH', 'Passed + failed must equal the ' || coalesce(v_made,0) || ' produced.'); end if;
  if p_failed > 0 and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the failure reason.'); end if;
  select s.id into v_me from public.staff s where s.user_id = auth.uid();
  select f.id into v_fg from public.fg_inventory f where f.code_norm = public.norm_code(o.customer_item_no) limit 1;
  if v_fg is null then
    v_fg := public.next_id('INV');
    insert into public.fg_inventory (id, part_no, name, uom) values (v_fg, o.customer_item_no, o.description, o.unit);
  end if;
  if p_passed > 0 then
    insert into public.fg_batches (fg_item_id, part_no, source, order_id, manufactured_on, qty_produced, qc_status, bin)
    values (v_fg, o.customer_item_no, case when o.mfg_type = 'outsourced' then 'job_work' else 'in_house' end, o.id, current_date, p_passed, 'passed', p_bin)
    returning id into v_batch;
  end if;
  insert into public.qc_inspections (subject_type, order_id, fg_batch_id, checkpoint, qty_inspected, qty_passed, qty_failed, result, failure_reason, notes, inspector_id)
  values ('final', o.id, v_batch, 'Final inspection', p_passed + p_failed, p_passed, p_failed,
          case when p_failed = 0 then 'pass' when p_passed = 0 then 'fail' else 'partial' end, p_reason, p_notes, v_me) returning id into v_qci;
  if p_passed > 0 then
    insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id, reason) values
      (v_fg, v_batch, 'production_in', p_passed, o.id, 'Final inspection passed'),
      (v_fg, v_batch, 'allocate', p_passed, o.id, 'Reserved for its order');
  end if;
  if p_failed > 0 then
    insert into public.rejected_items (id, order_id, item_code, description, stage_name, qty, unit, reason, customer, rejected_on, notes, qc_inspection_id)
    values (public.next_id('REJ'), o.id, o.customer_item_no, o.description, 'Final inspection', p_failed, o.unit, p_reason, o.customer, current_date, p_notes, v_qci);
  end if;
  update public.orders set status = 'ready_for_dispatch', fg_qty = fg_qty + p_passed where id = o.id;
  perform public._log(o.id, 'Final inspection', 'passed ' || p_passed || ' / failed ' || p_failed, p_reason);
  return v_qci;
end $$;

-- ── Raw material: RM orders, GRN, inspection, issue ──────────────────────────────────────────────
create or replace function public.place_rm_order(p_rm_order_id text)
returns void language plpgsql security invoker set search_path = '' as $$
declare r public.rm_orders;
begin
  if not public.can('procurement') then perform public._refuse('NOT_ALLOWED', 'Only procurement roles can place RM orders.'); end if;
  select * into r from public.rm_orders where id = p_rm_order_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'RM order not found.'); end if;
  if coalesce(r.status,'draft') <> 'draft' then perform public._refuse('BAD_STATE', 'Only a draft RM order can be placed.'); end if;
  if r.supplier_id is null or coalesce(r.qty,0) <= 0 then perform public._refuse('INVALID', 'Choose a supplier and quantity first.'); end if;
  update public.rm_orders set status = 'ordered', ordered_on = current_date where id = r.id;
  perform public._log(r.linked_order, null, 'rm_order_placed', r.id || ' ' || coalesce(r.material,'') || ' × ' || r.qty || ' ' || coalesce(r.unit,''));
end $$;

-- Post a GRN: the received lot waits for inward inspection; it is not usable stock until it passes.
create or replace function public.post_grn(p_rm_stock_id text, p_qty numeric, p_rm_order_id text default null, p_heat_no text default null,
                                           p_tc_status text default 'received', p_grn_ref text default null, p_unit text default 'kg',
                                           p_pieces int default null, p_piece_len numeric default null, p_location text default null)
returns text language plpgsql security invoker set search_path = '' as $$
declare v_lot text; r public.rm_orders; v_received numeric;
begin
  if not public.can('inward') then perform public._refuse('NOT_ALLOWED', 'Only stores / inward can post a GRN.'); end if;
  if coalesce(p_qty,0) <= 0 then perform public._refuse('INVALID', 'Enter the quantity received.'); end if;
  if not exists (select 1 from public.rm_stock where id = p_rm_stock_id) then perform public._refuse('NOT_FOUND', 'RM item not found.'); end if;
  if p_rm_order_id is not null then
    select * into r from public.rm_orders where id = p_rm_order_id for update;
    if not found then perform public._refuse('NOT_FOUND', 'RM order not found.'); end if;
    if r.status not in ('ordered','partially_received') then perform public._refuse('BAD_STATE', 'RM order ' || r.id || ' is ' || coalesce(r.status,'draft') || '.'); end if;
  end if;
  insert into public.rm_lots (rm_stock_id, rm_order_id, supplier_id, grn_ref, heat_no, tc_status, qty_received, unit, pieces, piece_len, location,
                              status)
  values (p_rm_stock_id, p_rm_order_id, r.supplier_id, p_grn_ref, p_heat_no, p_tc_status, p_qty, coalesce(p_unit,'kg'), p_pieces, p_piece_len, p_location,
          case when p_tc_status = 'pending' then 'tc_pending' else 'awaiting_inspection' end)
  returning id into v_lot;
  if p_rm_order_id is not null then
    select coalesce(sum(qty_received),0) into v_received from public.rm_lots where rm_order_id = p_rm_order_id;
    update public.rm_orders set status = case when v_received >= r.qty then 'received' else 'partially_received' end,
           grn_date = current_date, heat_no = coalesce(p_heat_no, heat_no), tc_status = p_tc_status where id = p_rm_order_id;
  end if;
  perform public._log(r.linked_order, 'RM inward', 'grn_posted', v_lot || ' × ' || p_qty || coalesce(' heat ' || p_heat_no, ''));
  return v_lot;
end $$;

-- Inward inspection of a GRN lot: the accepted quantity enters RM stock (ledger receipt); rejected goes to rejected_items.
create or replace function public.inspect_rm_lot(p_lot_id text, p_accepted numeric, p_rejected numeric, p_reason text default null, p_notes text default null)
returns text language plpgsql security invoker set search_path = '' as $$
declare l public.rm_lots; v_me text; v_qci text; s public.rm_stock;
begin
  if not public.can('qc') then perform public._refuse('NOT_ALLOWED', 'Only QC can inspect inward material.'); end if;
  select * into l from public.rm_lots where id = p_lot_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'GRN lot not found.'); end if;
  if l.status not in ('awaiting_inspection','tc_pending') then perform public._refuse('BAD_STATE', 'This lot has already been inspected.'); end if;
  p_accepted := coalesce(p_accepted,0); p_rejected := coalesce(p_rejected,0);
  if p_accepted < 0 or p_rejected < 0 or p_accepted + p_rejected <> l.qty_received then
    perform public._refuse('QTY_MISMATCH', 'Accepted + rejected must equal the ' || l.qty_received || ' received.'); end if;
  if p_rejected > 0 and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the rejection reason.'); end if;
  if p_accepted > 0 and l.status = 'tc_pending' then perform public._refuse('TC_PENDING', 'The test certificate is still pending: material cannot be accepted yet.'); end if;
  select * into s from public.rm_stock where id = l.rm_stock_id;
  select st.id into v_me from public.staff st where st.user_id = auth.uid();
  insert into public.qc_inspections (subject_type, rm_lot_id, rm_stock_id, checkpoint, qty_inspected, qty_passed, qty_failed, result, failure_reason, notes, inspector_id)
  values ('rm_lot', l.id, l.rm_stock_id, 'Inward inspection', l.qty_received, p_accepted, p_rejected,
          case when p_rejected = 0 then 'pass' when p_accepted = 0 then 'fail' else 'partial' end, p_reason, p_notes, v_me) returning id into v_qci;
  update public.rm_lots set qty_accepted = p_accepted, qty_rejected = p_rejected,
         status = case when p_rejected = 0 then 'passed' when p_accepted = 0 then 'failed' else 'partial' end where id = l.id;
  if p_accepted > 0 then
    insert into public.rm_movements (rm_stock_id, rm_lot_id, type, qty, unit, rm_order_id, reason) values (l.rm_stock_id, l.id, 'receipt', p_accepted, l.unit, l.rm_order_id, 'Passed inward inspection');
  end if;
  if p_rejected > 0 then
    insert into public.rejected_items (id, item_code, description, stage_name, qty, unit, reason, party, heat_no, rm_order_id, stock_item_id, rejected_on, notes, qc_inspection_id)
    values (public.next_id('REJ'), s.part_no, s.name, 'Inward inspection', p_rejected, l.unit, p_reason, 'supplier', l.heat_no, l.rm_order_id, l.rm_stock_id, current_date, p_notes, v_qci);
  end if;
  if l.rm_order_id is not null then
    update public.rm_orders set ins_date = current_date, ins_result = case when p_rejected = 0 then 'passed' when p_accepted = 0 then 'failed' else 'partial' end, ins_notes = p_notes where id = l.rm_order_id;
  end if;
  perform public._log(null, 'Inward inspection', 'accepted ' || p_accepted || ' / rejected ' || p_rejected, l.id);
  return v_qci;
end $$;

-- Issue RM to an order (FIFO by lot when no lot is given). Refuses more than is on hand.
create or replace function public.issue_rm_to_order(p_rm_stock_id text, p_order_id text, p_qty numeric, p_lot_id text default null)
returns void language plpgsql security invoker set search_path = '' as $$
declare v_left numeric := p_qty; v_onhand numeric; lot record; v_take numeric;
begin
  if not (public.can('rminv') or public.can('prodqueue')) then perform public._refuse('NOT_ALLOWED', 'You cannot issue raw material.'); end if;
  if coalesce(p_qty,0) <= 0 then perform public._refuse('INVALID', 'Enter the quantity to issue.'); end if;
  if not exists (select 1 from public.orders where id = p_order_id and status not in ('cancelled','closed')) then perform public._refuse('NOT_FOUND', 'Open order not found.'); end if;
  perform 1 from public.rm_stock where id = p_rm_stock_id for update;
  select coalesce(sum(qty),0) into v_onhand from public.rm_movements where rm_stock_id = p_rm_stock_id;
  if v_onhand < p_qty then perform public._refuse('RM_SHORT', 'Only ' || v_onhand || ' in stock.'); end if;
  for lot in select b.rm_lot_id, b.on_hand from public.rm_lot_balance b join public.rm_lots l on l.id = b.rm_lot_id
             where b.rm_stock_id = p_rm_stock_id and b.on_hand > 0 and (p_lot_id is null or b.rm_lot_id = p_lot_id)
             order by l.received_on, l.created_at loop
    exit when v_left <= 0;
    v_take := least(v_left, lot.on_hand);
    insert into public.rm_movements (rm_stock_id, rm_lot_id, type, qty, order_id, reason) values (p_rm_stock_id, lot.rm_lot_id, 'issue', -v_take, p_order_id, 'Issued to order');
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
    -- stock without a lot (opening balance)
    if p_lot_id is not null then perform public._refuse('RM_SHORT', 'Not enough left in lot ' || p_lot_id || '.'); end if;
    insert into public.rm_movements (rm_stock_id, type, qty, order_id, reason) values (p_rm_stock_id, 'issue', -v_left, p_order_id, 'Issued to order');
  end if;
  update public.orders set waiting_on_rm = false where id = p_order_id and waiting_on_rm;
  perform public._log(p_order_id, 'RM issue', 'issued', p_rm_stock_id || ' × ' || p_qty);
end $$;

-- ── Dispatch ─────────────────────────────────────────────────────────────────────────────────────
-- Confirm a draft dispatch: stock goes out of FG, reservations are released, PO lines and orders are updated.
create or replace function public.confirm_dispatch(p_dispatch_id text)
returns void language plpgsql security invoker set search_path = '' as $$
declare d public.dispatches; ln record; v_fg text; v_avail numeric; v_po_qty numeric; v_done numeric; o public.orders;
begin
  if not public.has_role(array['admin','dispatch']) then perform public._refuse('NOT_ALLOWED', 'Only the dispatch team can confirm dispatches.'); end if;
  select * into d from public.dispatches where id = p_dispatch_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Dispatch not found.'); end if;
  if d.status <> 'draft' then perform public._refuse('BAD_STATE', 'This dispatch is already ' || d.status || '.'); end if;
  if not exists (select 1 from public.dispatch_lines where dispatch_id = d.id) then perform public._refuse('EMPTY', 'Add at least one line.'); end if;
  if coalesce(trim(d.invoice_no),'') = '' then perform public._refuse('NO_INVOICE', 'Enter the invoice number before dispatching.'); end if;
  for ln in select * from public.dispatch_lines where dispatch_id = d.id loop
    select * into o from public.orders where id = ln.order_id for update;
    if o.id is null or o.status not in ('ready_for_dispatch','partially_dispatched') then
      perform public._refuse('BAD_STATE', 'Order ' || coalesce(ln.order_id,'?') || ' is not ready for dispatch.'); end if;
    if ln.qty > o.qty - o.qty_dispatched then perform public._refuse('OVER_DISPATCH', 'Order ' || o.id || ' has only ' || (o.qty - o.qty_dispatched) || ' left to dispatch.'); end if;
    select f.id into v_fg from public.fg_inventory f where f.code_norm = public.norm_code(o.customer_item_no) limit 1;
    select b.on_hand into v_avail from public.fg_stock_balance b where b.fg_item_id = v_fg;
    if v_fg is null or coalesce(v_avail,0) < ln.qty then perform public._refuse('FG_SHORT', 'Only ' || coalesce(v_avail,0) || ' in finished goods for ' || o.customer_item_no || '.'); end if;
    insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id, dispatch_id, reason) values
      (v_fg, ln.fg_batch_id, 'dispatch_out', -ln.qty, o.id, d.id, 'Dispatched'),
      (v_fg, ln.fg_batch_id, 'deallocate', -ln.qty, o.id, d.id, 'Dispatched');
    update public.orders set qty_dispatched = qty_dispatched + ln.qty,
           status = case when qty_dispatched + ln.qty >= qty then 'dispatched' else 'partially_dispatched' end where id = o.id;
    if o.po_item_id is not null then
      update public.po_items set qty_dispatched = qty_dispatched + ln.qty where id = o.po_item_id returning qty, qty_dispatched into v_po_qty, v_done;
      if v_done >= v_po_qty then update public.po_items set status = 'dispatched' where id = o.po_item_id; end if;
    end if;
    perform public._log(o.id, 'Dispatch', 'dispatched', ln.qty || ' on ' || d.id || ' (invoice ' || d.invoice_no || ')');
  end loop;
  update public.dispatches set status = 'dispatched', dispatched_on = coalesce(dispatched_on, current_date) where id = d.id;
end $$;

create or replace function public.freeze_dispatch(p_dispatch_id text)
returns void language plpgsql security invoker set search_path = '' as $$
declare d public.dispatches;
begin
  if not public.has_role(array['admin','dispatch']) then perform public._refuse('NOT_ALLOWED', 'Only the dispatch team can freeze dispatches.'); end if;
  select * into d from public.dispatches where id = p_dispatch_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Dispatch not found.'); end if;
  if d.status <> 'dispatched' then perform public._refuse('BAD_STATE', 'Only a dispatched shipment can be frozen.'); end if;
  if jsonb_array_length(d.documents) = 0 then perform public._refuse('NO_DOCUMENTS', 'Upload the dispatch documents before freezing.'); end if;
  update public.dispatches set status = 'frozen', frozen_at = now(), frozen_by = auth.uid() where id = d.id;
  update public.orders o set status = 'closed' where o.id in (select l.order_id from public.dispatch_lines l where l.dispatch_id = d.id) and o.status = 'dispatched';
  perform public._log(null, 'Dispatch', 'frozen', d.id);
end $$;

-- ── permissions on the functions ─────────────────────────────────────────────────────────────────
revoke all on function public._refuse(text,text), public._log(text,text,text,text) from public, anon;
grant execute on function public._refuse(text,text), public._log(text,text,text,text) to authenticated;
do $$ declare f text; begin
  foreach f in array array['accept_po_line(text,text,jsonb,numeric,text,date,text,boolean,jsonb,jsonb)','discard_po_line(text,text)','restore_po_line(text)',
    'cancel_order(text,text)','start_stage(text)','complete_stage(text,numeric,numeric,numeric,text,text)','inspect_stage(text,numeric,numeric,text,text)',
    'final_inspection(text,numeric,numeric,text,text,text)','place_rm_order(text)',
    'post_grn(text,numeric,text,text,text,text,text,integer,numeric,text)','inspect_rm_lot(text,numeric,numeric,text,text)',
    'issue_rm_to_order(text,text,numeric,text)','confirm_dispatch(text)','freeze_dispatch(text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end $$;
