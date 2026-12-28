-- Update 10: a week locks when it ends. After that its tickets can't be added, changed or deleted, and changing the
-- money rules doesn't change what it paid. The office can unlock a week to fix a mistake; it locks itself again
-- after 24 hours, or sooner with the Lock button.
-- Run once in Supabase > SQL Editor > New query > Run (after 009_prints.sql). Safe to run again.
-- Weeks that are already over lock as soon as this is run.

create table if not exists public.week_unlocks (
  id bigint generated always as identity primary key,
  company_id uuid not null default public.my_company() references public.companies on delete cascade,
  week date not null,                                   -- first day of the week
  opened_at timestamptz not null default now(),
  closes_at timestamptz not null default now() + interval '24 hours',
  opened_by uuid default auth.uid() references auth.users on delete set null
);
create index if not exists week_unlocks_week on public.week_unlocks (company_id, week);

-- The money rules a finished week was paid by, kept from just before they were first changed after it ended.
create table if not exists public.week_rules (
  company_id uuid not null references public.companies on delete cascade,
  week date not null,
  rules jsonb not null,
  primary key (company_id, week)
);

create or replace function public.week_of(c uuid, d date) returns date
language sql stable security definer set search_path = public as $$
  select d - ((extract(dow from d)::int - coalesce((select week_start from settings where company_id = c), 0) + 7) % 7);
$$;
-- Is the week this day falls in over (Eastern time), and not unlocked right now?
create or replace function public.week_locked(c uuid, d date) returns boolean
language sql stable security definer set search_path = public as $$
  select week_of(c, d) + 7 <= (now() at time zone 'America/New_York')::date
    and not exists (select 1 from week_unlocks where company_id = c and week = week_of(c, d) and closes_at > now());
$$;

-- ---------- tickets ----------
create or replace function public.ticket_week_lock() returns trigger
language plpgsql security definer set search_path = public as $$
declare a jsonb; b jsonb;
begin
  if auth.uid() is null then return coalesce(new, old); end if;   -- the SQL editor and the payment system
  if tg_op = 'INSERT' then
    -- Saving a ticket that is already there comes through here first, then through the UPDATE part below.
    if exists (select 1 from tickets where id = new.id) then return new; end if;
    -- Print work follows its own lock (billing_history), so its ticket may be written after the week ends.
    if week_locked(new.company_id, new.date) and not (new.source = 'print' and new.lines = '[]') then
      raise exception 'That week is locked. Ask the office to unlock it' using errcode = 'P0L01';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if week_locked(old.company_id, old.date) and not (old.source = 'print' and old.lines = '[]' and old.roster = '{}') then
      raise exception 'That week is locked. Unlock it first' using errcode = 'P0L01';
    end if;
    return old;
  end if;
  if week_locked(old.company_id, old.date) or week_locked(new.company_id, new.date) then
    a := to_jsonb(old) - array['print_lines','updated_at','project_id','total'];
    b := to_jsonb(new) - array['print_lines','updated_at','project_id','total'];
    -- Who worked can still be filled in by the office when nobody was picked.
    if old.roster = '{}' and is_office() then
      a := jsonb_set(a - 'roster', '{detail}', (a->'detail') - 'mh');
      b := jsonb_set(b - 'roster', '{detail}', (b->'detail') - 'mh');
    end if;
    if a <> b then raise exception 'That week is locked. Ask the office to unlock it' using errcode = 'P0L01'; end if;
  end if;
  return new;
end $$;
revoke execute on function public.ticket_week_lock() from public, anon, authenticated;
drop trigger if exists ticket_week_lock on public.tickets;
-- Triggers run in name order: this one comes after ticket_strip_money.
create trigger ticket_week_lock before insert or update or delete on public.tickets for each row execute function public.ticket_week_lock();

-- ---------- deleting a print ----------
-- A print takes its footage and that footage's billing with it. The locked weeks it has work in, first days, office only:
create or replace function public.print_locked_weeks(p uuid) returns setof date
language sql stable security definer set search_path = public as $$
  with pr as (select company_id from prints where id = p and company_id = my_company() and is_office()),
    h as (select kind, data, at from billing_history where print_id = p),
    days as (
      -- Pins and cables only bill once footage is entered on them.
      select (at at time zone 'America/New_York')::date as d from h where at >= (select min(at) from h where kind = 'entries')
      union select (data->>'work_date')::date from h where kind = 'entries')
  select distinct week_of(pr.company_id, d) from pr, days where week_locked(pr.company_id, d) order by 1;
$$;
create or replace function public.print_delete_lock() returns trigger
language plpgsql security definer set search_path = public as $$
declare w date;
begin
  -- The SQL editor, and a print that goes because its whole project or company does.
  if auth.uid() is null or pg_trigger_depth() > 1 then return old; end if;
  select min(x) into w from print_locked_weeks(old.id) x;
  if w is not null then
    raise exception 'This print has work in the week of %, which is locked. Unlock that week first', to_char(w, 'Mon FMDD') using errcode = 'P0L01';
  end if;
  return old;
end $$;
revoke execute on function public.print_locked_weeks(uuid), public.print_delete_lock() from public, anon, authenticated;
grant execute on function public.print_locked_weeks(uuid) to authenticated;
drop trigger if exists print_delete_lock on public.prints;
create trigger print_delete_lock before delete on public.prints for each row execute function public.print_delete_lock();

-- ---------- money rules ----------
create or replace function public.money_rules(c uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'settings', (select to_jsonb(s) from settings s where company_id = c),
    'books', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'crew_pct', crew_pct, 'retainer_pct', retainer_pct, 'day_deduct', day_deduct, 'split_mode', split_mode, 'pay_mode', pay_mode)) from price_books where company_id = c), '[]'),
    'projects', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'number', number, 'crew_pct', crew_pct, 'retainer_pct', retainer_pct, 'day_deduct', day_deduct, 'split_mode', split_mode, 'pay_mode', pay_mode)) from projects where company_id = c), '[]'),
    'members', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'pct', pct, 'extra', extra, 'active', active)) from members where company_id = c), '[]'),
    'rates', coalesce((select jsonb_object_agg(member_id, hourly_rate) from member_rates where company_id = c), '{}'));
$$;
-- Just before a rule changes, finished weeks that don't have their rules kept yet get them as they still are.
create or replace function public.keep_week_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare c uuid := coalesce(new.company_id, old.company_id);
begin
  insert into week_rules (company_id, week, rules)
    select c, w.week, money_rules(c)
      from (select distinct week_of(c, date) as week from tickets where company_id = c) w
     where w.week + 7 <= (now() at time zone 'America/New_York')::date and exists (select 1 from companies where id = c)
    on conflict do nothing;
  return coalesce(new, old);
end $$;
do $$ declare t text; begin
  foreach t in array array['settings','price_books','projects','members','member_rates'] loop
    execute format('drop trigger if exists keep_week_rules on public.%I', t);
    execute format('create trigger keep_week_rules before insert or update or delete on public.%I for each row execute function public.keep_week_rules()', t);
  end loop;
end $$;

-- ---------- unlocking (office only) ----------
create or replace function public.unlock_week(d date) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare c uuid := my_company(); w date := week_of(my_company(), d); t timestamptz;
begin
  if c is null or not is_office() then raise exception 'Only the office can unlock a week'; end if;
  select closes_at into t from week_unlocks where company_id = c and week = w and closes_at > now();
  if found then return t; end if;
  insert into week_unlocks (company_id, week) values (c, w) returning closes_at into t;
  return t;
end $$;
create or replace function public.lock_week(d date) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_office() then raise exception 'Only the office can lock a week'; end if;
  update week_unlocks set closes_at = now() where company_id = my_company() and week = week_of(my_company(), d) and closes_at > now();
end $$;
-- For a week paid by the wrong rules: use the rules as they are now. Only while the week is unlocked.
create or replace function public.use_current_rules(d date) returns void
language plpgsql security definer set search_path = public as $$
declare c uuid := my_company();
begin
  if not is_office() then raise exception 'Only the office can change a week''s money rules'; end if;
  if week_locked(c, d) then raise exception 'That week is locked. Unlock it first'; end if;
  insert into week_rules (company_id, week, rules) values (c, week_of(c, d), money_rules(c))
    on conflict (company_id, week) do update set rules = excluded.rules;
end $$;

alter table public.week_unlocks enable row level security;
alter table public.week_rules enable row level security;
revoke all on public.week_unlocks, public.week_rules from anon, authenticated;
grant select on public.week_unlocks, public.week_rules to authenticated;
grant all on public.week_unlocks, public.week_rules to service_role;
drop policy if exists "company sees unlocked weeks" on public.week_unlocks;
create policy "company sees unlocked weeks" on public.week_unlocks for select using (company_id = public.my_company());
drop policy if exists "office reads week rules" on public.week_rules;
create policy "office reads week rules" on public.week_rules for select using (company_id = public.my_company() and public.is_office());
revoke execute on function public.week_of(uuid, date), public.week_locked(uuid, date), public.money_rules(uuid), public.keep_week_rules(),
  public.unlock_week(date), public.lock_week(date), public.use_current_rules(date) from public, anon, authenticated;
grant execute on function public.unlock_week(date), public.lock_week(date), public.use_current_rules(date) to authenticated;
