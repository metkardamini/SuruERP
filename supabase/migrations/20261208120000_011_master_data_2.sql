-- Master data 2 (built 8 Dec): products, BOM, routings, drawings.

-- Reserve a block of IDs in one call. The ERP keeps a small pool per prefix, so screens that create
-- records (often several at once, e.g. PO acceptance) get an ID instantly, and two users never clash.
create or replace function public.reserve_ids(p_prefix text, p_count int)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_last bigint;
  v_pad int;
  v_out text[] := '{}';
  i int;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;
  if p_count < 1 or p_count > 100 then
    raise exception 'p_count must be between 1 and 100';
  end if;
  insert into public.id_counters as c (prefix, next_value) values (p_prefix, p_count)
  on conflict (prefix) do update set next_value = c.next_value + p_count, updated_at = now()
  returning c.next_value, c.pad into v_last, v_pad;
  for i in reverse (p_count - 1)..0 loop
    v_out := v_out || (p_prefix || '-' || lpad((v_last - i)::text, v_pad, '0'));
  end loop;
  return v_out;
end;
$$;
revoke all on function public.reserve_ids(text, int) from public, anon;
grant execute on function public.reserve_ids(text, int) to authenticated;

-- Files (drawings, product documents) now live in the private erp-files bucket; rows keep only the path.
-- Storage policies for erp-files were created in migration 005 (staff read/add/change, Admin delete).
