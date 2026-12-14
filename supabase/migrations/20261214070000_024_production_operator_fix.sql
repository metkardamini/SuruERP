-- 024 (14 Dec 2026): start_stage_checked (023) let a planner name *themselves* as the operator of a stage without the
-- "operator must be production staff" check. Same function, one condition widened. Pure replace, no DROP.
create or replace function public.start_stage_checked(p_stage_id text, p_version int, p_operator_id text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare st public.order_stages; me public.staff; op public.staff; v_op text;
begin
  st := public._stage_version(p_stage_id, p_version);
  select * into me from public.staff where user_id = auth.uid() and active;
  if p_operator_id is not null and (p_operator_id <> coalesce(me.id, '') or me.role is distinct from 'staff') then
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
