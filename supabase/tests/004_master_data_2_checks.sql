-- Master data 2 checks (8 Dec 2026): reserved IDs, Product Code uniqueness, BOM, routing versions,
-- product permissions and file storage. Run in the Supabase SQL editor. Needs the demo logins.
-- Ends with RAISE EXCEPTION on purpose: every change is rolled back. Expected: 10 lines, all PASS.
do $$
declare rep text := ''; u_admin uuid; u_st uuid; ids text[]; n int;
begin
  select user_id into u_admin from public.staff where id='ST-001';
  select user_id into u_st from public.staff where id='ST-003';

  perform set_config('request.jwt.claims', json_build_object('sub', u_admin, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  ids := public.reserve_ids('PT', 20);
  rep := rep || E'\nR1 reserve 20 product IDs: ' || ids[1] || '..' || ids[20] || case when ids[1]='PT-0004' and ids[20]='PT-0023' and array_length(ids,1)=20 then ' PASS' else ' FAIL' end;
  ids := public.reserve_ids('PT', 5);
  rep := rep || E'\nR2 next block continues, no overlap: ' || ids[1] || case when ids[1]='PT-0024' then ' PASS' else ' FAIL' end;
  insert into public.products (id, part_no, name, extra) values ('PT-0004','demoprd004','Demo Product 4','{"drawing":{"fileName":"d.pdf","path":"products/PT-0004/d.pdf"}}');
  begin
    insert into public.products (id, part_no, name) values ('PT-0005','DEMO_PRD 004','Dup');
    rep := rep || E'\nR3 duplicate Product Code: FAIL (accepted)';
  exception when unique_violation then rep := rep || E'\nR3 duplicate Product Code (other spelling) refused: PASS'; end;
  insert into public.bom_entries (id, part_no, name, wastage_pct, materials, extra) values ('BOM-001','demoprd004','Demo Product 4',5,'[{"qtyPerPiece":0.4}]','{"finishedSpec":{"weight":"1.25"}}');
  insert into public.routings (id, product_code, route_version, stages) values ('RTG-0001','demoprd004',1,'[{"stageId":"STG-002"}]');
  begin
    insert into public.routings (id, product_code, route_version) values ('RTG-0002','DEMO-PRD-004',1);
    rep := rep || E'\nR4 second routing version 1 for same product: FAIL (accepted)';
  exception when unique_violation then rep := rep || E'\nR4 two routings can''t share a version for one product: PASS'; end;
  insert into storage.objects (bucket_id, name, owner) values ('erp-files','products/PT-0004/d.pdf', u_admin);
  rep := rep || E'\nR5 staff can store a file in erp-files: PASS';
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', u_st, 'role','authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.products;
  rep := rep || E'\nR6 production staff can read products (' || n || ')' || case when n=4 then ': PASS' else ': FAIL' end;
  update public.products set name='Hacked' where id='PT-0004';
  get diagnostics n = row_count;
  rep := rep || E'\nR7 production staff product edit changed ' || n || ' rows' || case when n=0 then ': PASS' else ': FAIL' end;
  select count(*) into n from storage.objects where bucket_id='erp-files' and name='products/PT-0004/d.pdf';
  rep := rep || E'\nR8 production staff can open the stored drawing: ' || case when n=1 then 'PASS' else 'FAIL' end;
  execute 'reset role';

  perform set_config('request.jwt.claims', '', true);
  execute 'set local role anon';
  select count(*) into n from storage.objects where bucket_id='erp-files';
  rep := rep || E'\nR9 logged-out visitor sees ' || n || ' stored files' || case when n=0 then ': PASS' else ': FAIL' end;
  begin
    perform public.reserve_ids('PT', 5);
    rep := rep || E'\nR10 logged-out reserve IDs: FAIL (allowed)';
  exception when others then rep := rep || E'\nR10 logged-out visitor cannot reserve IDs: PASS'; end;
  execute 'reset role';

  raise exception 'MASTER DATA 2 TEST REPORT (all changes rolled back):%', rep;
end $$;
