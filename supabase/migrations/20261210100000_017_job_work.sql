-- 017 (10 Dec): Job work procurement — outsourced stages as vendor jobs for the Purchase team.
-- Data lives on the outsourced order stage (order_stages.extra->'jw'), so production, QC and dispatch keep
-- one source of truth. Purchase cannot read order_stages directly (RLS), so these two functions give
-- procurement exactly the job-work view and actions:
--   job_work_list()                         every outsourced stage with its order, vendor, BOM materials and job-work record
--   job_work_update(stage, action, data)    rate | po | sent | ack | challan | invoice
-- Flow (as the HTML ERP): Rate pending → PO ready → PO generated (not sent) → Sent → Acknowledged → at vendor
-- (send_outsourced) → returned (receive_outsourced) → QC. Vendor invoice can be recorded any time after the PO.

create or replace function public.job_work_list()
returns setof jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.can('procurement') or public.is_planner()) then
    perform public._refuse('NOT_ALLOWED', 'You cannot see job work (it shows vendor rates).');
  end if;
  return query
  select jsonb_build_object(
    'stageId', s.id, 'orderId', o.id, 'poNo', o.po_no, 'customer', o.customer, 'itemCode', o.customer_item_no, 'description', o.description,
    'qty', coalesce(nullif(s.qty_in, 0), o.mfg_qty, o.qty), 'unit', coalesce(o.unit, 'Nos'), 'batchId', o.batch_id, 'rmSupply', o.rm_supply,
    'orderStatus', o.status, 'stageName', s.stage_name, 'seq', s.seq, 'status', s.status, 'qcStatus', s.qc_status,
    'vendorId', s.vendor_id, 'vendorName', coalesce(sup.name, s.vendor_name), 'vendorEmail', sup.email, 'vendorGst', sup.gst,
    'sentOn', s.sent_on, 'expectedReturn', s.expected_return, 'returnedOn', s.returned_on, 'challanNo', s.challan_no, 'returnChallanNo', s.return_challan_no,
    'qtyGood', s.qty_good, 'qtyRejected', s.qty_rejected, 'jw', coalesce(s.extra->'jw', '{}'::jsonb), 'version', s.version,
    'hsn', p.hsn, 'materials', coalesce(b.materials, '[]'::jsonb), 'wastagePct', coalesce(b.wastage_pct, 0))
  from public.order_stages s
  join public.orders o on o.id = s.order_id
  left join public.suppliers sup on sup.id = s.vendor_id
  left join public.products p on p.code_norm = o.code_norm
  left join lateral (select be.materials, be.wastage_pct from public.bom_entries be where be.code_norm = o.code_norm order by be.updated_at desc limit 1) b on true
  where s.type = 'outsourced' and o.status <> 'cancelled'
  order by s.created_at desc;
end $$;

create or replace function public.job_work_update(p_stage_id text, p_action text, p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s public.order_stages; o public.orders; jw jsonb; v_sup public.suppliers; v_rate numeric; v_type text; v_qty numeric; v_no text;
begin
  if not (public.can('procurement') or public.is_planner()) then perform public._refuse('NOT_ALLOWED', 'Only Purchase, PPC or Admin can manage job work.'); end if;
  select * into s from public.order_stages where id = p_stage_id for update;
  if not found or s.type <> 'outsourced' then perform public._refuse('NOT_FOUND', 'Job work stage not found.'); end if;
  select * into o from public.orders where id = s.order_id;
  if o.status = 'cancelled' then perform public._refuse('BAD_STATE', 'This order is cancelled.'); end if;
  jw := coalesce(s.extra->'jw', '{}'::jsonb);
  v_qty := coalesce(nullif(s.qty_in, 0), o.mfg_qty, o.qty);
  p_data := coalesce(p_data, '{}'::jsonb);

  if p_action = 'rate' then
    v_rate := nullif(p_data->>'rate', '')::numeric; v_type := coalesce(p_data->>'rateType', '');
    if v_type not in ('per_piece', 'lump') then perform public._refuse('INVALID', 'Choose per piece or lump sum.'); end if;
    if coalesce(v_rate, 0) <= 0 then perform public._refuse('INVALID', 'Enter a rate above 0.'); end if;
    if coalesce(p_data->>'vendorId', '') <> '' and p_data->>'vendorId' is distinct from s.vendor_id then
      if s.sent_on is not null then perform public._refuse('BAD_STATE', 'Material is already at the vendor — the vendor cannot change now.'); end if;
      select * into v_sup from public.suppliers where id = p_data->>'vendorId';
      if not found then perform public._refuse('NOT_FOUND', 'Vendor not found.'); end if;
      update public.order_stages set vendor_id = v_sup.id, vendor_name = v_sup.name where id = s.id;
    end if;
    jw := jw || jsonb_build_object('rate', v_rate, 'rateType', v_type, 'amount', case when v_type = 'lump' then v_rate else round(v_rate * v_qty, 2) end,
                                   'rateAt', now(), 'rateBy', public._my_name());
    -- a new rate needs a fresh PO (as the HTML ERP)
    if jw ? 'poNo' then jw := jw || jsonb_build_object('poStatus', 'generated', 'poRevised', true) - 'sentAt' - 'ackAt'; end if;
  elsif p_action = 'po' then
    if not (jw ? 'rate') then perform public._refuse('NO_RATE', 'Set the job work rate first.'); end if;
    if not (jw ? 'poNo') then
      v_no := public.next_id('JWPO');
      jw := jw || jsonb_build_object('poNo', v_no, 'poDate', current_date);
    end if;
    jw := jw || jsonb_build_object('poStatus', 'generated') - 'poRevised';
  elsif p_action = 'sent' then
    if not (jw ? 'poNo') then perform public._refuse('NO_PO', 'Generate the job work PO first.'); end if;
    jw := jw || jsonb_build_object('poStatus', 'sent', 'sentAt', now(), 'sentTo', nullif(p_data->>'sentTo', ''), 'sentBy', public._my_name());
  elsif p_action = 'ack' then
    if not (jw ? 'sentAt') then perform public._refuse('BAD_STATE', 'Send the PO to the vendor first.'); end if;
    jw := jw || jsonb_build_object('poStatus', 'acknowledged', 'ackAt', now());
  elsif p_action = 'challan' then
    if not (jw ? 'challanNo') then jw := jw || jsonb_build_object('challanNo', public.next_id('JWC'), 'challanDate', current_date); end if;
  elsif p_action = 'invoice' then
    if not (jw ? 'poNo') then perform public._refuse('NO_PO', 'Generate the job work PO before recording the invoice.'); end if;
    if coalesce(trim(p_data->>'no'), '') = '' then perform public._refuse('INVALID', 'Enter the invoice number.'); end if;
    jw := jw || jsonb_build_object('invoice', jsonb_build_object('no', trim(p_data->>'no'), 'date', nullif(p_data->>'date', ''),
                'amount', nullif(p_data->>'amount', '')::numeric, 'file', p_data->'file', 'recordedAt', now(), 'recordedBy', public._my_name()));
  else
    perform public._refuse('INVALID', 'Unknown job work action.');
  end if;

  update public.order_stages set extra = jsonb_set(coalesce(extra, '{}'::jsonb), '{jw}', jw) where id = s.id;
  perform public._log(o.id, s.stage_name, 'job_work_' || p_action,
    case p_action when 'rate' then 'Rate ' || (jw->>'rate') || case when jw->>'rateType' = 'lump' then ' lump sum' else ' per piece' end
                  when 'po' then 'Job work PO ' || (jw->>'poNo') when 'sent' then 'PO sent to vendor' when 'ack' then 'Vendor acknowledged the PO'
                  when 'challan' then 'Challan ' || (jw->>'challanNo') else 'Vendor invoice ' || (jw->'invoice'->>'no') end);
  return jw;
end $$;

revoke all on function public.job_work_list(), public.job_work_update(text, text, jsonb) from public, anon;
grant execute on function public.job_work_list(), public.job_work_update(text, text, jsonb) to authenticated;
