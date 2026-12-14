-- 023 (14 Dec 2026): Production, second pass. Pure add / replace: no DROP, no data removed.
--
--  start_stage_checked(stage, version, operator)        start_stage + "someone else changed it" check + who is doing the work
--  complete_stage_checked(stage, version, good, rejected, rework, reason, notes)
--  send_outsourced_checked(stage, version, challan, expected return, notes)
--  receive_outsourced_checked(stage, version, qty, return challan, notes)
--  set_queue_priority(order ids)                        planners' own order of the production queue (original ERP drag-to-reorder)
--
-- The 016 functions (start_stage, complete_stage, send_outsourced, receive_outsourced) keep every rule of the State
-- Transition Matrix and are unchanged; these wrappers add the version check (40001 when the stage changed since the user
-- loaded it) and the operator, in the same all-or-nothing step.

create or replace function public._stage_version(p_stage_id text, p_version int) returns public.order_stages
language plpgsql security definer set search_path = '' as $$
declare st public.order_stages;
begin
  select * into st from public.order_stages where id = p_stage_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Stage not found.'); end if;
  if p_version is not null and st.version <> p_version then
    raise exception 'stale_row: order_stages % was changed by someone else - reload and try again', st.id using errcode = '40001';
  end if;
  return st;
end $$;
revoke execute on function public._stage_version(text, int) from public, anon, authenticated;

-- Operator (original ERP "Select operator…"): production staff starting a stage are the operator themselves;
-- a planner starting it on the shop floor's behalf may name the operator. The operator must be active production staff and,
-- when anyone is assigned to that stage in Staff Master, one of them.
create or replace function public.start_stage_checked(p_stage_id text, p_version int, p_operator_id text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare st public.order_stages; me public.staff; op public.staff; v_op text;
begin
  st := public._stage_version(p_stage_id, p_version);
  select * into me from public.staff where user_id = auth.uid() and active;
  if p_operator_id is not null and p_operator_id <> coalesce(me.id, '') then
    if not public.is_planner() then perform public._refuse('NOT_ALLOWED', 'You can only record your own work.'); end if;
    select * into op from public.staff where id = p_operator_id and active and role = 'staff';
    if not found then perform public._refuse('BAD_OPERATOR', 'Select an operator from the production staff.'); end if;
    if not (st.stage_name = any (coalesce(op.stages, '{}')))
       and exists (select 1 from public.staff s where s.active and s.role = 'staff' and st.stage_name = any (coalesce(s.stages, '{}'))) then
      perform public._refuse('BAD_OPERATOR', op.name || ' is not assigned to ' || st.stage_name || '.');
    end if;
    v_op := op.id;
  elsif me.role = 'staff' then
    v_op := me.id;
  end if;
  perform public.start_stage(p_stage_id);
  if v_op is not null then
    update public.order_stages set assigned_staff_id = v_op where id = p_stage_id;
    if op.id is not null then perform public._log(st.order_id, st.stage_name, 'operator', op.name); end if;
  end if;
end $$;

create or replace function public.complete_stage_checked(p_stage_id text, p_version int, p_good numeric, p_rejected numeric default 0,
  p_rework numeric default 0, p_reason text default null, p_notes text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public._stage_version(p_stage_id, p_version);
  perform public.complete_stage(p_stage_id, p_good, p_rejected, p_rework, p_reason, p_notes);
end $$;

create or replace function public.send_outsourced_checked(p_stage_id text, p_version int, p_challan_no text, p_expected_return date default null, p_notes text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public._stage_version(p_stage_id, p_version);
  perform public.send_outsourced(p_stage_id, p_challan_no, p_expected_return, p_notes);
end $$;

create or replace function public.receive_outsourced_checked(p_stage_id text, p_version int, p_qty numeric, p_return_challan text default null, p_notes text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public._stage_version(p_stage_id, p_version);
  perform public.receive_outsourced(p_stage_id, p_qty, p_return_challan, p_notes);
end $$;

-- Queue priority: the planner's order of the queue (top = 1). Orders not in the list lose their place; new orders are slotted
-- in by express / due date by the API. Only planners (Admin, Production Manager, PPC) — original canReorderProdQueue.
create or replace function public.set_queue_priority(p_order_ids text[])
returns void language plpgsql security definer set search_path = '' as $$
declare i int;
begin
  if not public.is_planner() then perform public._refuse('NOT_ALLOWED', 'Only Admin, Production Manager or PPC can change the queue order.'); end if;
  if p_order_ids is null or cardinality(p_order_ids) = 0 then perform public._refuse('INVALID', 'Nothing to order.'); end if;
  if (select count(distinct x) from unnest(p_order_ids) x) <> cardinality(p_order_ids) then perform public._refuse('INVALID', 'An order is listed twice.'); end if;
  if exists (select 1 from unnest(p_order_ids) x where not exists (select 1 from public.orders o where o.id = x)) then
    perform public._refuse('NOT_FOUND', 'One of these orders no longer exists. Reload the queue.'); end if;
  update public.orders set extra = extra - 'queue_rank' where extra ? 'queue_rank' and not (id = any (p_order_ids));
  for i in 1 .. cardinality(p_order_ids) loop
    update public.orders set extra = extra || jsonb_build_object('queue_rank', i)
     where id = p_order_ids[i] and (extra->>'queue_rank') is distinct from i::text;
  end loop;
  perform public._log(null, 'Production queue', 'queue_reordered', array_to_string(p_order_ids[1:5], ', ') || case when cardinality(p_order_ids) > 5 then ' …' else '' end);
end $$;

revoke execute on function public.start_stage_checked(text, int, text) from public, anon;
revoke execute on function public.complete_stage_checked(text, int, numeric, numeric, numeric, text, text) from public, anon;
revoke execute on function public.send_outsourced_checked(text, int, text, date, text) from public, anon;
revoke execute on function public.receive_outsourced_checked(text, int, numeric, text, text) from public, anon;
revoke execute on function public.set_queue_priority(text[]) from public, anon;
grant execute on function public.start_stage_checked(text, int, text) to authenticated;
grant execute on function public.complete_stage_checked(text, int, numeric, numeric, numeric, text, text) to authenticated;
grant execute on function public.send_outsourced_checked(text, int, text, date, text) to authenticated;
grant execute on function public.receive_outsourced_checked(text, int, numeric, text, text) to authenticated;
grant execute on function public.set_queue_priority(text[]) to authenticated;
