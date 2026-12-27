-- Update 9: prints. Crews redline prints and enter footage inside LineworX, on the same projects as their tickets.
-- Run once in Supabase > SQL Editor > New query > Run (after 008_prices_office_only.sql). Safe to run again.
-- The office opens every print. Crews open the prints of the projects they can use (Setup > Projects).
-- Prints of removed projects are kept, and only the office can open them.

create table if not exists public.prints (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies on delete cascade,
  project_id uuid not null references public.projects on delete cascade,
  file_name text not null,
  storage_path text not null,        -- <company>/<project>/<file> in the "prints" bucket
  page_count int,
  uploaded_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists prints_project on public.prints (project_id);

create or replace function public.can_open_project(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from projects where id = p and company_id = my_company() and (is_office()
    or (active and (crew_ids is null or cardinality(crew_ids) = 0 or auth.uid() = any (crew_ids)))));
$$;
create or replace function public.can_open_print(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select can_open_project((select project_id from prints where id = p));
$$;

-- Markups. Positions are in PDF page points.
create table if not exists public.redlines (
  id uuid primary key,
  print_id uuid not null references public.prints on delete cascade,
  page int not null,
  kind text not null check (kind in ('pen','line','arrow','cloud','strike','text')),
  color text not null default '#e00000',
  data jsonb not null,
  author uuid default auth.uid() references auth.users on delete set null,
  author_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);
create index if not exists redlines_print on public.redlines (print_id, page);

-- The as-built change log.
create table if not exists public.changes (
  id uuid primary key,
  print_id uuid not null references public.prints on delete cascade,
  redline_id uuid references public.redlines on delete set null,
  page int not null,
  change_type text not null check (change_type in ('footage','pole','splice','terminal','cable','note','other')),
  item text, planned text, as_built text, comment text,
  author uuid default auth.uid() references auth.users on delete set null,
  author_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);
create index if not exists changes_print on public.changes (print_id);

-- Symbols taught to the app (a pole circle, a terminal box). Shared by the whole company.
create table if not exists public.symbols (
  id uuid primary key,
  company_id uuid not null default public.my_company() references public.companies on delete cascade,
  name text not null,
  kind text not null check (kind in ('pole','terminal','splice','other')),
  w int not null, h int not null, scale real not null default 2,
  mask text not null, preview text,
  author uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);
create index if not exists symbols_company on public.symbols (company_id);

-- Pins, cable runs, and the numbers entered at each pin.
create table if not exists public.locations (
  id uuid primary key,
  print_id uuid not null references public.prints on delete cascade,
  page int not null,
  kind text not null check (kind in ('pole','terminal','splice','other')),
  label text,
  x real not null, y real not null,
  source text not null default 'manual' check (source in ('manual','found')),
  symbol_id uuid,
  callout jsonb,
  author uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);
create index if not exists locations_print on public.locations (print_id, page);

create table if not exists public.runs (
  id uuid primary key,
  print_id uuid not null references public.prints on delete cascade,
  page int not null,
  cable_size text not null,
  label text,
  points jsonb not null, spans jsonb not null, planned_ft numeric,
  author uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);
create index if not exists runs_print on public.runs (print_id, page);

create table if not exists public.entries (
  id uuid primary key,
  print_id uuid not null references public.prints on delete cascade,
  location_id uuid references public.locations on delete set null,
  run_id uuid references public.runs on delete set null,
  page int not null,
  work_date date not null default current_date,
  crew_name text, cable_size text, cable_key text,
  footage numeric, coil numeric,
  reading numeric, reading_out numeric, coil_in numeric, coil_out numeric,
  notes text,
  author uuid default auth.uid() references auth.users on delete set null,
  author_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false
);
create index if not exists entries_print on public.entries (print_id);

-- ---------- the billing week lock ----------
-- Every version of what billing is worked out from, stamped with the database's own clock. Replaying it gives a
-- finished week the same bill every time; later changes bill only the difference, in the week they are made.
create table if not exists public.billing_history (
  id bigint generated always as identity primary key,
  at timestamptz not null default clock_timestamp(),
  print_id uuid not null references public.prints on delete cascade,
  kind text not null check (kind in ('entries','locations','runs')),
  row_id uuid not null,
  data jsonb not null
);
create index if not exists billing_history_print on public.billing_history (print_id, id);

-- The parts of a row that can change a bill. Moving a pin or its callout box is not one of them.
create or replace function public.billing_part(kind text, r jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select case kind
    when 'locations' then jsonb_build_array(r->'kind', r->'deleted', r->'callout'->'term_type', r->'callout' ? 'ends_at', r->'callout'->'ends_at')
    when 'runs' then r - array['updated_at','label','spans','planned_ft','author']
    else r - array['updated_at','notes','author','author_name']
  end;
$$;
create or replace function public.keep_billing_history() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and billing_part(tg_table_name, to_jsonb(old)) = billing_part(tg_table_name, to_jsonb(new)) then return null; end if;
  insert into billing_history (print_id, kind, row_id, data) values (new.print_id, tg_table_name, new.id, to_jsonb(new));
  return null;
end $$;
revoke execute on function public.keep_billing_history() from public, anon, authenticated;

-- ---------- who can see and change what ----------
alter table public.prints enable row level security;
alter table public.symbols enable row level security;
alter table public.billing_history enable row level security;

drop policy if exists "open prints" on public.prints;
create policy "open prints" on public.prints for select using (can_open_project(project_id));
drop policy if exists "office adds prints" on public.prints;
create policy "office adds prints" on public.prints for insert
  with check (company_id = my_company() and is_office() and company_ok() and can_open_project(project_id));
drop policy if exists "office changes prints" on public.prints;
create policy "office changes prints" on public.prints for update
  using (company_id = my_company() and is_office()) with check (company_id = my_company() and can_open_project(project_id));
drop policy if exists "office deletes prints" on public.prints;
create policy "office deletes prints" on public.prints for delete using (company_id = my_company() and is_office());

drop policy if exists "company symbols" on public.symbols;
create policy "company symbols" on public.symbols for all using (company_id = my_company()) with check (company_id = my_company());

drop policy if exists "office reads billing history" on public.billing_history;
create policy "office reads billing history" on public.billing_history for select using (is_office() and can_open_print(print_id));

do $$ declare t text; begin
  foreach t in array array['redlines','changes','locations','runs','entries'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "print work" on public.%I', t);
    -- Saving a change marks a row as deleted; nothing is really removed from here.
    execute format('create policy "print work" on public.%I for all using (can_open_print(print_id)) with check (can_open_print(print_id))', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
  end loop;
  foreach t in array array['locations','runs','entries'] loop
    execute format('drop trigger if exists keep_billing_history on public.%I', t);
    execute format('create trigger keep_billing_history after insert or update on public.%I for each row execute function public.keep_billing_history()', t);
  end loop;
  foreach t in array array['redlines','changes','locations','runs','entries','symbols'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

revoke all on public.prints, public.symbols, public.billing_history from anon, authenticated;
grant select, insert, update, delete on public.prints to authenticated;
grant select, insert, update on public.symbols to authenticated;
grant select on public.billing_history to authenticated;
grant all on public.prints, public.symbols, public.billing_history, public.redlines, public.changes, public.locations, public.runs, public.entries to service_role;
revoke execute on function public.can_open_project(uuid), public.can_open_print(uuid) from public, anon;
grant execute on function public.can_open_project(uuid), public.can_open_print(uuid) to authenticated;

-- A print ticket belongs to its project even if the project # changes later.
alter table public.tickets add column if not exists project_id uuid references public.projects on delete set null;

-- ---------- files ----------
insert into storage.buckets (id, name, public) values ('prints', 'prints', false), ('billing', 'billing', false) on conflict (id) do nothing;
drop policy if exists "read prints" on storage.objects;
create policy "read prints" on storage.objects for select to authenticated
  using (bucket_id = 'prints' and public.can_open_project(((storage.foldername(name))[2])::uuid));
drop policy if exists "office uploads prints" on storage.objects;
create policy "office uploads prints" on storage.objects for insert to authenticated
  with check (bucket_id = 'prints' and public.is_office() and public.company_ok()
    and (storage.foldername(name))[1] = public.my_company()::text and public.can_open_project(((storage.foldername(name))[2])::uuid));
drop policy if exists "office deletes print files" on storage.objects;
create policy "office deletes print files" on storage.objects for delete to authenticated
  using (bucket_id = 'prints' and public.is_office() and (storage.foldername(name))[1] = public.my_company()::text);
-- The weekly billing template holds rates. Path: <company>/<file>
drop policy if exists "office reads billing files" on storage.objects;
create policy "office reads billing files" on storage.objects for select to authenticated
  using (bucket_id = 'billing' and public.is_office() and (storage.foldername(name))[1] = public.my_company()::text);
drop policy if exists "office uploads billing files" on storage.objects;
create policy "office uploads billing files" on storage.objects for insert to authenticated
  with check (bucket_id = 'billing' and public.is_office() and (storage.foldername(name))[1] = public.my_company()::text);

-- ---------- logins the office hands out ----------
-- Making a login needs the secret key, so that part is in supabase/functions/crew-logins. It asks this first.
create or replace function public.can_set_password(member uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select is_office() and member <> auth.uid()
    and exists (select 1 from profiles where id = member and company_id = my_company())
    and not exists (select 1 from companies where owner_id = member);   -- owners change their own
$$;
revoke execute on function public.can_set_password(uuid) from public, anon;
grant execute on function public.can_set_password(uuid) to authenticated;
