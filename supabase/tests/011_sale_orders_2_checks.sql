-- Sale Orders second pass checks (13 Dec 2026, migrations 021 + 022). Run in the Supabase SQL editor.
-- Ends with RAISE EXCEPTION on purpose: every change is rolled back. Expected: every line PASS.
do $$
declare rep text := ''; u_admin uuid; u_pm uuid; u_staff uuid; u_qi uuid; v_po text; v_po2 text; v_po3 text; v_l1 text; v_l2 text; v_ver int; v_ord text; n int; t text;
  v_stg text; ln2 jsonb;
begin
  select user_id into u_admin from public.staff where id='ST-001';  -- Admin
  select user_id into u_pm from public.staff where id='ST-002';     -- Production Manager (Sale Order role)
  select user_id into u_staff from public.staff where id='ST-003';  -- Production staff (no PO inbox)
  select user_id into u_qi from public.staff where id='ST-004';     -- QC inspector (no PO inbox)
  select id into v_stg from public.stages_master order by sort_order limit 1;
  insert into public.customers (id, name, active) values ('CUS-T21', 'Test Pumps Ltd', true), ('CUS-T22', 'Test Valves Ltd', true), ('CUS-T23', 'Old Customer', false);
  ln2 := '[{"itemCode":"T21-SHAFT","description":"Pump shaft","qty":50,"unit":"Nos","price":120.5},{"itemCode":"T21-BUSH","description":"Bush","qty":10}]';

  -- ── who may add POs ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_staff, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.create_purchase_order(jsonb_build_object('poNo','T-PO-21','customerId','CUS-T21','dueDate','2027-01-31','lines',ln2)); rep := rep || E'\nC1 production staff adds a PO: FAIL (allowed)';
  exception when others then rep := rep || E'\nC1 production staff cannot add POs: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  v_po := public.create_purchase_order(jsonb_build_object('poNo','T-PO-21','customerId','CUS-T21','poDate','2026-12-13','dueDate','2027-01-31','plantNo','P-1',
            'contact', jsonb_build_object('name','Mr Rao','phone','9822000000'),'lines',ln2));
  select count(*), string_agg(line_no || '/' || coalesce(value::text,'-') || '/' || delivery_date || '/' || status, ' ' order by line_no) into n, t from public.po_items where po_id = v_po;
  rep := rep || E'\nC2 PO and its 2 lines saved together (lines 10/20, value = qty x price, due date as delivery date): '
    || case when n=2 and t='10/6025.00/2027-01-31/pending 20/-/2027-01-31/pending' and (select extra->'contact'->>'name' from public.purchase_orders where id=v_po)='Mr Rao' then 'PASS' else 'FAIL ('||n||' '||coalesce(t,'null')||')' end;

  -- ── validation ──
  begin perform public.create_purchase_order(jsonb_build_object('poNo','T-PO-22','customerId','CUS-T21','dueDate','2027-01-31','lines','[{"itemCode":"","qty":1},{"itemCode":"A","qty":1},{"itemCode":" ","qty":2}]'::jsonb)); rep := rep || E'\nC3 lines without item code: FAIL (allowed)';
  exception when others then rep := rep || E'\nC3 lines without item code refused, naming them: ' || case when sqlerrm = 'INVALID: Item code is required for line items: 10, 30.' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.create_purchase_order(jsonb_build_object('poNo','T-PO-22','customerId','CUS-T21','dueDate','2027-01-31','lines','[{"itemCode":"A","qty":0}]'::jsonb)); rep := rep || E'\nC4 qty 0: FAIL (allowed)';
  exception when others then rep := rep || E'\nC4 quantity 0 refused: ' || case when sqlerrm like 'INVALID: Quantity must be more than 0%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.create_purchase_order(jsonb_build_object('poNo','T-PO-22','customerId','CUS-T21','dueDate','2027-01-31','lines','[{"itemCode":"A-1","qty":1},{"itemCode":"a 1","qty":1}]'::jsonb)); rep := rep || E'\nC5 same code twice: FAIL (allowed)';
  exception when others then rep := rep || E'\nC5 same Product Code twice on one PO refused: ' || case when sqlerrm like 'INVALID: Item a 1 appears twice%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.create_purchase_order(jsonb_build_object('poNo','T-PO-22','customerId','CUS-T21','poDate','2027-02-01','dueDate','2027-01-31','lines',ln2)); rep := rep || E'\nC6 due before PO date: FAIL (allowed)';
  exception when others then rep := rep || E'\nC6 due date before PO date refused: ' || case when sqlerrm like 'INVALID: Due date cannot be before%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.create_purchase_order(jsonb_build_object('poNo','T-PO-22','customerId','CUS-T23','dueDate','2027-01-31','lines',ln2)); rep := rep || E'\nC7 inactive customer: FAIL (allowed)';
  exception when others then rep := rep || E'\nC7 inactive customer refused: ' || case when sqlerrm like 'INVALID: Old Customer is inactive%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.create_purchase_order(jsonb_build_object('poNo','','customerId','CUS-T21','dueDate','2027-01-31','lines',ln2)); rep := rep || E'\nC8 blank PO number: FAIL (allowed)';
  exception when others then rep := rep || E'\nC8 blank PO number refused (original message): ' || case when sqlerrm = 'INVALID: Select customer, enter PO number and due date.' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  select count(*) into n from public.purchase_orders where public.norm_code(po_no) = public.norm_code('T-PO-22');
  rep := rep || E'\nC9 refused POs left nothing behind: ' || case when n=0 then 'PASS' else 'FAIL ('||n||')' end;

  -- ── duplicate PO numbers (BR-PO-001/003, TC-PO-002) ──
  begin perform public.create_purchase_order(jsonb_build_object('poNo','t po-21','customerId','CUS-T21','dueDate','2027-01-31','lines',ln2)); rep := rep || E'\nD1 duplicate PO number: FAIL (allowed)';
  exception when others then rep := rep || E'\nD1 same PO number in another spelling, same customer, refused: ' || case when sqlerrm like 'DUPLICATE_PO: PO t po-21 already exists for Test Pumps Ltd.%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_po2 := public.create_purchase_order(jsonb_build_object('poNo','t po-21','customerId','CUS-T22','dueDate','2027-01-31','lines',ln2));
  rep := rep || E'\nD1b another customer may use the same PO number (17 Dec decision): ' || case when v_po2 is not null then 'PASS' else 'FAIL' end;
  v_po2 := public.create_purchase_order(jsonb_build_object('poNo','T-PO-21','customerId','CUS-T21','dueDate','2027-02-15','source','uploaded','lines','[{"itemCode":"T21-SHAFT","qty":60}]'::jsonb));
  select is_re_received || '/' || re_received_from_id into t from public.purchase_orders where id = v_po2;
  rep := rep || E'\nD2 uploaded copy kept as re-received, linked to the earlier PO (TC-PO-003): ' || case when t = 'true/' || v_po then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  execute 'reset role';
  rep := rep || E'\nD3 the re-received copy itself is not what a new entry clashes with: ' || case when public.po_duplicate_of('T-PO-21','CUS-T21') = v_po then 'PASS' else 'FAIL' end;
  execute 'set local role authenticated';

  -- ── discard / undo with the loaded version ──
  select id, version into v_l1, v_ver from public.po_items where po_id = v_po and line_no = 10;
  select id into v_l2 from public.po_items where po_id = v_po and line_no = 20;
  begin perform public.decide_po_line(v_l1, v_ver, 'discard', ' '); rep := rep || E'\nL1 discard without reason: FAIL (allowed)';
  exception when others then rep := rep || E'\nL1 discard needs a reason: ' || case when sqlerrm like 'NO_REASON:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.decide_po_line(v_l1, v_ver, 'discard', 'Customer cancelled');
  select status || '/' || (extra->>'discardReason') into t from public.po_items where id = v_l1;
  rep := rep || E'\nL2 line discarded with its reason: ' || case when t='discarded/Customer cancelled' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  begin perform public.decide_po_line(v_l1, v_ver, 'restore', null); rep := rep || E'\nL3 stale undo: FAIL (allowed)';
  exception when others then rep := rep || E'\nL3 undo with an old version refused (someone changed it): ' || case when sqlstate='40001' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  select version into v_ver from public.po_items where id = v_l1;
  perform public.decide_po_line(v_l1, v_ver, 'restore', null);
  select status || '/' || coalesce(extra->>'discardReason','none') into t from public.po_items where id = v_l1;
  rep := rep || E'\nL4 undo brings the line back to pending: ' || case when t='pending/none' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  begin perform public.decide_po_line(v_l1, null, 'restore', null); rep := rep || E'\nL5 undo a pending line: FAIL (allowed)';
  exception when others then rep := rep || E'\nL5 undo of a line that is not discarded refused: ' || case when sqlerrm like 'BAD_STATE:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_qi, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.decide_po_line(v_l2, null, 'discuss', 'x'); rep := rep || E'\nL6 QC inspector marks a line: FAIL (allowed)';
  exception when others then rep := rep || E'\nL6 QC inspector cannot change PO lines: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.accept_po_line_checked(v_l2, null, null, 'inhouse', jsonb_build_array(jsonb_build_object('stage_id', v_stg))); rep := rep || E'\nL7 QC inspector accepts: FAIL (allowed)';
  exception when others then rep := rep || E'\nL7 QC inspector cannot accept PO lines: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  -- ── acceptance in one step (Production Manager) ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_pm, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  select version into v_ver from public.po_items where id = v_l1;
  begin perform public.accept_po_line_checked(v_l1, v_ver, 'Fresh heat wanted', 'inhouse', '[]'); rep := rep || E'\nA1 accept without stages: FAIL (allowed)';
  exception when others then rep := rep || E'\nA1 in-house without stages refused: ' || case when sqlerrm like 'NO_STAGES:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  select coalesce(extra->>'fg_override_reason','none') into t from public.po_items where id = v_l1;
  rep := rep || E'\nA2 refused acceptance left no FG override reason behind (all or nothing): ' || case when t='none' then 'PASS' else 'FAIL ('||t||')' end;
  begin perform public.accept_po_line_checked(v_l1, v_ver - 1, null, 'inhouse', jsonb_build_array(jsonb_build_object('stage_id', v_stg))); rep := rep || E'\nA3 stale accept: FAIL (allowed)';
  exception when others then rep := rep || E'\nA3 accept with an old version refused: ' || case when sqlstate='40001' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_ord := public.accept_po_line_checked(v_l1, v_ver, null, 'inhouse', jsonb_build_array(jsonb_build_object('stage_id', v_stg, 'stage_name', 'Stage 1')), 0, null, null, null, true);
  select o.status || '/' || o.process_order_id || '/' || o.express || '/' || (select count(*) from public.order_stages s where s.order_id = o.id) || '/' || i.status || '/' || i.order_id
    into t from public.orders o join public.po_items i on i.id = o.po_item_id where o.id = v_ord;
  rep := rep || E'\nA4 line accepted and its order (1 stage, express) saved together; Process Order ID = PO-line-code (BR-MFG-012): '
    || case when t = 'accepted/T-PO-21-10-T21SHAFT/true/1/accepted/' || v_ord then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  begin perform public.decide_po_line(v_l1, null, 'discard', 'late'); rep := rep || E'\nA5 discard accepted line: FAIL (allowed)';
  exception when others then rep := rep || E'\nA5 an accepted line cannot be discarded: ' || case when sqlerrm like 'BAD_STATE:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  v_ord := public.accept_po_line_checked(v_l2, null, null, 'outsourced', '[]', 0, (select id from public.suppliers order by id limit 1), '2027-01-10', 'suru');
  select o.mfg_type || '/' || o.rm_supply || '/' || (select s.type || '/' || s.expected_return from public.order_stages s where s.order_id = o.id) into t from public.orders o where o.id = v_ord;
  rep := rep || E'\nA6 outsourced acceptance: vendor stage with return date (SCN-004): ' || case when t = 'outsourced/suru/outsourced/2027-01-10' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;

  -- ── New / viewed ──
  perform public.mark_po_viewed(v_po);
  select extra->>'viewedAt' into t from public.purchase_orders where id = v_po;
  perform public.mark_po_viewed(v_po);
  rep := rep || E'\nV1 opening a PO marks it viewed once: ' || case when t is not null and t = (select extra->>'viewedAt' from public.purchase_orders where id = v_po) then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- ── a PO whose every line was discarded no longer blocks its number ──
  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  v_po3 := public.create_purchase_order(jsonb_build_object('poNo','T-PO-23','customerId','CUS-T21','dueDate','2027-01-31','lines','[{"itemCode":"T23-A","qty":1}]'::jsonb));
  perform public.decide_po_line((select id from public.po_items where po_id = v_po3), null, 'discard', 'Entered by mistake');
  v_po3 := public.create_purchase_order(jsonb_build_object('poNo','T-PO-23','customerId','CUS-T21','dueDate','2027-01-31','lines','[{"itemCode":"T23-A","qty":2}]'::jsonb));
  rep := rep || E'\nD4 PO number free again once every line of the old PO was discarded (not re-received): '
    || case when not (select is_re_received from public.purchase_orders where id = v_po3) then 'PASS' else 'FAIL' end;
  -- ── helpers are not callable directly (migration 022) ──
  begin perform public._po_line_version(v_l1, null); rep := rep || E'\nH1 signed-in user calls the line helper directly: FAIL (allowed)';
  exception when others then rep := rep || E'\nH1 the line helper cannot be called directly: ' || case when sqlstate='42501' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  begin perform public.po_duplicate_of('T-PO-21','CUS-T21'); rep := rep || E'\nH2 signed-in user calls the duplicate helper directly: FAIL (allowed)';
  exception when others then rep := rep || E'\nH2 the duplicate helper cannot be called directly: ' || case when sqlstate='42501' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';

  raise exception 'Sale Orders 2 checks (rolled back):%', rep;
end $$;
