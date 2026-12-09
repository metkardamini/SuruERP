-- 015 (9 Dec 2026): business functions run with owner rights.
-- Reason: a step touches tables the caller cannot write directly (e.g. QC records a result and moves the order on).
-- Every function checks the caller's role itself; production staff are checked against their own stages.

create or replace function public.start_stage(p_stage_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare st public.order_stages; o public.orders; n int;
begin
  select * into st from public.order_stages where id = p_stage_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Stage not found.'); end if;
  if not (public.is_planner() or (st.type = 'inhouse' and st.stage_name = any (public.my_stages()))) then
    perform public._refuse('NOT_ALLOWED', 'You can only work on the stages assigned to you.'); end if;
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

create or replace function public.complete_stage(p_stage_id text, p_good numeric, p_rejected numeric default 0, p_rework numeric default 0,
                                                 p_reason text default null, p_notes text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare st public.order_stages; o public.orders; n int;
begin
  select * into st from public.order_stages where id = p_stage_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Stage not found.'); end if;
  if not (public.is_planner() or (st.type = 'inhouse' and st.stage_name = any (public.my_stages()))) then
    perform public._refuse('NOT_ALLOWED', 'You can only work on the stages assigned to you.'); end if;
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

alter function public.accept_po_line(text,text,jsonb,numeric,text,date,text,boolean,jsonb,jsonb) security definer;
alter function public.discard_po_line(text,text) security definer;
alter function public.restore_po_line(text) security definer;
alter function public.cancel_order(text,text) security definer;
alter function public.inspect_stage(text,numeric,numeric,text,text) security definer;
alter function public.final_inspection(text,numeric,numeric,text,text,text) security definer;
alter function public.place_rm_order(text) security definer;
alter function public.post_grn(text,numeric,text,text,text,text,text,integer,numeric,text) security definer;
alter function public.inspect_rm_lot(text,numeric,numeric,text,text) security definer;
alter function public.issue_rm_to_order(text,text,numeric,text) security definer;
alter function public.confirm_dispatch(text) security definer;
alter function public.freeze_dispatch(text) security definer;
-- _log is only called from inside these functions: users cannot write log lines directly.
revoke execute on function public._log(text,text,text,text) from authenticated;
revoke all on function public.start_stage(text), public.complete_stage(text,numeric,numeric,numeric,text,text) from public, anon;
grant execute on function public.start_stage(text), public.complete_stage(text,numeric,numeric,numeric,text,text) to authenticated;
