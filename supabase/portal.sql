-- Title pilot: the upload website (run once in the Supabase SQL editor, AFTER schema.sql).
-- Safe to run again: everything is "if not exists" / "or replace".
--
-- Title agents sign in, create a package for a tract and drop its files in; the files go straight to Storage
-- (tracts/<tract>/originals/...). When they press Submit the package is queued, and `titlepilot worker` on the
-- PC that holds the API key picks it up, reads every document, and indexes the readings, page text, flags and
-- reports back here as it goes. The website shows the progress and the results.
--
--   profiles       one row per signed-in user: name and role (agent, landman, admin)
--   packages       one upload of a tract's files, and the queue the worker takes jobs from
--   package_files  every file in a package: path in the folder, Storage path, size, fingerprint
--   pages          the full text of every page of every document (PDF text layer, else the model's
--                  transcription), for word search and for any other tool: see the page_text view below
--
-- Roles: agents see their own packages; landmen and admins see all of them and can review flags. Everyone
-- signed in can search the indexed tracts (as schema.sql already allows). Set roles in the Table Editor
-- (profiles.role) or: update public.profiles set role = 'admin' where email = 'someone@segland.com';

-- ----------------------------------------------------------------------------------------------- profiles
create table if not exists public.profiles (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  email      text,
  full_name  text,
  role       text not null default 'agent' check (role in ('agent', 'landman', 'admin')),
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (user_id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'))
  on conflict (user_id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Users who signed up before this file was run.
insert into public.profiles (user_id, email)
select id, email from auth.users on conflict (user_id) do nothing;

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select role from public.profiles where user_id = auth.uid()), 'agent')
$$;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_role() in ('landman', 'admin')
$$;

-- ----------------------------------------------------------------------------------------------- packages
create table if not exists public.packages (
  id             uuid primary key default gen_random_uuid(),
  -- The tract ID is also the folder name the program runs on and the Storage folder, so keep it to
  -- characters that are safe in all three.
  tract_id       text not null check (tract_id ~ '^[A-Za-z0-9][A-Za-z0-9 _.()&,''-]{0,99}$'),
  project        text,
  county         text,
  acreage        numeric,
  legal_description text,
  notes          text,
  uploaded_by    uuid not null default auth.uid() references auth.users(id),
  status         text not null default 'uploading'
                 check (status in ('uploading', 'queued', 'running', 'done', 'returned', 'failed', 'cancelled')),
  file_count     integer not null default 0,
  total_bytes    bigint not null default 0,
  progress_done  integer,                -- documents read so far
  progress_total integer,                -- documents to read
  progress_note  text,                   -- what the worker is doing now
  worker         text,                   -- name of the machine that took the job
  attempts       integer not null default 0,
  run_id         uuid references public.runs(run_id) on delete set null,
  problems       text[],                 -- package problems sent back to the agent (status 'returned')
  error          text,                   -- why it failed (status 'failed')
  log            text,                   -- the run's log, as the program printed it
  created_at     timestamptz not null default now(),
  submitted_at   timestamptz,
  started_at     timestamptz,
  heartbeat_at   timestamptz,            -- updated by the worker while it runs
  finished_at    timestamptz
);

create index if not exists packages_queue    on public.packages (status, submitted_at);
create index if not exists packages_uploader on public.packages (uploaded_by, created_at desc);
create index if not exists packages_tract    on public.packages (tract_id);

create table if not exists public.package_files (
  id           bigint generated always as identity primary key,
  package_id   uuid not null references public.packages(id) on delete cascade,
  rel_path     text not null,            -- path inside the tract folder, e.g. 'Deeds/DR_703_445.pdf'
  storage_path text not null,            -- path inside the bucket
  bytes        bigint,
  content_type text,
  sha256       text,                     -- fingerprint worked out in the browser
  uploaded_at  timestamptz not null default now(),
  unique (package_id, rel_path)
);

create index if not exists package_files_package on public.package_files (package_id);

-- -------------------------------------------------------------------------------------------------- pages
create table if not exists public.pages (
  id          bigint generated always as identity primary key,
  document_id uuid not null references public.documents(id) on delete cascade,
  tract_id    text not null,
  page_no     integer not null,
  text        text not null,
  -- 'text layer': the PDF's own text (born-digital, or OCR'd by the county);
  -- 'model:<model id>': transcribed from the page image by that model while the program read the document
  source      text not null default 'text layer',
  created_at  timestamptz not null default now(),
  search      tsvector generated always as (to_tsvector('english', text)) stored,
  unique (document_id, page_no)
);
alter table public.pages add column if not exists created_at timestamptz not null default now();

-- Which version of each file its page text came from, '<sha256>:run' (every page, transcribed where needed)
-- or '<sha256>:layer' (text layer only), so unchanged files aren't sent again.
alter table public.documents add column if not exists text_indexed_sha text;

-- page_text: the one place other tools read page text from, so nothing is OCR'd twice. One row per page:
--   tract_id, file_name, storage_path (in the title-packages bucket), sha256 (fingerprint of the file: the
--   same scan on another tract has the same value), instrument_id, instrument_type, page_no (from 1),
--   text, source, complete (true when every page of the file has text: the run transcribed what the PDF
--   lacked), created_at.
-- Look up a file you are about to OCR by its sha256 first:
--   select page_no, text from page_text where sha256 = '<sha256 of the file>' and complete order by page_no;
create or replace view public.page_text with (security_invoker = true) as
  select p.tract_id, d.file_name, d.storage_path, d.sha256, d.instrument_id, d.instrument_type, p.page_no,
         p.text, p.source, coalesce(d.text_indexed_sha like '%:run', false) as complete, p.created_at,
         p.document_id
  from public.pages p join public.documents d on d.id = p.document_id;

create index if not exists pages_search on public.pages using gin (search);
create index if not exists pages_tract  on public.pages (tract_id);

-- Any words in the page text: 'right of way Section 21', 'Hendrickson heirs'.
create or replace function public.search_pages(q text, tract text default null)
returns table (tract_id text, instrument_id text, instrument_type text, file_name text, storage_path text,
               page_no integer, snippet text, rank real)
language sql stable as $$
  select p.tract_id, d.instrument_id, d.instrument_type, d.file_name, d.storage_path, p.page_no,
         ts_headline('english', p.text, websearch_to_tsquery('english', q),
                     'MaxFragments=2, MaxWords=25, MinWords=8, StartSel=**, StopSel=**') as snippet,
         ts_rank(p.search, websearch_to_tsquery('english', q)) as rank
  from public.pages p join public.documents d on d.id = p.document_id
  where p.search @@ websearch_to_tsquery('english', q) and (tract is null or p.tract_id = tract)
  order by rank desc
  limit 200
$$;

-- --------------------------------------------------------------------------------------- website actions
-- Submit: the agent has uploaded every file; queue the package for the worker.
create or replace function public.submit_package(package uuid) returns public.packages
language plpgsql security definer set search_path = public as $$
declare p public.packages;
begin
  update public.packages k
     set status = 'queued', submitted_at = now(),
         file_count = (select count(*) from public.package_files f where f.package_id = k.id),
         total_bytes = coalesce((select sum(bytes) from public.package_files f where f.package_id = k.id), 0),
         problems = null, error = null
   where k.id = package and k.status in ('uploading', 'returned', 'failed')
     and (k.uploaded_by = auth.uid() or public.is_staff())
  returning * into p;
  if p.id is null then
    raise exception 'Package not found, not yours, or already queued';
  end if;
  if p.file_count = 0 then
    raise exception 'Upload at least one file before submitting';
  end if;
  return p;
end $$;

-- Add more files to a package that came back: reopen it for uploads.
create or replace function public.reopen_package(package uuid) returns public.packages
language plpgsql security definer set search_path = public as $$
declare p public.packages;
begin
  update public.packages k set status = 'uploading'
   where k.id = package and k.status in ('returned', 'failed', 'done')
     and (k.uploaded_by = auth.uid() or public.is_staff())
  returning * into p;
  if p.id is null then raise exception 'Package not found, not yours, or still being read'; end if;
  return p;
end $$;

create or replace function public.cancel_package(package uuid) returns public.packages
language plpgsql security definer set search_path = public as $$
declare p public.packages;
begin
  update public.packages k set status = 'cancelled', finished_at = now()
   where k.id = package and k.status in ('uploading', 'queued', 'returned', 'failed')
     and (k.uploaded_by = auth.uid() or public.is_staff())
  returning * into p;
  if p.id is null then raise exception 'Package not found, not yours, or already being read'; end if;
  return p;
end $$;

-- A landman or admin marks a flag confirmed, dismissed or fixed.
create or replace function public.review_flag(flag bigint, new_status text) returns public.flags
language plpgsql security definer set search_path = public as $$
declare f public.flags;
begin
  if not public.is_staff() then raise exception 'Only landmen and admins review flags'; end if;
  update public.flags set status = new_status,
         reviewed_by = (select coalesce(full_name, email) from public.profiles where user_id = auth.uid()),
         reviewed_at = now()
   where id = flag
  returning * into f;
  return f;
end $$;

-- -------------------------------------------------------------------------------------------- the worker
-- Take the oldest queued package (only the program's service key may call this). Two workers never get the
-- same package. A package whose worker stopped sending heartbeats for 30 minutes is taken again.
create or replace function public.claim_package(worker_name text) returns setof public.packages
language sql security definer set search_path = public as $$
  update public.packages k
     set status = 'running', worker = worker_name, started_at = now(), heartbeat_at = now(),
         attempts = k.attempts + 1, progress_done = null, progress_total = null,
         progress_note = 'Downloading files', error = null, problems = null, log = null
   where k.id = (select id from public.packages
                  where status = 'queued'
                     or (status = 'running' and heartbeat_at < now() - interval '30 minutes' and attempts < 3)
                  order by submitted_at nulls last
                  limit 1
                  for update skip locked)
  returning k.*
$$;

-- ------------------------------------------------------------------------------------------ access (RLS)
alter table public.profiles      enable row level security;
alter table public.packages      enable row level security;
alter table public.package_files enable row level security;
alter table public.pages         enable row level security;

drop policy if exists "see own profile, staff see all" on public.profiles;
create policy "see own profile, staff see all" on public.profiles for select to authenticated
  using (user_id = auth.uid() or public.is_staff());
drop policy if exists "edit own name" on public.profiles;
create policy "edit own name" on public.profiles for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "see own packages, staff see all" on public.packages;
create policy "see own packages, staff see all" on public.packages for select to authenticated
  using (uploaded_by = auth.uid() or public.is_staff());
drop policy if exists "create own packages" on public.packages;
create policy "create own packages" on public.packages for insert to authenticated
  with check (uploaded_by = auth.uid() and status = 'uploading');
drop policy if exists "edit own package while uploading" on public.packages;
create policy "edit own package while uploading" on public.packages for update to authenticated
  using (uploaded_by = auth.uid() and status = 'uploading')
  with check (uploaded_by = auth.uid() and status = 'uploading');

drop policy if exists "see files of visible packages" on public.package_files;
create policy "see files of visible packages" on public.package_files for select to authenticated
  using (exists (select 1 from public.packages k where k.id = package_id
                 and (k.uploaded_by = auth.uid() or public.is_staff())));
drop policy if exists "add files while uploading" on public.package_files;
create policy "add files while uploading" on public.package_files for insert to authenticated
  with check (exists (select 1 from public.packages k where k.id = package_id
                      and k.uploaded_by = auth.uid() and k.status = 'uploading'
                      and starts_with(storage_path, 'tracts/' || k.tract_id || '/originals/')));
drop policy if exists "replace files while uploading" on public.package_files;
create policy "replace files while uploading" on public.package_files for update to authenticated
  using (exists (select 1 from public.packages k where k.id = package_id
                 and k.uploaded_by = auth.uid() and k.status = 'uploading'))
  with check (exists (select 1 from public.packages k where k.id = package_id
                      and k.uploaded_by = auth.uid() and k.status = 'uploading'
                      and starts_with(storage_path, 'tracts/' || k.tract_id || '/originals/')));
drop policy if exists "remove files while uploading" on public.package_files;
create policy "remove files while uploading" on public.package_files for delete to authenticated
  using (exists (select 1 from public.packages k where k.id = package_id
                 and k.uploaded_by = auth.uid() and k.status = 'uploading'));

drop policy if exists "signed-in users can read" on public.pages;
create policy "signed-in users can read" on public.pages for select to authenticated using (true);

revoke all on public.profiles, public.packages, public.package_files, public.pages from anon;
grant select, update (full_name) on public.profiles to authenticated;
grant select on public.packages to authenticated;
grant select, delete on public.package_files to authenticated;
grant insert (tract_id, project, county, acreage, legal_description, notes) on public.packages to authenticated;
grant update (project, county, acreage, legal_description, notes) on public.packages to authenticated;
grant insert (package_id, rel_path, storage_path, bytes, content_type, sha256) on public.package_files to authenticated;
grant update (storage_path, bytes, content_type, sha256, uploaded_at) on public.package_files to authenticated;
grant select on public.pages, public.page_text to authenticated;
grant select on public.page_text to service_role;
grant all on public.profiles, public.packages, public.package_files, public.pages to service_role;
grant usage, select on all sequences in schema public to service_role, authenticated;

revoke execute on function public.submit_package(uuid), public.reopen_package(uuid), public.cancel_package(uuid),
  public.review_flag(bigint, text), public.search_pages(text, text), public.claim_package(text),
  public.my_role(), public.is_staff() from public, anon;
grant execute on function public.submit_package(uuid), public.reopen_package(uuid), public.cancel_package(uuid),
  public.review_flag(bigint, text), public.search_pages(text, text), public.my_role(), public.is_staff()
  to authenticated, service_role;
grant execute on function public.claim_package(text) to service_role;

-- Live progress on the website: the package page listens for changes to its row.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime'
                     and schemaname = 'public' and tablename = 'packages') then
    alter publication supabase_realtime add table public.packages;
  end if;
end $$;

-- ------------------------------------------------------------------------------------------------ storage
-- Agents upload straight into the tract's originals folder, but only for a package of theirs that is still
-- uploading. Everyone signed in can already read the bucket (schema.sql).
drop policy if exists "agents upload to their open packages" on storage.objects;
create policy "agents upload to their open packages" on storage.objects for insert to authenticated
  with check (bucket_id = 'title-packages' and exists (
    select 1 from public.packages k
     where k.uploaded_by = auth.uid() and k.status = 'uploading'
       and starts_with(name, 'tracts/' || k.tract_id || '/originals/')));
drop policy if exists "agents replace files in their open packages" on storage.objects;
create policy "agents replace files in their open packages" on storage.objects for update to authenticated
  using (bucket_id = 'title-packages' and exists (
    select 1 from public.packages k
     where k.uploaded_by = auth.uid() and k.status = 'uploading'
       and starts_with(name, 'tracts/' || k.tract_id || '/originals/')))
  with check (bucket_id = 'title-packages');
