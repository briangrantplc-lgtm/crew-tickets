-- Update 8: crews can't get at prices, pay shares or money rules, not even outside the app.
-- Run once in Supabase > SQL Editor > New query > Run (after 007_hourly_pay.sql). Safe to run again.
-- Prices move out of the tickets into ticket_money, which only the office can read, and the database
-- (not the phone) looks up the price when a ticket is saved. Prices on saved tickets stay as they were.

-- "Remove access" now shuts someone out of everything in the database too, not only in the app.
create or replace function public.my_company() returns uuid
language sql stable security definer set search_path = public as $$
  select company_id from public.profiles where id = auth.uid() and approved;
$$;

-- ---------- money for each ticket (office only) ----------
create table if not exists public.ticket_money (
  ticket_id text primary key references public.tickets on delete cascade,
  company_id uuid not null references public.companies on delete cascade,
  prices jsonb not null default '{}',   -- {"V301": 0.84}: the price of each code when it was first saved on this ticket
  total numeric not null default 0
);
create index if not exists ticket_money_company on public.ticket_money (company_id);
alter table public.ticket_money enable row level security;
drop policy if exists "office reads money" on public.ticket_money;
create policy "office reads money" on public.ticket_money for select using (company_id = public.my_company() and public.is_office());
revoke all on public.ticket_money from anon, authenticated;
grant select on public.ticket_money to authenticated;
grant all on public.ticket_money to service_role;

-- Work the crew entered on prints, added to the day's ticket by the office's app (see 009_prints.sql):
-- [{code, qty, note, change}]. change = a correction to a week that was already billed.
alter table public.tickets
  add column if not exists print_lines jsonb not null default '[]',
  add column if not exists source text not null default 'ticket' check (source in ('ticket','print'));

-- Carry over the prices on tickets saved so far. A price of 0 is kept: it was billed that way.
insert into public.ticket_money (ticket_id, company_id, prices, total)
  select t.id, t.company_id,
    coalesce((select jsonb_object_agg(l->>'code', (l->>'price')::numeric) from jsonb_array_elements(t.lines) l where l ? 'price' and l->>'code' is not null), '{}'),
    t.total
  from public.tickets t
  on conflict (ticket_id) do nothing;

-- Take prices out of whatever an app sends, and stop anyone but the office from changing print work.
create or replace function public.ticket_strip_money() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.lines := coalesce((select jsonb_agg(l - 'price') from jsonb_array_elements(new.lines) l), '[]');
  new.total := 0;
  if auth.uid() is not null and not is_office() then
    new.print_lines := case when tg_op = 'UPDATE' then old.print_lines else '[]'::jsonb end;
    new.source := case when tg_op = 'UPDATE' then old.source else 'ticket' end;
  end if;
  return new;
end $$;

-- Price the ticket: codes already on it keep their price, new codes get today's price for the project type.
-- A code with no price yet isn't kept, so it is looked up again the next time the ticket is saved.
create or replace function public.ticket_set_money() returns trigger
language plpgsql security definer set search_path = public as $$
declare kept jsonb;
begin
  select prices into kept from ticket_money where ticket_id = new.id;
  kept := coalesce((select jsonb_object_agg(p.code, p.price) from prices p
                     where p.company_id = new.company_id and p.book_id = new.book_id
                       and p.code in (select l->>'code' from jsonb_array_elements(new.lines || new.print_lines) l)), '{}')
          || coalesce(kept, '{}');
  insert into ticket_money (ticket_id, company_id, prices, total)
    values (new.id, new.company_id, kept,
      coalesce((select round(sum(coalesce((l->>'qty')::numeric, 0) * coalesce((kept->>(l->>'code'))::numeric, 0)), 2)
                  from jsonb_array_elements(new.lines || new.print_lines) l), 0))
    on conflict (ticket_id) do update set prices = excluded.prices, total = excluded.total, company_id = excluded.company_id;
  return null;
end $$;
revoke execute on function public.ticket_strip_money(), public.ticket_set_money() from public, anon, authenticated;

drop trigger if exists ticket_strip_money on public.tickets;
create trigger ticket_strip_money before insert or update on public.tickets for each row execute function public.ticket_strip_money();
drop trigger if exists ticket_set_money on public.tickets;
create trigger ticket_set_money after insert or update on public.tickets for each row execute function public.ticket_set_money();
update public.tickets set updated_at = updated_at;  -- takes the prices out of the tickets saved so far

-- ---------- crews get the lists they need without the money in them ----------
create or replace function public.crew_ref() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when my_company() is null then null else jsonb_build_object(
    'settings', (select jsonb_build_object('week_start', week_start) from settings where company_id = my_company()),
    'members', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'extra', extra, 'active', active, 'sort', sort) order by sort)
       from members where company_id = my_company()), '[]'),
    'prices', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'book_id', book_id, 'code', code, 'description', description, 'unit', unit, 'sort', sort) order by sort)
       from prices where company_id = my_company()), '[]'),
    'books', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'form', form, 'active', active, 'sort', sort, 'pay_mode', pay_mode) order by sort)
       from price_books where company_id = my_company()), '[]'),
    'projects', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'number', number, 'name', name, 'city', city, 'book_id', book_id, 'active', active, 'pay_mode', pay_mode) order by number)
       from projects where company_id = my_company() and active
        and (is_office() or crew_ids is null or cardinality(crew_ids) = 0 or auth.uid() = any (crew_ids))), '[]')
  ) end;
$$;
revoke execute on function public.crew_ref() from public, anon;
grant execute on function public.crew_ref() to authenticated;

drop policy if exists "company reads settings" on public.settings;
drop policy if exists "office reads settings" on public.settings;
create policy "office reads settings" on public.settings for select using (company_id = public.my_company() and public.is_office());
-- These four already have an "office edits" rule that lets the office read them.
drop policy if exists "company reads crew" on public.members;
drop policy if exists "company reads prices" on public.prices;
drop policy if exists "company reads types" on public.price_books;
drop policy if exists "company reads projects" on public.projects;
