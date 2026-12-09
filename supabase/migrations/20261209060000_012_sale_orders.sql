-- 012 Sale Orders (PO Inbox) go live on the server (build v39).
-- The ERP writes purchase_orders + po_items directly (sync engine); IDs come from reserve_ids('PO'/'POI').
-- Demo lines used 'PCS'; the ERP's unit list uses 'Nos'.
update public.po_items set unit = 'Nos' where unit = 'PCS';
-- Line values the ERP shows alongside qty: keep price, drawing ref and partial-dispatch flag in extra.
update public.po_items set extra = extra || jsonb_build_object('price', 0, 'drawingRef', '', 'partialDispatch', false, 'ppcSt', null, 'oid', null)
 where extra = '{}'::jsonb;
-- Fast lookups the inbox does: lines of a PO in order, POs by customer and date.
create index if not exists po_items_po_line_idx on public.po_items (po_id, line_no);
create index if not exists purchase_orders_created_idx on public.purchase_orders (created_at desc);
