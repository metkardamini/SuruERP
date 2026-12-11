-- 11 Dec 2026: Admin masters (Suppliers, Operation Master, Roles & Permissions).
-- Pure add / replace: no DROP, no data removed.
--  1. Roles & Permissions can be changed by Admin only (was: anyone with the Admin hub area ticked,
--     who could then give themselves every area).
--  2. save_supplier: vendor + bank details saved together (all or nothing); bank details only for Admin / Purchase;
--     clearing all bank fields removes the bank row; vendor code must be unique (ignoring case / spaces).
--  3. update_stage: rename / category / QC-after; a rename is carried to production staff assignments
--     (staff.stages holds stage names and decides which order stages they may work on).
--  4. reorder_stages: new order of the Operation Master in one step.

-- 1 ── Roles & Permissions: Admin only ────────────────────────────────────────────────────────────
alter policy "add" on public.role_permissions with check ((select public.has_role(array['admin'])));
alter policy "change" on public.role_permissions using ((select public.has_role(array['admin']))) with check ((select public.has_role(array['admin'])));
alter policy "remove" on public.role_permissions using ((select public.has_role(array['admin'])));

-- 2 ── Suppliers ──────────────────────────────────────────────────────────────────────────────────
-- p: {name, code, contact, phone, email, city, materials, gst, pan, msme, terms, leadDays, vendorType, active, bank, accountNo, ifsc}
-- p_id null = new vendor (ID from the server). Returns the vendor ID.
create or replace function public.save_supplier(p_id text, p_version int, p jsonb)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_id text := p_id;
  v_code text := nullif(trim(coalesce(p->>'code','')), '');
  v_name text := nullif(trim(coalesce(p->>'name','')), '');
  v_bank text := nullif(trim(coalesce(p->>'bank','')), '');
  v_acc text := nullif(trim(coalesce(p->>'accountNo','')), '');
  v_ifsc text := upper(nullif(trim(coalesce(p->>'ifsc','')), ''));
  n int;
begin
  if not public.has_role(array['admin','purchase']) then
    raise exception 'NOT_ALLOWED: Only Admin and Purchase can add or change vendors.';
  end if;
  if v_name is null then raise exception 'INVALID: Vendor name is required.'; end if;
  if v_code is null then raise exception 'INVALID: Code is required.'; end if;
  if nullif(trim(coalesce(p->>'phone','')), '') is null then raise exception 'INVALID: Phone is required.'; end if;
  if nullif(trim(coalesce(p->>'gst','')), '') is null then raise exception 'INVALID: GST is required.'; end if;
  if exists (select 1 from public.suppliers s
             where upper(regexp_replace(coalesce(s.code,''), '\s', '', 'g')) = upper(regexp_replace(v_code, '\s', '', 'g'))
               and s.id is distinct from v_id) then
    raise exception 'DUPLICATE_CODE: A vendor with code % already exists.', v_code;
  end if;

  if v_id is null then
    v_id := public._issue_id('SUP');
    insert into public.suppliers (id, code, name, contact, phone, email, city, materials, gst, pan, msme, terms, lead_days, vendor_type, active)
    values (v_id, v_code, v_name, nullif(trim(p->>'contact'),''), trim(p->>'phone'), nullif(trim(p->>'email'),''), nullif(trim(p->>'city'),''),
            nullif(trim(p->>'materials'),''), upper(trim(p->>'gst')), upper(nullif(trim(p->>'pan'),'')), nullif(trim(p->>'msme'),''),
            nullif(trim(p->>'terms'),''), (p->>'leadDays')::int, nullif(trim(p->>'vendorType'),''), coalesce((p->>'active')::boolean, true));
  else
    update public.suppliers set code = v_code, name = v_name, contact = nullif(trim(p->>'contact'),''), phone = trim(p->>'phone'),
      email = nullif(trim(p->>'email'),''), city = nullif(trim(p->>'city'),''), materials = nullif(trim(p->>'materials'),''),
      gst = upper(trim(p->>'gst')), pan = upper(nullif(trim(p->>'pan'),'')), msme = nullif(trim(p->>'msme'),''),
      terms = nullif(trim(p->>'terms'),''), lead_days = (p->>'leadDays')::int, vendor_type = nullif(trim(p->>'vendorType'),''),
      active = coalesce((p->>'active')::boolean, active), version = p_version
    where id = v_id;
    get diagnostics n = row_count;
    if n = 0 then raise exception 'NOT_FOUND: Vendor % not found.', v_id; end if;
  end if;

  if v_bank is null and v_acc is null and v_ifsc is null then
    delete from public.supplier_bank_details where supplier_id = v_id;
  else
    insert into public.supplier_bank_details as b (supplier_id, bank, account_no, ifsc) values (v_id, v_bank, v_acc, v_ifsc)
    on conflict (supplier_id) do update set bank = excluded.bank, account_no = excluded.account_no, ifsc = excluded.ifsc, version = b.version;
  end if;
  return v_id;
end $$;
revoke all on function public.save_supplier(text, int, jsonb) from public, anon;
grant execute on function public.save_supplier(text, int, jsonb) to authenticated;

-- 3 ── Operation Master: edit a stage ──────────────────────────────────────────────────────────────
create or replace function public.update_stage(p_id text, p_version int, p_name text, p_category text, p_can_qc_after boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_old text; v_new text := trim(coalesce(p_name,''));
begin
  if not public.can('productdata') then
    raise exception 'NOT_ALLOWED: You do not have permission to change stages.';
  end if;
  if v_new = '' then raise exception 'INVALID: Stage name is required.'; end if;
  select name into v_old from public.stages_master where id = p_id;
  if v_old is null then raise exception 'NOT_FOUND: Stage % not found.', p_id; end if;
  if exists (select 1 from public.stages_master where lower(trim(name)) = lower(v_new) and id <> p_id) then
    raise exception 'DUPLICATE_NAME: A stage called "%" already exists.', v_new;
  end if;
  update public.stages_master set name = v_new, category = p_category, can_qc_after = p_can_qc_after, version = p_version where id = p_id;
  if v_old <> v_new then
    -- keep production staff on the renamed stage (existing orders keep the name they were planned with)
    update public.staff set stages = array_replace(stages, v_old, v_new), version = version where v_old = any (stages);
  end if;
end $$;
revoke all on function public.update_stage(text, int, text, text, boolean) from public, anon;
grant execute on function public.update_stage(text, int, text, text, boolean) to authenticated;

-- 4 ── Operation Master: new order ────────────────────────────────────────────────────────────────
create or replace function public.reorder_stages(p_ids text[])
returns void language plpgsql security definer set search_path = '' as $$
declare n_all int; n_given int;
begin
  if not public.can('productdata') then
    raise exception 'NOT_ALLOWED: You do not have permission to change stages.';
  end if;
  select count(*) into n_all from public.stages_master;
  select count(distinct x) into n_given from unnest(p_ids) x where x in (select id from public.stages_master);
  if n_given <> n_all or cardinality(p_ids) <> n_all then
    raise exception 'INVALID: The stage list changed while you were reordering. Reload and try again.';
  end if;
  update public.stages_master s set sort_order = o.ord, version = s.version
  from unnest(p_ids) with ordinality as o(id, ord) where s.id = o.id and s.sort_order is distinct from o.ord;
end $$;
revoke all on function public.reorder_stages(text[]) from public, anon;
grant execute on function public.reorder_stages(text[]) to authenticated;
