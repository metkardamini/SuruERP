-- 11 Dec 2026: BR-PROC-004 "Vendor creation is Admin-only" (test case TC-PROC-003: Procurement adding a vendor is blocked).
-- Purchase may still edit existing vendors and keep their bank details. Pure add / replace: no DROP.
alter policy "add" on public.suppliers with check ((select public.has_role(array['admin'])));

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
    raise exception 'NOT_ALLOWED: Only Admin and Purchase can change vendors.';
  end if;
  if v_id is null and not public.has_role(array['admin']) then
    raise exception 'NOT_ALLOWED: Only Admin can add a new vendor.';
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
