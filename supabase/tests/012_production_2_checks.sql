-- Production second pass checks (14 Dec 2026, migrations 023 + 024). Run in the Supabase SQL editor.
-- Ends with RAISE EXCEPTION on purpose: every change is rolled back. Expected: every line PASS.
do $$
declare rep text := ''; u_admin uuid; u_pm uuid; u_staff uuid; v_po text; v_line text; v_ord text; v_sup text;
  s_cut text; s_grd text; s_ht text; v int; v_old int; t text;
begin
  -- 026 closed direct writes for signed-in users (checked in 013). This file sets its data up directly, so it re-opens them
  -- for this transaction only; the report at the end rolls everything back.
  grant insert, update, delete on all tables in schema public to authenticated;
  revoke update, delete on public.activity_log, public.rm_movements, public.fg_movements, public.tool_movements from authenticated;
  revoke delete on public.qc_inspections from authenticated;
  revoke insert, update, delete on public.employees, public.leave_records, public.id_counters from authenticated;
  select user_id into u_admin from public.staff where id='ST-001';  -- Admin
  select user_id into u_pm from public.staff where id='ST-002';     -- Production Manager (planner)
  select user_id into u_staff from public.staff where id='ST-003';  -- Production staff: Cutting, CNC machining
  select id into v_sup from public.suppliers where active order by id limit 1;
  insert into public.customers (id, name, active) values ('CUS-T31', 'Test Gears Ltd', true);

  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  -- 025: production needs a bill of material
  insert into public.rm_stock (id, part_no, name, uom) values ('STK-TBOM','RM-TEST-PLENTY','Test bar, plenty in stock','kg');
  insert into public.rm_movements (rm_stock_id, type, qty, reason) values ('STK-TBOM','opening',1000,'test opening stock');
  insert into public.bom_entries (id, part_no, name, part_type, wastage_pct, materials) values ('BOM-T31','T31-PIN','Test BOM','single',0,'[{"stockItemId":"STK-TBOM","qtyPerPiece":1,"unit":"kg"}]');
  -- set-up as Admin: a PO line accepted in-house, Cutting → Grinding → Heat treatment at a vendor
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  v_po := public.create_purchase_order(jsonb_build_object('poNo','T-PO-31','customerId','CUS-T31','dueDate','2027-01-31','lines','[{"itemCode":"T31-PIN","description":"Pin","qty":10}]'::jsonb));
  select id into v_line from public.po_items where po_id = v_po;
  v_ord := public.accept_po_line_checked(v_line, null, null, 'inhouse', jsonb_build_array(
    jsonb_build_object('stage_name','Cutting'), jsonb_build_object('stage_name','Grinding'),
    jsonb_build_object('stage_name','Heat treatment','type','outsourced','vendor_id', v_sup, 'expected_return','2027-01-10')));
  select id into s_cut from public.order_stages where order_id = v_ord and seq = 1;
  select id into s_grd from public.order_stages where order_id = v_ord and seq = 2;
  select id into s_ht from public.order_stages where order_id = v_ord and seq = 3;
  execute 'reset role';

  -- ── production staff on their own stage ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_staff, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  select version into v from public.order_stages where id = s_cut;
  begin perform public.start_stage_checked(s_cut, v + 7, null); rep := rep || E'\nS1 start with an old version: FAIL (allowed)';
  exception when others then rep := rep || E'\nS1 start refused when someone changed the stage meanwhile: ' || case when sqlstate='40001' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.start_stage_checked(s_cut, v, 'ST-002'); rep := rep || E'\nS2 staff names someone else as operator: FAIL (allowed)';
  exception when others then rep := rep || E'\nS2 production staff can only record their own work: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.start_stage_checked(s_cut, v, null);
  select status || '/' || coalesce(assigned_staff_id,'-') into t from public.order_stages where id = s_cut;
  rep := rep || E'\nS3 staff starts Cutting, recorded as its operator: ' || case when t = 'In Progress/ST-003' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  v_old := v;
  begin perform public.complete_stage_checked(s_cut, v_old, 9, 1, 0, 'Burr', null); rep := rep || E'\nS4 complete with the version from before the start: FAIL (allowed)';
  exception when others then rep := rep || E'\nS4 complete with an old version refused: ' || case when sqlstate='40001' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  select version into v from public.order_stages where id = s_cut;
  begin perform public.complete_stage_checked(s_cut, v, 8, 1, 0, 'Burr', null); rep := rep || E'\nS5 quantities not adding up: FAIL (allowed)';
  exception when others then rep := rep || E'\nS5 good + rejected + rework must equal what came in: ' || case when sqlerrm like 'QTY_MISMATCH:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.complete_stage_checked(s_cut, v, 9, 1, 0, 'Burr', null);
  select qty_in::int::text into t from public.order_stages where id = s_grd;
  rep := rep || E'\nS6 Cutting completed, 9 good reach Grinding, 1 rejected recorded: '
    || case when t = '9' and exists (select 1 from public.rejected_items where order_id = v_ord and qty = 1 and reason = 'Burr') then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  select version into v from public.order_stages where id = s_grd;
  begin perform public.start_stage_checked(s_grd, v, null); rep := rep || E'\nS7 staff starts a stage not assigned to them: FAIL (allowed)';
  exception when others then rep := rep || E'\nS7 staff cannot start a stage that is not theirs (Grinding): ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  select version into v from public.order_stages where id = s_ht;
  begin perform public.send_outsourced_checked(s_ht, v, 'JW-1', '2027-01-10', null); rep := rep || E'\nS8 staff sends work to a vendor: FAIL (allowed)';
  exception when others then rep := rep || E'\nS8 production staff cannot send work to a vendor: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.set_queue_priority(array[v_ord]); rep := rep || E'\nS9 staff reorders the queue: FAIL (allowed)';
  exception when others then rep := rep || E'\nS9 production staff cannot change the queue order: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  -- ── planner: operator, outsourced stage, queue order ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_pm, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  select version into v from public.order_stages where id = s_grd;
  begin perform public.start_stage_checked(s_grd, v, 'ST-001'); rep := rep || E'\nP1 Admin named as operator: FAIL (allowed)';
  exception when others then rep := rep || E'\nP1 operator must be production staff: ' || case when sqlerrm like 'BAD_OPERATOR:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.start_stage_checked(s_grd, v, 'ST-002'); rep := rep || E'\nP1b planner names themselves as operator: FAIL (allowed)';
  exception when others then rep := rep || E'\nP1b a planner cannot name themselves as operator (024): ' || case when sqlerrm like 'BAD_OPERATOR:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.start_stage_checked(s_grd, v, 'ST-003');
  select coalesce(assigned_staff_id,'-') into t from public.order_stages where id = s_grd;
  rep := rep || E'\nP2 planner starts Grinding for Demo Staff 3 (nobody is assigned to Grinding), operator logged: '
    || case when t = 'ST-003' and exists (select 1 from public.activity_log where order_id = v_ord and stage = 'Grinding' and status = 'operator') then 'PASS' else 'FAIL ('||t||')' end;
  select version into v from public.order_stages where id = s_grd;
  perform public.complete_stage_checked(s_grd, v, 9, 0, 0, null, null);
  select version into v from public.order_stages where id = s_ht;
  begin perform public.send_outsourced_checked(s_ht, v, ' ', '2027-01-10', null); rep := rep || E'\nP3 send without challan: FAIL (allowed)';
  exception when others then rep := rep || E'\nP3 send needs the job-work challan number: ' || case when sqlerrm like 'NO_CHALLAN:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.send_outsourced_checked(s_ht, v - 1, 'JW-31', '2027-01-10', null); rep := rep || E'\nP4 send with old version: FAIL (allowed)';
  exception when others then rep := rep || E'\nP4 send with an old version refused: ' || case when sqlstate='40001' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.send_outsourced_checked(s_ht, v, 'JW-31', '2027-01-10', null);
  select version into v from public.order_stages where id = s_ht;
  begin perform public.receive_outsourced_checked(s_ht, v, 12, 'V-1', null); rep := rep || E'\nP5 receive more than sent: FAIL (allowed)';
  exception when others then rep := rep || E'\nP5 cannot receive more than was sent: ' || case when sqlerrm like 'QTY_MISMATCH:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.receive_outsourced_checked(s_ht, v, 9, 'V-1', null);
  select status || '/' || qc_status || '/' || challan_no || '/' || return_challan_no into t from public.order_stages where id = s_ht;
  rep := rep || E'\nP6 vendor work sent and received back, waiting for QC: ' || case when t = 'Completed/awaiting/JW-31/V-1' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;

  begin perform public.set_queue_priority(array[v_ord, v_ord]); rep := rep || E'\nQ1 order listed twice: FAIL (allowed)';
  exception when others then rep := rep || E'\nQ1 queue order with a repeated order refused: ' || case when sqlerrm like 'INVALID:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.set_queue_priority(array['ORD-NOPE']); rep := rep || E'\nQ2 unknown order: FAIL (allowed)';
  exception when others then rep := rep || E'\nQ2 queue order with an unknown order refused: ' || case when sqlerrm like 'NOT_FOUND:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.set_queue_priority(array[v_ord]);
  rep := rep || E'\nQ3 planner sets the queue order: ' || case when (select extra->>'queue_rank' from public.orders where id = v_ord) = '1' then 'PASS' else 'FAIL' end;

  begin perform public._stage_version(s_cut, null); rep := rep || E'\nH1 signed-in user calls the stage helper directly: FAIL (allowed)';
  exception when others then rep := rep || E'\nH1 the stage helper cannot be called directly: ' || case when sqlstate='42501' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  raise exception 'Production 2 checks (rolled back):%', rep;
end $$;
