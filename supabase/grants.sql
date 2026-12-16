-- Run this once if you already ran schema.sql (Supabase > SQL Editor > New query > Run).
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles, public.settings, public.members, public.prices, public.tickets to authenticated;
