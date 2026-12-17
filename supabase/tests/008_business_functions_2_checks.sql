-- Business functions part 2 checks (10 Dec 2026, migration 016). Run in the Supabase SQL editor.
-- Ends with RAISE EXCEPTION on purpose: every change is rolled back. Expected: every line PASS.
-- Covers every function added or re-created in 016: happy path, each refusal, a role refused, and two end-to-end chains:
--   A: PO line accepted → RM shortfall → start partial (linked order) → RM order → GRN → inspection → RM confirmed →
--      stages with QC (rework) → final inspection → one dispatch of 3 orders → PO line fully dispatched → freeze.
--   B..H: FG partial + override + release + reversal, outsourced, assembly, hold / discussion / cancel, FG-only release,
--      stock corrections, tools.
-- Staff used: ST-001 admin, ST-002 (switched to dispatch inside the test), ST-003 production staff (Cutting, CNC machining), ST-004 QC.
do $$
declare rep text := ''; u_admin uuid; u_disp uuid; u_st uuid; u_qi uuid;
        v_a text; v_link text; v_rw text; v_b text; v_c text; v_d text; v_e text; v_f text; v_g text; v_h text; v_s text; v_r text; v_u text;
        s1 text; s2 text; l1 text; l2 text; v_rmo text; v_lot text; v_lot2 text; v_d1 text; v_d2 text; v_d3 text; v_batch text; v_res jsonb;
        n int; n2 int; x numeric; y numeric; z numeric; t text; t2 text; j jsonb;
begin
  -- 026 closed direct writes for signed-in users (checked in 013). This file sets its data up directly, so it re-opens them
  -- for this transaction only; the report at the end rolls everything back.
  grant insert, update, delete on all tables in schema public to authenticated;
  revoke update, delete on public.activity_log, public.rm_movements, public.fg_movements, public.tool_movements from authenticated;
  revoke delete on public.qc_inspections from authenticated;
  revoke insert, update, delete on public.employees, public.leave_records, public.id_counters from authenticated;
  select user_id into u_admin from public.staff where id='ST-001';
  select user_id into u_disp from public.staff where id='ST-002';
  select user_id into u_st from public.staff where id='ST-003';
  select user_id into u_qi from public.staff where id='ST-004';

  -- ── set-up (owner rights; claims = admin so server IDs work) ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  update public.staff set role = 'dispatch' where id = 'ST-002';
  insert into public.suppliers (id, name, materials, active) values ('SUP-T8','Test Steels 8','EN8 bars, EN19',true),('SUP-T9','Test Platers 9','Plating',true);
  insert into public.rm_stock (id, part_no, name, grade, uom) values ('STK-T8','RM-EN8-RND-20','EN8 round 20','EN8','kg'),('STK-T9','RM-EN19-RND-30','EN19 round 30','EN19','kg');
  insert into public.bom_entries (id, part_no, name, part_type, wastage_pct, materials) values
    ('BOM-T8','TST8-SHAFT','Test shaft 8','single',0,'[{"stockItemId":"STK-T8","qtyPerPiece":2000,"unit":"g"}]'),
    ('BOM-T9','TST8-SCRAP','Test collar','single',25,'[{"stockItemId":"STK-T9","qtyPerPiece":0.8,"unit":"kg"}]'),
    ('BOM-T10','TST8-BADU','Test badly entered BOM','single',0,'[{"stockItemId":"STK-T9","qtyPerPiece":20,"unit":"mm"}]');
  -- 025: production needs a bill of material; these parts use a bar that is always in stock
  insert into public.rm_stock (id, part_no, name, uom) values ('STK-TBOM','RM-TEST-PLENTY','Test bar, plenty in stock','kg');
  insert into public.rm_movements (rm_stock_id, type, qty, reason) values ('STK-TBOM','opening',1000,'test opening stock');
  insert into public.bom_entries (id, part_no, name, part_type, wastage_pct, materials) values ('BOM-TP0','TST8-BUSH','Test BOM','single',0,'[{"stockItemId":"STK-TBOM","qtyPerPiece":1,"unit":"kg"}]'),
    ('BOM-TP1','TST8-HOLD','Test BOM','single',0,'[{"stockItemId":"STK-TBOM","qtyPerPiece":1,"unit":"kg"}]'),
    ('BOM-TP2','TST8-PIN','Test BOM','single',0,'[{"stockItemId":"STK-TBOM","qtyPerPiece":1,"unit":"kg"}]'),
    ('BOM-TP3','TST8-C1','Test BOM','single',0,'[{"stockItemId":"STK-TBOM","qtyPerPiece":1,"unit":"kg"}]'),
    ('BOM-TP4','TST8-C2','Test BOM','single',0,'[{"stockItemId":"STK-TBOM","qtyPerPiece":1,"unit":"kg"}]');
  insert into public.purchase_orders (id, po_no, customer_id, customer_name, po_date, due_date) values
    ('PO-T8','T8-4500','CUS-001','Demo Customer 1',current_date,current_date+30),
    ('PO-T9','T9-4600','CUS-002','Demo Customer 2',current_date,current_date+30);
  insert into public.po_items (id, po_id, line_no, item_code, description, qty, unit, status) values
    ('POI-T81','PO-T8',10,'TST8-SHAFT','Test shaft 8',10,'Nos','pending'),
    ('POI-T82','PO-T8',20,'TST8-BUSH','Test bush 8',6,'Nos','pending'),
    ('POI-T83','PO-T8',30,'TST8-OUT','Test plated pin',5,'Nos','pending'),
    ('POI-T84','PO-T8',40,'TST8-ASM','Test assembly',2,'Nos','pending'),
    ('POI-T85','PO-T8',50,'TST8-HOLD','Test held part',3,'Nos','pending'),
    ('POI-T86','PO-T8',60,'TST8-PIN','Test pin',2,'Nos','pending'),
    ('POI-T87','PO-T8',70,'TST8-PIN','Test pin',2,'Nos','pending'),
    ('POI-T88','PO-T8',80,'TST8-SCRAP','Test collar',2,'Nos','pending'),
    ('POI-T89','PO-T8',90,'TST8-BADU','Test badly entered BOM',1,'Nos','pending'),
    ('POI-T91','PO-T9',10,'TST8-PIN','Test pin',1,'Nos','pending');
  insert into public.tools (id, name, qty) values ('TL-T8','Vernier 0-150',3);
  -- two RM lots in stock: 5 kg (older, heat H-A) + 7 kg (heat H-B) = 12 kg, enough for 6 of the 10 shafts
  l1 := public.post_grn('STK-T8', 5, null, 'H-A');
  l2 := public.post_grn('STK-T8', 7, null, 'H-B');
  update public.rm_lots set received_on = current_date - 2 where id = l1;
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  perform public.inspect_rm_lot(l1, 5, 0); perform public.inspect_rm_lot(l2, 7, 0);

  -- ══ A. Sale order → RM shortfall → procurement → production with QC and rework → dispatch ══
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.accept_po_line('POI-T81','inhouse','[{"stage_name":"Cutting"}]'); rep := rep || E'\nA1 production staff accepts a PO line: FAIL (allowed)';
  exception when others then rep := rep || E'\nA1 production staff cannot accept PO lines: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;

  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  v_a := public.accept_po_line('POI-T81','inhouse','[{"stage_id":"STG-002","stage_name":"Cutting"},{"stage_id":"STG-003","stage_name":"CNC machining","qc_after":true}]');
  select process_order_id, batch_id into t, t2 from public.orders where id = v_a;
  rep := rep || E'\nA2 order gets process order ID PO-line-code and a dated batch ID (' || coalesce(t,'null') || ', ' || coalesce(t2,'null') || '): '
    || case when t = 'T8-4500-10-TST8SHAFT' and t2 like 'TST8SHAFT-B1-%' and t2 not like '%-FG' then 'PASS' else 'FAIL' end;
  select (extra->'rm_check'->>'supported_qty')::numeric, (extra->'rm_check'->'short'->0->>'short')::numeric into x, y from public.orders where id = v_a;
  select count(*) into n from public.activity_log where order_id = v_a and status = 'rm_shortfall_flagged';
  rep := rep || E'\nA3 acceptance flags the RM shortfall (BOM 2000 g/pc read as 2 kg: stock supports 6, short 8 kg): ' || case when x = 6 and y = 8 and n = 1 then 'PASS' else 'FAIL ('||concat_ws('/',x,y,n)||')' end;
  select on_hand into x from public.rm_stock_balance where rm_stock_id = 'STK-T8';
  rep := rep || E'\nA4 nothing is deducted at acceptance (SCN-054): ' || case when x = 12 then 'PASS' else 'FAIL ('||x||')' end;
  select count(*) into n from public.products where code_norm = public.norm_code('TST8-SHAFT');
  select count(*) into n2 from public.routings where code_norm = public.norm_code('TST8-SHAFT') and status = 'active' and locked_at is not null;
  select jsonb_array_length(history) into z from public.product_process_history where code_norm = public.norm_code('TST8-SHAFT');
  rep := rep || E'\nA5 new Product Code gets a product, a locked routing and process history: ' || case when n = 1 and n2 = 1 and z = 1 then 'PASS' else 'FAIL ('||concat_ws('/',n,n2,z)||')' end;
  select id into s1 from public.order_stages where order_id = v_a and seq = 1;
  select id into s2 from public.order_stages where order_id = v_a and seq = 2;

  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.start_stage(s1); rep := rep || E'\nA6 start with RM short: FAIL (allowed)';
  exception when others then rep := rep || E'\nA6 first stage start with RM short asks for Hold / Partial / Override (SCN-032): ' || case when sqlerrm like 'RM_SHORTFALL:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.start_production(v_a, 'override', null); rep := rep || E'\nA7 override without reason: FAIL (allowed)';
  exception when others then rep := rep || E'\nA7 override needs a reason (BR-MFG-014): ' || case when sqlerrm like 'NO_REASON:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.start_production(v_a, 'hold', ' '); rep := rep || E'\nA8 hold without reason: FAIL (allowed)';
  exception when others then rep := rep || E'\nA8 hold needs a reason (TC-PO-006): ' || case when sqlerrm like 'NO_REASON:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.start_production(v_a, 'hold', 'Waiting for EN8 bar');
  select status, extra->>'held_from' into t, t2 from public.orders where id = v_a;
  begin perform public.start_stage(s1); rep := rep || E'\nA9b start a held order: FAIL (allowed)';
  exception when others then rep := rep || E'\nA9 choosing Hold puts the whole order on hold and nothing starts (SCN-033): ' || case when sqlerrm like 'ON_HOLD:%' and t = 'on_hold' and t2 = 'accepted' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.resume_order(v_a); rep := rep || E'\nA10 staff resumes: FAIL (allowed)';
  exception when others then rep := rep || E'\nA10 production staff cannot resume a held order: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  t := public.resume_order(v_a, 'Partial start agreed');
  rep := rep || E'\nA11 resume returns the order to its previous state (SCN-021): ' || case when t = 'accepted' and (select status from public.orders where id = v_a) = 'accepted' then 'PASS' else 'FAIL ('||t||')' end;

  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  v_res := public.start_production(v_a, 'partial');
  v_link := v_res->>'linked_order';
  select qty, mfg_qty into x, y from public.orders where id = v_a;
  select qty_in into z from public.order_stages where id = s1;
  rep := rep || E'\nA12 Start partial caps the order at 6 (stage 1 gets 6) (SCN-034): ' || case when x = 6 and y = 6 and z = 6 then 'PASS' else 'FAIL ('||concat_ws('/',x,y,z)||')' end;
  select qty, status, waiting_on_rm::text, linked_from_order, batch_id into x, t, t2, l1, s1 from public.orders where id = v_link;
  rep := rep || E'\nA13 linked order for the other 4, waiting on RM, own batch B2 (BR-MFG-015/019): ' || case when x = 4 and t = 'awaiting_rm' and t2 = 'true' and l1 = v_a and s1 like 'TST8SHAFT-B2-%' then 'PASS' else 'FAIL ('||concat_ws('/',x,t,t2,l1,s1)||')' end;
  select id into s1 from public.order_stages where order_id = v_a and seq = 1;
  execute 'reset role';
  select on_hand into x from public.rm_stock_balance where rm_stock_id = 'STK-T8';
  select -sum(qty) filter (where l.heat_no = 'H-A'), -sum(qty) filter (where l.heat_no = 'H-B') into y, z
    from public.rm_movements m join public.rm_lots l on l.id = m.rm_lot_id where m.order_id = v_a and m.type = 'issue';
  rep := rep || E'\nA14 12 kg issued oldest lot first: 5 from H-A, 7 from H-B, nothing left (SCN-049/051): ' || case when x = 0 and y = 5 and z = 7 then 'PASS' else 'FAIL ('||concat_ws('/',x,y,z)||')' end;
  select id, qty, status, extra->>'suggested_supplier_id' into v_rmo, x, t, t2 from public.rm_orders where linked_order = v_link;
  rep := rep || E'\nA15 draft RM order of 8 kg for the linked order, vendor suggested from materials (SCN-040/043): '
    || case when x = 8 and t = 'draft' and exists (select 1 from public.suppliers sp where sp.id = t2 and sp.materials ilike '%EN8%') then 'PASS' else 'FAIL ('||concat_ws('/',v_rmo,x,t,t2)||')' end;
  select id into l1 from public.order_stages where order_id = v_link and seq = 1;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.start_stage(l1); rep := rep || E'\nA16 start a waiting order: FAIL (allowed)';
  exception when others then rep := rep || E'\nA16 linked order cannot start until its RM is confirmed (SCN-036): ' || case when sqlerrm like 'WAITING_ON_RM:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;

  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  begin perform public.place_rm_order(v_rmo); rep := rep || E'\nA17 QC places an RM order: FAIL (allowed)';
  exception when others then rep := rep || E'\nA17 QC cannot place RM orders: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  begin perform public.place_rm_order(v_rmo); rep := rep || E'\nA18 place without vendor: FAIL (allowed)';
  exception when others then rep := rep || E'\nA18 an RM order needs a vendor before it is placed: ' || case when sqlerrm like 'INVALID:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  update public.rm_orders set supplier_id = 'SUP-T8', price = 82, expected_date = current_date + 5 where id = v_rmo;
  perform public.place_rm_order(v_rmo);
  v_lot := public.post_grn('STK-T8', 4, v_rmo, 'H-C');
  select status into t from public.rm_orders where id = v_rmo;
  rep := rep || E'\nA19 partial delivery keeps the RM order open (SCN-044): ' || case when t = 'partially_received' then 'PASS' else 'FAIL ('||t||')' end;
  begin perform public.confirm_rm_for_waiting_order(v_link); rep := rep || E'\nA20 confirm before inspection: FAIL (allowed)';
  exception when others then rep := rep || E'\nA20 RM not yet through inspection cannot be allocated: ' || case when sqlerrm like 'RM_STILL_SHORT:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_lot2 := public.post_grn('STK-T8', 6, v_rmo, 'H-D');
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  perform public.inspect_rm_lot(v_lot, 4, 0);
  perform public.record_inspection('rm_lot', v_lot2, 4, 2, 'Surface cracks');
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  select on_hand into x from public.rm_stock_balance where rm_stock_id = 'STK-T8';
  select count(*) into n from public.rejected_items where rm_order_id = v_rmo and qty = 2 and party = 'supplier';
  rep := rep || E'\nA21 inward QC: 8 kg usable, 2 kg rejected back to the supplier (SCN-013/045): ' || case when x = 8 and n = 1 then 'PASS' else 'FAIL ('||concat_ws('/',x,n)||')' end;
  perform public.confirm_rm_for_waiting_order(v_link);
  select status, waiting_on_rm::text into t, t2 from public.orders where id = v_link;
  select on_hand into x from public.rm_stock_balance where rm_stock_id = 'STK-T8';
  rep := rep || E'\nA22 confirming allocates the 8 kg to the linked order, which becomes startable (BR-PROC-007): ' || case when t = 'accepted' and t2 = 'false' and x = 0 then 'PASS' else 'FAIL ('||concat_ws('/',t,t2,x)||')' end;

  -- production of the main order (6): stage 1 → 5 good + 1 rework; stage 2 → QC 4 pass + 1 fail sent to rework
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  perform public.start_stage(s1);
  perform public.complete_stage(s1, 5, 0, 1, 'Burr on face');
  select (extra->>'pending_rework')::numeric, status into x, t from public.orders where id = v_a;
  select qty_in into y from public.order_stages where id = s2;
  rep := rep || E'\nA23 rework quantity waits for a rework decision; 5 good move on: ' || case when x = 1 and y = 5 and t = 'in_production' then 'PASS' else 'FAIL ('||concat_ws('/',x,y,t)||')' end;
  perform public.start_stage(s2);
  perform public.complete_stage(s2, 5);
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  begin perform public.record_inspection('stage', s2, 4, 1, 'Undersize', null, 'reuse'); rep := rep || E'\nA24 unknown disposition: FAIL (allowed)';
  exception when others then rep := rep || E'\nA24 failed quantity must be scrapped or reworked (BR-QC-006): ' || case when sqlerrm like 'INVALID:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.record_inspection('stage', s2, 4, 1, 'Undersize', null, 'rework');
  select (extra->>'pending_rework')::numeric, status into x, t from public.orders where id = v_a;
  select count(*) into n from public.rejected_items where order_id = v_a;
  rep := rep || E'\nA25 QC fail sent to rework is not scrapped; order waits for final inspection: ' || case when x = 2 and t = 'awaiting_final_qc' and n = 0 then 'PASS' else 'FAIL ('||concat_ws('/',x,t,n)||')' end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.decide_rework(v_a, 2, 'rework', '[{"stage_name":"Grinding"}]'); rep := rep || E'\nA26 staff decides rework: FAIL (allowed)';
  exception when others then rep := rep || E'\nA26 only QC / PPC decide rework: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  begin perform public.decide_rework(v_a, 3, 'rework', '[{"stage_name":"Grinding"}]'); rep := rep || E'\nA27 rework more than pending: FAIL (allowed)';
  exception when others then rep := rep || E'\nA27 cannot rework more than is waiting: ' || case when sqlerrm like 'QTY_MISMATCH:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.decide_rework(v_a, 2, 'rework', '[]'); rep := rep || E'\nA28 rework without stages: FAIL (allowed)';
  exception when others then rep := rep || E'\nA28 rework needs stages or a vendor: ' || case when sqlerrm like 'NO_STAGES:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_rw := public.decide_rework(v_a, 2, 'rework', '[{"stage_id":"STG-006","stage_name":"Grinding"}]', null, null, 'Regrind OD');
  select qty, extra->>'kind', batch_id into x, t, t2 from public.orders where id = v_rw;
  select qc_after::text into l1 from public.order_stages where order_id = v_rw and seq = 1;
  select qty, (extra->>'pending_rework')::numeric into y, z from public.orders where id = v_a;
  rep := rep || E'\nA29 rework order for 2 with its own batch B3 and QC after (BR-RWK-001/005, SCN-009); parent now 4: '
    || case when x = 2 and t = 'rework' and t2 like 'TST8SHAFT-B3-%' and l1 = 'true' and y = 4 and z = 0 then 'PASS' else 'FAIL ('||concat_ws('/',x,t,t2,l1,y,z)||')' end;
  perform public.final_inspection(v_a, 4, 0);
  select status, fg_qty_released into t, x from public.orders where id = v_a;
  select batch_no, heat_no into t2, l1 from public.fg_batches where order_id = v_a;
  rep := rep || E'\nA30 final pass: 4 released, FG batch carries the order batch ID and RM heat numbers (SCN-050): '
    || case when t = 'ready_for_dispatch' and x = 4 and t2 like 'TST8SHAFT-B1-%' and l1 like '%H-A%' and l1 like '%H-B%' then 'PASS' else 'FAIL ('||concat_ws('/',t,x,t2,l1)||')' end;

  -- rework order: Grinding is not assigned to ST-003, so a planner works it
  select id into l1 from public.order_stages where order_id = v_rw and seq = 1;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.start_stage(l1); rep := rep || E'\nA31 staff starts an unassigned stage: FAIL (allowed)';
  exception when others then rep := rep || E'\nA31 staff can only start stages assigned to them: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  begin perform public.start_stage(l1); rep := rep || E'\nA31b rework started with no RM: FAIL (allowed)';
  exception when others then rep := rep || E'\nA31b rework takes fresh raw material from the BOM (17 Dec decision): ' || case when sqlerrm like 'RM_SHORTFALL:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  t2 := public.post_grn('STK-T8', 4, null, 'H-E');
  perform public.inspect_rm_lot(t2, 4, 0);
  perform public.start_stage(l1); perform public.complete_stage(l1, 2);
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  perform public.record_inspection('stage', l1, 2, 0); perform public.record_inspection('final', v_rw, 2, 0);
  -- linked shortfall order (4)
  select id into l1 from public.order_stages where order_id = v_link and seq = 1;
  select id into l2 from public.order_stages where order_id = v_link and seq = 2;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  perform public.start_stage(l1); perform public.complete_stage(l1, 4); perform public.start_stage(l2); perform public.complete_stage(l2, 4);
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  perform public.record_inspection('stage', l2, 4, 0); perform public.record_inspection('final', v_link, 4, 0);
  select count(*) into n from public.orders where id in (v_a, v_rw, v_link) and status = 'ready_for_dispatch';
  rep := rep || E'\nA32 parent, rework and linked orders all pass final inspection: ' || case when n = 3 then 'PASS' else 'FAIL ('||n||')' end;

  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.create_dispatch(jsonb_build_array(jsonb_build_object('order_id', v_a, 'qty', 4))); rep := rep || E'\nA33 staff creates a dispatch: FAIL (allowed)';
  exception when others then rep := rep || E'\nA33 production staff cannot create dispatches: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_disp, 'role','authenticated')::text, true);
  v_d1 := public.create_dispatch(jsonb_build_array(jsonb_build_object('order_id', v_a, 'qty', 4), jsonb_build_object('order_id', v_rw, 'qty', 2), jsonb_build_object('order_id', v_link, 'qty', 4)),
                                 'Plant 2', 'INV-T8-1', current_date, 'MH15-AB-1234');
  begin perform public.create_dispatch(jsonb_build_array(jsonb_build_object('order_id', v_a, 'qty', 1))); rep := rep || E'\nA34 same pieces on two shipments: FAIL (allowed)';
  exception when others then rep := rep || E'\nA34 pieces already on a draft shipment cannot go on another: ' || case when sqlerrm like 'NOT_RELEASED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  update public.dispatches set documents = '[{"name":"invoice.pdf"},{"name":"lr.pdf"}]' where id = v_d1;
  perform public.confirm_dispatch(v_d1);
  select qty_dispatched, status into x, t from public.po_items where id = 'POI-T81';
  select count(*) into n from public.orders where id in (v_a, v_rw, v_link) and status = 'dispatched';
  execute 'reset role';
  select on_hand, allocated into y, z from public.fg_stock_balance where code_norm = public.norm_code('TST8-SHAFT');
  rep := rep || E'\nA35 one shipment carries all three orders: PO line fully dispatched (10/10), FG back to 0 (E2E chain): ' || case when x = 10 and t = 'dispatched' and n = 3 and y = 0 and z = 0 then 'PASS' else 'FAIL ('||concat_ws('/',x,t,n,y,z)||')' end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_disp, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.freeze_dispatch(v_d1);
  begin perform public.reverse_dispatch(v_d1, 'Wrong vehicle'); rep := rep || E'\nA36 reverse a frozen dispatch: FAIL (allowed)';
  exception when others then rep := rep || E'\nA36 a frozen dispatch cannot be reversed (TC-DSP-006): ' || case when sqlerrm like 'FROZEN:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  select count(*) into n from public.orders where id in (v_a, v_rw, v_link) and status = 'closed';
  rep := rep || E'\nA37 freezing closes the fully dispatched orders: ' || case when n = 3 then 'PASS' else 'FAIL ('||n||')' end;

  -- ══ B. FG partly from stock, FG override, QC release of stock FG, partial dispatch, reversal, cancel after dispatch ══
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  begin perform public.add_fg('TST8-BUSH', 4, 'opening'); rep := rep || E'\nB1 opening stock without reason: FAIL (allowed)';
  exception when others then rep := rep || E'\nB1 opening FG stock needs a reason: ' || case when sqlerrm like 'NO_REASON:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_batch := public.add_fg('TST8-BUSH', 4, 'opening', null, null, null, 'R1', 'Pre-ERP stock count');
  select batch_no into t from public.fg_batches where id = v_batch;
  select on_hand into x from public.fg_stock_balance where code_norm = public.norm_code('TST8-BUSH');
  rep := rep || E'\nB2 opening stock enters FG at once with a -FG batch ID (BR-BATCH-003): ' || case when x = 4 and t = 'TST8BUSH-B1-FG' then 'PASS' else 'FAIL ('||concat_ws('/',x,t)||')' end;
  begin perform public.accept_po_line('POI-T82','inhouse','[{"stage_name":"Cutting"}]', 2); rep := rep || E'\nB3 using less FG than free without reason: FAIL (allowed)';
  exception when others then rep := rep || E'\nB3 using less FG than is free needs an override reason (BR-FG-004/005): ' || case when sqlerrm like 'FG_OVERRIDE_REASON:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_b := public.accept_po_line('POI-T82','inhouse','[{"stage_name":"Cutting"}]', 4);
  select available, allocated into x, y from public.fg_stock_balance where code_norm = public.norm_code('TST8-BUSH');
  select mfg_qty into z from public.orders where id = v_b;
  rep := rep || E'\nB4 4 reserved from FG, 2 to manufacture (BR-FG-010): ' || case when x = 0 and y = 4 and z = 2 then 'PASS' else 'FAIL ('||concat_ws('/',x,y,z)||')' end;
  select id into l1 from public.order_stages where order_id = v_b and seq = 1;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.start_stage(l1); perform public.complete_stage(l1, 2);
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  perform public.final_inspection(v_b, 2, 0);
  perform set_config('request.jwt.claims', json_build_object('sub', u_disp, 'role','authenticated')::text, true);
  begin perform public.create_dispatch(jsonb_build_array(jsonb_build_object('order_id', v_b, 'qty', 6))); rep := rep || E'\nB5 dispatch stock FG not yet inspected: FAIL (allowed)';
  exception when others then rep := rep || E'\nB5 FG from stock cannot ship before final inspection (BR-FG-007): ' || case when sqlerrm like 'NOT_RELEASED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.release_fg_for_dispatch(v_b, 4); rep := rep || E'\nB6 staff releases FG: FAIL (allowed)';
  exception when others then rep := rep || E'\nB6 only QC releases FG for dispatch: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  begin perform public.release_fg_for_dispatch(v_b, 5); rep := rep || E'\nB7 release more than reserved: FAIL (allowed)';
  exception when others then rep := rep || E'\nB7 cannot release more stock FG than the order holds: ' || case when sqlerrm like 'QTY_MISMATCH:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.record_inspection('fg_release', v_b, 3, 1, 'Rust');
  select fg_qty_released into x from public.orders where id = v_b;
  select count(*) into n from public.rejected_items where order_id = v_b and stage_name like 'Final inspection%';
  execute 'reset role';
  select on_hand, allocated into y, z from public.fg_stock_balance where code_norm = public.norm_code('TST8-BUSH');
  rep := rep || E'\nB8 stock FG inspection: 3 released, 1 scrapped out of stock: ' || case when x = 5 and n = 1 and y = 5 and z = 5 then 'PASS' else 'FAIL ('||concat_ws('/',x,n,y,z)||')' end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_disp, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  v_d2 := public.create_dispatch(jsonb_build_array(jsonb_build_object('order_id', v_b, 'qty', 5)), null, 'INV-T8-2');
  update public.dispatches set documents = '[{"name":"invoice.pdf"},{"name":"lr.pdf"}]' where id = v_d2;
  perform public.confirm_dispatch(v_d2);
  select status, qty_dispatched into t, x from public.orders where id = v_b;
  select status, qty - qty_dispatched into t2, y from public.po_items where id = 'POI-T82';
  rep := rep || E'\nB9 partial dispatch: 5 of 6 shipped, balance 1 tracked on the PO line (SCN-016): ' || case when t = 'partially_dispatched' and x = 5 and t2 = 'accepted' and y = 1 then 'PASS' else 'FAIL ('||concat_ws('/',t,x,t2,y)||')' end;
  begin perform public.reverse_dispatch(v_d2, ''); rep := rep || E'\nB10 reverse without reason: FAIL (allowed)';
  exception when others then rep := rep || E'\nB10 reversing a dispatch needs a reason: ' || case when sqlerrm like 'NO_REASON:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.reverse_dispatch(v_d2, 'Truck did not leave');
  select status, qty_dispatched into t, x from public.orders where id = v_b;
  select status into t2 from public.dispatches where id = v_d2;
  execute 'reset role';
  select on_hand, allocated into y, z from public.fg_stock_balance where code_norm = public.norm_code('TST8-BUSH');
  rep := rep || E'\nB11 reversal before freeze restores stock and reservation; shipment back to draft (SCN-019): ' || case when t = 'ready_for_dispatch' and x = 0 and t2 = 'draft' and y = 5 and z = 5 then 'PASS' else 'FAIL ('||concat_ws('/',t,x,t2,y,z)||')' end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_disp, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.confirm_dispatch(v_d2);
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  perform public.cancel_order(v_b, 'Customer short-closed the last piece');
  select status into t from public.orders where id = v_b;
  select status, (extra->>'cancelled_balance')::numeric into t2, x from public.po_items where id = 'POI-T82';
  rep := rep || E'\nB12 cancel after partial dispatch closes the balance (TC-CAN-002): ' || case when t = 'cancelled' and t2 = 'short_closed' and x = 1 then 'PASS' else 'FAIL ('||concat_ws('/',t,t2,x)||')' end;

  -- ══ C. Outsourced (SCN-004) ══
  v_c := public.accept_po_line('POI-T83','outsourced','[]', 0, 'SUP-T9', current_date + 7, 'vendor');
  select id into l1 from public.order_stages where order_id = v_c;
  begin perform public.start_stage(l1); rep := rep || E'\nC1 start an outsourced stage in-house: FAIL (allowed)';
  exception when others then rep := rep || E'\nC1 an outsourced stage is sent, not started: ' || case when sqlerrm like 'OUTSOURCED_STAGE:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.send_outsourced(l1, 'JW-001'); rep := rep || E'\nC2 staff sends to vendor: FAIL (allowed)';
  exception when others then rep := rep || E'\nC2 production staff cannot send work to a vendor: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  begin perform public.send_outsourced(l1, ''); rep := rep || E'\nC3 send without challan: FAIL (allowed)';
  exception when others then rep := rep || E'\nC3 sending needs the job-work challan number: ' || case when sqlerrm like 'NO_CHALLAN:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.send_outsourced(l1, 'JW-001');
  select s.status, s.challan_no, o.status into t, t2, s1 from public.order_stages s join public.orders o on o.id = s.order_id where s.id = l1;
  rep := rep || E'\nC4 sent to vendor with challan; order in production: ' || case when t = 'In Progress' and t2 = 'JW-001' and s1 = 'in_production' then 'PASS' else 'FAIL ('||concat_ws('/',t,t2,s1)||')' end;
  begin perform public.receive_outsourced(l1, 6); rep := rep || E'\nC5 receive more than sent: FAIL (allowed)';
  exception when others then rep := rep || E'\nC5 cannot receive more than was sent: ' || case when sqlerrm like 'QTY_MISMATCH:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.receive_outsourced(l1, 5, 'VCH-88');
  select qc_status into t from public.order_stages where id = l1;
  rep := rep || E'\nC6 vendor return waits for vendor QC (BR-QC-001): ' || case when t = 'awaiting' then 'PASS' else 'FAIL ('||t||')' end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  perform public.record_inspection('outsourced_return', l1, 4, 1, 'Plating peeled', null, 'rework');
  v_r := public.decide_rework(v_c, 1, 'rework', '[]', 'SUP-T9', current_date + 5, 'Re-plate');
  select type, vendor_id, qc_after::text into t, t2, s1 from public.order_stages where order_id = v_r;
  rep := rep || E'\nC6b vendor QC fail sent back to the vendor as a rework order, inspected again on return (SCN-010): '
    || case when t = 'outsourced' and t2 = 'SUP-T9' and s1 = 'true' and (select qty from public.orders where id = v_r) = 1 then 'PASS' else 'FAIL ('||concat_ws('/',t,t2,s1)||')' end;
  perform public.record_inspection('final', v_c, 4, 0);
  select source into t from public.fg_batches where order_id = v_c;
  select count(*) into n from public.qc_inspections where order_id = v_c and subject_type = 'outsourced_return';
  rep := rep || E'\nC7 vendor QC + final inspection: FG batch from job work, ready for dispatch: '
    || case when t = 'job_work' and n = 1 and (select status from public.orders where id = v_c) = 'ready_for_dispatch' then 'PASS' else 'FAIL ('||concat_ws('/',t,n)||')' end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  begin perform public.add_fg('TST8-OUT', 1, 'in_house', v_c); rep := rep || E'\nC8 surplus without reason: FAIL (allowed)';
  exception when others then rep := rep || E'\nC8 surplus from an order needs a reason (BR-MFG-011): ' || case when sqlerrm like 'NO_REASON:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_batch := public.add_fg('TST8-OUT', 1, 'in_house', v_c, null, null, null, 'Vendor returned one extra');
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  perform public.record_inspection('fg_batch', v_batch, 1, 0);
  execute 'reset role';
  select available, allocated into x, y from public.fg_stock_balance where code_norm = public.norm_code('TST8-OUT');
  select count(*) into n from public.activity_log where order_id = v_c and status = 'surplus';
  rep := rep || E'\nC9 surplus passes QC into free FG stock, logged (SCN-015, BR-MFG-010): ' || case when x = 1 and y = 4 and n = 1 then 'PASS' else 'FAIL ('||concat_ws('/',x,y,n)||')' end;
  execute 'set local role authenticated';

  -- ══ D. Assembly (SCN-005/006) ══
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  perform public.add_fg('TST8-C1', 2, 'opening', null, null, null, null, 'Count'); perform public.add_fg('TST8-C2', 2, 'opening', null, null, null, null, 'Count');
  v_d := public.accept_po_line('POI-T84','inhouse','[]', 0, null, null, null, false, '[{"partNo":"TST8-C1","qty":2},{"partNo":"TST8-C2","qty":1}]');
  rep := rep || E'\nD1 assembly line accepted without stages: ' || case when (select part_type from public.orders where id = v_d) = 'assembly' then 'PASS' else 'FAIL' end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.build_assembly(v_d, 2); rep := rep || E'\nD2 build more than components allow: FAIL (allowed)';
  exception when others then rep := rep || E'\nD2 assemblable = smallest component availability (BR-ASM-002): ' || case when sqlerrm like 'COMPONENTS_SHORT:%only 1%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_batch := public.build_assembly(v_d, 1);
  select extra->>'assembly_status' into t from public.orders where id = v_d;
  rep := rep || E'\nD3 partial assembly of 1 allowed (BR-ASM-003, SCN-006): ' || case when t = 'Partial' then 'PASS' else 'FAIL ('||t||')' end;
  begin perform public.build_assembly(v_d, 1); rep := rep || E'\nD4 build with no components: FAIL (allowed)';
  exception when others then rep := rep || E'\nD4 no components left: awaiting components (TC-ASM-003): ' || case when sqlerrm like 'COMPONENTS_SHORT:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  begin perform public.record_inspection('fg_batch', v_batch, 2, 0); rep := rep || E'\nD5 inspect more than the batch: FAIL (allowed)';
  exception when others then rep := rep || E'\nD5 FG batch inspection must match the batch quantity: ' || case when sqlerrm like 'QTY_MISMATCH:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.record_inspection('fg_batch', v_batch, 1, 0);
  select status, fg_qty_released into t, x from public.orders where id = v_d;
  rep := rep || E'\nD6 assembled batch passes QC: reserved and released for the order: ' || case when t = 'ready_for_dispatch' and x = 1 then 'PASS' else 'FAIL ('||concat_ws('/',t,x)||')' end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  perform public.add_fg('TST8-C1', 2, 'opening', null, null, null, null, 'Found in stores');
  perform public.build_assembly(v_d, 1);
  select extra->>'assembly_status' into t from public.orders where id = v_d;
  select on_hand into x from public.fg_stock_balance where code_norm = public.norm_code('TST8-C1');
  rep := rep || E'\nD7 second batch completes the assembly; components used up (SCN-005): ' || case when t = 'Complete' and x = 0 then 'PASS' else 'FAIL ('||concat_ws('/',t,x)||')' end;

  -- ══ E. Discussion, hold, cancellation impact, cancel (SCN-020/021/025) ══
  begin perform public.discuss_po_line('POI-T85', ''); rep := rep || E'\nE1 discussion without note: FAIL (allowed)';
  exception when others then rep := rep || E'\nE1 discussion needs a note: ' || case when sqlerrm like 'NO_REASON:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.discuss_po_line('POI-T85', 'Confirm thread size');
  v_e := public.accept_po_line('POI-T85','inhouse','[{"stage_name":"Cutting"}]');
  rep := rep || E'\nE2 a line under discussion can be accepted afterwards (BR-PO-012): ' || case when v_e is not null then 'PASS' else 'FAIL' end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.hold_order(v_e, 'x'); rep := rep || E'\nE3 staff holds an order: FAIL (allowed)';
  exception when others then rep := rep || E'\nE3 production staff cannot put orders on hold: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_rmo := public.raise_rm_order('STK-T8', 10, v_e, null, null, 'Order raw material now');
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  begin perform public.hold_order(v_e, ''); rep := rep || E'\nE4 hold without reason: FAIL (allowed)';
  exception when others then rep := rep || E'\nE4 hold needs a reason (BR-PO-015): ' || case when sqlerrm like 'NO_REASON:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.hold_order(v_e, 'Customer revising drawing');
  select id into l1 from public.order_stages where order_id = v_e;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.start_stage(l1); rep := rep || E'\nE5 work on a held order: FAIL (allowed)';
  exception when others then rep := rep || E'\nE5 a held order cannot progress (BR-PO-016, SCN-020): ' || case when sqlerrm like 'ON_HOLD:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.order_cancel_impact(v_e); rep := rep || E'\nE6 staff sees cancel impact: FAIL (allowed)';
  exception when others then rep := rep || E'\nE6 only planners see cancellation impact: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  perform public.resume_order(v_e);
  j := public.order_cancel_impact(v_e);
  rep := rep || E'\nE7 impact analysis lists FG, WIP, RM, vendor orders (BR-CAN-003): ' || case when j ? 'fg_reserved' and j ? 'wip' and j ? 'rm_issued' and jsonb_array_length(j->'vendor_orders') = 1 then 'PASS' else 'FAIL ('||j::text||')' end;
  perform public.cancel_order(v_e, 'Customer withdrew');
  select status into t from public.po_items where id = 'POI-T85';
  select status into t2 from public.rm_orders where id = v_rmo;
  select count(*) into n from public.activity_log where order_id = v_e and status = 'cancelled';
  rep := rep || E'\nE8 cancel: PO line back to pending, draft RM order cancelled, audit line written (SCN-025): ' || case when t = 'pending' and t2 = 'cancelled' and n = 1 then 'PASS' else 'FAIL ('||concat_ws('/',t,t2,n)||')' end;

  -- ══ F. FG-only orders, release, one customer per shipment ══
  perform public.add_fg('TST8-PIN', 3, 'opening', null, null, null, null, 'Count');
  v_f := public.accept_po_line('POI-T86','fg','[]', 2);
  v_g := public.accept_po_line('POI-T91','fg','[]', 1);
  perform set_config('request.jwt.claims', json_build_object('sub', u_disp, 'role','authenticated')::text, true);
  begin perform public.create_dispatch(jsonb_build_array(jsonb_build_object('order_id', v_f, 'qty', 2))); rep := rep || E'\nF1 ship FG-only order before inspection: FAIL (allowed)';
  exception when others then rep := rep || E'\nF1 FG-only order still needs final inspection (BR-FG-007): ' || case when sqlerrm like 'NOT_RELEASED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  perform public.release_fg_for_dispatch(v_f, 2); perform public.release_fg_for_dispatch(v_g, 1);
  perform set_config('request.jwt.claims', json_build_object('sub', u_disp, 'role','authenticated')::text, true);
  begin perform public.create_dispatch(jsonb_build_array(jsonb_build_object('order_id', v_f, 'qty', 2), jsonb_build_object('order_id', v_g, 'qty', 1))); rep := rep || E'\nF2 two customers on one shipment: FAIL (allowed)';
  exception when others then rep := rep || E'\nF2 one shipment goes to one customer: ' || case when sqlerrm like 'MIXED_CUSTOMERS:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_d3 := public.create_dispatch(jsonb_build_array(jsonb_build_object('order_id', v_f, 'qty', 2)));
  begin perform public.confirm_dispatch(v_d3); rep := rep || E'\nF3 confirm without invoice: FAIL (allowed)';
  exception when others then rep := rep || E'\nF3 dispatch needs the invoice number: ' || case when sqlerrm like 'NO_INVOICE:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;

  -- ══ G. FG allocation, stock corrections, RM issue / return, test certificate ══
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  perform public.add_fg('TST8-PIN', 2, 'opening', null, null, null, null, 'Recount');
  begin perform public.accept_po_line('POI-T87','inhouse','[{"stage_name":"Cutting"}]'); rep := rep || E'\nG1 ignore free FG without override: FAIL (allowed)';
  exception when others then rep := rep || E'\nG1 free FG must be used unless an override is recorded: ' || case when sqlerrm like 'FG_OVERRIDE_REASON:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.set_fg_override('POI-T87', 'Customer wants a fresh batch');
  v_h := public.accept_po_line('POI-T87','inhouse','[{"stage_name":"Cutting"}]');
  select fg_override::text, fg_override_reason into t, t2 from public.orders where id = v_h;
  rep := rep || E'\nG2 FG override recorded on the order (BR-WF-008): ' || case when t = 'true' and t2 = 'Customer wants a fresh batch' then 'PASS' else 'FAIL ('||concat_ws('/',t,t2)||')' end;
  begin perform public.allocate_fg(v_h, 1, ''); rep := rep || E'\nG3 manual allocation without reason: FAIL (allowed)';
  exception when others then rep := rep || E'\nG3 manual FG allocation needs a reason (TC-INV-004): ' || case when sqlerrm like 'NO_REASON:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.allocate_fg(v_h, 3, 'Urgent'); rep := rep || E'\nG4 allocate more than needed: FAIL (allowed)';
  exception when others then rep := rep || E'\nG4 cannot reserve more than the order needs: ' || case when sqlerrm like 'QTY_MISMATCH:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.allocate_fg(v_h, 1, 'Urgent part');
  select available into x from public.fg_stock_balance where code_norm = public.norm_code('TST8-PIN');
  begin perform public.deallocate_fg(v_f, 1, 'Reassign'); rep := rep || E'\nG5 release FG already cleared for dispatch: FAIL (allowed)';
  exception when others then rep := rep || E'\nG5 FG cleared for dispatch cannot be released back: ' || case when sqlerrm like 'QTY_MISMATCH:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.deallocate_fg(v_h, 1, 'Reassigned to another order');
  select available into y from public.fg_stock_balance where code_norm = public.norm_code('TST8-PIN');
  rep := rep || E'\nG6 manual allocate then release moves free stock 2 → 1 → 2 (SCN-053): ' || case when x = 1 and y = 2 then 'PASS' else 'FAIL ('||concat_ws('/',x,y)||')' end;
  begin perform public.adjust_rm_stock('STK-T8', 5, ''); rep := rep || E'\nG7 stock correction without reason: FAIL (allowed)';
  exception when others then rep := rep || E'\nG7 stock correction needs a reason (SCN-056): ' || case when sqlerrm like 'NO_REASON:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.adjust_rm_stock('STK-T8', -100, 'Count'); rep := rep || E'\nG8 correction below zero: FAIL (allowed)';
  exception when others then rep := rep || E'\nG8 correction below zero refused (BR-INV-001): ' || case when sqlerrm like 'NEGATIVE_STOCK:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.adjust_rm_stock('STK-T8', 5, 'Physical count found 5 kg');
  select (extra->>'before')::numeric, (extra->>'after')::numeric into x, y from public.rm_movements where rm_stock_id = 'STK-T8' and type = 'adjustment';
  rep := rep || E'\nG9 correction logged with before / after: ' || case when x = 0 and y = 5 then 'PASS' else 'FAIL ('||concat_ws('/',x,y)||')' end;
  begin insert into public.rm_movements (rm_stock_id, type, qty) values ('STK-T8', 'issue', -50); rep := rep || E'\nG10 ledger row taking stock below zero: FAIL (allowed)';
  exception when others then rep := rep || E'\nG10 even a direct ledger row cannot take stock below zero (SCN-047): ' || case when sqlerrm like 'NEGATIVE_STOCK:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  begin perform public.adjust_rm_stock('STK-T8', 1, 'x'); rep := rep || E'\nG11 QC corrects stock: FAIL (allowed)';
  exception when others then rep := rep || E'\nG11 QC cannot correct RM stock: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  perform public.issue_rm_to_order('STK-T8', v_h, 3);
  begin perform public.return_rm('STK-T8', v_h, 4); rep := rep || E'\nG12 return more than issued: FAIL (allowed)';
  exception when others then rep := rep || E'\nG12 cannot return more than the order holds: ' || case when sqlerrm like 'RETURN_TOO_MUCH:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.return_rm('STK-T8', v_h, 2, 'Bar end left over');
  select on_hand into x from public.rm_stock_balance where rm_stock_id = 'STK-T8';
  rep := rep || E'\nG13 issue 3 then return 2: 4 kg on hand: ' || case when x = 4 then 'PASS' else 'FAIL ('||x||')' end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  v_lot := public.post_grn('STK-T8', 10, null, 'H-E', 'pending');
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.record_tc(v_lot); rep := rep || E'\nG14 staff records a test certificate: FAIL (allowed)';
  exception when others then rep := rep || E'\nG14 production staff cannot record test certificates: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  perform public.record_tc(v_lot, 'TC 4471 received');
  rep := rep || E'\nG15 test certificate received: lot can now be inspected: ' || case when (select status from public.rm_lots where id = v_lot) = 'awaiting_inspection' then 'PASS' else 'FAIL' end;

  -- ══ H. Tools ══
  perform public.record_calibration('TL-T8', current_date - 400, current_date - 35, 'CAL-OLD', 'Nashik Cal Lab');
  begin perform public.tool_issue('TL-T8', 1, 'ST-003'); rep := rep || E'\nH1 issue a tool past calibration: FAIL (allowed)';
  exception when others then rep := rep || E'\nH1 a tool past its calibration due date cannot be issued: ' || case when sqlerrm like 'CALIBRATION_DUE:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.record_calibration('TL-T8', current_date, current_date + 365); rep := rep || E'\nH2 staff records calibration: FAIL (allowed)';
  exception when others then rep := rep || E'\nH2 production staff cannot record calibrations: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.tool_issue('TL-T8', 1, 'ST-003'); rep := rep || E'\nH3 staff issues tools: FAIL (allowed)';
  exception when others then rep := rep || E'\nH3 production staff cannot issue tools: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  perform public.record_calibration('TL-T8', current_date, current_date + 365, 'CAL-77', 'Nashik Cal Lab');
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  perform public.tool_issue('TL-T8', 2, 'ST-003');
  begin perform public.tool_issue('TL-T8', 2, null, 'Contract fitter'); rep := rep || E'\nH4 issue more than available: FAIL (allowed)';
  exception when others then rep := rep || E'\nH4 cannot issue more tools than are free: ' || case when sqlerrm like 'TOOL_SHORT:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.tool_return('TL-T8', 3, 'ST-003'); rep := rep || E'\nH5 return more than held: FAIL (allowed)';
  exception when others then rep := rep || E'\nH5 cannot return more than the person holds: ' || case when sqlerrm like 'RETURN_TOO_MUCH:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  select available into x from public.tool_balance where tool_id = 'TL-T8';
  perform public.tool_return('TL-T8', 2, 'ST-003');
  select available, calibration_due into y, t from public.tool_balance where tool_id = 'TL-T8';
  rep := rep || E'\nH6 issue 2 / return 2 (free 1 → 3), latest calibration shown: ' || case when x = 1 and y = 3 and t::date = current_date + 365 then 'PASS' else 'FAIL ('||concat_ws('/',x,y,t)||')' end;

  -- ══ S. Exact RM + wastage, scrap with replacement, override, 100% failure, BOM unit error ══
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  perform public.adjust_rm_stock('STK-T9', 2, 'Opening balance');
  v_s := public.accept_po_line('POI-T88','inhouse','[{"stage_name":"Cutting"}]');
  select extra->'rm_check' into j from public.orders where id = v_s;
  rep := rep || E'\nS1 0.8 kg/pc + 25% wastage × 2 = exactly the 2 kg in stock: no shortfall (SCN-030/051): ' || case when (j->>'supported_qty')::numeric = 2 and jsonb_array_length(j->'short') = 0 then 'PASS' else 'FAIL ('||j::text||')' end;
  select id into l1 from public.order_stages where order_id = v_s;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  perform public.start_stage(l1);
  select on_hand into x from public.rm_stock_balance where rm_stock_id = 'STK-T9';
  rep := rep || E'\nS2 production starts normally and issues the full 2 kg: ' || case when x = 0 then 'PASS' else 'FAIL ('||x||')' end;
  perform public.complete_stage(l1, 2);
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  perform public.record_inspection('final', v_s, 1, 1, 'Crack at shoulder', null, 'scrap', true);
  select id, qty, extra->>'kind' into v_r, x, t from public.orders where linked_from_order = v_s;
  select count(*) into n from public.rejected_items where order_id = v_s and extra->>'disposition' = 'scrap';
  rep := rep || E'\nS3 final fail scrapped and a replacement order made for it (SCN-011): ' || case when x = 1 and t = 'replacement' and n = 1 and (select qty from public.orders where id = v_s) = 1 then 'PASS' else 'FAIL ('||concat_ws('/',x,t,n)||')' end;
  select id into l1 from public.order_stages where order_id = v_r;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.start_stage(l1); rep := rep || E'\nS4a replacement started with no RM: FAIL (allowed)';
  exception when others then rep := rep || E'\nS4a the replacement needs RM again (stock now 0): ' || case when sqlerrm like 'RM_SHORTFALL:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_res := public.start_production(v_r, 'override', 'Bar arriving tomorrow, start cutting from offcut');
  select count(*) into n from public.rm_orders where linked_order = v_r and status = 'draft';
  select extra->>'rm_override_reason' into t from public.orders where id = v_r;
  rep := rep || E'\nS4 override commits the full quantity with a reason and drafts the RM order (SCN-035): ' || case when n = 1 and t like 'Bar arriving%' then 'PASS' else 'FAIL ('||concat_ws('/',n,t)||')' end;
  perform public.start_stage(l1); perform public.complete_stage(l1, 1);
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  perform public.record_inspection('final', v_r, 0, 1, 'Crack again');
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  select count(*) into n from public.activity_log where order_id = v_r and status = 'critical_qc_failure';
  rep := rep || E'\nS5 100% failure is logged as a critical QC failure (SCN-012, BR-QC-008): ' || case when n = 1 then 'PASS' else 'FAIL ('||n||')' end;
  v_u := public.accept_po_line('POI-T89','inhouse','[{"stage_name":"Cutting"}]');
  select extra->'rm_check'->>'error' into t from public.orders where id = v_u;
  select id into l1 from public.order_stages where order_id = v_u;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  begin perform public.start_stage(l1); rep := rep || E'\nS6 BOM in mm for a kg item: FAIL (allowed)';
  exception when others then rep := rep || E'\nS6 BOM unit that cannot convert (mm vs kg) is shown at acceptance and blocks production (SCN-029): '
    || case when sqlerrm like 'UNIT_MISMATCH:%' and t like 'UNIT_MISMATCH:%' then 'PASS' else 'FAIL ('||sqlerrm||' / '||coalesce(t,'null')||')' end; end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);

  -- ══ I. General ══
  begin perform public._create_linked_order(v_h, 1, 'x', null, 'accepted', false); rep := rep || E'\nI1 user calls an internal helper: FAIL (allowed)';
  exception when insufficient_privilege then rep := rep || E'\nI1 users cannot call internal helpers: PASS'; end;
  select count(*) into n from public.activity_log where order_id in (v_a, v_link, v_rw);
  rep := rep || E'\nI2 every step of chain A is in the activity log (' || n || ' lines): ' || case when n >= 25 then 'PASS' else 'FAIL' end;
  execute 'reset role';

  raise exception 'TEST REPORT (rolled back):%', rep;
end $$;
