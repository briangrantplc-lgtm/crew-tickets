import { supabase } from './supabase'

/** Every row for these prints. The database hands out 1,000 at a time, so ask until there are no more. */
export async function everyRow(table: string, prints: string[], live = false) {
  const data: unknown[] = []
  for (;;) {
    let q = supabase.from(table).select('*').in('print_id', prints)
    if (live) q = q.eq('deleted', false)
    const res = await q.order('id').range(data.length, data.length + 999)
    if (res.error) return { data, error: res.error }
    data.push(...res.data)
    if (res.data.length < 1000) return { data, error: null }
  }
}
