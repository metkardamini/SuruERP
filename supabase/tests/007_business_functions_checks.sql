-- Business functions checks (9 Dec 2026, migration 014). Run in the Supabase SQL editor.
-- Ends with RAISE EXCEPTION on purpose: every change is rolled back. Expected: every line PASS.
do $$
declare rep text := ''; u_admin uuid; u_st uuid; u_qi uuid; v_ord text; v_ord2 text; s1 text; s2 text; v_lot text; v_lot2 text;
        n int; x numeric; y numeric; z numeric; t text;
begin
  -- 026 closed direct writes for signed-in users (checked in 013). This file sets its data up directly, so it re-opens them
  -- for this transaction only; the report at the end rolls everything back.
  grant insert, update, delete on all tables in schema public to authenticated;
  revoke update, delete on public.activity_log, public.rm_movements, public.fg_movements, public.tool_movements from authenticated;
  revoke delete on public.qc_inspections from authenticated;
  revoke insert, update, delete on public.employees, public.leave_records, public.id_counters from authenticated;
  select user_id into u_admin from public.staff where id='ST-001';
  select user_id into u_st from public.staff where id='ST-003';   -- production staff: Cutting, CNC machining
  select user_id into u_qi from public.staff where id='ST-004';   -- QC inspector

  -- ── set-up as Admin ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.purchase_orders (id, po_no, customer_id, customer_name, po_date, due_date) values ('PO-T1','T-4500001','CUS-001','Demo Customer 1',current_date,current_date+30);
  insert into public.po_items (id, po_id, line_no, item_code, description, qty, unit, status) values
    ('POI-T1','PO-T1',10,'TST-P-001','Test shaft',10,'Nos','pending'),
    ('POI-T2','PO-T1',20,'TST-P-002','Test bush',5,'Nos','pending');
  -- 025: production needs a bill of material
  insert into public.rm_stock (id, part_no, name, uom) values ('STK-TBOM','RM-TEST-PLENTY','Test bar, plenty in stock','kg');
  insert into public.rm_movements (rm_stock_id, type, qty, reason) values ('STK-TBOM','opening',1000,'test opening stock');
  insert into public.bom_entries (id, part_no, name, part_type, wastage_pct, materials) values ('BOM-T1','TST-P-001','Test BOM','single',0,'[{"stockItemId":"STK-TBOM","qtyPerPiece":1,"unit":"kg"}]');
  insert into public.fg_inventory (id, part_no, name, uom) values ('FG-T2','TST-P-002','Test bush','Nos');
  insert into public.fg_movements (fg_item_id, type, qty, reason) values ('FG-T2','opening',5,'test opening stock');
  execute 'reset role';

  -- ── Sale Orders ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.accept_po_line('POI-T1','inhouse','[{"stage_name":"Cutting"}]'); rep := rep || E'\nB1 production staff accepts a PO line: FAIL (allowed)';
  exception when others then rep := rep || E'\nB1 production staff cannot accept PO lines: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  begin perform public.cancel_order('ORD-NONE','x'); rep := rep || E'\nB2 production staff cancels an order: FAIL (allowed)';
  exception when others then rep := rep || E'\nB2 production staff cannot cancel orders: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.accept_po_line('POI-T1','inhouse','[]'); rep := rep || E'\nB3 in-house without stages: FAIL (accepted)';
  exception when others then rep := rep || E'\nB3 in-house acceptance without stages refused: ' || case when sqlerrm like 'NO_STAGES:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  v_ord := public.accept_po_line('POI-T1','inhouse','[{"stage_name":"Cutting","qc_after":false},{"stage_name":"CNC machining","qc_after":true}]');
  select count(*) into n from public.order_stages where order_id=v_ord;
  select qty_in into x from public.order_stages where order_id=v_ord and seq=1;
  select status into t from public.po_items where id='POI-T1';
  rep := rep || E'\nB4 accepting a line creates the order + 2 stages, 10 at stage 1, line accepted (' || coalesce(v_ord,'null') || '): ' || case when n=2 and x=10 and t='accepted' and v_ord like 'ORD-%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((n)::text,'null'),coalesce((x)::text,'null'),coalesce((t)::text,'null'))||')' end;
  begin perform public.accept_po_line('POI-T1','inhouse','[{"stage_name":"Cutting"}]'); rep := rep || E'\nB5 accepting twice: FAIL (accepted)';
  exception when others then rep := rep || E'\nB5 the same line cannot be accepted twice: ' || case when sqlerrm like 'BAD_STATE:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  select count(*) into n from public.activity_log where order_id=v_ord and status='accepted';
  rep := rep || E'\nB6 acceptance written to the activity log: ' || case when n=1 then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((n)::text,'null'))||')' end;
  select id into s1 from public.order_stages where order_id=v_ord and seq=1;
  select id into s2 from public.order_stages where order_id=v_ord and seq=2;
  execute 'reset role';

  -- ── Production ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.start_stage(s2); rep := rep || E'\nP1 start stage 2 before stage 1: FAIL (allowed)';
  exception when others then rep := rep || E'\nP1 stage 2 cannot start before stage 1 is done: ' || case when sqlerrm like 'PREVIOUS_STAGE_OPEN:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  begin perform public.complete_stage(s1, 10); rep := rep || E'\nP2 complete without starting: FAIL (allowed)';
  exception when others then rep := rep || E'\nP2 a stage cannot be completed before it is started: ' || case when sqlerrm like 'BAD_STATE:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  perform public.start_stage(s1);
  begin perform public.complete_stage(s1, 8, 1, 0, 'burr'); rep := rep || E'\nP3 quantities not adding up: FAIL (accepted)';
  exception when others then rep := rep || E'\nP3 good + rejected + rework must equal the quantity in: ' || case when sqlerrm like 'QTY_MISMATCH:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  begin perform public.complete_stage(s1, 9, 1, 0, null); rep := rep || E'\nP4 rejection without reason: FAIL (accepted)';
  exception when others then rep := rep || E'\nP4 rejected quantity needs a reason: ' || case when sqlerrm like 'NO_REASON:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  perform public.complete_stage(s1, 9, 1, 0, 'Dimension out of tolerance');
  execute 'reset role';
  select qty_in into x from public.order_stages where id=s2;
  select count(*) into n from public.rejected_items where order_id=v_ord and stage_name='Cutting' and qty=1;
  select status into t from public.orders where id=v_ord;
  rep := rep || E'\nP5 9 good move to stage 2, 1 rejected recorded, order in production: ' || case when x=9 and n=1 and t='in_production' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((x)::text,'null'),coalesce((n)::text,'null'),coalesce((t)::text,'null'))||')' end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.start_stage(s2);
  perform public.complete_stage(s2, 9);
  select qc_status into t from public.order_stages where id=s2;
  rep := rep || E'\nP6 stage with QC after it waits for QC: ' || case when t='awaiting' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((coalesce(t,'null'))::text,'null'))||')' end;
  begin perform public.inspect_stage(s2, 9, 0); rep := rep || E'\nP7 production staff records QC: FAIL (allowed)';
  exception when others then rep := rep || E'\nP7 production staff cannot record QC: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  begin perform public._log(null,null,'fake','x'); rep := rep || E'\nP8 user writes a log line directly: FAIL (allowed)';
  exception when insufficient_privilege then rep := rep || E'\nP8 users cannot write activity-log lines directly: PASS'; end;
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.start_stage(s1); rep := rep || E'\nP9 QC starts a production stage: FAIL (allowed)';
  exception when others then rep := rep || E'\nP9 only the assigned staff (or planners) can work a stage: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  execute 'reset role';

  -- ── QC ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.inspect_stage(s2, 9, 1, 'x'); rep := rep || E'\nQ1 QC quantities not adding up: FAIL (accepted)';
  exception when others then rep := rep || E'\nQ1 passed + failed must equal the quantity sent: ' || case when sqlerrm like 'QTY_MISMATCH:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  perform public.inspect_stage(s2, 8, 1, 'Surface finish');
  select status into t from public.orders where id=v_ord;
  rep := rep || E'\nQ2 last stage QC done → order waits for final inspection: ' || case when t='awaiting_final_qc' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((t)::text,'null'))||')' end;
  begin perform public.final_inspection(v_ord, 9, 0); rep := rep || E'\nQ3 final inspection of more than passed QC: FAIL (accepted)';
  exception when others then rep := rep || E'\nQ3 final inspection must match the 8 produced: ' || case when sqlerrm like 'QTY_MISMATCH:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  perform public.final_inspection(v_ord, 8, 0, null, null, 'R1-B2');
  execute 'reset role';   -- read stock as admin (QC cannot see FG stock)
  select b.on_hand, b.allocated, b.available into x, y, z from public.fg_stock_balance b where b.code_norm = public.norm_code('TST-P-001');
  select status into t from public.orders where id=v_ord;
  rep := rep || E'\nQ4 final pass puts 8 into FG, reserved for the order, order ready for dispatch: ' || case when x=8 and y=8 and z=0 and t='ready_for_dispatch' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((x)::text,'null'),coalesce((y)::text,'null'),coalesce((z)::text,'null'),coalesce((t)::text,'null'))||')' end;
  select count(*) into n from public.qc_inspections where order_id=v_ord;
  rep := rep || E'\nQ5 both inspections recorded: ' || case when n=2 then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((n)::text,'null'))||')' end;
  execute 'reset role';

  -- ── Dispatch ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.dispatches (id, customer_id, customer_name, status) values ('DSP-T1','CUS-001','Demo Customer 1','draft');
  insert into public.dispatch_lines (dispatch_id, order_id, po_item_id, part_no, qty, unit) values ('DSP-T1', v_ord, 'POI-T1', 'TST-P-001', 9, 'Nos');
  begin perform public.confirm_dispatch('DSP-T1'); rep := rep || E'\nD1 dispatch without invoice: FAIL (allowed)';
  exception when others then rep := rep || E'\nD1 dispatch needs an invoice number: ' || case when sqlerrm like 'NO_INVOICE:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  update public.dispatches set invoice_no='INV-T1' where id='DSP-T1';
  begin perform public.confirm_dispatch('DSP-T1'); rep := rep || E'\nD5 confirm without documents: FAIL (allowed)';
  exception when others then rep := rep || E'\nD5 confirming needs the dispatch documents (17 Dec decision): ' || case when sqlerrm like 'NO_DOCUMENTS:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  update public.dispatches set documents='[{"name":"invoice.pdf"}]' where id='DSP-T1';
  begin perform public.confirm_dispatch('DSP-T1'); rep := rep || E'\nD2 dispatching 9 with 8 in stock: FAIL (allowed)';
  exception when others then rep := rep || E'\nD2 cannot dispatch more than is in FG: ' || case when sqlerrm like 'FG_SHORT:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  update public.dispatch_lines set qty = 8 where dispatch_id='DSP-T1';
  perform public.confirm_dispatch('DSP-T1');
  select b.on_hand, b.allocated into x, y from public.fg_stock_balance b where b.code_norm = public.norm_code('TST-P-001');
  select status, qty_dispatched into t, z from public.orders where id=v_ord;
  rep := rep || E'\nD3 dispatch of 8: FG 0 left, reservation released, order partly dispatched: ' || case when x=0 and y=0 and t='partially_dispatched' and z=8 then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((x)::text,'null'),coalesce((y)::text,'null'),coalesce((t)::text,'null'),coalesce((z)::text,'null'))||')' end;
  select qty_dispatched into z from public.po_items where id='POI-T1';
  rep := rep || E'\nD4 PO line shows 8 dispatched: ' || case when z=8 then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((z)::text,'null'))||')' end;
  perform public.freeze_dispatch('DSP-T1');
  select status into t from public.dispatches where id='DSP-T1';
  rep := rep || E'\nD6 dispatch frozen: ' || case when t='frozen' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((t)::text,'null'))||')' end;

  -- ── FG acceptance + cancel ──
  v_ord2 := public.accept_po_line('POI-T2','fg',p_fg_qty=>5);
  select b.available into x from public.fg_stock_balance b where b.fg_item_id='FG-T2';
  select status into t from public.orders where id=v_ord2;
  rep := rep || E'\nC1 FG-only acceptance reserves 5 from stock, order ready for dispatch: ' || case when x=0 and t='ready_for_dispatch' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((x)::text,'null'),coalesce((t)::text,'null'))||')' end;
  begin perform public.cancel_order(v_ord2, ''); rep := rep || E'\nC2 cancel without reason: FAIL (allowed)';
  exception when others then rep := rep || E'\nC2 cancelling needs a reason: ' || case when sqlerrm like 'NO_REASON:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  perform public.cancel_order(v_ord2, 'Customer withdrew');
  select b.available into x from public.fg_stock_balance b where b.fg_item_id='FG-T2';
  select status into t from public.po_items where id='POI-T2';
  rep := rep || E'\nC3 cancel releases the 5 back to stock and the PO line returns to pending: ' || case when x=5 and t='pending' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((x)::text,'null'),coalesce((t)::text,'null'))||')' end;
  perform public.discard_po_line('POI-T2','Duplicate');
  perform public.restore_po_line('POI-T2');
  select status into t from public.po_items where id='POI-T2';
  rep := rep || E'\nC4 discard then restore a PO line: ' || case when t='pending' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((t)::text,'null'))||')' end;

  -- ── Raw material ──
  insert into public.suppliers (id, name) values ('SUP-T1','Test Steels');
  insert into public.rm_stock (id, part_no, name, uom) values ('STK-T2','RM-TST-RND-40','Test round 40','kg');
  insert into public.rm_orders (id, supplier_id, supplier_name, part_no, material, qty, unit, status) values ('RMO-T1','SUP-T1','Test Steels','RM-TST-RND-40','EN8',100,'kg','draft');
  perform public.place_rm_order('RMO-T1');
  select status into t from public.rm_orders where id='RMO-T1';
  rep := rep || E'\nR1 RM order placed: ' || case when t='ordered' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((t)::text,'null'))||')' end;
  v_lot := public.post_grn('STK-T2', 100, 'RMO-T1', 'HT-77');
  select coalesce((select on_hand from public.rm_stock_balance where rm_stock_id='STK-T2'),0) into x;
  select status into t from public.rm_orders where id='RMO-T1';
  rep := rep || E'\nR2 GRN of 100: not usable stock before inspection, RM order received: ' || case when x=0 and t='received' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((x)::text,'null'),coalesce((t)::text,'null'))||')' end;
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.inspect_rm_lot(v_lot, 90, 10, 'Cracks');
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  select on_hand into x from public.rm_stock_balance where rm_stock_id='STK-T2';
  select count(*) into n from public.rejected_items where rm_order_id='RMO-T1' and qty=10;
  rep := rep || E'\nR3 inspection: 90 enter stock, 10 rejected to supplier: ' || case when x=90 and n=1 then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((x)::text,'null'),coalesce((n)::text,'null'))||')' end;
  begin perform public.issue_rm_to_order('STK-T2', v_ord, 95); rep := rep || E'\nR4 issuing more than on hand: FAIL (allowed)';
  exception when others then rep := rep || E'\nR4 cannot issue more than is in stock: ' || case when sqlerrm like 'RM_SHORT:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  perform public.issue_rm_to_order('STK-T2', v_ord, 50);
  select on_hand into x from public.rm_stock_balance where rm_stock_id='STK-T2';
  select on_hand into y from public.rm_lot_balance where rm_lot_id=v_lot;
  rep := rep || E'\nR5 issue 50 from the lot: 40 left in stock and in the lot: ' || case when x=40 and y=40 then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((x)::text,'null'),coalesce((y)::text,'null'))||')' end;
  v_lot2 := public.post_grn('STK-T2', 20, null, 'HT-78', 'pending');
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.inspect_rm_lot(v_lot2, 20, 0); rep := rep || E'\nR6 accepting with test certificate pending: FAIL (allowed)';
  exception when others then rep := rep || E'\nR6 material with test certificate pending cannot be accepted: ' || case when sqlerrm like 'TC_PENDING:%' then 'PASS' else 'FAIL ('||concat_ws('/',coalesce((sqlerrm)::text,'null'))||')' end; end;
  execute 'reset role';

  raise exception 'TEST REPORT (rolled back):%', rep;
end $$;
