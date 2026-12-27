import type { SupabaseClient } from '@supabase/supabase-js'

/** The one connection to the database. The Prints pages make their own (main.tsx); LineworX's pages pass theirs in (office.ts). */
export let supabase: SupabaseClient = null!
export const setSupabase = (c: SupabaseClient) => { supabase = c }
