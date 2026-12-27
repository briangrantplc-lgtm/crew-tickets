import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from './supabase'
import { oneAtATime, watchLive } from './live'
import { keepCopy, readCopy } from './store'

type Row = { id: string; deleted?: boolean }
type Pending<T> = { op: 'save' | 'delete'; row: T }

/**
 * Live, shared rows of one table filtered by one column (e.g. all pins on a print).
 * Saves locally first and pushes to Supabase; offline changes queue and retry.
 */
export function useSynced<T extends Row>(table: string, column: string, value: string | null) {
  const key = `${table}:${value}`
  const qKey = `sync-queue:${key}`, cKey = `sync-cache:${key}`
  const readQ = useCallback((): Pending<T>[] => { try { return JSON.parse(localStorage.getItem(qKey) || '[]') } catch { return [] } }, [qKey])
  const writeQ = useCallback((q: Pending<T>[]) => {
    if (!q.length) return localStorage.removeItem(qKey)
    try { localStorage.setItem(qKey, JSON.stringify(q)) } catch {
      alert("This phone is out of storage, so your last change was NOT saved. Get to where there's signal so waiting work can send, then enter it again.")
      throw new Error('out of storage')
    }
  }, [qKey])

  const [map, setMap] = useState<Map<string, T>>(() => new Map())
  const known = useRef(false)   // false until there is something worth keeping a copy of
  const [pending, setPending] = useState(() => readQ().length)
  const flushing = useRef(false)

  const apply = useCallback((r: T) => {
    setMap((m) => { const n = new Map(m); if (r.deleted) n.delete(r.id); else n.set(r.id, r); return n })
  }, [])

  const flush = useCallback(async () => {
    if (flushing.current || !value) return
    flushing.current = true
    try {
      for (;;) {
        const q0 = readQ()
        if (!q0.length) break
        // Send a run of saves as one request (e.g. 200 pins found at once); deletes go one by one.
        let n = 1
        // Rows in one request must have the same columns: a missing one would be sent as empty.
        const cols = (p: Pending<T>) => Object.keys(p.row).sort().join()
        if (q0[0].op === 'save') while (n < q0.length && n < 200 && q0[n].op === 'save' && cols(q0[n]) === cols(q0[0])) n++
        const batch = q0.slice(0, n)
        // A row changed several times goes once, as it is now: the database refuses a request with the same row twice.
        const latest = [...new Map(batch.map((p) => [p.row.id, p.row])).values()]
        const now = new Date().toISOString()
        const res = batch[0].op === 'save'
          ? await supabase.from(table).upsert(latest.map((row) => ({ ...row, deleted: false, updated_at: now })))
          : await supabase.from(table).update({ deleted: true, updated_at: now }).eq('id', batch[0].row.id)
        if (res.error) {
          console.warn(`${table} sync failed, will retry`, res.error.message)
          // A pin this entry belongs to may still be uploading: try again shortly.
          if (res.error.code === '23503') setTimeout(() => flush(), 3000)
          break
        }
        // Re-read: more changes may have been queued while this batch was uploading.
        const q = readQ()
        for (const done of batch.map((b) => JSON.stringify(b))) {
          const i = q.findIndex((p) => JSON.stringify(p) === done)
          if (i >= 0) q.splice(i, 1)
        }
        writeQ(q)
      }
      setPending(readQ().length)
    } finally { flushing.current = false }
  }, [table, value, readQ, writeQ])

  useEffect(() => {
    if (!value) return
    let alive = true
    known.current = false
    const withQueue = (m: Map<string, T>) => { for (const p of readQ()) { if (p.op === 'save') m.set(p.row.id, p.row); else m.delete(p.row.id) } return m }
    // The copy on this device shows until the first load arrives, and for as long as there is no signal.
    readCopy<T[]>(cKey).then((rows) => { if (alive && !known.current) setMap(withQueue(new Map((rows ?? []).map((r) => [r.id, r])))) })
    // Rows that arrive over the live feed while a load is on its way are newer than that load.
    let arrived: Map<string, T> | null = null
    const load = oneAtATime(async () => {
      const since = arrived = new Map<string, T>()
      const data: unknown[] = []
      for (;;) {   // the database hands out 1,000 rows at a time
        const res = await supabase.from(table).select('*').eq(column, value).eq('deleted', false).order('id').range(data.length, data.length + 999)
        if (!alive || res.error) { arrived = null; return }
        data.push(...res.data)
        if (res.data.length < 1000) break
      }
      arrived = null
      const m = new Map<string, T>((data as T[]).map((r) => [r.id, r]))
      for (const r of since.values()) { if (r.deleted) m.delete(r.id); else m.set(r.id, r) }
      known.current = true
      setMap(withQueue(m))
    })
    load()
    const stop = watchLive(`${table}:${value}`, [{ table, filter: `${column}=eq.${value}` }], (row) => {
      const r = row as T
      arrived?.set(r.id, r)
      // Our own newer change to this row is still uploading: keep showing that one.
      if (!readQ().some((p) => p.row.id === r.id)) apply(r)
    }, () => { load(); flush() })
    flush()
    const t = setInterval(flush, 15000)
    return () => { alive = false; clearInterval(t); stop() }
  }, [table, column, value, cKey, apply, flush, readQ])

  useEffect(() => { if (value && known.current) keepCopy(cKey, [...map.values()]) }, [map, cKey, value])

  const save = useCallback((rows: T | T[]) => {
    const list = Array.isArray(rows) ? rows : [rows]
    writeQ([...readQ(), ...list.map((row) => ({ op: 'save' as const, row }))])
    for (const r of list) apply(r)
    setPending(readQ().length)
    flush()
  }, [apply, flush, readQ, writeQ])

  const remove = useCallback((rows: T | T[]) => {
    const list = Array.isArray(rows) ? rows : [rows]
    writeQ([...readQ(), ...list.map((row) => ({ op: 'delete' as const, row }))])
    for (const r of list) apply({ ...r, deleted: true })
    setPending(readQ().length)
    flush()
  }, [apply, flush, readQ, writeQ])

  return { rows: [...map.values()], save, remove, pending }
}
