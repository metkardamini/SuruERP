-- Product data checks (12 Dec 2026, migration 020). Run in the Supabase SQL editor.
-- Ends with RAISE EXCEPTION on purpose: every change is rolled back. Expected: every line PASS.
do $$
declare rep text := ''; u_admin uuid; u_pm uuid; u_qi uuid; v_p text; v_p2 text; v_b text; v_r1 text; v_r2 text; v_r3 text; v_d text; v_ver int; n int; t text;
  f jsonb := '{"path":"drawing/T/1-a-T.pdf","name":"T.pdf","size":10,"type":"application/pdf","uploadedAt":"2026-12-12","uploadedBy":"t"}';
  stg jsonb := '[{"stageId":"STG-002","stageName":"Cutting","type":"inhouse","estimatedDays":1},{"stageId":"STG-008","stageName":"Heat treatment","type":"outsourced","vendorId":"SUP-001","estimatedDays":3,"hasQCAfter":true}]';
begin
  -- 026 closed direct writes for signed-in users (checked in 013). This file sets its data up directly, so it re-opens them
  -- for this transaction only; the report at the end rolls everything back.
  grant insert, update, delete on all tables in schema public to authenticated;
  revoke update, delete on public.activity_log, public.rm_movements, public.fg_movements, public.tool_movements from authenticated;
  revoke delete on public.qc_inspections from authenticated;
  revoke insert, update, delete on public.employees, public.leave_records, public.id_counters from authenticated;
  select user_id into u_admin from public.staff where id='ST-001';  -- Admin
  select user_id into u_pm from public.staff where id='ST-002';     -- Production Manager (Product data area, but not a BOM editor: BR-BOM-001)
  select user_id into u_qi from public.staff where id='ST-004';     -- QC inspector (no Product data)
  insert into public.rm_stock (id, part_no, name, material, grade, shape, size, size_unit, uom) values ('STK-T01', 'RM-T-SS316-40', 'SS316 round 40', 'SS316', 'SS316', 'Round', '40', 'mm', 'kg');

  -- ── Product master ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.create_product('{"code":"T-PRD-1","name":"Test shaft"}', jsonb_build_object('file', f)); rep := rep || E'\nP1 QC inspector adds a product: FAIL (allowed)';
  exception when others then rep := rep || E'\nP1 QC inspector cannot add products: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.create_product('{"code":"T-PRD-1","name":"Test shaft"}', '{}'); rep := rep || E'\nP2 product without drawing: FAIL (allowed)';
  exception when others then rep := rep || E'\nP2 new product without a drawing refused (BR-PROD-004): ' || case when sqlerrm like 'NO_DRAWING:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.create_product('{"code":"T-PRD-1","name":"Test shaft","hsn":"12"}', jsonb_build_object('file', f)); rep := rep || E'\nP3 bad HSN: FAIL (allowed)';
  exception when others then rep := rep || E'\nP3 HSN of 2 digits refused: ' || case when sqlerrm like 'INVALID: HSN%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_p := public.create_product('{"code":"T-PRD-1","name":"Test shaft","material":"SS316","hsn":"84139120","weight":"2.5"}',
                               jsonb_build_object('type','customer','drawingNo','KSB-T-1','revision','A','file', f));
  select count(*) into n from public.drawings where item = 'T-PRD-1' and customer_ref = 'KSB-T-1' and revision = 'A' and file_path = f->>'path';
  select customer_drawing_no || '/' || has_drawing || '/' || weight into t from public.products where id = v_p;
  rep := rep || E'\nP4 product + its drawing saved together (' || coalesce(v_p,'null') || '): ' || case when n=1 and t='KSB-T-1/true/2.5' then 'PASS' else 'FAIL ('||n||'/'||coalesce(t,'null')||')' end;
  begin perform public.create_product('{"code":" t prd 1 ","name":"Dup"}', jsonb_build_object('file', f)); rep := rep || E'\nP5 duplicate code: FAIL (allowed)';
  exception when others then rep := rep || E'\nP5 same Product Code in another spelling refused: ' || case when sqlerrm like 'DUPLICATE_CODE:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  select count(*) into n from public.products where name = 'Dup';
  rep := rep || E'\nP6 refused product left nothing behind: ' || case when n=0 then 'PASS' else 'FAIL' end;
  v_p2 := public.create_product('{"code":"T-ASM-1","name":"Test assembly","type":"assembly"}', jsonb_build_object('type','suru','file', f));
  select suru_drawing_no into t from public.products where id = v_p2;
  rep := rep || E'\nP7 Suru drawing defaults its number to the Product Code: ' || case when t='T-ASM-1' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;

  -- ── Drawing register ──
  v_d := public.register_drawing(jsonb_build_object('item','t-prd-1','type','customer','drawingNo','KSB-T-1','revision','B','notes','Chamfer','file', f));
  select count(*) into n from public.drawings where item = 'T-PRD-1' and type = 'customer' and coalesce(extra->>'status','current') <> 'superseded';
  select extra->>'supersededBy' into t from public.drawings where item = 'T-PRD-1' and revision = 'A';
  rep := rep || E'\nD1 revision B supersedes A (one current drawing): ' || case when n=1 and t=v_d then 'PASS' else 'FAIL ('||n||'/'||coalesce(t,'null')||')' end;
  begin perform public.register_drawing(jsonb_build_object('item','T-PRD-1','drawingNo','KSB-T-1','revision','b','file', f)); rep := rep || E'\nD2 same revision twice: FAIL (allowed)';
  exception when others then rep := rep || E'\nD2 same revision twice refused: ' || case when sqlerrm like 'DUPLICATE_REVISION:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.register_drawing('{"item":"T-PRD-1","drawingNo":"KSB-T-1","revision":"C"}'); rep := rep || E'\nD3 drawing without file: FAIL (allowed)';
  exception when others then rep := rep || E'\nD3 drawing revision without its file refused: ' || case when sqlerrm like 'NO_FILE:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.register_drawing(jsonb_build_object('item','NOPE-1','drawingNo','X','revision','A','file', f)); rep := rep || E'\nD4 unknown product: FAIL (allowed)';
  exception when others then rep := rep || E'\nD4 drawing for an unknown product refused: ' || case when sqlerrm like 'NO_PRODUCT:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;

  -- ── BOM ──
  begin perform public.save_bom(v_p, null, '{"description":"Shaft","materials":[]}'); rep := rep || E'\nB1 BOM without RM: FAIL (allowed)';
  exception when others then rep := rep || E'\nB1 single-part BOM without raw material refused: ' || case when sqlerrm like 'NO_MATERIAL:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.save_bom(v_p, null, '{"description":"Shaft","materials":[{"stockItemId":"STK-T01","qtyPerPiece":2,"unit":"mm"}]}'); rep := rep || E'\nB2 mm for a kg item: FAIL (allowed)';
  exception when others then rep := rep || E'\nB2 unit that cannot convert (mm for a kg item) refused: ' || case when sqlerrm like 'UNIT_MISMATCH:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.save_bom(v_p, null, '{"description":"Shaft","wastagePct":120,"materials":[{"stockItemId":"STK-T01","qtyPerPiece":1,"unit":"kg"}]}'); rep := rep || E'\nB3 wastage 120: FAIL (allowed)';
  exception when others then rep := rep || E'\nB3 wastage above 100% refused: ' || case when sqlerrm like 'BAD_WASTAGE:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_b := public.save_bom(v_p, null, '{"description":"Shaft from SS316","wastagePct":15,"materials":[{"stockItemId":"STK-T01","qtyPerPiece":800,"unit":"grams"}]}');
  select revision || '/' || (materials->0->>'qtyPerPiece') || '/' || (materials->0->>'unit') into t from public.bom_entries where id = v_b;
  rep := rep || E'\nB4 first BOM is REV.01, 800 grams stored as 0.8 kg, product marked: ' || case when t='REV.01/0.8000/kg' and (select has_bom from public.products where id=v_p) then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  select version into v_ver from public.bom_entries where id = v_b;
  perform public.save_bom(v_p, v_ver, '{"description":"Shaft from SS316","wastagePct":10,"materials":[{"stockItemId":"STK-T01","qtyPerPiece":0.8,"unit":"kg"}]}');
  select revision || '/' || wastage_pct || '/' || jsonb_array_length(revision_history) || '/' || (revision_history->0->>'revision') || '/' || (revision_history->0->>'wastagePct') into t from public.bom_entries where id = v_b;
  rep := rep || E'\nB5 editing makes REV.02 and keeps REV.01 in history: ' || case when t='REV.02/10/1/REV.01/15' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  begin perform public.save_bom(v_p, v_ver, '{"description":"x","materials":[{"stockItemId":"STK-T01","qtyPerPiece":1,"unit":"kg"}]}'); rep := rep || E'\nB6 stale BOM save: FAIL (allowed)';
  exception when others then rep := rep || E'\nB6 stale BOM save refused: ' || case when sqlstate='40001' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';
  update public.bom_entries set extra = coalesce(extra,'{}') || '{"lockedByOrder":"ORD-T1"}' where id = v_b;  -- what start_production does
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  select version into v_ver from public.bom_entries where id = v_b;
  begin perform public.save_bom(v_p, v_ver, '{"description":"Shaft","materials":[{"stockItemId":"STK-T01","qtyPerPiece":1,"unit":"kg"}]}'); rep := rep || E'\nB7 locked BOM without confirmation: FAIL (allowed)';
  exception when others then rep := rep || E'\nB7 BOM in use by an order needs confirmation (BR-BOM-009/010): ' || case when sqlerrm like 'BOM_LOCKED:%ORD-T1%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.save_bom(v_p, v_ver, '{"description":"Shaft","materials":[{"stockItemId":"STK-T01","qtyPerPiece":1,"unit":"kg"}]}', true);
  select revision || '/' || coalesce(extra->>'lockedByOrder','none') || '/' || (revision_history->1->>'lockedByOrder') into t from public.bom_entries where id = v_b;
  rep := rep || E'\nB8 confirmed: REV.03, history remembers the order that used REV.02: ' || case when t='REV.03/none/ORD-T1' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  begin
    update public.bom_entries set wastage_pct = 50 where id = v_b;
    rep := rep || E'\nB9 direct BOM edit without a new revision: FAIL (allowed)';
  exception when others then rep := rep || E'\nB9 direct BOM edit without a new revision refused (BR-BOM-011): ' || case when sqlerrm like 'REVISION_REQUIRED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin delete from public.bom_entries where id = v_b; rep := rep || E'\nB10 BOM delete: FAIL (allowed)';
  exception when others then rep := rep || E'\nB10 BOM cannot be deleted (BR-BOM-012): ' || case when sqlerrm like 'LOCKED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.save_bom(v_p2, null, '{"description":"Asm","partType":"assembly","components":[{"partNo":"T-ASM-1","qty":1}]}'); rep := rep || E'\nB11 assembly lists itself: FAIL (allowed)';
  exception when others then rep := rep || E'\nB11 assembly cannot list itself: ' || case when sqlerrm like 'NO_COMPONENT:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.save_bom(v_p2, null, '{"description":"Asm","partType":"assembly","components":[{"partNo":"NOPE-9","qty":1}]}'); rep := rep || E'\nB12 unknown component: FAIL (allowed)';
  exception when others then rep := rep || E'\nB12 component not in the Product master refused: ' || case when sqlerrm like 'NO_COMPONENT:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.save_bom(v_p2, null, '{"description":"Asm","partType":"assembly","components":[{"partNo":"t prd 1","qty":2}]}');
  select count(*) into n from public.bom_entries where part_no = 'T-ASM-1' and components->0->>'qty' = '2' and materials = '[]'::jsonb;
  rep := rep || E'\nB13 assembly BOM with a component (any spelling of its code): ' || case when n=1 then 'PASS' else 'FAIL' end;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_pm, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.save_bom(v_p2, 1, '{"description":"Asm","partType":"assembly","components":[{"partNo":"T-PRD-1","qty":3}]}'); rep := rep || E'\nB14 Production Manager changes a BOM: FAIL (allowed)';
  exception when others then rep := rep || E'\nB14 Production Manager cannot create / change a BOM (BR-BOM-001): ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  update public.bom_entries set name = 'x' where part_no = 'T-ASM-1'; get diagnostics n = row_count;
  rep := rep || E'\nB15 Production Manager cannot edit the BOM table directly: ' || case when n=0 then 'PASS' else 'FAIL ('||n||' rows)' end;

  -- ── Routing (Production Manager has Product data: allowed) ──
  begin perform public.save_routing_version(v_p, '[{"stageName":"Plating","type":"outsourced"}]', null); rep := rep || E'\nR1 outsourced stage without vendor: FAIL (allowed)';
  exception when others then rep := rep || E'\nR1 outsourced stage without a vendor refused: ' || case when sqlerrm like 'NO_VENDOR:%Plating%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.save_routing_version(v_p, '[]', null); rep := rep || E'\nR2 no stages: FAIL (allowed)';
  exception when others then rep := rep || E'\nR2 routing without stages refused: ' || case when sqlerrm like 'INVALID:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_r1 := public.save_routing_version(v_p, stg, 'First article');
  select route_version || '/' || status || '/' || jsonb_array_length(stages) into t from public.routings where id = v_r1;
  rep := rep || E'\nR3 first routing is V1 active and linked to the product: ' || case when t='1/active/2' and (select routing_id from public.products where id=v_p)=v_r1 then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  select version into v_ver from public.routings where id = v_r1;
  perform public.update_routing(v_r1, v_ver, stg, 'Changed');
  begin perform public.update_routing(v_r1, v_ver, stg, 'Again'); rep := rep || E'\nR4 stale routing save: FAIL (allowed)';
  exception when others then rep := rep || E'\nR4 stale routing save refused: ' || case when sqlstate='40001' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';
  update public.routings set locked_at = now(), locked_by = 'Order T' where id = v_r1;  -- what PO acceptance does (BR-RTG-006)
  perform set_config('request.jwt.claims', json_build_object('sub', u_pm, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  select version into v_ver from public.routings where id = v_r1;
  begin perform public.update_routing(v_r1, v_ver, stg, 'Edit locked'); rep := rep || E'\nR5 edit locked routing: FAIL (allowed)';
  exception when others then rep := rep || E'\nR5 routing locked by an order cannot be edited (BR-RTG-007): ' || case when sqlerrm like 'LOCKED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin update public.routings set stages = '[]' where id = v_r1; rep := rep || E'\nR6 direct edit of a locked routing: FAIL (allowed)';
  exception when others then rep := rep || E'\nR6 direct table edit of a locked routing refused: ' || case when sqlerrm like 'LOCKED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_r2 := public.save_routing_version(v_p, stg, null);
  select string_agg(route_version || ':' || status, ',' order by route_version) into t from public.routings where code_norm = public.norm_code('T-PRD-1');
  rep := rep || E'\nR7 new version V2 active; V1 kept as locked history: ' || case when t='1:locked,2:active' and (select routing_id from public.products where id=v_p)=v_r2 then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  v_r3 := public.save_routing_version(v_p, stg, null);
  select string_agg(route_version || ':' || status, ',' order by route_version) into t from public.routings where code_norm = public.norm_code('T-PRD-1');
  rep := rep || E'\nR8 V3 supersedes the unlocked V2: ' || case when t='1:locked,2:superseded,3:active' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  select version into v_ver from public.routings where id = v_r3;
  perform public.lock_routing(v_r3, v_ver);
  select status || '/' || (locked_at is not null) into t from public.routings where id = v_r3;
  rep := rep || E'\nR9 lock by hand keeps V3 current (so PO acceptance still finds it): ' || case when t='active/true' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  begin perform public.lock_routing(v_r3, v_ver + 1); rep := rep || E'\nR10 lock twice: FAIL (allowed)';
  exception when others then rep := rep || E'\nR10 locking twice refused: ' || case when sqlerrm like 'LOCKED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin delete from public.routings where id = v_r2; get diagnostics n = row_count; rep := rep || E'\nR11 routing delete: ' || case when n=0 then 'PASS (no rows)' else 'FAIL (deleted)' end;
  exception when others then rep := rep || E'\nR11 routing history cannot be deleted (BR-RTG-008): ' || case when sqlerrm like 'LOCKED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.save_routing_version(v_p, stg, null); rep := rep || E'\nR12 QC inspector saves a routing: FAIL (allowed)';
  exception when others then rep := rep || E'\nR12 QC inspector cannot change routings: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.register_drawing(jsonb_build_object('item','T-PRD-1','drawingNo','KSB-T-1','revision','Z','file', f)); rep := rep || E'\nR13 QC inspector registers a drawing: FAIL (allowed)';
  exception when others then rep := rep || E'\nR13 QC inspector cannot register drawings: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  raise exception 'Product data checks (rolled back):%', rep;
end $$;
