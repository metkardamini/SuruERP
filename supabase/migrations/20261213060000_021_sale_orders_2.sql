-- 021 Sale Orders second pass (13 Dec 2026): the PO inbox steps that change several rows together, as all-or-nothing
-- database functions. Add / replace only: no DROP anywhere (an approval-free migration).
--
--  create_purchase_order(p)                       a PO and all its lines together; duplicate PO numbers refused (BR-PO-001/003)
--  po_duplicate_of(po_no)                         the existing PO a number clashes with (same rule as the original checkPODuplicate)
--  decide_po_line(line, version, action, text)    discuss / discard / restore a line, refused if someone changed it meanwhile
--  accept_po_line_checked(line, version, fg override reason, ...accept_po_line args)
--                                                 FG override reason + acceptance in one step (accept_po_line does the work)
--  mark_po_viewed(po)                             first opening of a PO: its pending lines stop showing as "New"
--
-- Duplicate rule (BR-PO-001 / BR-PO-003, original ERP checkPODuplicate): a PO number is compared by its key
-- (norm_code: capitals, spaces, dashes and leading zeros ignored) against every PO that is not itself a re-received copy,
-- for every customer. A PO whose every line was discarded does not count. Manual entry of a duplicate is refused; a
-- copy that arrives as an upload (source 'uploaded', the PDF reading due on 19 Dec) is kept as "re-received" and
-- linked to the earlier PO for the line-by-line comparison (BR-PO-004..006, BR-PO-018/019).

-- ── helpers ────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.po_duplicate_of(p_po_no text)
returns text language sql stable security definer set search_path = '' as $$
  select p.id from public.purchase_orders p
   where public.norm_code(p.po_no) = public.norm_code(p_po_no) and not p.is_re_received
     and (not exists (select 1 from public.po_items i where i.po_id = p.id)
          or exists (select 1 from public.po_items i where i.po_id = p.id and coalesce(i.status,'pending') <> 'discarded'))
   order by p.created_at limit 1
$$;

create or replace function public._po_line_version(p_po_item_id text, p_version int) returns public.po_items
language plpgsql security definer set search_path = '' as $$
declare it public.po_items;
begin
  select * into it from public.po_items where id = p_po_item_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'PO line not found.'); end if;
  if p_version is not null and it.version <> p_version then
    raise exception 'stale_row: po_items % was changed by someone else - reload and try again', it.id using errcode = '40001';
  end if;
  return it;
end $$;

-- ── create a PO with its lines ─────────────────────────────────────────────────────────────────────
-- p: {"poNo","customerId","poDate","dueDate","plantNo","contact":{"name","phone","email"},"source":"manual|uploaded",
--     "lines":[{"lineNo","itemCode","description","material","qty","unit","price","deliveryDate","drawingRef","partialDispatch"}]}
create or replace function public.create_purchase_order(p jsonb)
returns text language plpgsql security definer set search_path = '' as $$
declare v_po text; v_no text := trim(coalesce(p->>'poNo','')); v_cust public.customers; v_dup text; v_source text := coalesce(nullif(p->>'source',''),'manual');
        v_po_date date; v_due date; l jsonb; n int := 0; v_ln int; v_missing text := ''; v_lnos int[] := '{}'; v_codes text[] := '{}';
        v_qty numeric; v_price numeric; v_contact jsonb := p->'contact';
begin
  if not public.can('poinbox') then perform public._refuse('NOT_ALLOWED', 'Only Sale Order roles (Admin, PPC, Production Manager) can add POs.'); end if;
  if v_source not in ('manual','uploaded') then perform public._refuse('INVALID', 'Unknown PO source.'); end if;
  if v_no = '' or coalesce(p->>'customerId','') = '' or coalesce(p->>'dueDate','') = '' then
    perform public._refuse('INVALID', 'Select customer, enter PO number and due date.'); end if;
  select * into v_cust from public.customers where id = p->>'customerId';
  if not found then perform public._refuse('INVALID', 'Customer not found.'); end if;
  if not v_cust.active then perform public._refuse('INVALID', v_cust.name || ' is inactive — activate the customer first.'); end if;
  v_po_date := coalesce(nullif(p->>'poDate','')::date, current_date);
  v_due := (p->>'dueDate')::date;
  if v_due < v_po_date then perform public._refuse('INVALID', 'Due date cannot be before the PO date.'); end if;
  if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') = 0 then perform public._refuse('INVALID', 'Add at least one line item.'); end if;

  -- One PO number at a time, so two people entering the same PO together cannot both get through.
  perform pg_advisory_xact_lock(hashtext('po:' || public.norm_code(v_no)));
  v_dup := public.po_duplicate_of(v_no);
  if v_dup is not null and v_source = 'manual' then
    perform public._refuse('DUPLICATE_PO', 'PO ' || v_no || ' already exists in the system. If this is an updated/resent version, upload it as a PDF instead — that goes to the Re-received section for review.');
  end if;

  -- Lines: item code required on every line (original message lists the line numbers), quantity above 0, no code twice.
  for l in select * from jsonb_array_elements(p->'lines') loop
    n := n + 1;
    v_ln := coalesce(nullif(trim(l->>'lineNo'),'')::int, n * 10);
    if coalesce(trim(l->>'itemCode'),'') = '' then v_missing := v_missing || case when v_missing = '' then '' else ', ' end || v_ln; end if;
  end loop;
  if v_missing <> '' then
    perform public._refuse('INVALID', 'Item code is required for line item' || case when v_missing like '%,%' then 's' else '' end || ': ' || v_missing || '.'); end if;
  n := 0;
  for l in select * from jsonb_array_elements(p->'lines') loop
    n := n + 1;
    v_ln := coalesce(nullif(trim(l->>'lineNo'),'')::int, n * 10);
    v_qty := nullif(l->>'qty','')::numeric;
    if v_ln <= 0 then perform public._refuse('INVALID', 'Line number must be a whole number above 0.'); end if;
    if v_ln = any(v_lnos) then perform public._refuse('INVALID', 'Line number ' || v_ln || ' is used twice on this PO.'); end if;
    if coalesce(v_qty,0) <= 0 then perform public._refuse('INVALID', 'Quantity must be more than 0 for line item ' || v_ln || '.'); end if;
    if public.norm_code(l->>'itemCode') = any(v_codes) then
      perform public._refuse('INVALID', 'Item ' || trim(l->>'itemCode') || ' appears twice on this PO — combine the quantities into one line.'); end if;
    v_lnos := v_lnos || v_ln; v_codes := v_codes || public.norm_code(l->>'itemCode');
  end loop;

  v_po := public.next_id('PO');
  insert into public.purchase_orders (id, po_no, customer_id, customer_name, po_date, due_date, plant_no, source, status, is_re_received, re_received_from_id, extra)
  values (v_po, v_no, v_cust.id, v_cust.name, v_po_date, v_due, nullif(trim(coalesce(p->>'plantNo','')),''), v_source, 'open', v_dup is not null, v_dup,
          jsonb_build_object('contact', case when coalesce(v_contact->>'name','') <> '' or coalesce(v_contact->>'phone','') <> '' or coalesce(v_contact->>'email','') <> ''
                                             then jsonb_build_object('name', coalesce(v_contact->>'name',''), 'phone', coalesce(v_contact->>'phone',''), 'email', coalesce(v_contact->>'email','')) end));
  n := 0;
  for l in select * from jsonb_array_elements(p->'lines') loop
    n := n + 1;
    v_qty := (l->>'qty')::numeric;
    v_price := nullif(l->>'price','')::numeric;
    insert into public.po_items (id, po_id, line_no, item_code, description, material, qty, unit, value, delivery_date, status, extra)
    values (public.next_id('POI'), v_po, coalesce(nullif(trim(l->>'lineNo'),'')::int, n * 10), trim(l->>'itemCode'), nullif(trim(coalesce(l->>'description','')),''),
            nullif(trim(coalesce(l->>'material','')),''), v_qty, coalesce(nullif(trim(coalesce(l->>'unit','')),''),'Nos'),
            case when v_price is null then null else round(v_price * v_qty, 2) end, coalesce(nullif(l->>'deliveryDate','')::date, v_due), 'pending',
            jsonb_build_object('price', coalesce(v_price,0), 'drawingRef', coalesce(trim(l->>'drawingRef'),''), 'partialDispatch', coalesce((l->>'partialDispatch')::boolean,false)));
  end loop;
  perform public._log(null, 'PO inbox', case when v_dup is null then 'po_added' else 'po_re_received' end,
                      'PO ' || v_no || ' — ' || v_cust.name || ', ' || n || ' line' || case when n = 1 then '' else 's' end || case when v_dup is null then '' else ' (re-received, earlier copy ' || v_dup || ')' end);
  return v_po;
end $$;

-- ── line decisions with the version the user loaded ───────────────────────────────────────────────
create or replace function public.decide_po_line(p_po_item_id text, p_version int, p_action text, p_text text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.can('poinbox') then perform public._refuse('NOT_ALLOWED', 'Only Sale Order roles can change PO lines.'); end if;
  if p_action not in ('discuss','discard','restore') then perform public._refuse('INVALID', 'Unknown PO line action.'); end if;
  if p_action = 'discard' and coalesce(trim(p_text),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for discarding.'); end if;
  perform public._po_line_version(p_po_item_id, p_version);
  if p_action = 'discuss' then perform public.discuss_po_line(p_po_item_id, p_text);
  elsif p_action = 'discard' then perform public.discard_po_line(p_po_item_id, trim(p_text));
  else perform public.restore_po_line(p_po_item_id); end if;
end $$;

-- ── acceptance: FG override reason + accept_po_line, together ────────────────────────────────────
create or replace function public.accept_po_line_checked(
  p_po_item_id text, p_version int, p_fg_override_reason text, p_type text, p_stages jsonb default '[]', p_fg_qty numeric default 0,
  p_vendor_id text default null, p_return_date date default null, p_rm_supply text default null,
  p_express boolean default false, p_components jsonb default '[]', p_criteria jsonb default '{}')
returns text language plpgsql security definer set search_path = '' as $$
begin
  if not public.can('poinbox') then perform public._refuse('NOT_ALLOWED', 'Only Sale Order roles (Admin, PPC, Production Manager) can accept PO lines.'); end if;
  perform public._po_line_version(p_po_item_id, p_version);
  if coalesce(trim(p_fg_override_reason),'') <> '' then perform public.set_fg_override(p_po_item_id, trim(p_fg_override_reason)); end if;
  return public.accept_po_line(p_po_item_id, p_type, p_stages, p_fg_qty, p_vendor_id, p_return_date, p_rm_supply, p_express, p_components, p_criteria);
end $$;

-- ── first opening of a PO ──────────────────────────────────────────────────────────────────────────
create or replace function public.mark_po_viewed(p_po_id text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.can('poinbox') then perform public._refuse('NOT_ALLOWED', 'Only Sale Order roles can open POs.'); end if;
  update public.purchase_orders set extra = extra || jsonb_build_object('viewedAt', now(), 'viewedBy', public._my_name())
   where id = p_po_id and not (extra ? 'viewedAt');
end $$;

revoke all on function public.po_duplicate_of(text), public._po_line_version(text, int), public.create_purchase_order(jsonb),
  public.decide_po_line(text, int, text, text), public.accept_po_line_checked(text, int, text, text, jsonb, numeric, text, date, text, boolean, jsonb, jsonb),
  public.mark_po_viewed(text) from public, anon;
grant execute on function public.po_duplicate_of(text), public.create_purchase_order(jsonb), public.decide_po_line(text, int, text, text),
  public.accept_po_line_checked(text, int, text, text, jsonb, numeric, text, date, text, boolean, jsonb, jsonb), public.mark_po_viewed(text) to authenticated;

-- Existing POs entered before 13 Dec count as already opened (only POs added from now on show "New").
update public.purchase_orders set extra = extra || jsonb_build_object('viewedAt', created_at, 'viewedBy', 'before 13 Dec') where not (extra ? 'viewedAt');
