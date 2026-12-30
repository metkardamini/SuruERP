-- PO email checks (30 Dec 2026, migration 027). Safe on any database: it makes its own staff, mailbox login and PO.
-- Ends with RAISE EXCEPTION on purpose: every change is rolled back. Expected: every line PASS.
do $$
declare rep text := ''; a uuid; s uuid; s_id text; mb uuid; j jsonb; n int; t text; h text; v_po text; e1 text; e2 text;
  secret text := repeat('k', 40);
begin
  select user_id into a from public.staff where role = 'admin' and active and user_id is not null order by id limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role','authenticated')::text, true);
  s_id := public.create_staff('Check Shopfloor', 'staff', '{}', '2749');
  select user_id into s from public.staff where id = s_id;

  -- ── connecting ──
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.connect_mailbox(secret); rep := rep || E'\nC1 shop-floor staff connected the mailbox: FAIL (allowed)';
  exception when others then rep := rep || E'\nC1 only Admin can connect the mailbox: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.connect_mailbox('short'); rep := rep || E'\nC2 short password accepted: FAIL';
  exception when others then rep := rep || E'\nC2 a short mailbox password is refused: ' || case when sqlerrm like 'INVALID:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  j := public.connect_mailbox(secret);
  execute 'reset role';
  select user_id into mb from private.mailbox;
  select encrypted_password into h from auth.users where id = mb;
  rep := rep || E'\nC3 Admin connects: a mailbox login exists with the server''s password: ' || case when (j->>'connected')::boolean and h = extensions.crypt(secret, h) then 'PASS' else 'FAIL' end;
  rep := rep || E'\nC4 the mailbox login is not a staff member (no PIN login, not on the login list): ' || case when not exists (select 1 from public.staff where user_id = mb)
    and not exists (select 1 from public.login_directory() d where d.id is null) then 'PASS' else 'FAIL' end;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.connect_mailbox(repeat('z', 40));
  execute 'reset role';
  select encrypted_password into h from auth.users where id = mb;
  select count(*) into n from private.mailbox;
  rep := rep || E'\nC5 connecting again changes the password, keeps one mailbox login: ' || case when n = 1 and h = extensions.crypt(repeat('z', 40), h) and (select user_id from private.mailbox) = mb then 'PASS' else 'FAIL' end;

  -- ── what the mailbox login can and cannot do ──
  perform set_config('request.jwt.claims', json_build_object('sub', mb, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  n := public.email_intake_record('<m1@cust.in>', 'Buyer@Cust.in', 'Ms Buyer', 'PO 4500 attached', now(), 'Please find PO',
    '[{"docType":"purchase_order","status":"to_check","file":{"path":"po/email/a.pdf","name":"a.pdf"},"otherFiles":[{"path":"po/email/d.dwg","name":"d.dwg"}],"read":{"poNumber":"4500"}},
      {"docType":"delivery_challan","status":"needs_attention","file":{"path":"po/email/c.pdf","name":"c.pdf"},"problem":"Delivery challan, not a PO"}]');
  rep := rep || E'\nM1 one email with a PO and a challan makes two rows: ' || case when n = 2 then 'PASS' else 'FAIL ('||n||')' end;
  n := public.email_intake_record('<m1@cust.in>', 'buyer@cust.in', '', 'again', now(), '', '[{"docType":"purchase_order","status":"to_check"}]');
  rep := rep || E'\nM2 the same email is never recorded twice: ' || case when n = 0 and (select count(*) from public.email_intake where message_id = '<m1@cust.in>') = 2 then 'PASS' else 'FAIL' end;
  rep := rep || E'\nM3 the mailbox login knows what it has recorded: ' || case when public.email_intake_known('<m1@cust.in>') and not public.email_intake_known('<m2@x>') then 'PASS' else 'FAIL' end;
  perform public.mailbox_heartbeat(false, 'IMAP login failed', 0);
  n := 0;
  begin perform 1 from public.customers limit 1; if found then n := n + 1; end if; exception when others then null; end;
  begin perform 1 from public.purchase_orders limit 1; if found then n := n + 1; end if; exception when others then null; end;
  begin perform public.create_purchase_order('{"poNo":"X","customerId":"X","dueDate":"2027-01-01","lines":[]}'); n := n + 1; exception when others then null; end;
  begin perform public.email_intake_discard((select id from public.email_intake where part = 1 and message_id = '<m1@cust.in>'), 'x'); n := n + 1; exception when others then null; end;
  rep := rep || E'\nM4 the mailbox login cannot read customers or POs, create a PO or discard: ' || case when n = 0 then 'PASS' else 'FAIL ('||n||')' end;
  begin insert into storage.objects (bucket_id, name) values ('erp-files', 'drawing/x/secret.pdf'); rep := rep || E'\nM5 mailbox wrote outside po/email: FAIL';
  exception when others then rep := rep || E'\nM5 the mailbox login can add files only under po/email/: PASS'; end;
  insert into storage.objects (bucket_id, name) values ('erp-files', 'po/email/ok.pdf');
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  begin n := public.email_intake_record('<m3@x>', 'x@x', '', '', now(), '', '[]'); rep := rep || E'\nM6 staff recorded an email: FAIL';
  exception when others then rep := rep || E'\nM6 nobody but the mailbox login can record emails: ' || case when sqlerrm like 'NOT_ALLOWED:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  select count(*) into n from public.email_intake;
  rep := rep || E'\nM7 staff without the PO inbox see no emailed documents and no mailbox status: ' || case when n = 0 and public.mailbox_status() is null then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- ── people handling it ──
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  j := public.mailbox_status();
  rep := rep || E'\nP1 the PO inbox sees the mailbox status and its last error: ' || case when (j->>'connected')::boolean and j->>'lastError' = 'IMAP login failed' then 'PASS' else 'FAIL ('||j::text||')' end;
  select id into e1 from public.email_intake where message_id = '<m1@cust.in>' and part = 1;
  select id into e2 from public.email_intake where message_id = '<m1@cust.in>' and part = 2;
  begin update public.email_intake set status = 'added' where id = e1; rep := rep || E'\nP2 status changed directly: FAIL';
  exception when insufficient_privilege then rep := rep || E'\nP2 nobody can change an emailed document directly: PASS'; end;
  begin perform public.email_intake_discard(e2, ' '); rep := rep || E'\nP3 discard without reason: FAIL';
  exception when others then rep := rep || E'\nP3 discarding needs a reason: ' || case when sqlerrm like 'INVALID:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  perform public.email_intake_discard(e2, 'Delivery challan, not needed here');
  select status || '/' || discard_reason into t from public.email_intake where id = e2;
  rep := rep || E'\nP4 a person discards the challan with a reason: ' || case when t = 'discarded/Delivery challan, not needed here' then 'PASS' else 'FAIL ('||coalesce(t,'null')||')' end;
  begin perform public.email_intake_discard(e2, 'again'); rep := rep || E'\nP5 discarded twice: FAIL';
  exception when others then rep := rep || E'\nP5 a handled document cannot be handled again: ' || case when sqlerrm like 'BAD_STATE:%' then 'PASS' else 'FAIL ('||sqlerrm||')' end; end;
  execute 'reset role';
  insert into public.customers (id, name) values ('CUS-T14', 'Check Customer');
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  v_po := public.create_purchase_order(jsonb_build_object('poNo', 'T14-4500', 'customerId', 'CUS-T14', 'dueDate', current_date + 30, 'source', 'uploaded',
    'lines', jsonb_build_array(jsonb_build_object('itemCode', 'T14-A', 'description', 'Check part', 'qty', 3))));
  perform public.email_intake_mark_added(e1, v_po);
  execute 'reset role';
  select status || '/' || po_id into t from public.email_intake where id = e1;
  select extra->'email'->>'from' || '/' || jsonb_array_length(extra->'email'->'otherFiles') into h from public.purchase_orders where id = v_po;
  rep := rep || E'\nP6 the PO saved from the email is linked, with the sender and the drawing kept on the PO: ' || case when t = 'added/' || v_po and h = 'buyer@cust.in/1' then 'PASS' else 'FAIL ('||coalesce(t,'null')||' '||coalesce(h,'null')||')' end;
  select count(*) into n from public.activity_log where status in ('mailbox_connected', 'email_discarded');
  rep := rep || E'\nP7 connecting and discarding are written to the activity log: ' || case when n >= 3 then 'PASS' else 'FAIL ('||n||')' end;
  raise exception E'PO EMAIL REPORT (all changes rolled back):%', rep;
end $$;
