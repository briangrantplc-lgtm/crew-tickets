-- Update 2: project types, each with its own codes and prices, and a project list.
-- Run once in Supabase > SQL Editor > New query > Run (after schema.sql).
-- Keeps every existing ticket and price: they all go under the first project type.

-- ---------- project types (each has its own price list) ----------
create table public.price_books (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  form text not null default 'simple' check (form in ('underground','simple')), -- which ticket layout crews see
  crew_pct numeric,       -- blank = use the main setting
  retainer_pct numeric,   -- blank = use the main setting
  active boolean not null default true,
  sort int not null default 0
);
insert into public.price_books (name, form, sort) values ('Underground wreck-out (PA Philly Market)', 'underground', 1);

-- ---------- prices now belong to a project type ----------
alter table public.prices add column book_id uuid references public.price_books on delete cascade;
update public.prices set book_id = (select id from public.price_books order by sort limit 1);
alter table public.prices alter column book_id set not null;
alter table public.prices drop constraint prices_pkey;
alter table public.prices add column id uuid not null default gen_random_uuid();
alter table public.prices add primary key (id);
alter table public.prices add constraint prices_book_code unique (book_id, code);

-- ---------- projects ----------
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,   -- the project # crews pick on the ticket
  name text,
  city text,
  book_id uuid not null references public.price_books,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------- tickets remember their project type ----------
alter table public.tickets add column book_id uuid references public.price_books;
update public.tickets set book_id = (select id from public.price_books order by sort limit 1) where book_id is null;
insert into public.projects (number, city, book_id)
  select distinct on (job) job, city, (select id from public.price_books order by sort limit 1)
  from public.tickets order by job, date desc
  on conflict (number) do nothing;

-- ---------- who can see and change what ----------
alter table public.price_books enable row level security;
alter table public.projects enable row level security;
create policy "signed in can read project types" on public.price_books for select using (auth.uid() is not null);
create policy "office edits project types"       on public.price_books for all using (public.is_office()) with check (public.is_office());
create policy "signed in can read projects"      on public.projects for select using (auth.uid() is not null);
create policy "office edits projects"            on public.projects for all using (public.is_office()) with check (public.is_office());
grant select, insert, update, delete on public.price_books, public.projects to authenticated;
