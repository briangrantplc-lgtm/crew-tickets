-- Update 11: on hourly projects, crews enter their hours for each day they entered footage on a print.
-- Run once in Supabase > SQL Editor > New query > Run (after 010_week_lock.sql). Safe to run again.

-- The signed-in person's days with footage on hourly projects, and whether that day's hours are in: a ticket for
-- that project and day, from them or their crew, with hours for everyone on it. Days in a locked week are left
-- out, because a crew can't add a ticket there.
create or replace function public.print_hour_days() returns table (project_id uuid, date date, crew text, done boolean)
language sql stable security definer set search_path = public as $$
  with work as (
    select p.id, p.number, e.work_date, array_agg(distinct lower(trim(e.crew_name))) filter (where trim(e.crew_name) <> '') as crews,
      (array_agg(e.crew_name order by e.created_at desc) filter (where trim(e.crew_name) <> ''))[1] as crew
    from entries e join prints pr on pr.id = e.print_id join projects p on p.id = pr.project_id left join price_books b on b.id = p.book_id
    where e.author = auth.uid() and not e.deleted and p.company_id = my_company()
      and coalesce(p.pay_mode, b.pay_mode) = 'hourly' and can_open_project(p.id)
      and e.work_date <= (now() at time zone 'America/New_York')::date and not week_locked(p.company_id, e.work_date)
    group by p.id, p.number, e.work_date)
  select w.id, w.work_date, w.crew, exists (
    select 1 from tickets t
    where t.company_id = my_company() and t.date = w.work_date
      and (t.project_id = w.id or lower(trim(t.job)) = lower(trim(w.number)))
      and (t.created_by = auth.uid() or lower(trim(t.crew)) = any (w.crews))
      and t.roster <> '{}'
      and not exists (select 1 from unnest(t.roster) m where coalesce((t.detail->'mh'->>m::text)::numeric, 0) <= 0))
  from work w order by w.work_date;
$$;
revoke execute on function public.print_hour_days() from public, anon;
grant execute on function public.print_hour_days() to authenticated;
