-- Security hardening checks (17 Dec 2026, migration 026). Safe on any database: it creates its own staff.
-- Ends with RAISE EXCEPTION on purpose: every change is rolled back. Expected: every line PASS.
do $$
declare rep text := ''; a_id text; s_id text; d_id text; a uuid; s uuid; d uuid; j jsonb; t text; n int; v int; i int; h text; h2 text; tb text; bad text := '';
  v_po text; v_rmo text; v_dsp text;
begin
  -- two throw-away logins and one dispatch person, made by an Admin
  select user_id into a from public.staff where role = 'admin' and active and user_id is not null order by id limit 1;
  select id into a_id from public.staff where user_id = a;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role','authenticated')::text, true);
  s_id := public.create_staff('Check Stores', 'store', '{}', '2749');
  d_id := public.create_staff('Check Dispatch', 'dispatch', '{}', '6183');
  select user_id into s from public.staff where id = s_id; select user_id into d from public.staff where id = d_id;

  -- ── login ──
  select encrypted_password into h from auth.users where id = s;
  rep := rep || E'\nL1 the old guessable password (Suru# + PIN) no longer opens the login: ' || case when h <> extensions.crypt('Suru#2749', h) then 'PASS' else 'FAIL' end;
  select count(*) into n from auth.users u join public.staff x on x.user_id = u.id join private.staff_logins l on l.staff_id = x.id where u.encrypted_password = l.pin_hash;
  rep := rep || E'\nL2 no staff member still has a PIN as password: ' || case when n = 0 then 'PASS' else 'FAIL ('||n||')' end;
  perform set_config('request.jwt.claims', '', true);
  execute 'set local role anon';
  j := public.staff_login(s_id, '2749');
  execute 'reset role';
  select encrypted_password into h from auth.users where id = s;
  rep := rep || E'\nL3 right PIN returns the hidden password that Supabase accepts: ' || case when (j->>'ok')::boolean and h = extensions.crypt(j->>'secret', h) and length(j->>'secret') = 64 then 'PASS' else 'FAIL' end;
  execute 'set local role anon';
  for i in 1..4 loop j := public.staff_login(s_id, '000' || i); end loop;
  rep := rep || E'\nL4 four wrong PINs: refused, 1 try left, no password given: ' || case when j->>'reason' = 'wrong_pin' and j->>'left' = '1' and not j ? 'secret' then 'PASS' else 'FAIL ('||j::text||')' end;
  j := public.staff_login(s_id, '0005');
  rep := rep || E'\nL5 fifth wrong PIN locks for 15 minutes: ' || case when j->>'reason' = 'locked' and j->>'minutes' = '15' then 'PASS' else 'FAIL ('||j::text||')' end;
  j := public.staff_login(s_id, '2749');
  rep := rep || E'\nL6 while locked even the right PIN is refused: ' || case when j->>'reason' = 'locked' and not j ? 'secret' then 'PASS' else 'FAIL' end;
  j := public.staff_login(d_id, '6183');
  rep := rep || E'\nL7 a lock affects only that person: ' || case when (j->>'ok')::boolean then 'PASS' else 'FAIL' end;
  j := public.staff_login('ST-NOPE', '1234');
  rep := rep || E'\nL8 unknown staff ID looks like a wrong PIN: ' || case when j->>'reason' = 'wrong_pin' then 'PASS' else 'FAIL' end;
  execute 'reset role';
  select count(*) into n from public.activity_log where status = 'login_locked' and notes like '%' || s_id || '%';
  rep := rep || E'\nL9 the lock is written to the activity log: ' || case when n = 1 then 'PASS' else 'FAIL ('||n||')' end;
  update private.staff_logins set locked_until = now() - interval '1 minute' where staff_id = s_id;
  for i in 1..5 loop j := public.staff_login(s_id, '000' || i); end loop;
  rep := rep || E'\nL10 the next five wrong PINs lock for 30 minutes: ' || case when j->>'minutes' = '30' then 'PASS' else 'FAIL ('||j::text||')' end;
  insert into auth.sessions (id, user_id) values (gen_random_uuid(), s);
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.set_staff_pin(s_id, '5082');
  execute 'reset role';
  j := public.staff_login(s_id, '5082');
  select count(*) into n from auth.sessions where user_id = s;
  rep := rep || E'\nL11 Admin PIN reset unlocks, works at once and ends old sessions: ' || case when (j->>'ok')::boolean and n = 0 then 'PASS' else 'FAIL ('||j::text||' '||n||')' end;
  h := j->>'secret';
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.set_staff_pin(s_id, '7315', '0000'); rep := rep || E'\nL12 own PIN change with wrong current PIN: FAIL (allowed)';
  exception when others then rep := rep || E'\nL12 own PIN change needs the current PIN: ' || case when sqlerrm = 'Current PIN is incorrect' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.set_staff_pin(s_id, '7315', '5082');
  execute 'reset role';
  j := public.staff_login(s_id, '7315');
  rep := rep || E'\nL13 own PIN change works and the hidden password changes too: ' || case when (j->>'ok')::boolean and j->>'secret' <> h then 'PASS' else 'FAIL' end;
  update public.staff set active = false, version = version where id = d_id;
  j := public.staff_login(d_id, '6183');
  rep := rep || E'\nL14 a deactivated person cannot log in: ' || case when not (j->>'ok')::boolean then 'PASS' else 'FAIL' end;
  update public.staff set active = true, version = version where id = d_id;
  rep := rep || E'\nL15 nobody outside can read the PIN table: ' || case when not has_schema_privilege('anon','private','usage') and not has_schema_privilege('authenticated','private','usage') then 'PASS' else 'FAIL' end;

  -- ── direct writes ──
  foreach tb in array array['purchase_orders','po_items','orders','order_stages','rm_orders','rm_lots','rm_movements','fg_inventory','fg_batches','fg_movements','qc_inspections',
    'rejected_items','dispatches','dispatch_lines','dispatch_queues','tool_movements','tool_calibrations','activity_log','bom_entries','routings','drawings','product_process_history'] loop
    if has_any_column_privilege('authenticated', 'public.'||tb, 'insert') or has_any_column_privilege('authenticated', 'public.'||tb, 'update') or has_table_privilege('authenticated', 'public.'||tb, 'delete') then bad := bad || ' ' || tb; end if;
  end loop;
  rep := rep || E'\nW1 transaction tables cannot be written directly, not even by Admin: ' || case when bad = '' then 'PASS' else 'FAIL ('||bad||')' end;
  select string_agg(c.relname, ' ') into t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v') and has_table_privilege('authenticated', c.oid, 'truncate');
  rep := rep || E'\nW2 nobody signed in can empty a table: ' || case when t is null then 'PASS' else 'FAIL ('||t||')' end;
  rep := rep || E'\nW3 stock figures, IDs and login links are out of reach on item, tool and staff screens: ' || case when not has_column_privilege('authenticated','public.rm_stock','allocated','update')
    and not has_column_privilege('authenticated','public.rm_stock','part_no','update') and not has_column_privilege('authenticated','public.staff','user_id','update') and not has_column_privilege('authenticated','public.staff','role','update')
    and has_column_privilege('authenticated','public.rm_stock','min_qty','update') and has_column_privilege('authenticated','public.staff','active','update') then 'PASS' else 'FAIL' end;
  select string_agg(p.proname, ' ') into t from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype <> 'trigger'::regtype and not p.prosecdef
    and has_function_privilege('authenticated', p.oid, 'execute') and p.prosrc ~* '(insert into|update|delete from) public\.';
  rep := rep || E'\nW4 every callable function that writes runs with owner rights (none broken by W1): ' || case when t is null then 'PASS' else 'FAIL ('||t||')' end;
  select string_agg(p.proname, ' ') into t from pg_proc p where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'execute')
    and p.prosecdef and p.proname not in ('login_directory','login_branding','staff_login');
  rep := rep || E'\nW5 signed-out visitors can call only the three login functions: ' || case when t is null then 'PASS' else 'FAIL ('||t||')' end;

  -- ── the new functions ──
  insert into public.purchase_orders (id, po_no, customer_name, po_date, due_date, extra) values ('PO-T13','T13-1','Check Ltd',current_date,current_date+30,'{"keep":"me"}');
  insert into public.suppliers (id, name, active) values ('SUP-T13','Check Steels',true);
  insert into public.rm_orders (id, part_no, qty, status) values ('RM-T13','RM-T13-A',10,'draft'),('RM-T13B','RM-T13-A',10,'received');
  insert into public.dispatches (id, customer_name, status, extra) values ('DSP-T13','Check Ltd','draft','{"keep":"me"}'),('DSP-T13F','Check Ltd','frozen','{}');
  insert into public.dispatch_lines (dispatch_id, part_no, qty) values ('DSP-T13','T13',1);
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  n := 0;
  begin perform public.set_po_contact('PO-T13',1,'{"name":"x"}'); exception when others then if sqlerrm like 'NOT_ALLOWED:%' then n := n + 1; end if; end;
  begin perform public.attach_po_file('PO-T13','{"path":"po/x"}'); exception when others then if sqlerrm like 'NOT_ALLOWED:%' then n := n + 1; end if; end;
  begin perform public.save_dispatch_details('DSP-T13',1,'{}'); exception when others then if sqlerrm like 'NOT_ALLOWED:%' then n := n + 1; end if; end;
  begin perform public.delete_draft_dispatch('DSP-T13'); exception when others then if sqlerrm like 'NOT_ALLOWED:%' then n := n + 1; end if; end;
  rep := rep || E'\nF1 stores person refused on PO contact, PO file, dispatch edit and delete: ' || case when n = 4 then 'PASS' else 'FAIL ('||n||')' end;
  begin update public.orders set status = 'dispatched'; rep := rep || E'\nF2 order status changed directly: FAIL (allowed)';
  exception when insufficient_privilege then rep := rep || E'\nF2 changing an order status directly is refused: PASS'; end;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.set_po_contact('PO-T13', 1, '{"name":"Ms Rao","phone":"9800000000","other":"dropped"}');
  perform public.attach_po_file('PO-T13', '{"path":"po/incoming/a.pdf","name":"a.pdf"}');
  select extra->>'keep' || '/' || (extra->'contact'->>'name') || '/' || (extra->'file'->>'name') || '/' || version || '/' || ((extra->'contact') ? 'other') into t from public.purchase_orders where id = 'PO-T13';
  rep := rep || E'\nF3 PO contact and file saved, other details kept: ' || case when t = 'me/Ms Rao/a.pdf/3/false' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  begin perform public.set_po_contact('PO-T13', 1, '{"name":"old"}'); rep := rep || E'\nF4 stale save: FAIL (allowed)';
  exception when others then rep := rep || E'\nF4 saving over someone else''s change is refused: ' || case when sqlstate = '40001' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.edit_rm_order('RM-T13', 1, 'SUP-T13', 12, 80, current_date + 3);
  select supplier_name || '/' || qty || '/' || price into t from public.rm_orders where id = 'RM-T13';
  rep := rep || E'\nF5 draft RM order edited: ' || case when t = 'Check Steels/12/80' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  begin perform public.cancel_rm_order('RM-T13B', 'x'); rep := rep || E'\nF6 cancel a received RM order: FAIL (allowed)';
  exception when others then rep := rep || E'\nF6 a received RM order cannot be cancelled: ' || case when sqlerrm like 'BAD_STATE:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.cancel_rm_order('RM-T13', 'Not needed');
  begin perform public.edit_rm_order('RM-T13', 3, 'SUP-T13', 1, 1, null); rep := rep || E'\nF7 edit a cancelled RM order: FAIL (allowed)';
  exception when others then rep := rep || E'\nF7 a cancelled RM order cannot be edited: ' || case when sqlerrm like 'BAD_STATE:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.save_dispatch_details('DSP-T13', 1, '{"shipTo":"Plant 2","invoiceNo":"INV-1","invoiceDate":"2026-12-17","channel":"courier","documents":[{"name":"i.pdf"}]}');
  perform public.save_dispatch_details('DSP-T13', 2, '{"shipTo":"Plant 3","invoiceNo":"INV-1"}');
  select ship_to || '/' || (extra->>'channel') || '/' || (extra->>'keep') || '/' || jsonb_array_length(documents) || '/' || coalesce(invoice_date::text,'-') into t from public.dispatches where id = 'DSP-T13';
  rep := rep || E'\nF8 dispatch details saved; documents and channel kept when not sent: ' || case when t = 'Plant 3/courier/me/1/-' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  begin perform public.save_dispatch_details('DSP-T13F', 1, '{}'); rep := rep || E'\nF9 edit a frozen dispatch: FAIL (allowed)';
  exception when others then rep := rep || E'\nF9 a frozen dispatch is read-only: ' || case when sqlerrm like 'FROZEN:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.delete_draft_dispatch('DSP-T13');
  select count(*) into n from public.dispatch_lines where dispatch_id = 'DSP-T13';
  rep := rep || E'\nF10 draft dispatch deleted with its lines: ' || case when n = 0 and not exists (select 1 from public.dispatches where id = 'DSP-T13') then 'PASS' else 'FAIL' end;
  insert into public.rm_stock (id, part_no, name, uom, min_qty) values ('STK-T13','RM-T13-B','Check bar','kg',5);
  update public.rm_stock set min_qty = 9, version = 1 where id = 'STK-T13';
  insert into public.tools (id, name, qty, inducted_on) values ('TL-T13','Check gauge',2,current_date);
  update public.tools set qty = 3, version = 1 where id = 'TL-T13';
  update public.staff set stages = '{"Cutting"}', version = version where id = s_id;
  rep := rep || E'\nF11 RM item, tool and staff screens can still save: ' || case when (select min_qty from public.rm_stock where id='STK-T13') = 9 and (select qty from public.tools where id='TL-T13') = 3 and (select stages from public.staff where id = s_id) = '{Cutting}' then 'PASS' else 'FAIL' end;
  execute 'reset role';
  raise exception E'SECURITY HARDENING REPORT (all changes rolled back):%', rep;
end $$;
