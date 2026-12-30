-- 027 (30 Dec 2026): customer POs received by email.
--
-- The API checks one Gmail label every few minutes. It signs in as a separate "mailbox" login that is NOT a staff
-- member: it can only add files under po/email/ and record what arrived (email_intake_record). It cannot read or
-- change anything else. Staff with the PO inbox see what arrived; a person checks each PO and presses Add.
-- Admin connects the mailbox once (connect_mailbox); the mailbox login's password lives only in Render.

-- ── who the mailbox login is ─────────────────────────────────────────────────────────────────────────
create table private.mailbox (
  id boolean primary key default true check (id),
  user_id uuid not null references auth.users(id) on delete cascade,
  started_at timestamptz not null default now(),   -- mail that arrived before this is ignored
  connected_by text,
  last_check_at timestamptz, last_ok_at timestamptz, last_error text, last_count int
);
alter table private.mailbox enable row level security;
revoke all on private.mailbox from public, anon, authenticated;

create or replace function public._is_mailbot() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.mailbox m where m.user_id = auth.uid())
$$;
revoke all on function public._is_mailbot() from public, anon;
grant execute on function public._is_mailbot() to authenticated;

-- Admin only. Creates the mailbox login (or changes its password); called by the API with the password from Render.
-- The first connection sets the start date: anything that arrived earlier is ignored, even if it has the label.
create or replace function public.connect_mailbox(p_secret text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid; v_email text := 'mailbox@system.suruerp.invalid'; v_hash text; v_name text;
begin
  if not public.can('adminhub') then raise exception 'NOT_ALLOWED: Only Admin can connect the mailbox.'; end if;
  if coalesce(length(p_secret), 0) < 32 then raise exception 'INVALID: The mailbox password on the server is missing or too short.'; end if;
  select s.name into v_name from public.staff s where s.user_id = auth.uid();
  v_hash := extensions.crypt(p_secret, extensions.gen_salt('bf'));
  select user_id into v_uid from private.mailbox;
  if v_uid is null then
    select id into v_uid from auth.users where email = v_email;
  end if;
  if v_uid is null then
    v_uid := gen_random_uuid();
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current, phone_change, phone_change_token, reauthentication_token)
    values ('00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated', v_email, v_hash, now(),
      jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'mailbox', true), '{}'::jsonb, now(), now(), '', '', '', '', '', '', '', '');
    insert into auth.identities (id, user_id, provider_id, identity_data, provider, created_at, updated_at)
    values (gen_random_uuid(), v_uid, v_uid::text, jsonb_build_object('sub', v_uid::text, 'email', v_email, 'email_verified', true, 'phone_verified', false), 'email', now(), now());
  else
    update auth.users set encrypted_password = v_hash, updated_at = now() where id = v_uid;
    delete from auth.sessions where user_id = v_uid;
  end if;
  insert into private.mailbox (user_id, connected_by) values (v_uid, v_name)
  on conflict (id) do update set user_id = excluded.user_id, connected_by = excluded.connected_by;
  insert into public.activity_log (user_id, by_name, stage, status, notes) values (auth.uid(), v_name, 'PO email', 'mailbox_connected', 'PO mailbox connected');
  return public.mailbox_status();
end $$;

create or replace function public.mailbox_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when not (public.can('poinbox') or public._is_mailbot()) then null
    else coalesce((select jsonb_build_object('connected', true, 'startedAt', m.started_at, 'connectedBy', m.connected_by, 'lastCheckAt', m.last_check_at,
      'lastOkAt', m.last_ok_at, 'lastError', m.last_error, 'lastCount', m.last_count) from private.mailbox m), jsonb_build_object('connected', false)) end
$$;

-- Mailbox login only: the result of one check of the mailbox.
create or replace function public.mailbox_heartbeat(p_ok boolean, p_error text, p_count int)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public._is_mailbot() then raise exception 'NOT_ALLOWED: Only the mailbox login can report a mailbox check.'; end if;
  update private.mailbox set last_check_at = now(), last_ok_at = case when p_ok then now() else last_ok_at end,
    last_error = case when p_ok then null else left(p_error, 500) end, last_count = coalesce(p_count, 0);
end $$;

-- ── what arrived ─────────────────────────────────────────────────────────────────────────────────────
-- One row per document worth a look: each PO, each other document, or the mail itself when it has nothing readable.
create table public.email_intake (
  id text primary key,
  message_id text not null,          -- the email's own ID: the same email is never recorded twice
  part int not null default 1,
  mail_from text not null, from_name text, subject text, received_at timestamptz,
  body_text text,                    -- start of the mail text, for mails with nothing attached
  status text not null default 'to_check' check (status in ('to_check','needs_attention','added','discarded')),
  doc_type text not null default 'other' check (doc_type in ('purchase_order','delivery_challan','invoice','quotation','test_certificate','drawing','other','none','unreadable')),
  file jsonb,                        -- the document (FileRef), kept in the private bucket
  other_files jsonb not null default '[]',   -- drawings and other files that came in the same mail
  read jsonb,                        -- what the reader found (raw); matching is done when someone looks at it
  problem text,                      -- why it needs attention, in plain words
  po_id text references public.purchase_orders(id),
  decided_by text, decided_at timestamptz, discard_reason text,
  created_at timestamptz not null default now(), created_by uuid, updated_at timestamptz not null default now(), updated_by uuid, version int not null default 1,
  unique (message_id, part)
);
create index email_intake_status_idx on public.email_intake (status, received_at);
create index email_intake_po_idx on public.email_intake (po_id);
create trigger set_row_meta before insert or update on public.email_intake for each row execute function public.set_row_meta();
alter table public.email_intake enable row level security;
create policy view on public.email_intake for select to authenticated using ((select public.can('poinbox')) or (select public._is_mailbot()));
revoke insert, update, delete, truncate, trigger, references on public.email_intake from authenticated;
comment on table public.email_intake is 'Customer POs and other documents received by email. Written only by email_intake_* functions.';

-- Mailbox login only. Records one email (all its rows) at once; an email already recorded is skipped.
-- p_rows: [{"docType","status","file","otherFiles","read","problem"}]
create or replace function public.email_intake_record(p_message_id text, p_from text, p_from_name text, p_subject text, p_received_at timestamptz, p_body text, p_rows jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare r jsonb; n int := 0; i int := 0;
begin
  if not public._is_mailbot() then raise exception 'NOT_ALLOWED: Only the mailbox login can record emails.'; end if;
  if coalesce(trim(p_message_id), '') = '' then raise exception 'INVALID: The email has no ID.'; end if;
  if exists (select 1 from public.email_intake where message_id = p_message_id) then return 0; end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    i := i + 1;
    insert into public.email_intake (id, message_id, part, mail_from, from_name, subject, received_at, body_text, status, doc_type, file, other_files, read, problem)
    values (public.next_id('EML'), p_message_id, i, lower(trim(p_from)), nullif(trim(p_from_name), ''), left(p_subject, 300), p_received_at, left(p_body, 2000),
      coalesce(r->>'status', 'needs_attention'), coalesce(r->>'docType', 'other'), r->'file', coalesce(r->'otherFiles', '[]'), r->'read', left(r->>'problem', 500));
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.email_intake_known(p_message_id text)
returns boolean language sql stable security definer set search_path = '' as $$
  select public._is_mailbot() and exists (select 1 from public.email_intake where message_id = p_message_id)
$$;

-- A person discards a document: not a PO, spam, a duplicate, or not needed. The reason is kept.
create or replace function public.email_intake_discard(p_id text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_status text; v_name text;
begin
  if not public.can('poinbox') then raise exception 'NOT_ALLOWED: You do not have access to the PO inbox.'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'INVALID: Enter the reason.'; end if;
  select status into v_status from public.email_intake where id = p_id for update;
  if not found then raise exception 'NOT_FOUND: Email document not found.'; end if;
  if v_status not in ('to_check', 'needs_attention') then raise exception 'BAD_STATE: This document was already handled.'; end if;
  select s.name into v_name from public.staff s where s.user_id = auth.uid();
  update public.email_intake set status = 'discarded', discard_reason = trim(p_reason), decided_by = v_name, decided_at = now(), version = version where id = p_id;
  perform public._log(null, 'PO email', 'email_discarded', p_id || ': ' || trim(p_reason));
end $$;

-- After the PO is saved from an emailed document: link them, and keep the email's other files (drawings) with the PO.
create or replace function public.email_intake_mark_added(p_id text, p_po_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare e public.email_intake%rowtype; v_name text;
begin
  if not public.can('poinbox') then raise exception 'NOT_ALLOWED: You do not have access to the PO inbox.'; end if;
  select * into e from public.email_intake where id = p_id for update;
  if not found then raise exception 'NOT_FOUND: Email document not found.'; end if;
  if e.status not in ('to_check', 'needs_attention') then raise exception 'BAD_STATE: This document was already handled.'; end if;
  if not exists (select 1 from public.purchase_orders where id = p_po_id) then raise exception 'NOT_FOUND: Purchase order not found.'; end if;
  select s.name into v_name from public.staff s where s.user_id = auth.uid();
  update public.email_intake set status = 'added', po_id = p_po_id, decided_by = v_name, decided_at = now(), version = version where id = p_id;
  update public.purchase_orders set extra = coalesce(extra, '{}') || jsonb_build_object('email', jsonb_build_object('intakeId', e.id, 'from', e.mail_from, 'subject', e.subject,
    'receivedAt', e.received_at, 'otherFiles', e.other_files)), version = version where id = p_po_id;
end $$;

revoke all on function public.connect_mailbox(text), public.mailbox_status(), public.mailbox_heartbeat(boolean, text, int),
  public.email_intake_record(text, text, text, text, timestamptz, text, jsonb), public.email_intake_known(text),
  public.email_intake_discard(text, text), public.email_intake_mark_added(text, text) from public, anon;
grant execute on function public.connect_mailbox(text), public.mailbox_status(), public.mailbox_heartbeat(boolean, text, int),
  public.email_intake_record(text, text, text, text, timestamptz, text, jsonb), public.email_intake_known(text),
  public.email_intake_discard(text, text), public.email_intake_mark_added(text, text) to authenticated;

-- The mailbox login may add files only under po/email/ in the private bucket (staff rules are unchanged).
create policy "mailbox adds emailed files" on storage.objects for insert to authenticated
  with check (bucket_id = 'erp-files' and name like 'po/email/%' and (select public._is_mailbot()));
