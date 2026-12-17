-- 026 (17 Dec 2026): PIN login that cannot be guessed, and no direct writes around the business rules.
--
-- Part 1. Login. Until now the Supabase password was 'Suru#' + the 4-digit PIN, so anyone could try all 10,000 PINs straight
--   at Supabase. Now each login has a long random password nobody sees. The PIN is checked here, by staff_login(), which
--   counts wrong tries and locks the login. Staff keep their PINs: the existing PIN hashes are moved over as they are.
-- Part 2. Transaction tables can be read by staff (row rules unchanged) but written only by the business functions.
--   Master data the API edits directly keeps only the columns those screens need.
--
-- Undo of part 1, if ever needed:  update auth.users u set encrypted_password = l.pin_hash
--   from private.staff_logins l join public.staff s on s.id = l.staff_id where s.user_id = u.id;

-- ── Part 1: login ──────────────────────────────────────────────────────────────────────────────────
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table private.staff_logins (
  staff_id text primary key references public.staff(id) on delete cascade,
  pin_hash text not null,
  login_secret text not null,
  failed_count int not null default 0,
  last_failed_at timestamptz,
  locked_until timestamptz,
  last_login_at timestamptz
);
alter table private.staff_logins enable row level security;
revoke all on private.staff_logins from public, anon, authenticated;
comment on table private.staff_logins is 'PIN hash, wrong-try counter and hidden login password per staff member. Read and written only by the login functions.';

insert into private.staff_logins (staff_id, pin_hash, login_secret)
select s.id, u.encrypted_password, encode(extensions.gen_random_bytes(32), 'hex')
from public.staff s join auth.users u on u.id = s.user_id;

update auth.users u set encrypted_password = extensions.crypt(l.login_secret, extensions.gen_salt('bf')), updated_at = now()
from private.staff_logins l join public.staff s on s.id = l.staff_id
where s.user_id = u.id;

-- Internal: create or update the login for one staff row. A new PIN also changes the hidden password and clears any lock.
create or replace function public._set_login_password(p_staff_id text, p_pin text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid;
  v_email text := public._staff_login_email(p_staff_id);
  v_secret text := encode(extensions.gen_random_bytes(32), 'hex');
  v_hash text;
begin
  if p_pin is null or p_pin !~ '^[0-9]{4}$' then
    raise exception 'PIN must be exactly 4 digits';
  end if;
  v_hash := extensions.crypt(v_secret, extensions.gen_salt('bf'));
  select user_id into v_uid from public.staff where id = p_staff_id;
  if not found then
    raise exception 'Staff % not found', p_staff_id;
  end if;

  if v_uid is null then
    v_uid := gen_random_uuid();
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change,
      email_change_token_current, phone_change, phone_change_token, reauthentication_token
    ) values (
      '00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated', v_email, v_hash, now(),
      jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'staff_id', p_staff_id),
      jsonb_build_object('staff_id', p_staff_id), now(), now(),
      '', '', '', '', '', '', '', ''
    );
    insert into auth.identities (id, user_id, provider_id, identity_data, provider, created_at, updated_at)
    values (gen_random_uuid(), v_uid, v_uid::text,
            jsonb_build_object('sub', v_uid::text, 'email', v_email, 'email_verified', true, 'phone_verified', false),
            'email', now(), now());
    update public.staff set user_id = v_uid, version = version where id = p_staff_id;
  else
    update auth.users set encrypted_password = v_hash, updated_at = now() where id = v_uid;
  end if;

  insert into private.staff_logins (staff_id, pin_hash, login_secret)
  values (p_staff_id, extensions.crypt('Suru#' || p_pin, extensions.gen_salt('bf')), v_secret)
  on conflict (staff_id) do update set pin_hash = excluded.pin_hash, login_secret = excluded.login_secret,
    failed_count = 0, last_failed_at = null, locked_until = null;
end $$;
revoke all on function public._set_login_password(text, text) from public, anon, authenticated;

-- The only way to turn a PIN into a sign-in. It never raises on a wrong PIN, so the wrong-try count is always saved.
-- Every 5th wrong try in a row locks the login: 15 minutes, then 30, then 60 each time. A correct PIN, an Admin PIN reset
-- or 24 quiet hours clears the count. While locked even the right PIN is refused.
create or replace function public.staff_login(p_staff_id text, p_pin text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  l private.staff_logins%rowtype;
  v_name text; v_n int; v_min int;
begin
  select x.* into l from private.staff_logins x join public.staff s on s.id = x.staff_id
   where x.staff_id = p_staff_id and s.active for update of x;
  if not found or p_pin is null or p_pin !~ '^[0-9]{4}$' then
    return jsonb_build_object('ok', false, 'reason', 'wrong_pin');
  end if;
  if l.locked_until > now() then
    return jsonb_build_object('ok', false, 'reason', 'locked', 'minutes', ceil(extract(epoch from l.locked_until - now()) / 60)::int);
  end if;
  if l.pin_hash = extensions.crypt('Suru#' || p_pin, l.pin_hash) then
    update private.staff_logins set failed_count = 0, last_failed_at = null, locked_until = null, last_login_at = now() where staff_id = p_staff_id;
    return jsonb_build_object('ok', true, 'email', public._staff_login_email(p_staff_id), 'secret', l.login_secret);
  end if;

  v_n := case when l.last_failed_at < now() - interval '24 hours' then 1 else l.failed_count + 1 end;
  v_min := case when v_n % 5 <> 0 then null when v_n = 5 then 15 when v_n = 10 then 30 else 60 end;
  update private.staff_logins set failed_count = v_n, last_failed_at = now(),
    locked_until = case when v_min is null then null else now() + make_interval(mins => v_min) end where staff_id = p_staff_id;
  if v_min is null then
    return jsonb_build_object('ok', false, 'reason', 'wrong_pin', 'left', 5 - v_n % 5);
  end if;
  select s.name into v_name from public.staff s where s.id = p_staff_id;
  insert into public.activity_log (user_id, by_name, stage, status, notes)
  values (null, 'System', 'Login', 'login_locked', v_name || ' (' || p_staff_id || ') locked for ' || v_min || ' minutes after ' || v_n || ' wrong PINs');
  return jsonb_build_object('ok', false, 'reason', 'locked', 'minutes', v_min);
end $$;
revoke all on function public.staff_login(text, text) from public;
grant execute on function public.staff_login(text, text) to anon, authenticated;

create or replace function public.set_staff_pin(p_staff_id text, p_new_pin text, p_current_pin text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_self text;
  v_hash text;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;
  select s.id into v_self from public.staff s where s.user_id = auth.uid() and s.active;
  if v_self is null then
    raise exception 'not_staff';
  end if;
  if p_new_pin is null or p_new_pin !~ '^[0-9]{4}$' then
    raise exception 'PIN must be exactly 4 digits';
  end if;

  if v_self = p_staff_id then
    select l.pin_hash into v_hash from private.staff_logins l where l.staff_id = v_self;
    if p_current_pin is null or v_hash is null or v_hash is distinct from extensions.crypt('Suru#' || p_current_pin, v_hash) then
      raise exception 'Current PIN is incorrect';
    end if;
    perform public._set_login_password(p_staff_id, p_new_pin);
  elsif not public.can('adminhub') then
    raise exception 'Only Admin can set another person''s PIN';
  else
    perform public._set_login_password(p_staff_id, p_new_pin);
    -- an Admin reset also ends that person's open sessions (lost phone, forgotten or shared PIN)
    delete from auth.sessions where user_id = (select s.user_id from public.staff s where s.id = p_staff_id);
  end if;
end $$;
revoke all on function public.set_staff_pin(text, text, text) from public, anon;
grant execute on function public.set_staff_pin(text, text, text) to authenticated;

-- ── Part 2: the steps the API used to write straight into tables ───────────────────────────────────
create or replace function public.set_po_contact(p_po_id text, p_version int, p_contact jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.can('poinbox') then raise exception 'NOT_ALLOWED: You do not have permission to change purchase orders.'; end if;
  update public.purchase_orders set version = p_version,
    extra = coalesce(extra, '{}') || jsonb_build_object('contact', jsonb_build_object('name', coalesce(p_contact->>'name',''), 'phone', coalesce(p_contact->>'phone',''), 'email', coalesce(p_contact->>'email','')))
   where id = p_po_id;
  if not found then raise exception 'NOT_FOUND: Purchase order not found.'; end if;
end $$;

create or replace function public.attach_po_file(p_po_id text, p_file jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.can('poinbox') then raise exception 'NOT_ALLOWED: You do not have permission to change purchase orders.'; end if;
  if coalesce(p_file->>'path', '') = '' then raise exception 'INVALID: The file is missing.'; end if;
  update public.purchase_orders set extra = coalesce(extra, '{}') || jsonb_build_object('file', p_file), version = version where id = p_po_id;
  if not found then raise exception 'NOT_FOUND: Purchase order not found.'; end if;
end $$;

create or replace function public._rm_order_editor() returns boolean language sql stable security definer set search_path = '' as $$
  select public.can('procurement') or public.can('inward') or public.can('prodqueue') or public.can('qc')
$$;
revoke all on function public._rm_order_editor() from public, anon, authenticated;

create or replace function public.edit_rm_order(p_id text, p_version int, p_supplier_id text, p_qty numeric, p_price numeric, p_expected_date date)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.rm_orders%rowtype; v_sup text;
begin
  if not public._rm_order_editor() then raise exception 'NOT_ALLOWED: You do not have permission to change RM orders.'; end if;
  select * into r from public.rm_orders where id = p_id for update;
  if not found then raise exception 'NOT_FOUND: RM order not found.'; end if;
  if coalesce(r.status, 'draft') <> 'draft' then raise exception 'BAD_STATE: Only a draft RM order can be edited.'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'INVALID: Enter the quantity.'; end if;
  if p_price < 0 then raise exception 'INVALID: The price cannot be negative.'; end if;
  select s.name into v_sup from public.suppliers s where s.id = p_supplier_id;
  if not found then raise exception 'NO_SUPPLIER: Supplier not found.'; end if;
  update public.rm_orders set supplier_id = p_supplier_id, supplier_name = v_sup, qty = p_qty, price = p_price, expected_date = p_expected_date, version = p_version where id = p_id;
end $$;

create or replace function public.cancel_rm_order(p_id text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.rm_orders%rowtype;
begin
  if not public._rm_order_editor() then raise exception 'NOT_ALLOWED: You do not have permission to change RM orders.'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'INVALID: Enter the reason.'; end if;
  select * into r from public.rm_orders where id = p_id for update;
  if not found then raise exception 'NOT_FOUND: RM order not found.'; end if;
  if coalesce(r.status, 'draft') not in ('draft', 'ordered') or exists (select 1 from public.rm_lots l where l.rm_order_id = p_id) then
    raise exception 'BAD_STATE: Only a draft or ordered RM order with nothing received can be cancelled.';
  end if;
  update public.rm_orders set status = 'cancelled', extra = coalesce(extra, '{}') || jsonb_build_object('cancelReason', trim(p_reason)), version = version where id = p_id;
  perform public._log(null, 'Procurement', 'rm_order_cancelled', p_id || ': ' || trim(p_reason));
end $$;

-- p holds only what is being changed: shipTo, invoiceNo, invoiceDate, vehicleNo, transporter, lrNo always; documents and channel if sent.
create or replace function public.save_dispatch_details(p_id text, p_version int, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.dispatches%rowtype;
begin
  if not public.has_role(array['admin','dispatch']) then raise exception 'NOT_ALLOWED: You do not have permission to change dispatches.'; end if;
  select * into d from public.dispatches where id = p_id for update;
  if not found then raise exception 'NOT_FOUND: Dispatch not found.'; end if;
  if d.status not in ('draft', 'dispatched') then raise exception 'FROZEN: A frozen or cancelled dispatch is read-only.'; end if;
  update public.dispatches set ship_to = nullif(p->>'shipTo',''), invoice_no = nullif(p->>'invoiceNo',''), invoice_date = nullif(p->>'invoiceDate','')::date,
    vehicle_no = nullif(p->>'vehicleNo',''), transporter = nullif(p->>'transporter',''), lr_no = nullif(p->>'lrNo',''),
    documents = case when jsonb_typeof(p->'documents') = 'array' then p->'documents' else documents end,
    extra = case when p ? 'channel' then coalesce(extra, '{}') || jsonb_build_object('channel', p->>'channel') else extra end,
    version = p_version
   where id = p_id;
end $$;

create or replace function public.delete_draft_dispatch(p_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_status text;
begin
  if not public.has_role(array['admin','dispatch']) then raise exception 'NOT_ALLOWED: You do not have permission to delete dispatches.'; end if;
  select status into v_status from public.dispatches where id = p_id for update;
  if not found then raise exception 'NOT_FOUND: Dispatch not found.'; end if;
  if v_status <> 'draft' then raise exception 'BAD_STATE: Only a draft dispatch can be deleted; reverse a dispatched one instead.'; end if;
  delete from public.dispatches where id = p_id;
end $$;

revoke all on function public.set_po_contact(text,int,jsonb), public.attach_po_file(text,jsonb), public.edit_rm_order(text,int,text,numeric,numeric,date),
  public.cancel_rm_order(text,text), public.save_dispatch_details(text,int,jsonb), public.delete_draft_dispatch(text) from public, anon;
grant execute on function public.set_po_contact(text,int,jsonb), public.attach_po_file(text,jsonb), public.edit_rm_order(text,int,text,numeric,numeric,date),
  public.cancel_rm_order(text,text), public.save_dispatch_details(text,int,jsonb), public.delete_draft_dispatch(text) to authenticated;

-- ── Part 2: rights ─────────────────────────────────────────────────────────────────────────────────
-- Nobody signed in may empty a table, and views are read-only.
revoke truncate, trigger, references on all tables in schema public from authenticated;
revoke insert, update, delete on public.rm_lot_balance, public.rm_stock_balance, public.fg_stock_balance, public.order_progress, public.tool_balance from authenticated;

-- Written only by the business functions.
revoke insert, update, delete on
  public.purchase_orders, public.po_items, public.orders, public.order_stages, public.product_process_history,
  public.rm_orders, public.rm_lots, public.rm_movements, public.fg_inventory, public.fg_batches, public.fg_movements,
  public.qc_inspections, public.rejected_items, public.dispatches, public.dispatch_lines, public.dispatch_queues,
  public.tool_movements, public.tool_calibrations, public.activity_log, public.bom_entries, public.routings, public.drawings
from authenticated;

-- Edited on their own screens: only the columns those screens save. Stock figures, IDs and login links are out of reach.
revoke insert, update, delete on public.rm_stock, public.tools, public.staff from authenticated;
grant insert (id, part_no, name, material, grade, shape, size, size_unit, standard, hsn, uom, length_per_kg, min_qty, max_qty, location, rack, supplier, rate, needs_testing) on public.rm_stock to authenticated;
grant update (name, material, grade, shape, size, size_unit, standard, hsn, uom, length_per_kg, min_qty, max_qty, location, rack, supplier, rate, needs_testing, version) on public.rm_stock to authenticated;
grant insert (id, name, qty, inducted_on) on public.tools to authenticated;
grant update (name, qty, inducted_on, version) on public.tools to authenticated;
grant update (stages, active, version) on public.staff to authenticated;
