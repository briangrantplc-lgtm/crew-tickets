-- Update 6: assign projects to crew logins.
-- A project with no crews picked is open to every crew. Once crews are picked,
-- only those crew logins see it on the ticket. The office always sees every project.
alter table public.projects add column if not exists crew_ids uuid[];

drop policy if exists "company reads projects" on public.projects;
create policy "company reads projects" on public.projects for select using (
  company_id = public.my_company()
  and (public.is_office() or crew_ids is null or cardinality(crew_ids) = 0 or auth.uid() = any (crew_ids))
);
