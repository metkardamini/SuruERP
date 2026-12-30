-- 028 (30 Dec 2026): Supabase refuses UPDATE without WHERE when called through the API (safeupdate). Heartbeat had none.
create or replace function public.mailbox_heartbeat(p_ok boolean, p_error text, p_count int)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public._is_mailbot() then raise exception 'NOT_ALLOWED: Only the mailbox login can report a mailbox check.'; end if;
  update private.mailbox set last_check_at = now(), last_ok_at = case when p_ok then now() else last_ok_at end,
    last_error = case when p_ok then null else left(p_error, 500) end, last_count = coalesce(p_count, 0)
  where id;
end $$;
