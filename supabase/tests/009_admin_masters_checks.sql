-- Admin masters checks (11 Dec 2026, migration 018). Run in the Supabase SQL editor.
-- Ends with RAISE EXCEPTION on purpose: every change is rolled back. Expected: every line PASS.
do $$
declare rep text := ''; u_admin uuid; u_pm uuid; u_qi uuid; v_sup text; v_ver int; n int; t text; ids text[];
begin
  select user_id into u_admin from public.staff where id='ST-001';  -- Admin
  select user_id into u_pm from public.staff where id='ST-002';     -- Production Manager (has Product data, not Admin hub)
  select user_id into u_qi from public.staff where id='ST-004';     -- QC inspector (neither)

  -- ── Roles & Permissions: Admin only ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_pm, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  update public.role_permissions set allowed = true where role='prodmgr' and area='adminhub';
  get diagnostics n = row_count;
  rep := rep || E'\nR1 Production Manager cannot change permissions: ' || case when n=0 then 'PASS' else 'FAIL ('||n||' rows)' end;
  begin insert into public.role_permissions (role, area, allowed) values ('prodmgr','zz_test',true); rep := rep || E'\nR2 Production Manager adds a permission row: FAIL (allowed)';
  exception when others then rep := rep || E'\nR2 Production Manager cannot add permission rows: ' || case when sqlstate='42501' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  update public.role_permissions set allowed = not allowed where role='store' and area='fgtools';
  get diagnostics n = row_count;
  rep := rep || E'\nR3 Admin changes a permission: ' || case when n=1 then 'PASS' else 'FAIL ('||n||' rows)' end;
  execute 'reset role';

  -- ── Suppliers ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_pm, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.save_supplier(null, null, '{"name":"T Vendor","code":"TV-01","phone":"9800000000","gst":"27AAAAA0000A1Z5"}'); rep := rep || E'\nS1 Production Manager adds a vendor: FAIL (allowed)';
  exception when others then rep := rep || E'\nS1 Production Manager cannot add vendors: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  v_sup := public.save_supplier(null, null, '{"name":"T Vendor","code":"TV-01","phone":"9800000000","gst":"27aaaaa0000a1z5","bank":"SBI","accountNo":"123","ifsc":"sbin0001234","leadDays":7}');
  select count(*) into n from public.supplier_bank_details where supplier_id = v_sup and ifsc='SBIN0001234';
  select gst into t from public.suppliers where id = v_sup;
  rep := rep || E'\nS2 Admin adds a vendor with bank details in one step (' || coalesce(v_sup,'null') || '): ' || case when v_sup like 'SUP-%' and n=1 and t='27AAAAA0000A1Z5' then 'PASS' else 'FAIL ('||n||'/'||coalesce(t,'null')||')' end;
  begin perform public.save_supplier(null, null, '{"name":"Other","code":" tv-01 ","phone":"9800000000","gst":"27AAAAA0000A1Z5"}'); rep := rep || E'\nS3 duplicate vendor code: FAIL (allowed)';
  exception when others then rep := rep || E'\nS3 duplicate vendor code (other case / spaces) refused: ' || case when sqlerrm like 'DUPLICATE_CODE:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.save_supplier(null, null, '{"name":"No GST","code":"TV-02","phone":"9800000000","gst":""}'); rep := rep || E'\nS4 vendor without GST: FAIL (allowed)';
  exception when others then rep := rep || E'\nS4 vendor without GST refused: ' || case when sqlerrm like 'INVALID:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.save_supplier(v_sup, 99, '{"name":"T Vendor 2","code":"TV-01","phone":"9800000000","gst":"27AAAAA0000A1Z5"}'); rep := rep || E'\nS5 stale vendor save: FAIL (allowed)';
  exception when others then rep := rep || E'\nS5 stale vendor save refused: ' || case when sqlstate='40001' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  select count(*) into n from public.supplier_bank_details where supplier_id = v_sup;
  rep := rep || E'\nS6 refused save changed nothing (bank details still there): ' || case when n=1 then 'PASS' else 'FAIL' end;
  select version into v_ver from public.suppliers where id = v_sup;
  perform public.save_supplier(v_sup, v_ver, '{"name":"T Vendor 2","code":"TV-01","phone":"9800000000","gst":"27AAAAA0000A1Z5","active":false}');
  select count(*) into n from public.supplier_bank_details where supplier_id = v_sup;
  select name || '/' || active || '/' || version into t from public.suppliers where id = v_sup;
  rep := rep || E'\nS7 edit with current version; clearing bank fields removes them: ' || case when n=0 and t='T Vendor 2/false/'||(v_ver+1) then 'PASS' else 'FAIL ('||n||'/'||t||')' end;
  perform public.save_supplier(v_sup, v_ver+1, '{"name":"T Vendor 2","code":"TV-01","phone":"9800000000","gst":"27AAAAA0000A1Z5","bank":"HDFC","ifsc":"HDFC0000001"}');
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_pm, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.supplier_bank_details where supplier_id = v_sup;
  select name into t from public.suppliers where id = v_sup;
  rep := rep || E'\nS8 Production Manager sees the vendor but not its bank details: ' || case when n=0 and t='T Vendor 2' then 'PASS' else 'FAIL ('||n||'/'||coalesce(t,'null')||')' end;
  execute 'reset role';

  -- ── Purchase (migration 019, BR-PROC-004): edits vendors and their bank details, cannot add vendors ──
  update public.staff set role = 'purchase', version = version where id = 'ST-002';   -- rolled back at the end
  perform set_config('request.jwt.claims', json_build_object('sub', u_pm, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.save_supplier(null, null, '{"name":"P Vendor","code":"PV-01","phone":"9800000000","gst":"27AAAAA0000A1Z5"}'); rep := rep || E'\nP1 Purchase adds a vendor: FAIL (allowed)';
  exception when others then rep := rep || E'\nP1 Purchase cannot add a vendor (BR-PROC-004): ' || case when sqlerrm like 'NOT_ALLOWED: Only Admin can add%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin insert into public.suppliers (id, code, name) values ('SUP-T99','PV-99','Direct'); rep := rep || E'\nP2 Purchase inserts a vendor row directly: FAIL (allowed)';
  exception when others then rep := rep || E'\nP2 Purchase cannot insert vendor rows directly: ' || case when sqlstate='42501' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  select version into v_ver from public.suppliers where id = v_sup;
  perform public.save_supplier(v_sup, v_ver, '{"name":"T Vendor 3","code":"TV-01","phone":"9800000000","gst":"27AAAAA0000A1Z5","bank":"ICICI","accountNo":"777","ifsc":"ICIC0000001"}');
  select bank into t from public.supplier_bank_details where supplier_id = v_sup;
  rep := rep || E'\nP3 Purchase edits a vendor and its bank details: ' || case when t='ICICI' and (select name from public.suppliers where id=v_sup)='T Vendor 3' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  execute 'reset role';
  update public.staff set role = 'prodmgr', version = version where id = 'ST-002';

  -- ── Operation Master ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.update_stage('STG-002', 1, 'Sawing', 'machining', false); rep := rep || E'\nT1 QC inspector edits a stage: FAIL (allowed)';
  exception when others then rep := rep || E'\nT1 QC inspector cannot edit stages: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.reorder_stages(array['STG-002']); rep := rep || E'\nT2 QC inspector reorders stages: FAIL (allowed)';
  exception when others then rep := rep || E'\nT2 QC inspector cannot reorder stages: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_pm, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  select version into v_ver from public.stages_master where id='STG-002';
  begin perform public.update_stage('STG-002', v_ver, ' cnc MACHINING ', 'machining', false); rep := rep || E'\nT3 rename to an existing stage name: FAIL (allowed)';
  exception when others then rep := rep || E'\nT3 rename to an existing stage name refused: ' || case when sqlerrm like 'DUPLICATE_NAME:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.update_stage('STG-002', v_ver + 5, 'Sawing', 'machining', false); rep := rep || E'\nT4 stale stage save: FAIL (allowed)';
  exception when others then rep := rep || E'\nT4 stale stage save refused: ' || case when sqlstate='40001' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.update_stage('STG-002', v_ver, '  ', 'machining', false); rep := rep || E'\nT5 blank stage name: FAIL (allowed)';
  exception when others then rep := rep || E'\nT5 blank stage name refused: ' || case when sqlerrm like 'INVALID:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.update_stage('STG-002', v_ver, 'Sawing', 'machining', true);
  select array_to_string(stages, ',') into t from public.staff where id='ST-003';
  rep := rep || E'\nT6 renaming Cutting to Sawing keeps production staff on it (' || coalesce(t,'null') || '): ' || case when t='Sawing,CNC machining' and (select name from public.stages_master where id='STG-002')='Sawing' then 'PASS' else 'FAIL' end;
  select array_agg(id order by sort_order desc) into ids from public.stages_master;
  perform public.reorder_stages(ids);
  select string_agg(id, ',' order by sort_order) into t from public.stages_master;
  rep := rep || E'\nT7 reorder puts the list in the new order: ' || case when t = array_to_string(ids, ',') then 'PASS' else 'FAIL ('||t||')' end;
  begin perform public.reorder_stages(ids[1:2]); rep := rep || E'\nT8 reorder with stages missing: FAIL (allowed)';
  exception when others then rep := rep || E'\nT8 reorder with stages missing refused: ' || case when sqlerrm like 'INVALID:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  raise exception '%', rep || E'\n(rolled back on purpose)';
end $$;
