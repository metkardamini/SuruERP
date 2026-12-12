-- 020 Product data (12 Dec 2026): the Product master, BOM, routing and drawing-register steps as all-or-nothing
-- database functions, plus guards that keep BOM and routing history intact.
-- Add / replace only: no DROP anywhere (an approval-free migration).
--
--  create_product(p, drawing)                 new product + its first drawing in the register (BR-PROD-001/004/005, BR-PROD-010)
--  register_drawing(p)                        new drawing revision; the old one is superseded; product shows the new number
--  save_bom(product, version, p, confirm)     first BOM (REV.01) or the next revision with the old one kept (BR-BOM-001..012)
--  save_routing_version(product, stages, notes)  new routing version; the previous active one is superseded / kept locked (BR-RTG-002..008)
--  update_routing(id, version, stages, notes) edit the active, unlocked version
--  lock_routing(id, version)                  lock the active version (orders also lock it, see accept_po_line)
--
-- A routing is "locked" when locked_at is set (by hand or by an order). The current version keeps status 'active' so
-- PO acceptance keeps finding it; when a newer version replaces a locked one, the old one gets status 'locked'.

-- ── helpers ────────────────────────────────────────────────────────────────────────────────────────
-- BR-BOM-001: only Admin and PPC create or change a BOM.
create or replace function public._bom_editor() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role() in ('admin', 'ppc'), false) $$;

-- Checks and tidies routing stages: at least one, a name each, in-house / outsourced, a known vendor for outsourced.
create or replace function public._routing_stages(p_stages jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s jsonb; v_out jsonb := '[]'::jsonb; v_type text; v_vendor text; v_days int; v_name text;
begin
  if p_stages is null or jsonb_typeof(p_stages) <> 'array' or jsonb_array_length(p_stages) = 0 then
    perform public._refuse('INVALID', 'Add at least one stage.');
  end if;
  for s in select * from jsonb_array_elements(p_stages) loop
    v_name := trim(coalesce(s->>'stageName', ''));
    if v_name = '' then perform public._refuse('INVALID', 'Every stage needs a name.'); end if;
    v_type := coalesce(nullif(s->>'type', ''), 'inhouse');
    if v_type not in ('inhouse', 'outsourced') then perform public._refuse('INVALID', 'Stage ' || v_name || ' must be In-house or Outsourced.'); end if;
    v_vendor := case when v_type = 'outsourced' then trim(coalesce(s->>'vendorId', '')) else '' end;
    if v_type = 'outsourced' and v_vendor = '' then perform public._refuse('NO_VENDOR', 'Please select a vendor for outsourced stage: ' || v_name || '.'); end if;
    if v_vendor <> '' and not exists (select 1 from public.suppliers x where x.id = v_vendor) then
      perform public._refuse('NO_VENDOR', 'The vendor chosen for ' || v_name || ' is not in Vendor management.');
    end if;
    begin v_days := coalesce(nullif(s->>'estimatedDays', '')::numeric, 1)::int;
    exception when others then perform public._refuse('INVALID', 'Estimated days for ' || v_name || ' must be a whole number.'); end;
    if v_days < 0 then perform public._refuse('INVALID', 'Estimated days for ' || v_name || ' cannot be negative.'); end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('stageId', coalesce(s->>'stageId', ''), 'stageName', v_name, 'type', v_type,
      'vendorId', v_vendor, 'estimatedDays', v_days, 'hasQCAfter', coalesce((s->>'hasQCAfter')::boolean, false)));
  end loop;
  return v_out;
end $$;

-- ── guards (apply to every write, including direct table writes) ────────────────────────────────────
-- BR-RTG-007 locked routing cannot be edited; BR-RTG-008 history stays; route versions never collide.
create or replace function public._routing_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'LOCKED: Routing versions are kept as history (BR-RTG-008) and cannot be deleted.' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    if exists (select 1 from public.routings r where r.code_norm = public.norm_code(new.product_code) and r.route_version = new.route_version) then
      select coalesce(max(r.route_version), 0) + 1 into new.route_version from public.routings r where r.code_norm = public.norm_code(new.product_code);
    end if;
    return new;
  end if;
  if (old.locked_at is not null or old.status <> 'active')
     and (new.stages is distinct from old.stages or new.notes is distinct from old.notes
          or new.product_code is distinct from old.product_code or new.route_version is distinct from old.route_version) then
    raise exception 'LOCKED: This routing is locked and cannot be edited — create a new version instead.' using errcode = 'P0001';
  end if;
  if old.locked_at is not null and new.locked_at is null then
    raise exception 'LOCKED: A locked routing cannot be unlocked — create a new version instead.' using errcode = 'P0001';
  end if;
  if old.status <> 'active' and new.status = 'active' then
    raise exception 'LOCKED: An old routing version cannot be made active again — save a new version.' using errcode = 'P0001';
  end if;
  return new;
end $$;
create or replace trigger routings_guard before insert or update or delete on public.routings
  for each row execute function public._routing_guard();

-- BR-BOM-010/011/012: a change to what the BOM consumes needs a new revision; old revisions stay traceable.
create or replace function public._bom_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'LOCKED: BOMs are kept for traceability (BR-BOM-012) and cannot be deleted.' using errcode = 'P0001';
  end if;
  if new.part_no is distinct from old.part_no then
    raise exception 'INVALID: The Product code of a BOM cannot be changed.' using errcode = 'P0001';
  end if;
  if new.revision is not distinct from old.revision
     and (new.materials is distinct from old.materials or new.components is distinct from old.components
          or new.wastage_pct is distinct from old.wastage_pct or new.part_type is distinct from old.part_type) then
    raise exception 'REVISION_REQUIRED: Changes to a BOM need a new revision (BR-BOM-011).' using errcode = 'P0001';
  end if;
  if jsonb_array_length(coalesce(new.revision_history, '[]'::jsonb)) < jsonb_array_length(coalesce(old.revision_history, '[]'::jsonb)) then
    raise exception 'LOCKED: Earlier BOM revisions must stay traceable (BR-BOM-012).' using errcode = 'P0001';
  end if;
  return new;
end $$;
create or replace trigger bom_entries_guard before update or delete on public.bom_entries
  for each row execute function public._bom_guard();

-- BR-BOM-001 on the table itself: only Admin / PPC write BOMs (functions that run with owner rights still do).
alter policy "add" on public.bom_entries with check ((select public._bom_editor()));
alter policy "change" on public.bom_entries using ((select public._bom_editor())) with check ((select public._bom_editor()));
alter policy "remove" on public.bom_entries using ((select public._bom_editor()));

-- ── create_product ──────────────────────────────────────────────────────────────────────────────────
-- p: {code, name, material, type, uom, hsn, weight, customerDrawingNo, suruDrawingNo, dims, aliases, documents}
-- p_drawing: {type: customer|suru, drawingNo, revision, file: FileRef}
create or replace function public.create_product(p jsonb, p_drawing jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := trim(coalesce(p->>'code', '')); v_name text := trim(coalesce(p->>'name', '')); v_hsn text := trim(coalesce(p->>'hsn', ''));
  v_type text := coalesce(nullif(p->>'type', ''), 'single'); v_weight numeric; v_ex text; v_id text; v_dwg text;
  v_file jsonb := p_drawing->'file'; v_dtype text := coalesce(nullif(p_drawing->>'type', ''), 'customer'); v_dno text; v_rev text;
  v_cust text := nullif(trim(coalesce(p->>'customerDrawingNo', '')), ''); v_suru text := nullif(trim(coalesce(p->>'suruDrawingNo', '')), '');
begin
  if not (public.can('productdata') or public.can('poinbox')) then perform public._refuse('NOT_ALLOWED', 'You do not have permission to add products.'); end if;
  if v_code = '' or public.norm_code(v_code) = '' then perform public._refuse('INVALID', 'Product code is required.'); end if;
  if v_name = '' then perform public._refuse('INVALID', 'Product name is required.'); end if;
  if v_type not in ('single', 'assembly') then perform public._refuse('INVALID', 'Product type must be Single part or Assembly.'); end if;
  if v_hsn <> '' and v_hsn !~ '^[0-9]{4,8}$' then perform public._refuse('INVALID', 'HSN code should be 4 to 8 digits, numbers only.'); end if;
  begin v_weight := nullif(p->>'weight', '')::numeric;
  exception when others then perform public._refuse('INVALID', 'Enter a number of zero or more.'); end;
  if v_weight < 0 then perform public._refuse('INVALID', 'Enter a number of zero or more.'); end if;
  select part_no into v_ex from public.products where code_norm = public.norm_code(v_code);
  if v_ex is not null then perform public._refuse('DUPLICATE_CODE', 'Product code "' || v_code || '" already exists (' || v_ex || ').'); end if;
  -- BR-PROD-004/005: a new product needs its drawing.
  if v_file is null or jsonb_typeof(v_file) <> 'object' or coalesce(v_file->>'path', '') = '' then
    perform public._refuse('NO_DRAWING', 'Drawing upload is mandatory for new products (BR-PROD-004).');
  end if;
  if v_dtype not in ('customer', 'suru') then perform public._refuse('INVALID', 'Drawing type must be Customer or Suru.'); end if;
  v_dno := coalesce(nullif(trim(coalesce(p_drawing->>'drawingNo', '')), ''), case when v_dtype = 'customer' then v_cust else v_suru end, v_code);
  v_rev := coalesce(nullif(trim(coalesce(p_drawing->>'revision', '')), ''), '01');
  if v_dtype = 'customer' then v_cust := v_dno; else v_suru := v_dno; end if;

  v_id := public.next_id('PT');
  insert into public.products (id, part_no, name, material, type, uom, hsn, weight, customer_drawing_no, suru_drawing_no, has_drawing, has_bom,
                               status, aliases, dims, documents, history)
  values (v_id, v_code, v_name, nullif(trim(coalesce(p->>'material', '')), ''), v_type, coalesce(nullif(trim(coalesce(p->>'uom', '')), ''), 'Nos'),
          nullif(v_hsn, ''), v_weight, v_cust, v_suru, true, false, 'active',
          coalesce(p->'aliases', '[]'::jsonb), coalesce(p->'dims', '{}'::jsonb), coalesce(p->'documents', '[]'::jsonb),
          jsonb_build_array(jsonb_build_object('at', now(), 'by', public._my_name(), 'action', 'created')));
  v_dwg := public.next_id('DWG');
  insert into public.drawings (id, item, type, revision, customer_ref, suru_ref, file_path, extra)
  values (v_dwg, v_code, v_dtype, v_rev, case when v_dtype = 'customer' then v_dno end, case when v_dtype = 'suru' then v_dno end, v_file->>'path',
          jsonb_build_object('status', 'current', 'notes', 'Uploaded with the new product', 'file', v_file));
  return v_id;
end $$;

-- ── register_drawing ────────────────────────────────────────────────────────────────────────────────
-- p: {item (Product Code), type: customer|suru, drawingNo, revision, orderId, notes, file: FileRef}
create or replace function public.register_drawing(p jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare v_prod public.products; v_type text := coalesce(nullif(p->>'type', ''), 'customer'); v_no text := trim(coalesce(p->>'drawingNo', ''));
  v_rev text := trim(coalesce(p->>'revision', '')); v_file jsonb := p->'file'; v_id text;
begin
  if not (public.can('productdata') or public.can('poinbox')) then perform public._refuse('NOT_ALLOWED', 'You do not have permission to register drawings.'); end if;
  select * into v_prod from public.products where code_norm = public.norm_code(coalesce(p->>'item', ''));
  if v_prod.id is null then perform public._refuse('NO_PRODUCT', 'Product ' || coalesce(nullif(trim(p->>'item'), ''), '?') || ' is not in the product master.'); end if;
  if v_type not in ('customer', 'suru') then perform public._refuse('INVALID', 'Drawing type must be Customer or Suru.'); end if;
  if v_no = '' then perform public._refuse('NO_NUMBER', 'Enter the drawing number.'); end if;
  if v_rev = '' then perform public._refuse('NO_REVISION', 'Enter the revision (e.g. A, 01).'); end if;
  if v_file is null or jsonb_typeof(v_file) <> 'object' or coalesce(v_file->>'path', '') = '' then
    perform public._refuse('NO_FILE', 'Upload the drawing file (BR-PROD-005).');
  end if;
  if exists (select 1 from public.drawings d where public.norm_code(d.item) = v_prod.code_norm and coalesce(d.type, 'customer') = v_type
             and lower(d.revision) = lower(v_rev) and (case when v_type = 'customer' then d.customer_ref else d.suru_ref end) = v_no) then
    perform public._refuse('DUPLICATE_REVISION', 'Revision ' || v_rev || ' of ' || v_no || ' is already registered.');
  end if;
  v_id := public.next_id('DWG');
  update public.drawings d set extra = coalesce(d.extra, '{}'::jsonb) || jsonb_build_object('status', 'superseded', 'supersededBy', v_id), version = d.version
   where public.norm_code(d.item) = v_prod.code_norm and coalesce(d.type, 'customer') = v_type and coalesce(d.extra->>'status', 'current') <> 'superseded';
  insert into public.drawings (id, item, order_id, type, revision, customer_ref, suru_ref, file_path, extra)
  values (v_id, v_prod.part_no, nullif(trim(coalesce(p->>'orderId', '')), ''), v_type, v_rev, case when v_type = 'customer' then v_no end,
          case when v_type = 'suru' then v_no end, v_file->>'path',
          jsonb_build_object('status', 'current', 'notes', trim(coalesce(p->>'notes', '')), 'file', v_file));
  if v_type = 'customer' then
    update public.products set customer_drawing_no = v_no, has_drawing = true, version = version where id = v_prod.id;
  else
    update public.products set suru_drawing_no = v_no, has_drawing = true, version = version where id = v_prod.id;
  end if;
  return v_id;
end $$;

-- ── save_bom ────────────────────────────────────────────────────────────────────────────────────────
-- p: {name, description, partType, baseMaterial, dimensions, finished, rate, wastagePct, route, vendorId, rmSupply,
--     materials: [{stockItemId, qtyPerPiece, unit}], components: [{partNo, qty}], consumables: [{name, qty, unit}]}
-- Raw-material quantities are stored in the stock item's own unit (grams → kg etc.); units that can't convert are refused.
create or replace function public.save_bom(p_product_id text, p_version int, p jsonb, p_confirm_new_revision boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_prod public.products; v_cur public.bom_entries; v_type text := coalesce(nullif(p->>'partType', ''), 'single');
  v_route text := coalesce(p->>'route', ''); v_supply text := coalesce(p->>'rmSupply', ''); v_w numeric; v_rate numeric;
  m jsonb; c jsonb; s public.rm_stock; v_q numeric; v_conv numeric; v_mats jsonb := '[]'::jsonb; v_comps jsonb := '[]'::jsonb; v_cons jsonb := '[]'::jsonb;
  v_n int; v_id text; v_cq numeric; v_cols jsonb;
begin
  if not public._bom_editor() then perform public._refuse('NOT_ALLOWED', 'Only Admin and PPC can create or change a BOM (BR-BOM-001).'); end if;
  select * into v_prod from public.products where id = p_product_id;
  if v_prod.id is null then perform public._refuse('NOT_FOUND', 'Product not found.'); end if;
  if trim(coalesce(p->>'description', '')) = '' then perform public._refuse('NO_DESCRIPTION', 'Description is required.'); end if;
  if v_type not in ('single', 'assembly') then perform public._refuse('INVALID', 'BOM type must be Single part or Assembly.'); end if;
  begin v_w := coalesce(nullif(p->>'wastagePct', '')::numeric, 0); v_rate := nullif(p->>'rate', '')::numeric;
  exception when others then perform public._refuse('INVALID', 'Enter a number of zero or more.'); end;
  if v_w < 0 or v_w > 100 then perform public._refuse('BAD_WASTAGE', 'Wastage must be between 0 and 100%.'); end if;
  if v_rate < 0 then perform public._refuse('INVALID', 'Enter a number of zero or more.'); end if;
  if v_route not in ('', 'inhouse', 'outsourced') then perform public._refuse('INVALID', 'Route must be In-house or Outsourced.'); end if;
  if v_route = 'outsourced' and v_supply not in ('suru', 'vendor') then
    perform public._refuse('NO_RM_SUPPLY', 'Select whether Suru or the vendor supplies the raw material.');
  end if;

  if v_type = 'single' then
    if jsonb_array_length(coalesce(p->'materials', '[]'::jsonb)) = 0 then perform public._refuse('NO_MATERIAL', 'Add at least one raw material to the BOM.'); end if;
    for m in select * from jsonb_array_elements(p->'materials') loop
      select * into s from public.rm_stock r where r.id = m->>'stockItemId';
      if s.id is null then perform public._refuse('NO_MATERIAL', 'Raw material ' || coalesce(m->>'stockItemId', '?') || ' is not in RM stock.'); end if;
      begin v_q := (m->>'qtyPerPiece')::numeric; exception when others then v_q := null; end;
      if v_q is null or v_q <= 0 then perform public._refuse('NO_MATERIAL', 'Qty per piece must be greater than 0.'); end if;
      v_conv := public._convert_qty(v_q, coalesce(nullif(m->>'unit', ''), s.uom), s.uom);
      if v_conv is null then
        perform public._refuse('UNIT_MISMATCH', s.part_no || ' is stocked in ' || coalesce(s.uom, '?') || '; "' || coalesce(m->>'unit', '?') ||
          '" can''t be converted — they''re different types of measurement. Enter the quantity in ' || coalesce(s.uom, '?') || '.');
      end if;
      v_mats := v_mats || jsonb_build_array(jsonb_build_object('stockItemId', s.id, 'partNo', s.part_no, 'type', coalesce(s.grade, s.material, s.name, s.part_no),
        'shape', coalesce(s.shape, ''), 'size', coalesce(s.size, ''), 'sizeUnit', coalesce(s.size_unit, 'mm'),
        'qtyPerPiece', round(v_conv, 4), 'unit', coalesce(s.uom, m->>'unit'), 'enteredQty', v_q, 'enteredUnit', coalesce(m->>'unit', s.uom)));
    end loop;
  else
    if jsonb_array_length(coalesce(p->'components', '[]'::jsonb)) = 0 then perform public._refuse('NO_COMPONENT', 'Add at least one component for the assembly BOM.'); end if;
    for c in select * from jsonb_array_elements(p->'components') loop
      if public.norm_code(coalesce(c->>'partNo', '')) = v_prod.code_norm then perform public._refuse('NO_COMPONENT', 'An assembly cannot list itself as a component.'); end if;
      if not exists (select 1 from public.products x where x.code_norm = public.norm_code(coalesce(c->>'partNo', ''))) then
        perform public._refuse('NO_COMPONENT', 'Component ' || coalesce(c->>'partNo', '?') || ' is not in the Product master. Add it as a product first.');
      end if;
      begin v_cq := (c->>'qty')::numeric; exception when others then v_cq := null; end;
      if v_cq is null or v_cq <= 0 or v_cq <> trunc(v_cq) then perform public._refuse('NO_COMPONENT', 'Component quantity must be a whole number above 0.'); end if;
      v_comps := v_comps || jsonb_build_array(jsonb_build_object('partNo', trim(c->>'partNo'), 'qty', v_cq::int));
    end loop;
  end if;
  for c in select * from jsonb_array_elements(coalesce(p->'consumables', '[]'::jsonb)) loop
    if trim(coalesce(c->>'name', '')) = '' then perform public._refuse('INVALID', 'Enter the consumable name and quantity.'); end if;
    v_cons := v_cons || jsonb_build_array(jsonb_build_object('name', trim(c->>'name'), 'qty', c->'qty', 'unit', coalesce(c->>'unit', 'Nos')));
  end loop;

  v_cols := jsonb_build_object('name', coalesce(nullif(trim(coalesce(p->>'name', '')), ''), v_prod.name));
  select * into v_cur from public.bom_entries b where b.code_norm = v_prod.code_norm order by b.updated_at desc limit 1;
  if v_cur.id is null then
    v_id := public.next_id('BOM');
    insert into public.bom_entries (id, part_no, name, description, part_type, base_material, wastage_pct, rate, route, vendor, rm_supply,
                                    dimensions, materials, components, consumables, revision, revision_history)
    values (v_id, v_prod.part_no, v_cols->>'name', trim(p->>'description'), v_type, nullif(trim(coalesce(p->>'baseMaterial', '')), ''), v_w, v_rate,
            case when v_route = '' then '[]'::jsonb else jsonb_build_object('mode', v_route) end,
            case when v_route = 'outsourced' then nullif(p->>'vendorId', '') end, case when v_route = 'outsourced' then v_supply end,
            jsonb_build_object('text', coalesce(p->>'dimensions', ''), 'finished', coalesce(p->'finished', '{}'::jsonb)),
            v_mats, v_comps, v_cons, 'REV.01', '[]'::jsonb);
    update public.products set has_bom = true, version = version where id = v_prod.id;
    return v_id;
  end if;

  if p_version is null then perform public._refuse('INVALID', 'version is required (the one you loaded).'); end if;
  if coalesce(v_cur.extra->>'lockedByOrder', '') <> '' and not coalesce(p_confirm_new_revision, false) then
    perform public._refuse('BOM_LOCKED', 'This BOM is locked — it is already in use by order ' || (v_cur.extra->>'lockedByOrder') ||
      ' in production (BR-BOM-009/010). Saving creates a new revision; orders already in production are not changed. Continue and create a new revision?');
  end if;
  v_n := coalesce(nullif(regexp_replace(coalesce(v_cur.revision, 'REV.01'), '\D', '', 'g'), '')::int, 1) + 1;
  update public.bom_entries b set
    name = v_cols->>'name', description = trim(p->>'description'), part_type = v_type, base_material = nullif(trim(coalesce(p->>'baseMaterial', '')), ''),
    wastage_pct = v_w, rate = v_rate, route = case when v_route = '' then '[]'::jsonb else jsonb_build_object('mode', v_route) end,
    vendor = case when v_route = 'outsourced' then nullif(p->>'vendorId', '') end, rm_supply = case when v_route = 'outsourced' then v_supply end,
    dimensions = jsonb_build_object('text', coalesce(p->>'dimensions', ''), 'finished', coalesce(p->'finished', '{}'::jsonb)),
    materials = v_mats, components = v_comps, consumables = v_cons,
    revision = 'REV.' || lpad(v_n::text, 2, '0'),
    revision_history = coalesce(b.revision_history, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'revision', coalesce(b.revision, 'REV.01'), 'savedAt', now(), 'savedBy', public._my_name(), 'partType', b.part_type,
      'materials', b.materials, 'components', b.components, 'consumables', b.consumables, 'wastagePct', b.wastage_pct,
      'rate', b.rate, 'route', b.route, 'lockedByOrder', b.extra->'lockedByOrder')),
    extra = coalesce(b.extra, '{}'::jsonb) || jsonb_build_object('lockedByOrder', null, 'lockedAt', null),
    version = p_version
  where b.id = v_cur.id;
  update public.products set has_bom = true, version = version where id = v_prod.id and not coalesce(has_bom, false);
  return v_cur.id;
end $$;

-- ── routings ────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.save_routing_version(p_product_id text, p_stages jsonb, p_notes text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_prod public.products; v_stages jsonb; v_id text; v_ver int;
begin
  if not (public.can('productdata') or public.can('poinbox')) then perform public._refuse('NOT_ALLOWED', 'You do not have permission to change routings.'); end if;
  select * into v_prod from public.products where id = p_product_id;
  if v_prod.id is null then perform public._refuse('NOT_FOUND', 'Product not found.'); end if;
  v_stages := public._routing_stages(p_stages);
  -- The version being replaced: kept as 'locked' when an order or a person locked it, otherwise 'superseded'.
  update public.routings r set status = case when r.locked_at is not null then 'locked' else 'superseded' end, version = r.version
   where r.code_norm = v_prod.code_norm and r.status = 'active';
  select coalesce(max(r.route_version), 0) + 1 into v_ver from public.routings r where r.code_norm = v_prod.code_norm;
  v_id := public.next_id('RTG');
  insert into public.routings (id, product_code, product_name, route_version, status, stages, notes)
  values (v_id, v_prod.part_no, v_prod.name, v_ver, 'active', v_stages, nullif(trim(coalesce(p_notes, '')), ''));
  update public.products set routing_id = v_id, version = version where id = v_prod.id;
  return v_id;
end $$;

create or replace function public.update_routing(p_id text, p_version int, p_stages jsonb, p_notes text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.routings; v_stages jsonb;
begin
  if not (public.can('productdata') or public.can('poinbox')) then perform public._refuse('NOT_ALLOWED', 'You do not have permission to change routings.'); end if;
  select * into r from public.routings where id = p_id;
  if r.id is null then perform public._refuse('NOT_FOUND', 'Routing not found.'); end if;
  if r.locked_at is not null or r.status = 'locked' then perform public._refuse('LOCKED', 'This routing is locked and cannot be edited — create a new version instead.'); end if;
  if r.status <> 'active' then perform public._refuse('LOCKED', 'This routing version has been superseded — edit the active version.'); end if;
  v_stages := public._routing_stages(p_stages);
  update public.routings set stages = v_stages, notes = nullif(trim(coalesce(p_notes, '')), ''), version = p_version where id = p_id;
end $$;

create or replace function public.lock_routing(p_id text, p_version int) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.routings;
begin
  if not (public.can('productdata') or public.can('poinbox')) then perform public._refuse('NOT_ALLOWED', 'You do not have permission to change routings.'); end if;
  select * into r from public.routings where id = p_id;
  if r.id is null then perform public._refuse('NOT_FOUND', 'Routing not found.'); end if;
  if r.status <> 'active' or r.locked_at is not null then perform public._refuse('LOCKED', 'Only the active, unlocked routing can be locked.'); end if;
  update public.routings set locked_at = now(), locked_by = public._my_name(), version = p_version where id = p_id;
end $$;

revoke all on function public._bom_editor(), public._routing_stages(jsonb), public._routing_guard(), public._bom_guard() from public, anon;
grant execute on function public._bom_editor() to authenticated;
revoke all on function public.create_product(jsonb, jsonb), public.register_drawing(jsonb), public.save_bom(text, int, jsonb, boolean),
  public.save_routing_version(text, jsonb, text), public.update_routing(text, int, jsonb, text), public.lock_routing(text, int) from public, anon;
grant execute on function public.create_product(jsonb, jsonb), public.register_drawing(jsonb), public.save_bom(text, int, jsonb, boolean),
  public.save_routing_version(text, jsonb, text), public.update_routing(text, int, jsonb, text), public.lock_routing(text, int) to authenticated;
