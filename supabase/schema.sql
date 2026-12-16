-- Crew Tickets & Billing: database setup.
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run.
-- Safe to run once on a new, empty project.

-- ---------- people ----------
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  email text,
  name text,
  role text not null default 'crew' check (role in ('office','crew')),
  approved boolean not null default false,
  created_at timestamptz not null default now()
);

-- The first person to sign up becomes the office account (approved).
-- Everyone after that starts as crew and must be approved by the office.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare is_first boolean;
begin
  select not exists (select 1 from public.profiles where role = 'office') into is_first;
  insert into public.profiles (id, email, name, role, approved)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'name', split_part(new.email,'@',1)),
          case when is_first then 'office' else 'crew' end, is_first);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_office() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'office' and approved);
$$;
create or replace function public.is_approved() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and approved);
$$;

-- ---------- settings, crew list, prices ----------
create table public.settings (
  id int primary key default 1 check (id = 1),
  crew_pct numeric not null default 30,        -- crew pool, % of billed (before retainer)
  retainer_pct numeric not null default 6.5,   -- retainer, % of billed
  day_deduct numeric not null default 350,     -- $ taken off the crew pool per day worked
  week_start int not null default 0,           -- 0 = Sunday
  split_mode text not null default 'rescale' check (split_mode in ('rescale','even','company','fillin')),
  updated_at timestamptz not null default now()
);
insert into public.settings (id) values (1);

create table public.members (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  pct numeric not null default 0,
  extra boolean not null default false,
  active boolean not null default true,
  sort int not null default 0
);
insert into public.members (name, pct, sort) values
  ('DON GILLESPI', 33.3, 1), ('ANTHONY CHRISTIE', 33.3, 2), ('JEFF SEVILLE', 33.3, 3);

create table public.prices (
  code text primary key,
  description text not null default '',
  unit text not null default 'EA',
  price numeric not null default 0,
  sort int not null default 0
);
insert into public.prices (code, description, unit, price, sort) values
  ('V301','Place underground: cable/pipe, open conduit','FT',0.84,1),
  ('V302','Place underground: cable/pipe, occupied conduit','FT',0.98,2),
  ('V303','Place underground: cable/pipe simultaneously','FT',0.25,3),
  ('V304','Place underground: pull tape, open conduit/innerduct','FT',0.33,4),
  ('V317','Remove underground: cable <=900 pair','FT',0.54,5),
  ('V318','Remove underground: cable >900 pair','FT',1.12,6),
  ('V319','Remove underground: add''l facilities simultaneously','FT',0.45,7),
  ('V330','Maintain underground: pump MH >250 cu ft','EA',183.66,8),
  ('V399','Manhole setup, underground','EA',138.45,9),
  ('V701B','CDL truck driver, normal rate','HR',32.05,10),
  ('V704B','General laborer, normal rate','HR',26.12,11),
  ('V705B','Working foreman, normal rate','HR',36.78,12),
  ('V706B','Lineman, normal rate','HR',36.78,13),
  ('V751','Hourly vehicle rate, large vehicle','HR',26.13,14),
  ('V752','Hourly vehicle rate, medium vehicle','HR',15.75,15);

-- ---------- tickets ----------
create table public.tickets (
  id text primary key,                 -- made on the phone, so offline saves never duplicate
  date date not null,
  job text not null,
  city text,
  crew text,
  roster uuid[] not null default '{}', -- members who worked
  detail jsonb not null default '{}',  -- runs, reels, manholes, hours as entered
  lines jsonb not null default '[]',   -- [{code,qty,price,description,unit}] priced at save
  total numeric not null default 0,
  created_by uuid default auth.uid() references auth.users,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index tickets_date on public.tickets (date);

-- ---------- security: who can see and change what ----------
alter table public.profiles enable row level security;
alter table public.settings enable row level security;
alter table public.members  enable row level security;
alter table public.prices   enable row level security;
alter table public.tickets  enable row level security;

create policy "see self or office sees all" on public.profiles for select using (id = auth.uid() or public.is_office());
create policy "office manages people"       on public.profiles for update using (public.is_office());

create policy "signed in can read settings" on public.settings for select using (auth.uid() is not null);
create policy "office edits settings"       on public.settings for update using (public.is_office());

create policy "signed in can read crew"     on public.members for select using (auth.uid() is not null);
create policy "office edits crew"           on public.members for all using (public.is_office()) with check (public.is_office());

create policy "signed in can read prices"   on public.prices for select using (auth.uid() is not null);
create policy "office edits prices"         on public.prices for all using (public.is_office()) with check (public.is_office());

create policy "crew sees own, office sees all" on public.tickets for select
  using (created_by = auth.uid() or public.is_office());
create policy "approved people add tickets"    on public.tickets for insert
  with check (public.is_approved() and (created_by = auth.uid() or public.is_office()));
create policy "crew edits own, office edits all" on public.tickets for update
  using (public.is_office() or (created_by = auth.uid() and public.is_approved()));
create policy "office deletes tickets"         on public.tickets for delete using (public.is_office());

-- ---------- table access for signed-in users ----------
-- Newer Supabase projects don't grant table access automatically.
-- The row rules above still decide which rows each person can see or change.
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles, public.settings, public.members, public.prices, public.tickets to authenticated;
