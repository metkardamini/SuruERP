-- Sale Orders checks (9 Dec 2026): purchase_orders + po_items rules on the real database.
-- Run in the Supabase SQL editor. Needs the demo logins. Ends with RAISE EXCEPTION on purpose:
-- every change is rolled back. Expected: 10 lines, all PASS.
do $$
declare rep text := ''; u_admin uuid; u_pm uuid; u_qi uuid; ids text[]; n int; v int;
begin
  -- 026 closed direct writes for signed-in users (checked in 013). This file sets its data up directly, so it re-opens them
  -- for this transaction only; the report at the end rolls everything back.
  grant insert, update, delete on all tables in schema public to authenticated;
  revoke update, delete on public.activity_log, public.rm_movements, public.fg_movements, public.tool_movements from authenticated;
  revoke delete on public.qc_inspections from authenticated;
  revoke insert, update, delete on public.employees, public.leave_records, public.id_counters from authenticated;
  select user_id into u_admin from public.staff where id='ST-001';
  select user_id into u_pm from public.staff where role='prodmgr' and active limit 1;
  select user_id into u_qi from public.staff where role='qi' and active limit 1;

  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  ids := public.reserve_ids('PO', 1);
  rep := rep || E'\nS1 next PO ID continues after the demo POs: ' || ids[1] || case when ids[1]='PO-0003' then ' PASS' else ' FAIL' end;
  insert into public.purchase_orders (id, po_no, customer_id, customer_name, po_date, due_date, source) values (ids[1],'TEST-PO-1','CUS-001','Demo Customer 1',current_date,current_date+30,'manual');
  ids := public.reserve_ids('POI', 2);
  insert into public.po_items (id, po_id, line_no, item_code, description, qty, unit, status, extra) values
    (ids[1],'PO-0003',1,'demo-prd 002','Demo Product 2',25,'Nos','pending','{"price":120}'),
    (ids[2],'PO-0003',2,'DEMO-PRD-003','Demo Product 3',8,'Nos','pending','{}');
  select count(*) into n from public.po_items where po_id='PO-0003' and code_norm in ('demoprd002','demoprd003');
  rep := rep || E'\nS2 PO with 2 lines saved; Product Code key matches any spelling: ' || case when n=2 then 'PASS' else 'FAIL' end;
  begin
    insert into public.po_items (id, po_id, qty) values ('POI-T','PO-NOPE',1);
    rep := rep || E'\nS3 line for a missing PO: FAIL (accepted)';
  exception when foreign_key_violation then rep := rep || E'\nS3 line for a missing PO refused: PASS'; end;
  begin
    insert into public.purchase_orders (id, po_no, customer_id) values ('PO-T','X','CUS-999');
    rep := rep || E'\nS4 PO for an unknown customer: FAIL (accepted)';
  exception when foreign_key_violation then rep := rep || E'\nS4 PO for an unknown customer refused: PASS'; end;
  select version into v from public.po_items where id=ids[1];
  update public.po_items set status='accepted', version=v where id=ids[1];
  begin
    update public.po_items set status='discarded', version=v where id=ids[1];
    rep := rep || E'\nS5 stale line edit: FAIL (accepted)';
  exception when others then rep := rep || E'\nS5 second edit with an old version refused (' || sqlstate || '): ' || case when sqlstate='40001' then 'PASS' else 'FAIL' end; end;
  delete from public.purchase_orders where id='PO-0003';
  select count(*) into n from public.po_items where po_id='PO-0003';
  rep := rep || E'\nS6 deleting a PO removes its lines: ' || case when n=0 then 'PASS' else 'FAIL' end;
  select count(*) into n from public.po_items where unit='PCS';
  rep := rep || E'\nS7 demo lines use the ERP unit list (no PCS left): ' || case when n=0 then 'PASS' else 'FAIL' end;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_pm, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  update public.po_items set status='discarded' where id='POI-0003';
  get diagnostics n = row_count;
  rep := rep || E'\nS8 Production manager can update a line: ' || case when n=1 then 'PASS' else 'FAIL' end;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.purchase_orders;
  rep := rep || E'\nS9 Quality inspector sees ' || n || ' POs' || case when n=0 then ': PASS' else ': FAIL' end;
  begin
    insert into public.purchase_orders (id, po_no) values ('PO-H','HACK');
    rep := rep || E'\nS10 Quality inspector creates a PO: FAIL (accepted)';
  exception when insufficient_privilege then rep := rep || E'\nS10 Quality inspector cannot create a PO: PASS'; end;
  execute 'reset role';
  raise exception '%', rep;
end $$;
