-- Update 5: let the payment functions (which run with the service key) read profiles and update companies.
-- Newer Supabase projects don't give the service key table access automatically.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant execute on all functions in schema public to service_role;
