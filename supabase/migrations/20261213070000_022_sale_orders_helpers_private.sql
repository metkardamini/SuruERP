-- 022 (13 Dec 2026): the two helpers added in 021 are for the database's own functions only.
-- Supabase gives signed-in users execute rights on new functions by default, so 021's "revoke from public, anon" left them
-- callable by any signed-in user: _po_line_version would have returned a PO line to someone without PO inbox access.
-- create_purchase_order / decide_po_line / accept_po_line_checked (which check the role) keep using them.
revoke execute on function public._po_line_version(text, int) from authenticated;
revoke execute on function public.po_duplicate_of(text) from authenticated;
