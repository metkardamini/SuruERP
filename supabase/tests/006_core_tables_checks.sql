-- Core tables redesign checks (9 Dec 2026, migration 013). Run in the Supabase SQL editor.
-- Ends with RAISE EXCEPTION on purpose: every change is rolled back. Expected: 17 lines, all PASS.
do $$
declare rep text := ''; u_admin uuid; u_st uuid; u_qi uuid; st_stage text; n int; v int; x numeric; y numeric; ok boolean;
begin
  -- 026 closed direct writes for signed-in users (checked in 013). This file sets its data up directly, so it re-opens them
  -- for this transaction only; the report at the end rolls everything back.
  grant insert, update, delete on all tables in schema public to authenticated;
  revoke update, delete on public.activity_log, public.rm_movements, public.fg_movements, public.tool_movements from authenticated;
  revoke delete on public.qc_inspections from authenticated;
  revoke insert, update, delete on public.employees, public.leave_records, public.id_counters from authenticated;
  select user_id into u_admin from public.staff where id='ST-001';
  select user_id, stages[1] into u_st, st_stage from public.staff where role='staff' and active and array_length(stages,1)>0 limit 1;
  select user_id into u_qi from public.staff where role='qi' and active limit 1;

  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.orders (id, po_id, customer, customer_item_no, qty, unit, status) values ('ORD-T1','PO-0001','Demo Customer 1','DEMO-PRD-001',10,'Nos','in_production');
  insert into public.order_stages (order_id, seq, stage_name, qc_after) values ('ORD-T1',1,st_stage,false),('ORD-T1',2,'Heat treatment',true);
  select count(*) into n from public.order_stages where order_id='ORD-T1' and id like 'OST-%';
  rep := rep || E'\nT1 order stages saved with server IDs: ' || case when n=2 then 'PASS' else 'FAIL ('||n||')' end;
  begin insert into public.order_stages (order_id, seq, stage_name) values ('ORD-T1',1,'Dup'); rep := rep || E'\nT2 duplicate step number: FAIL (accepted)';
  exception when unique_violation then rep := rep || E'\nT2 two stages with the same step number refused: PASS'; end;
  begin insert into public.order_stages (order_id, seq, stage_name, status) values ('ORD-T1',3,'X','Done'); rep := rep || E'\nT3 unknown stage status: FAIL (accepted)';
  exception when check_violation then rep := rep || E'\nT3 unknown stage status refused: PASS'; end;

  insert into public.rm_stock (id, part_no, name, uom, min_qty) values ('STK-T1','RM-SS316-RND-32','SS316 round 32','kg',100);
  insert into public.rm_lots (id, rm_stock_id, heat_no, qty_received, unit) values ('LOT-T1','STK-T1','H1',250,'kg');
  insert into public.rm_movements (rm_stock_id, rm_lot_id, type, qty, order_id) values ('STK-T1','LOT-T1','receipt',250,null),('STK-T1','LOT-T1','issue',-40,'ORD-T1');
  select on_hand, below_min into x, ok from public.rm_stock_balance where rm_stock_id='STK-T1';
  rep := rep || E'\nT4 RM balance from the ledger (250 in - 40 issued = 210, above min): ' || case when x=210 and not ok then 'PASS' else 'FAIL ('||x||')' end;
  begin insert into public.rm_movements (rm_stock_id, type, qty) values ('STK-T1','issue',40); rep := rep || E'\nT5 issue with a positive qty: FAIL (accepted)';
  exception when check_violation then rep := rep || E'\nT5 issue entered with the wrong sign refused: PASS'; end;
  begin update public.rm_movements set qty = -1 where rm_stock_id='STK-T1'; rep := rep || E'\nT6 ledger rows edited: FAIL (allowed)';
  exception when insufficient_privilege then rep := rep || E'\nT6 RM ledger rows cannot be edited: PASS'; end;
  begin delete from public.rm_movements where rm_stock_id='STK-T1'; rep := rep || E'\nT6b ledger rows deleted: FAIL (allowed)';
  exception when insufficient_privilege then rep := rep || E'\nT6b RM ledger rows cannot be deleted: PASS'; end;

  insert into public.fg_inventory (id, part_no, name, uom) values ('FG-T1','DEMO-PRD-001','Demo Product 1','Nos');
  insert into public.fg_batches (id, fg_item_id, part_no, qty_produced, order_id) values ('FGB-T1','FG-T1','demo prd 001',10,'ORD-T1');
  insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id) values ('FG-T1','FGB-T1','production_in',10,'ORD-T1'),('FG-T1','FGB-T1','allocate',6,'ORD-T1');
  select on_hand, available into x, y from public.fg_stock_balance where fg_item_id='FG-T1';
  rep := rep || E'\nT7 FG balance: 10 on hand, 6 allocated, 4 available: ' || case when x=10 and y=4 then 'PASS' else 'FAIL ('||x||'/'||y||')' end;
  select code_norm into st_stage from public.fg_batches where id='FGB-T1';
  rep := rep || E'\nT8 FG batch carries the Product Code key: ' || case when st_stage='demoprd001' then 'PASS' else 'FAIL ('||st_stage||')' end;
  select stages_total, stages_done, current_stage into n, v, st_stage from public.order_progress where order_id='ORD-T1';
  rep := rep || E'\nT9 order progress view (2 stages, 0 done, current = first): ' || case when n=2 and v=0 and st_stage is not null then 'PASS' else 'FAIL' end;
  select version into v from public.order_stages where order_id='ORD-T1' and seq=1;
  update public.order_stages set status='In Progress', version=v where order_id='ORD-T1' and seq=1;
  begin update public.order_stages set status='Completed', version=v where order_id='ORD-T1' and seq=1; rep := rep || E'\nT10 stale stage save: FAIL (accepted)';
  exception when others then rep := rep || E'\nT10 stale stage save refused (' || sqlstate || '): ' || case when sqlstate='40001' then 'PASS' else 'FAIL' end; end;
  execute 'reset role';

  -- Production staff: only their own stage
  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  update public.order_stages set qty_good = 5 where order_id='ORD-T1' and seq=1;
  get diagnostics n = row_count;
  update public.order_stages set qty_good = 5 where order_id='ORD-T1' and seq=2;
  get diagnostics v = row_count;
  rep := rep || E'\nT11 production staff can update their own stage (' || n || ') but not another (' || v || '): ' || case when n=1 and v=0 then 'PASS' else 'FAIL' end;
  begin insert into public.qc_inspections (subject_type, order_id, checkpoint, qty_inspected, qty_passed, result) values ('order_stage','ORD-T1','X',1,1,'pass'); rep := rep || E'\nT12 production staff records a QC result: FAIL (allowed)';
  exception when insufficient_privilege then rep := rep || E'\nT12 production staff cannot record QC results: PASS'; end;
  execute 'reset role';

  -- QC inspector
  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.qc_inspections (subject_type, order_id, order_stage_id, checkpoint, qty_inspected, qty_passed, qty_failed, result)
    select 'order_stage','ORD-T1', id, 'After heat treatment', 10, 9, 1, 'partial' from public.order_stages where order_id='ORD-T1' and seq=2;
  select count(*) into n from public.qc_inspections where order_id='ORD-T1';
  rep := rep || E'\nT13 QC inspector records an inspection: ' || case when n=1 then 'PASS' else 'FAIL' end;
  begin insert into public.qc_inspections (subject_type, order_id, checkpoint, qty_inspected, qty_passed, qty_failed, result) values ('final','ORD-T1','Final',10,9,2,'partial'); rep := rep || E'\nT14 passed+failed > inspected: FAIL (accepted)';
  exception when check_violation then rep := rep || E'\nT14 passed + failed must equal inspected: PASS'; end;
  begin insert into public.rm_lots (rm_stock_id, qty_received) values ('STK-T1',5); rep := rep || E'\nT15 QC inspector posts a GRN lot: FAIL (allowed)';
  exception when insufficient_privilege then rep := rep || E'\nT15 QC inspector cannot post a GRN lot (store/inward only): PASS'; end;
  execute 'reset role';

  perform set_config('request.jwt.claims', '', true);
  execute 'set local role anon';
  begin
    select count(*) into n from public.rm_movements;
    rep := rep || E'\nT16 logged-out visitor sees ' || n || ' stock movements: ' || case when n=0 then 'PASS' else 'FAIL' end;
  exception when insufficient_privilege then rep := rep || E'\nT16 logged-out visitor cannot read stock movements: PASS'; end;
  execute 'reset role';
  raise exception '%', rep;
end $$;
