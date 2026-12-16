-- Update 4: separate company accounts, invite links and subscriptions.
-- Run once in Supabase > SQL Editor > New query > Run (after 003_project_money_rules.sql).
-- Everything already in the database becomes the first company, with a free ("comped") plan.
-- Each company only ever sees its own crew, prices, projects, tickets and people.

-- ---------- companies ----------
create table public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner_id uuid references auth.users on delete set null,
  status text not null default 'trial',          -- trial | trialing | active | past_due | canceled | unpaid | incomplete | comped
  trial_ends_at timestamptz not null default now() + interval '14 days',
  current_period_end timestamptz,
  stripe_customer_id text unique,
  stripe_subscription_id text,
  created_at timestamptz not null default now()
);

insert into public.companies (name, owner_id, status)
  select 'My company', (select id from public.profiles where role = 'office' order by created_at limit 1), 'comped';

-- ---------- every row belongs to a company ----------
alter table public.profiles    add column company_id uuid references public.companies on delete cascade;
alter table public.settings    add column company_id uuid references public.companies on delete cascade;
alter table public.members     add column company_id uuid references public.companies on delete cascade;
alter table public.prices      add column company_id uuid references public.companies on delete cascade;
alter table public.price_books add column company_id uuid references public.companies on delete cascade;
alter table public.projects    add column company_id uuid references public.companies on delete cascade;
alter table public.tickets     add column company_id uuid references public.companies on delete cascade;

update public.profiles    set company_id = (select id from public.companies limit 1);
update public.settings    set company_id = (select id from public.companies limit 1);
update public.members     set company_id = (select id from public.companies limit 1);
update public.prices      set company_id = (select id from public.companies limit 1);
update public.price_books set company_id = (select id from public.companies limit 1);
update public.projects    set company_id = (select id from public.companies limit 1);
update public.tickets     set company_id = (select id from public.companies limit 1);

-- The company of whoever is signed in. New rows fill it in by themselves.
create or replace function public.my_company() returns uuid
language sql stable security definer set search_path = public as $$
  select company_id from public.profiles where id = auth.uid();
$$;

alter table public.settings    alter column company_id set default public.my_company();
alter table public.members     alter column company_id set default public.my_company();
alter table public.prices      alter column company_id set default public.my_company();
alter table public.price_books alter column company_id set default public.my_company();
alter table public.projects    alter column company_id set default public.my_company();
alter table public.tickets     alter column company_id set default public.my_company();
alter table public.settings    alter column company_id set not null;
alter table public.members     alter column company_id set not null;
alter table public.prices      alter column company_id set not null;
alter table public.price_books alter column company_id set not null;
alter table public.projects    alter column company_id set not null;
alter table public.tickets     alter column company_id set not null;
create index tickets_company_date on public.tickets (company_id, date);

-- One settings row per company (it used to be a single row with id 1).
alter table public.settings drop constraint if exists settings_id_check;
alter table public.settings drop constraint settings_pkey;
alter table public.settings alter column id drop not null;
alter table public.settings alter column id drop default;
alter table public.settings add primary key (company_id);

-- Project numbers only need to be unique inside one company.
alter table public.projects drop constraint projects_number_key;
alter table public.projects add constraint projects_company_number unique (company_id, number);

-- ---------- invite links ----------
create table public.invites (
  code text primary key default substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
  company_id uuid not null default public.my_company() references public.companies on delete cascade,
  role text not null default 'crew' check (role in ('office','crew')),
  max_uses int,                    -- blank = any number of people can use it
  uses int not null default 0,
  expires_at timestamptz,
  revoked boolean not null default false,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now()
);

-- Lets the sign-up page say which company an invite link is for, before the person has an account.
create or replace function public.invite_info(invite_code text) returns table (company text, role text)
language sql stable security definer set search_path = public as $$
  select c.name, i.role from public.invites i join public.companies c on c.id = i.company_id
  where i.code = invite_code and not i.revoked and (i.expires_at is null or i.expires_at > now())
    and (i.max_uses is null or i.uses < i.max_uses);
$$;

-- ---------- new sign-ups ----------
-- With an invite code: join that company (approved, with the invite's role).
-- Without one: start a new company on a 14-day trial, as its office account.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  pname text := coalesce(nullif(trim(meta->>'name'), ''), split_part(new.email, '@', 1));
  inv public.invites%rowtype;
  cid uuid;
begin
  if coalesce(meta->>'invite', '') <> '' then
    select * into inv from public.invites where code = meta->>'invite' and not revoked
      and (expires_at is null or expires_at > now()) and (max_uses is null or uses < max_uses) for update;
    if not found then raise exception 'invite link is no longer valid'; end if;
    update public.invites set uses = uses + 1 where code = inv.code;
    insert into public.profiles (id, email, name, role, approved, company_id)
      values (new.id, new.email, pname, inv.role, true, inv.company_id);
  else
    insert into public.companies (name, owner_id)
      values (coalesce(nullif(trim(meta->>'company_name'), ''), pname || '''s company'), new.id) returning id into cid;
    insert into public.settings (company_id) values (cid);
    insert into public.price_books (company_id, name, form, sort) values (cid, 'General', 'simple', 1);
    insert into public.profiles (id, email, name, role, approved, company_id)
      values (new.id, new.email, pname, 'office', true, cid);
  end if;
  return new;
end $$;

-- Is the signed-in person's company allowed to save tickets (trial running or subscription paid)?
create or replace function public.company_ok() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.companies c where c.id = public.my_company() and (
    c.status in ('active', 'trialing', 'comped', 'past_due') or (c.status = 'trial' and c.trial_ends_at > now())));
$$;

-- ---------- who can see and change what (replaces the old rules) ----------
do $$ declare p record; begin
  for p in select policyname, tablename from pg_policies where schemaname = 'public'
    and tablename in ('profiles','settings','members','prices','price_books','projects','tickets') loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

alter table public.companies enable row level security;
alter table public.invites   enable row level security;

create policy "see own company"      on public.companies for select using (id = public.my_company());
create policy "office renames"       on public.companies for update using (id = public.my_company() and public.is_office());

create policy "see self or office sees company" on public.profiles for select
  using (id = auth.uid() or (company_id = public.my_company() and public.is_office()));
create policy "office manages company people"   on public.profiles for update
  using (company_id = public.my_company() and public.is_office()) with check (company_id = public.my_company());

create policy "office sees invites"    on public.invites for select using (company_id = public.my_company() and public.is_office());
create policy "office makes invites"   on public.invites for insert with check (company_id = public.my_company() and public.is_office());
create policy "office revokes invites" on public.invites for update using (company_id = public.my_company() and public.is_office());

create policy "company reads settings" on public.settings for select using (company_id = public.my_company());
create policy "office edits settings"  on public.settings for update using (company_id = public.my_company() and public.is_office());

create policy "company reads crew"     on public.members for select using (company_id = public.my_company());
create policy "office edits crew"      on public.members for all
  using (company_id = public.my_company() and public.is_office()) with check (company_id = public.my_company() and public.is_office());

create policy "company reads prices"   on public.prices for select using (company_id = public.my_company());
create policy "office edits prices"    on public.prices for all
  using (company_id = public.my_company() and public.is_office()) with check (company_id = public.my_company() and public.is_office());

create policy "company reads types"    on public.price_books for select using (company_id = public.my_company());
create policy "office edits types"     on public.price_books for all
  using (company_id = public.my_company() and public.is_office()) with check (company_id = public.my_company() and public.is_office());

create policy "company reads projects" on public.projects for select using (company_id = public.my_company());
create policy "office edits projects"  on public.projects for all
  using (company_id = public.my_company() and public.is_office()) with check (company_id = public.my_company() and public.is_office());

create policy "crew sees own, office sees company" on public.tickets for select
  using (company_id = public.my_company() and (created_by = auth.uid() or public.is_office()));
create policy "approved people add tickets" on public.tickets for insert
  with check (company_id = public.my_company() and public.is_approved() and public.company_ok()
              and (created_by = auth.uid() or public.is_office()));
create policy "crew edits own, office edits company" on public.tickets for update
  using (company_id = public.my_company() and (public.is_office() or (created_by = auth.uid() and public.is_approved())))
  with check (company_id = public.my_company() and public.company_ok());
create policy "office deletes tickets" on public.tickets for delete
  using (company_id = public.my_company() and public.is_office());

-- ---------- table access ----------
-- People can rename their company, but only the payment system (service key) changes plan fields.
-- People can change name/role/approved on a profile, never which company it belongs to.
grant select on public.companies to authenticated;
grant update (name) on public.companies to authenticated;
revoke update on public.profiles from authenticated;
grant update (name, role, approved) on public.profiles to authenticated;
grant select, insert, update on public.invites to authenticated;
grant execute on function public.invite_info(text) to anon, authenticated;
