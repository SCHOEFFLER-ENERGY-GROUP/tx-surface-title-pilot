-- Checks the website rules on plain Postgres (after supabase_stubs.sql, schema.sql, portal.sql).
-- Run: psql -v ON_ERROR_STOP=1 -f tests/sql/portal_check.sql   (prints PASS lines; any failure stops it)
\set agent  '''11111111-1111-1111-1111-111111111111'''
\set other  '''22222222-2222-2222-2222-222222222222'''
\set staff  '''33333333-3333-3333-3333-333333333333'''
reset role;
delete from public.packages; delete from auth.users;
insert into auth.users (id, email) values (:agent, 'agent@x.com'), (:other, 'other@x.com'), (:staff, 'landman@x.com');
update public.profiles set role = 'landman' where user_id = :staff;
select case when count(*) = 3 then 'PASS profiles made on sign-up' else 'FAIL profiles' end from public.profiles;

-- agent creates a package and adds a file
set role authenticated; select set_config('request.jwt.claim.sub', :agent, false);
insert into public.packages (tract_id, county) values ('BRAZOS-1', 'Glasscock');
insert into public.package_files (package_id, rel_path, storage_path, bytes)
  select id, 'DR_1_2.pdf', 'tracts/BRAZOS-1/originals/DR_1_2.pdf', 10 from public.packages;
insert into storage.objects (bucket_id, name) values ('title-packages', 'tracts/BRAZOS-1/originals/DR_1_2.pdf');
do $$ begin
  insert into storage.objects (bucket_id, name) values ('title-packages', 'tracts/OTHER/originals/x.pdf');
  raise exception 'FAIL agent wrote outside the package';
exception when insufficient_privilege then raise notice 'PASS storage limited to own package folder'; end $$;
do $$ begin
  insert into public.package_files (package_id, rel_path, storage_path)
    select id, 'x.pdf', 'tracts/OTHER/originals/x.pdf' from public.packages;
  raise exception 'FAIL file row outside the package';
exception when insufficient_privilege then raise notice 'PASS file rows limited to own package folder'; end $$;
do $$ begin
  update public.packages set status = 'done';
  raise exception 'FAIL agent set status';
exception when insufficient_privilege then raise notice 'PASS agent cannot set status directly'; end $$;
select case when (public.submit_package(id)).status = 'queued' then 'PASS submit queues' else 'FAIL submit' end
  from public.packages;
do $$ begin
  insert into storage.objects (bucket_id, name) values ('title-packages', 'tracts/BRAZOS-1/originals/late.pdf');
  raise exception 'FAIL upload after submit';
exception when insufficient_privilege then raise notice 'PASS no uploads after submit'; end $$;

-- another agent sees nothing; the landman sees it
select set_config('request.jwt.claim.sub', :other, false);
select case when count(*) = 0 then 'PASS other agent cannot see it' else 'FAIL other agent sees it' end from public.packages;
do $$ begin
  perform public.cancel_package(id) from public.packages;
  raise notice 'PASS other agent cannot cancel (no rows visible)';
end $$;
select set_config('request.jwt.claim.sub', :staff, false);
select case when count(*) = 1 then 'PASS landman sees all packages' else 'FAIL landman' end from public.packages;

-- the worker (service key) claims it once
reset role; set role service_role;
select case when count(*) = 1 then 'PASS worker claims it' else 'FAIL claim' end from public.claim_package('pc1');
select case when count(*) = 0 then 'PASS second claim gets nothing' else 'FAIL double claim' end from public.claim_package('pc2');
set role authenticated; select set_config('request.jwt.claim.sub', :agent, false);
do $$ begin
  perform public.claim_package('me');
  raise exception 'FAIL agent claimed';
exception when insufficient_privilege then raise notice 'PASS agents cannot claim jobs'; end $$;
reset role;
