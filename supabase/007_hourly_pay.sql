-- Update 7: hourly pay as an option per project (or per project type).
-- Blank pay method = production % (how it worked before).
alter table public.projects    add column if not exists pay_mode text check (pay_mode in ('production','hourly'));
alter table public.price_books add column if not exists pay_mode text check (pay_mode in ('production','hourly'));

-- Hourly rates are pay information, so they live in their own table that only the office can read.
create table if not exists public.member_rates (
  member_id uuid primary key references public.members on delete cascade,
  company_id uuid not null default public.my_company() references public.companies on delete cascade,
  hourly_rate numeric not null default 0
);
alter table public.member_rates enable row level security;
drop policy if exists "office manages rates" on public.member_rates;
create policy "office manages rates" on public.member_rates for all
  using (company_id = public.my_company() and public.is_office())
  with check (company_id = public.my_company() and public.is_office());
grant select, insert, update, delete on public.member_rates to authenticated;
grant all on public.member_rates to service_role;
