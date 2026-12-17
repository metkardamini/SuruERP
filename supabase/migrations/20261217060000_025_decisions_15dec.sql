-- 025 (15 Dec 2026): Damini's answers to the six open questions.
--  1. No production without a bill of material (start_production refuses NO_BOM; codes_without_bom() lets the queue grey out Start).
--  2. PO number unique per customer (po_duplicate_of now takes the customer).
--  3. Dispatch documents required to CONFIRM a dispatch (confirm_dispatch refuses NO_DOCUMENTS).
--  4. Orders waiting on RM stay in the Production queue with Start greyed out (API only; start_production already refuses WAITING_ON_RM).
--  5. Rework orders take raw material from the BOM (decide_rework leaves rm_issued false on the rework order).
--  6. Operator optional when a planner starts a stage (screen only; start_stage_checked already allows no operator).
-- Pure replaces plus one new helper; the old one-argument po_duplicate_of is dropped (only create_purchase_order used it).

create or replace function public._has_bom(p_code text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.bom_entries b where b.code_norm = public.norm_code(p_code)
                  and (jsonb_array_length(coalesce(b.materials, '[]'::jsonb)) > 0 or b.part_type = 'assembly'))
$$;

create or replace function public.codes_without_bom(p_codes text[]) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(c), '{}') from unnest(coalesce(p_codes, '{}')) c where not public._has_bom(c)
$$;

create or replace function public.po_duplicate_of(p_po_no text, p_customer_id text)
returns text language sql stable security definer set search_path = '' as $$
  select p.id from public.purchase_orders p
   where public.norm_code(p.po_no) = public.norm_code(p_po_no) and p.customer_id = p_customer_id and not p.is_re_received
     and (not exists (select 1 from public.po_items i where i.po_id = p.id)
          or exists (select 1 from public.po_items i where i.po_id = p.id and coalesce(i.status,'pending') <> 'discarded'))
   order by p.created_at limit 1
$$;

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
  -- 025 (15 Dec decision): a PO number is unique per customer, not across all customers.
  perform pg_advisory_xact_lock(hashtext('po:' || v_cust.id || ':' || public.norm_code(v_no)));
  v_dup := public.po_duplicate_of(v_no, v_cust.id);
  if v_dup is not null and v_source = 'manual' then
    perform public._refuse('DUPLICATE_PO', 'PO ' || v_no || ' already exists for ' || v_cust.name || '. If this is an updated/resent version, upload it as a PDF instead — that goes to the Re-received section for review.');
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

drop function if exists public.po_duplicate_of(text);

create or replace function public.start_production(p_order_id text, p_mode text default 'normal', p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.orders; r record; v_short boolean := false; v_sup numeric := null; v_n int := 0; v_issue numeric; v_gap numeric;
        v_linked text := null; v_drafts text[] := '{}'; v_rows jsonb := '[]'; v_first text; v_shortqty numeric; v_detail text;
begin
  if not (public.is_planner() or public.can('prodqueue')) then perform public._refuse('NOT_ALLOWED', 'Only production roles can start production.'); end if;
  p_mode := coalesce(p_mode, 'normal');
  if p_mode not in ('normal','hold','partial','override') then perform public._refuse('INVALID', 'Choose hold, start partial or override.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  perform public._assert_order_active(o);
  if o.waiting_on_rm then perform public._refuse('WAITING_ON_RM', 'Order ' || o.id || ' is waiting for raw material. Procurement must confirm the RM first (BR-MFG-016 / BR-PROC-007).'); end if;
  if o.status not in ('accepted','awaiting_rm','in_production') then perform public._refuse('BAD_STATE', 'Order ' || o.id || ' is ' || o.status || '.'); end if;
  if coalesce((o.extra->>'rm_issued')::boolean, false) then perform public._refuse('ALREADY_STARTED', 'Raw material has already been issued for this order.'); end if;
  if o.mfg_qty <= 0 then perform public._refuse('NOTHING_TO_PROCESS', 'Nothing to manufacture on this order.'); end if;
  -- 025 (15 Dec decision): production cannot be declared until the bill of material is declared.
  if not (o.part_type = 'assembly' or (o.mfg_type = 'outsourced' and o.rm_supply = 'vendor')) and not public._has_bom(o.customer_item_no) then
    perform public._refuse('NO_BOM', 'No bill of material for ' || coalesce(o.customer_item_no, o.id) || '. Production cannot start until PPC adds the BOM (Product data).'); end if;

  if not (o.part_type = 'assembly' or (o.mfg_type = 'outsourced' and o.rm_supply = 'vendor')) then
    for r in select * from public._rm_requirement(o.code_norm, o.mfg_qty) loop
      v_n := v_n + 1;
      v_sup := least(coalesce(v_sup, r.supported), r.supported);
      if r.on_hand < r.required then v_short := true; end if;
      v_rows := v_rows || to_jsonb(r);
    end loop;
  end if;
  v_sup := least(greatest(coalesce(v_sup, o.mfg_qty), 0), o.mfg_qty);

  if v_short then
    select string_agg(round(x.required - x.on_hand, 3) || ' ' || coalesce(x.unit,'') || ' of ' || x.label, ', ') into v_detail
      from jsonb_to_recordset(v_rows) as x(label text, unit text, required numeric, on_hand numeric) where x.on_hand < x.required;
    if p_mode = 'normal' then
      perform public._refuse('RM_SHORTFALL', 'Raw material supports only ' || v_sup || ' of ' || o.mfg_qty || ' (short: ' || v_detail || '). Choose Hold, Start partial or Override.'); end if;
    if p_mode = 'hold' then
      perform public._hold_order(o.id, p_reason);
      perform public._log(o.id, 'Production start', 'rm_shortfall_hold', v_detail);
      return jsonb_build_object('mode', 'hold', 'supported', v_sup, 'short', v_detail);
    end if;
    if p_mode = 'override' and coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for overriding the RM shortfall (BR-MFG-014).'); end if;
    if p_mode = 'partial' and v_sup <= 0 then perform public._refuse('NOTHING_SUPPORTED', 'Stock does not support even one piece. Choose Hold or Override.'); end if;
  elsif p_mode = 'hold' then
    perform public._refuse('INVALID', 'There is no RM shortfall; start normally or use Hold order.');
  else
    p_mode := 'normal';   -- partial / override only mean something when stock is short
  end if;

  if p_mode = 'partial' then
    v_shortqty := o.mfg_qty - v_sup;
    v_linked := public._create_linked_order(o.id, v_shortqty, 'shortfall', null, 'awaiting_rm', true);
    update public.orders set extra = extra || jsonb_build_object('waiting_on_rm_detail', v_detail) where id = v_linked;
    update public.orders set extra = extra || jsonb_build_object('rm_shortfall_detail', v_detail) where id = o.id;
    select id into v_first from public.order_stages where order_id = o.id and status = 'Pending' order by seq limit 1;
    update public.order_stages set qty_in = v_sup where id = v_first and qty_in > v_sup;
  end if;

  for r in select * from jsonb_to_recordset(v_rows) as x(rm_stock_id text, label text, unit text, per_piece numeric, required numeric, on_hand numeric) loop
    v_issue := case when p_mode = 'partial' then least(round(r.per_piece * v_sup, 3), r.on_hand) else least(r.required, r.on_hand) end;
    if v_issue > 0 then perform public._issue_fifo(r.rm_stock_id, o.id, v_issue, null, 'Production start (' || p_mode || ')'); end if;
    v_gap := case when p_mode = 'partial' then round(r.per_piece * (o.mfg_qty - v_sup), 3) else round(r.required - v_issue, 3) end;
    if v_gap > 0 and p_mode in ('partial','override') and r.on_hand < r.required then
      v_drafts := v_drafts || public._draft_rm_order(r.rm_stock_id, greatest(v_gap, r.required - r.on_hand), coalesce(v_linked, o.id), null, null,
                                                     'Auto-created: shortfall for order ' || coalesce(v_linked, o.id));
    end if;
  end loop;
  if v_linked is not null then
    update public.rm_orders set linked_order = v_linked, linked_orders = array_append(array_remove(linked_orders, o.id), v_linked)
     where linked_order = o.id and coalesce(status,'draft') in ('draft','ordered','partially_received');
  end if;
  update public.bom_entries set extra = extra || jsonb_build_object('lockedAt', now(), 'lockedBy', public._my_name(), 'lockedByOrder', o.id)
   where code_norm = o.code_norm and not (extra ? 'lockedAt');   -- BR-BOM-009
  update public.orders set prod_started = true,
         extra = extra || jsonb_build_object('rm_issued', true, 'rm_issue_mode', p_mode, 'rm_no_bom', v_n = 0 and not (part_type = 'assembly' or (mfg_type = 'outsourced' and rm_supply = 'vendor')),
                                             'rm_override_reason', case when p_mode = 'override' then p_reason end)
   where id = o.id;
  perform public._log(o.id, 'Production start',
    case when not v_short then case when v_n = 0 then 'rm_not_needed_or_no_bom' else 'rm_issued' end when p_mode = 'partial' then 'started_partial' else 'rm_shortfall_override' end,
    case when p_mode = 'partial' then 'Started ' || v_sup || ' of ' || o.mfg_qty || '; ' || (o.mfg_qty - v_sup) || ' moved to ' || v_linked || ' (waiting on RM)'
         when p_mode = 'override' and v_short then 'Committed full ' || o.mfg_qty || ': ' || p_reason
         when v_n = 0 then 'No BOM materials: record RM consumption manually' else 'RM issued FIFO' end);
  return jsonb_build_object('mode', p_mode, 'supported', v_sup, 'linked_order', v_linked, 'draft_rm_orders', to_jsonb(v_drafts));
end $$;

create or replace function public.confirm_dispatch(p_dispatch_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.dispatches; ln record; v_fg text; v_avail numeric; v_po_qty numeric; v_done numeric; o public.orders; v_res numeric;
begin
  if not public.has_role(array['admin','dispatch']) then perform public._refuse('NOT_ALLOWED', 'Only the dispatch team can confirm dispatches.'); end if;
  select * into d from public.dispatches where id = p_dispatch_id for update;
  if not found then perform public._refuse('NOT_FOUND', 'Dispatch not found.'); end if;
  if d.status <> 'draft' then perform public._refuse('BAD_STATE', 'This dispatch is already ' || d.status || '.'); end if;
  if not exists (select 1 from public.dispatch_lines where dispatch_id = d.id) then perform public._refuse('EMPTY', 'Add at least one line.'); end if;
  if coalesce(trim(d.invoice_no),'') = '' then perform public._refuse('NO_INVOICE', 'Enter the invoice number before dispatching.'); end if;
  -- 025 (15 Dec decision): dispatch documents are needed to confirm a dispatch, not only to freeze it.
  if jsonb_array_length(coalesce(d.documents, '[]'::jsonb)) = 0 then
    perform public._refuse('NO_DOCUMENTS', 'Upload the dispatch documents (invoice, delivery challan) before confirming the dispatch.'); end if;
  for ln in select * from public.dispatch_lines where dispatch_id = d.id order by created_at, id loop
    select * into o from public.orders where id = ln.order_id for update;
    if o.id is not null and o.status = 'on_hold' then perform public._assert_order_active(o); end if;
    if o.id is null or o.status not in ('ready_for_dispatch','partially_dispatched') then
      perform public._refuse('BAD_STATE', 'Order ' || coalesce(ln.order_id,'?') || ' is not ready for dispatch.'); end if;
    if ln.qty > o.qty - o.qty_dispatched then perform public._refuse('OVER_DISPATCH', 'Order ' || o.id || ' has only ' || (o.qty - o.qty_dispatched) || ' left to dispatch.'); end if;
    v_fg := public._fg_item_for(o.customer_item_no, o.description, o.unit);
    select b.on_hand into v_avail from public.fg_stock_balance b where b.fg_item_id = v_fg;
    if coalesce(v_avail,0) < ln.qty then perform public._refuse('FG_SHORT', 'Only ' || coalesce(v_avail,0) || ' in finished goods for ' || o.customer_item_no || '.'); end if;
    if ln.qty > o.fg_qty_released - o.qty_dispatched then
      perform public._refuse('NOT_RELEASED', 'Only ' || greatest(o.fg_qty_released - o.qty_dispatched, 0) || ' of order ' || o.id || ' have passed final inspection (BR-FG-007).'); end if;
    v_res := least(ln.qty, public._order_alloc(o.id));
    insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id, dispatch_id, reason) values (v_fg, ln.fg_batch_id, 'dispatch_out', -ln.qty, o.id, d.id, 'Dispatched');
    if v_res > 0 then insert into public.fg_movements (fg_item_id, fg_batch_id, type, qty, order_id, dispatch_id, reason) values (v_fg, ln.fg_batch_id, 'deallocate', -v_res, o.id, d.id, 'Dispatched'); end if;
    update public.orders set qty_dispatched = qty_dispatched + ln.qty,
           status = case when qty_dispatched + ln.qty >= qty then 'dispatched' else 'partially_dispatched' end where id = o.id;
    if o.po_item_id is not null then
      update public.po_items set qty_dispatched = qty_dispatched + ln.qty where id = o.po_item_id returning qty, qty_dispatched into v_po_qty, v_done;
      if v_done >= v_po_qty then update public.po_items set status = 'dispatched' where id = o.po_item_id; end if;
    end if;
    perform public._log(o.id, 'Dispatch', 'dispatched', ln.qty || ' on ' || d.id || ' (invoice ' || d.invoice_no || ')');
  end loop;
  update public.dispatches set status = 'dispatched', dispatched_on = coalesce(dispatched_on, public._today()) where id = d.id;
end $$;

create or replace function public.decide_rework(p_order_id text, p_qty numeric, p_action text, p_stages jsonb default '[]', p_vendor_id text default null,
                                                p_return_date date default null, p_reason text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_pending numeric; v_new text := null; v_stages jsonb;
begin
  if not (public.can('qc') or public.is_planner()) then perform public._refuse('NOT_ALLOWED', 'Only QC or PPC can decide on rework.'); end if;
  select * into o from public.orders where id = p_order_id for update;
  perform public._assert_order_active(o);
  v_pending := coalesce((o.extra->>'pending_rework')::numeric, 0);
  if coalesce(p_qty,0) <= 0 or p_qty > v_pending then perform public._refuse('QTY_MISMATCH', 'Only ' || v_pending || ' are waiting for a rework decision.'); end if;
  if p_action = 'scrap' then
    if coalesce(trim(p_reason),'') = '' then perform public._refuse('NO_REASON', 'Enter the reason for scrapping.'); end if;
    perform public._fail_disposition(o, 'Rework decision', null, p_qty, p_reason, null, null, 'scrap', false, 'In-house');
  elsif p_action = 'rework' then
    if p_vendor_id is not null then
      if p_return_date is null then perform public._refuse('NO_RETURN_DATE', 'Enter expected return date.'); end if;
      if not exists (select 1 from public.suppliers where id = p_vendor_id) then perform public._refuse('NOT_FOUND', 'Vendor not found.'); end if;
      v_stages := jsonb_build_array(jsonb_build_object('stage_name', 'Rework — ' || (select name from public.suppliers where id = p_vendor_id), 'type', 'outsourced',
                                                       'vendor_id', p_vendor_id, 'expected_return', p_return_date, 'qc_after', true));
    else
      if jsonb_array_length(coalesce(p_stages,'[]')) = 0 then perform public._refuse('NO_STAGES', 'Select the rework stages, or a vendor.'); end if;
      v_stages := p_stages;
    end if;
    v_new := public._create_linked_order(o.id, p_qty, 'rework', v_stages, 'accepted', false);
    -- 025 (15 Dec decision, BR-RWK-004): a rework order takes fresh raw material from the BOM when it starts (shortfall handled as for any order).
    update public.orders set extra = extra || jsonb_build_object('rm_issued', false) where id = v_new;
    perform public._log(o.id, 'Rework decision', 'rework_order', p_qty || ' ' || coalesce(o.unit,'') || ' to rework order ' || v_new || coalesce(' — ' || p_reason, ''));
  else
    perform public._refuse('INVALID', 'Choose rework or scrap.');
  end if;
  update public.orders set extra = extra || jsonb_build_object('pending_rework', v_pending - p_qty) where id = o.id;
  return v_new;
end $$;

revoke all on function public._has_bom(text), public.po_duplicate_of(text, text), public.codes_without_bom(text[]) from public, anon;
revoke all on function public._has_bom(text), public.po_duplicate_of(text, text) from authenticated;
grant execute on function public.codes_without_bom(text[]) to authenticated;
