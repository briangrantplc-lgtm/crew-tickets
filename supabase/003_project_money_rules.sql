-- Update 3: money rules for each project (and each project type).
-- Run once in Supabase > SQL Editor > New query > Run (after 002_project_types.sql).
-- Blank values fall back: project -> project type -> main settings.

alter table public.projects
  add column crew_pct numeric,      -- crew pool, % of billed
  add column retainer_pct numeric,  -- retainer, % of billed
  add column day_deduct numeric,    -- $ taken off the crew pool per day worked
  add column split_mode text check (split_mode in ('rescale','even','company','fillin'));

alter table public.price_books
  add column day_deduct numeric,
  add column split_mode text check (split_mode in ('rescale','even','company','fillin'));
