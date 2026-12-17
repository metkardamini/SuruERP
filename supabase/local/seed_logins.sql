-- Demo logins for local and CI databases only (never run on live).
do $$ declare r record; begin
  for r in select * from (values ('ST-001','1111'),('ST-002','2222'),('ST-003','3333'),('ST-004','4444')) v(id,pin) loop perform public._set_login_password(r.id, r.pin); end loop;
end $$;
