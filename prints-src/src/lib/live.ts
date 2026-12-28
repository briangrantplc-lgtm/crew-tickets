import { useEffect, useState } from 'react'
import { supabase } from './supabase'

type Watch = { table: string; filter?: string }
let nth = 0

/**
 * Listen for the crew's changes to some tables. `onRow` gets each changed row as it happens. `reload` runs
 * whenever changes may have been missed: once the feed connects (or reconnects), when the app comes back on
 * screen or online, and every 15 seconds for as long as the feed is down.
 */
export function watchLive(name: string, watch: Watch[], onRow: (row: Record<string, unknown>) => void, reload: () => void) {
  let live = false
  // A name of its own each time, so a channel that is still closing can't clash with the new one.
  const ch = supabase.channel(`${name}#${++nth}`)
  for (const w of watch) {
    ch.on('postgres_changes', { event: '*', schema: 'public', ...w }, (p) => { if (p.new && 'id' in p.new) onRow(p.new) })
  }
  ch.on('system', {}, (p: { extension?: string; status?: string }) => {
    if (p.extension !== 'postgres_changes') return
    live = p.status === 'ok'
    if (live) reload()
  }).subscribe((status) => { if (status !== 'SUBSCRIBED') live = false })

  const onVisible = () => { if (document.visibilityState === 'visible') reload() }
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('online', reload)
  const t = setInterval(() => { if (!live && document.visibilityState === 'visible') reload() }, 15000)
  return () => {
    clearInterval(t)
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('online', reload)
    supabase.removeChannel(ch)
  }
}

/** Wrap a loader so calls never overlap: calls made while it runs become one more run after it. */
export function oneAtATime(load: () => PromiseLike<unknown>) {
  let busy = false, again = false
  const run = async () => {
    if (busy) { again = true; return }
    busy = true
    try { do { again = false; await load() } while (again) } finally { busy = false }
  }
  return run
}

/**
 * State for one field of an open box. It follows the shared value while the crew changes it, until this person
 * edits the field; so saving never puts back an old value they didn't touch.
 */
export function useLiveField<T>(shared: T) {
  const [mine, setMine] = useState<{ v: T } | null>(null)
  return [mine ? mine.v : shared, (v: T) => setMine({ v })] as const
}

/** Refresh something that has no live feed (like the job list) when the app comes back on screen, and every 30 seconds. */
export function useRefresh(load: () => void) {
  useEffect(() => {
    const go = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', go)
    const t = setInterval(go, 30000)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', go) }
  }, [load])
}
