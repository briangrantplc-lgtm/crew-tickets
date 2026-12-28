import type { Entry, Loc, Run, TermType } from './types'
import { computeFootage, type SpanCalc, type TailCalc, type Who } from './footage'
import { addDays, billingDay, weekStart } from './dates'

/**
 * What to bill on which day. A billing week locks when it ends: nothing entered, changed or deleted afterwards can
 * alter it, so downloading an old week again always gives the same units.
 *  - Work bills on the day it was first finished. Changes made before that week ends are simply part of it.
 *  - Later changes bill only the difference, in the week they are made.
 *  - Work typed in after its own week locked bills in full, in the week it is typed in.
 *  - While the office has a week unlocked (010_week_lock.sql), changes to that week's work bill in that week after all.
 * It works by replaying the history the database keeps (009_prints.sql) week by week: the finished work as it
 * stood at the end of each week, compared with the week before. An unlocked week's work is also compared at the
 * moment it was unlocked and the moment it locked again.
 */

/** A week the office unlocked, and when. */
export type Unlock = { week: string; opened_at: string; closes_at: string }

/** One version of a row, as the database recorded it at that moment. */
export type Version = { id: number; at: string; row_id: string } & (
  { kind: 'entries'; data: Entry } | { kind: 'locations'; data: Loc } | { kind: 'runs'; data: Run })

export type Finished = { ft: number; type: TermType | null }
export type Work = {
  term: Loc | null; run: Run | null        // one of the two
  from: Loc | null; to: Loc | null         // cable: the span's two pins (none when a whole run is compared)
  who: Who; first: Who                     // the day and crew it bills on, and the ones that first finished it
  was: Finished | null; now: Finished | null   // null = not finished
  change: boolean                          // false: new work, in its own week
  reopened?: boolean                       // a change made while that week was unlocked, billed in that week
}

type Item = { key: string; group: string; tail: TailCalc | null; span: SpanCalc | null; is: Finished; who: Who; used: Entry[]; places: string[] }

export function replayWork(history: Version[], unlocks: Unlock[] = []): Work[] {
  const rows = new Map<string, { v: Version; day: string }[]>()
  for (const v of [...history].sort((a, b) => a.id - b.id)) rows.set(v.row_id, [...(rows.get(v.row_id) ?? []), { v, day: billingDay(v.at) }])
  // A mark dated ahead counts from its own date.
  const counts = (v: Version, day: string) => (v.kind === 'entries' && v.data.work_date > day ? v.data.work_date : day)

  const weeks = [...new Set([...rows.values()].flat().map(({ v, day }) => weekStart(counts(v, day))))].sort()
  const seen = new Map<string, Item>()     // every item ever finished, as first finished
  const before = new Map<string, Item>()
  const out: Work[] = []

  const opened = unlocks.map((u) => ({ ...u, from: billingDay(u.opened_at), to: billingDay(u.closes_at) }))

  for (const week of weeks) {
    const end = addDays(week, 6)
    // The moments in this week when an earlier week was unlocked (what changed before that bills now, as usual) or
    // locked again (what changed since bills in that week), then the end of this week.
    const cuts = opened.filter((u) => u.week < week)
      .flatMap((u) => [{ at: u.opened_at, day: u.from, only: u.week, into: false }, { at: u.closes_at, day: u.to, only: u.week, into: true }])
      .filter((c) => c.day >= week && c.day <= end).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    for (const c of cuts) step(week, end, c.at, c.only, () => c.into)
    step(week, end, null, null, (w) => opened.some((u) => u.week === w && w < week && u.from <= end && u.to > end))
  }
  return out

  /** Compare the work as it stands at a moment (or the end of the week) with the last time it was compared. */
  function step(week: string, end: string, at: string | null, only: string | null, into: (week: string) => boolean) {
    const until = at ? Date.parse(at) : Infinity
    const entries: Entry[] = [], locs: Loc[] = [], runs: Run[] = []
    for (const list of rows.values()) {
      const last = list.filter((x) => x.day <= end && Date.parse(x.v.at) <= until).pop()?.v
      if (!last) continue
      if (last.kind === 'locations') locs.push(last.data)
      else if (last.kind === 'runs') runs.push(last.data)
      else if (last.data.work_date <= end) entries.push(last.data)
    }
    const f = computeFootage(runs, locs, entries)
    const now = new Map<string, Item>()
    const put = (i: Item) => now.set(i.key, i)
    for (const t of f.tails) if (t.who && t.ft != null)
      put({ key: `t:${t.term.id}`, group: `t:${t.term.id}`, tail: t, span: null, is: { ft: t.ft, type: t.type }, who: t.who, used: t.used, places: [t.term.id] })
    for (const r of f.runs) r.spans.forEach((s, i) => {
      if (!s.who || s.ft == null) return
      // Spans of a named cable follow the order of its marks, so they go by their two pins, not by position.
      const key = `r:${r.run.id}:${r.run.points.length ? i : `${s.a?.id}>${s.b?.id}`}`
      put({ key, group: `r:${r.run.id}`, tail: null, span: s, is: { ft: s.ft, type: null }, who: s.who, used: s.used, places: [r.run.id, s.a?.id, s.b?.id].filter((x): x is string => !!x) })
    })

    /** The day and crew behind a change: the newest mark it uses from this week, else what else happened to it this week. */
    const changed = (items: Item[], first: Who): Who => {
      const mine = (day: string) => day >= week && day <= end
      let day = '', by: Entry | null = null
      for (const e of items.flatMap((i) => i.used)) for (const x of rows.get(e.id) ?? []) {
        const d = counts(x.v, x.day)
        if (Date.parse(x.v.at) <= until && mine(d) && d >= day) { day = d; by = e }
      }
      if (by) return { date: day, crew: by.crew_name || first.crew, worker: by.author_name || first.worker }
      const places = new Set(items.flatMap((i) => i.places))
      for (const pass of ['pins', 'marks'] as const) {
        for (const x of [...rows.values()].flat()) {
          const hit = pass === 'pins' ? x.v.kind !== 'entries' && places.has(x.v.row_id) : x.v.kind === 'entries' && places.has(x.v.data.location_id ?? '')
          if (hit && Date.parse(x.v.at) <= until && mine(x.day) && x.day > day) day = x.day
        }
        if (day) break
      }
      return { date: day || week, crew: first.crew, worker: first.worker }
    }
    const difference = (items: Item[], first: Item, was: Finished | null, is: Finished | null, whole = false) => {
      const reopened = into(weekStart(first.who.date))
      out.push({ term: (items[0].tail ?? first.tail)?.term ?? null, run: first.span?.run ?? null, from: whole ? null : first.span?.a ?? null, to: whole ? null : first.span?.b ?? null,
        who: reopened ? first.who : changed(items, first.who), first: first.who, was, now: is, change: true, reopened })
    }
    /** Does this step look at work that was first finished in this item's week? */
    const looks = (first: Item) => !only || weekStart(first.who.date) === only

    // A pin added in the middle of a named cable splits one span in two: compare that whole cable instead of its spans.
    const regrouped = new Set([...before.values()].filter((b) => b.span && !now.has(b.key)).map((b) => b.group))
    for (const g of regrouped) {
      const a = [...before.values()].filter((x) => x.group === g)
      const first = a.map((x) => seen.get(x.key)!).sort((x, y) => x.who.date.localeCompare(y.who.date))[0]   // the cable goes by its earliest work
      if (!looks(first)) continue
      const b = [...now.values()].filter((x) => x.group === g)
      const sum = (l: Item[]): Finished | null => (l.length ? { ft: l.reduce((t, x) => t + x.is.ft, 0), type: null } : null)
      if (sum(a)?.ft !== sum(b)?.ft) difference([...b, ...a.filter((x) => !now.has(x.key))], first, sum(a), sum(b), true)
      for (const x of b) if (!seen.has(x.key)) seen.set(x.key, x)
      for (const x of a) before.delete(x.key)
      for (const x of b) before.set(x.key, x)
    }

    for (const key of [...new Set([...before.keys(), ...now.keys()])]) {
      const a = before.get(key), b = now.get(key)
      if (regrouped.has((a ?? b)!.group)) continue
      const first = seen.get(key)
      if (!looks(first ?? b!)) continue
      if (b && !first) {
        seen.set(key, b)
        if (b.who.date >= week) out.push({ term: b.tail?.term ?? null, run: b.span?.run ?? null, from: b.span?.a ?? null, to: b.span?.b ?? null, who: b.who, first: b.who, was: null, now: b.is, change: false })
        else difference([b], b, null, b.is)   // its own week has already locked
      } else if (a?.is.ft !== b?.is.ft || a?.is.type !== b?.is.type) difference([b ?? a!], first!, a?.is ?? null, b?.is ?? null)
      if (b) before.set(key, b); else before.delete(key)
    }
  }
}
