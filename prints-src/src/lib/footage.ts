import type { Entry, Loc, Run, TermType } from './types'

/**
 * Live footage, worked out from the latest tic marks the crew entered (never a running total):
 *  - Cable: each span of a cable run = |mark at one end - mark at the other|, added up per run and per size.
 *    At a splice, the span coming in uses its P. (pole side) mark and the span going out uses its T. (tail side)
 *    mark, falling back to P. when there is no T.
 *  - Tails: each terminal = |end tic at the splice - starting tic at the terminal|.
 *  - Coils: |OUT - IN| at each pin (shown separately; not added to cable).
 * Feet always come from the latest marks. The day and crew are the ones that first finished the span or tail, so
 * correcting a mark later doesn't move the work to another day.
 * A span with no marks at both ends falls back to feet typed by hand for that span.
 *  - Cables added at a pole or splice (not a drawn run) are tied together across pins by their cable name
 *    (entries.cable_key). Their marks are put in order and each gap between neighbours is a span, so the
 *    cable's footage is its highest mark minus its lowest, splice P./T. slack included.
 */

/** Neighbouring marks of a named cable further apart than this are probably on two different cables, or two reels. */
export const LONG_SPAN_FT = 500

export type Who = { date: string; crew: string; worker: string }
export type SpanCalc = { run: Run; a: Loc | null; b: Loc | null; markA: number | null; markB: number | null; ft: number | null; planned: number | null; how: 'marks' | 'typed' | null; who: Who | null; used: Entry[] }
export type RunCalc = { run: Run; spans: SpanCalc[]; placed: number; planned: number; start: number | null; end: number | null }
export type TailCalc = { term: Loc; type: TermType | null; splice: Loc | null; start: number | null; end: number | null; ft: number | null; who: Who | null; used: Entry[] }
export type CoilCalc = { loc: Loc; coilIn: number | null; coilOut: number | null; ft: number; who: Who | null }
export type SizeTotal = { size: string; planned: number; placed: number; coil: number }
export type Footage = {
  runs: RunCalc[]; tails: TailCalc[]; coils: CoilCalc[]; sizes: SizeTotal[]
  byCrewDate: { date: string; crew: string; cable: number; tails: number; coil: number }[]
  totals: { cable: number; tails: number; coil: number }
}

const stamp = (e: Entry) => e.work_date + (e.created_at ?? '')
const newest = (list: Entry[]) => list.reduce<Entry | null>((m, e) => (!m || stamp(e) > stamp(m) ? e : m), null)
const oldest = (list: Entry[]) => list.reduce<Entry | null>((m, e) => (!m || stamp(e) < stamp(m) ? e : m), null)
const who = (e: Entry | null): Who | null => (e ? { date: e.work_date, crew: e.crew_name || '(no crew)', worker: e.author_name || 'Unknown' } : null)
const later = (a: Entry | null, b: Entry | null) => (!a ? b : !b ? a : stamp(a) > stamp(b) ? a : b)

/** `keep` limits the totals to work done on certain days or by a certain crew (the span is credited to whoever finished it). */
export function computeFootage(runs: Run[], locs: Loc[], entries: Entry[], keep: (w: Who) => boolean = () => true): Footage {
  const inc = (w: Who | null, ft: number | null) => (w && ft && keep(w) ? ft : 0)
  const live = entries.filter((e) => !e.deleted)
  // Entries for a named cable belong to that cable only, not to whatever drawn run passes the pin.
  const runLive = live.filter((e) => !e.cable_key)
  const byLoc = new Map<string, Entry[]>()
  for (const e of runLive) if (e.location_id) byLoc.set(e.location_id, [...(byLoc.get(e.location_id) ?? []), e])
  const locMap = new Map(locs.map((l) => [l.id, l]))

  /** The mark for a run at a pin: this run's entry first, then one for the same cable size, then any. */
  function markAt(locId: string | undefined, run: Run, side: 'in' | 'out'): { mark: number; e: Entry; first: Entry } | null {
    if (!locId) return null
    const here = byLoc.get(locId) ?? []
    const loc = locMap.get(locId)
    const useT = loc?.kind === 'splice' && side === 'out'
    const val = (e: Entry) => (useT ? e.reading_out ?? e.reading : e.reading) ?? null
    for (const pick of [(e: Entry) => e.run_id === run.id, (e: Entry) => e.cable_size === run.cable_size, () => true]) {
      const list = here.filter((x) => val(x) != null && pick(x)), e = newest(list)
      if (e) return { mark: val(e)!, e, first: oldest(list)! }
    }
    return null
  }
  /** Feet typed by hand for a span (the entry at a pin covers the span after it; the last pin covers the one before). */
  function typedAt(locId: string | undefined, run: Run) {
    if (!locId) return null
    return newest((byLoc.get(locId) ?? []).filter((e) => e.run_id === run.id && typed(e)))
  }

  const typed = (e: Entry) => e.footage != null && e.reading == null && e.reading_out == null
  const firstTyped = (t: Entry) => oldest((byLoc.get(t.location_id!) ?? []).filter((e) => e.run_id === t.run_id && typed(e)))

  const runCalcs: RunCalc[] = runs.filter((r) => !r.deleted).map((run) => {
    const pts = run.points
    const spans: SpanCalc[] = []
    for (let k = 0; k < pts.length - 1; k++) {
      const A = markAt(pts[k].loc, run, 'out'), B = markAt(pts[k + 1].loc, run, 'in')
      let ft: number | null = null, how: SpanCalc['how'] = null, w: Who | null = null, used: Entry[] = []
      if (A && B) { ft = Math.abs(B.mark - A.mark); how = 'marks'; w = who(later(A.first, B.first)); used = [A.e, B.e] }
      else {
        const t = typedAt(pts[k].loc, run) ?? (k + 1 === pts.length - 1 ? typedAt(pts[k + 1].loc, run) : null)
        if (t) { ft = Number(t.footage); how = 'typed'; w = who(firstTyped(t)); used = [t] }
      }
      spans.push({ run, a: locMap.get(pts[k].loc ?? '') ?? null, b: locMap.get(pts[k + 1].loc ?? '') ?? null,
        markA: A?.mark ?? null, markB: B?.mark ?? null, ft, planned: run.spans[k] ?? null, how, who: w, used })
    }
    const marks = spans.flatMap((s) => [s.markA, s.markB])
    return {
      run, spans, placed: spans.reduce((t, s) => t + inc(s.who, s.ft), 0), planned: Number(run.planned_ft) || 0,
      start: marks.find((m) => m != null) ?? null, end: [...marks].reverse().find((m) => m != null) ?? null,
    }
  })

  // Named cables: every tic mark the cable has, at any pin, in order of the marks.
  const named = new Map<string, Entry[]>()
  for (const e of live) if (e.cable_key && e.location_id) { const k = `${e.print_id}|${e.cable_key}`; named.set(k, [...(named.get(k) ?? []), e]) }
  for (const [k, list] of named) {
    const perLoc = new Map<string, Entry[]>()
    for (const e of list) perLoc.set(e.location_id!, [...(perLoc.get(e.location_id!) ?? []), e])
    const pts: { loc: Loc | null; mark: number; e: Entry; first: Entry }[] = []
    for (const [locId, here] of perLoc) {
      const loc = locMap.get(locId) ?? null
      if (loc?.deleted) continue
      const ps = here.filter((e) => e.reading != null), ts = here.filter((e) => e.reading_out != null)
      const p = newest(ps), t = newest(ts)
      if (p) pts.push({ loc, mark: p.reading!, e: p, first: oldest(ps)! })
      if (t) pts.push({ loc, mark: t.reading_out!, e: t, first: oldest(ts)! })
    }
    if (!pts.length) continue
    pts.sort((a, b) => a.mark - b.mark)
    const last = newest(list)!
    const key = k.slice(k.indexOf('|') + 1)
    const run: Run = { id: `cable:${k}`, print_id: last.print_id, page: pts[0].loc?.page ?? last.page, cable_size: last.cable_size || '(no size)',
      label: /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(key) ? null : key, points: [], spans: [], planned_ft: null }
    const spans: SpanCalc[] = []
    for (let i = 0; i < pts.length - 1; i++) {
      const A = pts[i], B = pts[i + 1]
      spans.push({ run, a: A.loc, b: B.loc, markA: A.mark, markB: B.mark, ft: B.mark - A.mark, planned: null, how: 'marks', who: who(later(A.first, B.first)), used: [A.e, B.e] })
    }
    runCalcs.push({ run, spans, placed: spans.reduce((t, s) => t + inc(s.who, s.ft), 0), planned: 0, start: pts[0].mark, end: pts[pts.length - 1].mark })
  }

  const tails: TailCalc[] = locs.filter((l) => l.kind === 'terminal' && !l.deleted).map((term) => {
    const here = byLoc.get(term.id) ?? []
    // Taken off its splice ("Doesn't end here" stores null): the old end mark no longer counts until a new one is entered.
    const off = term.callout?.ends_at === null
    const ss = here.filter((e) => e.reading != null), es = off ? [] : here.filter((x) => x.reading_out != null)
    const s = newest(ss), e = newest(es)
    const start = s?.reading ?? null, end = e?.reading_out ?? null
    return { term, type: term.callout?.term_type ?? null, splice: term.callout?.ends_at ? locMap.get(term.callout.ends_at) ?? null : null, start, end,
      ft: start != null && end != null ? Math.abs(end - start) : null, who: start != null && end != null ? who(later(oldest(ss), oldest(es))) : null, used: s && e ? [s, e] : [] }
  })

  const coils: CoilCalc[] = []
  for (const l of locs.filter((x) => !x.deleted)) {
    const e = newest(live.filter((x) => x.location_id === l.id && ((x.coil_in != null && x.coil_out != null) || x.coil != null)))
    if (!e) continue
    const ft = e.coil_in != null && e.coil_out != null ? Math.abs(e.coil_out - e.coil_in) : Number(e.coil) || 0
    if (ft) coils.push({ loc: l, coilIn: e.coil_in ?? null, coilOut: e.coil_out ?? null, ft, who: who(e) })
  }

  const sizeMap = new Map<string, SizeTotal>()
  const size = (s: string) => sizeMap.get(s) ?? (sizeMap.set(s, { size: s, planned: 0, placed: 0, coil: 0 }), sizeMap.get(s)!)
  for (const r of runCalcs) { const t = size(r.run.cable_size); t.planned += r.planned; t.placed += r.placed }
  const tailTotal = tails.reduce((t, x) => t + inc(x.who, x.ft), 0)
  if (tails.some((t) => t.ft != null)) size('Tail').placed += tailTotal
  // A coil counts toward the size of the cable that passes the pin, when there is one.
  for (const c of coils) {
    const r = runCalcs.find((x) => x.run.points.some((p) => p.loc === c.loc.id))
    size(r?.run.cable_size ?? '(no run)').coil += inc(c.who, c.ft)
  }

  const cd = new Map<string, { date: string; crew: string; cable: number; tails: number; coil: number }>()
  const add = (w: Who | null, k: 'cable' | 'tails' | 'coil', ft: number | null) => {
    if (!w || !ft || !keep(w)) return
    const key = `${w.date}|${w.crew}`
    const row = cd.get(key) ?? { date: w.date, crew: w.crew, cable: 0, tails: 0, coil: 0 }
    row[k] += ft; cd.set(key, row)
  }
  for (const r of runCalcs) for (const s of r.spans) add(s.who, 'cable', s.ft)
  for (const t of tails) add(t.who, 'tails', t.ft)
  for (const c of coils) add(c.who, 'coil', c.ft)

  return {
    runs: runCalcs, tails, coils,
    sizes: [...sizeMap.values()].sort((a, b) => (parseInt(b.size) || -1) - (parseInt(a.size) || -1) || a.size.localeCompare(b.size)),
    byCrewDate: [...cd.values()].sort((a, b) => a.date.localeCompare(b.date) || a.crew.localeCompare(b.crew)),
    totals: { cable: runCalcs.reduce((t, r) => t + r.placed, 0), tails: tailTotal, coil: coils.reduce((t, c) => t + inc(c.who, c.ft), 0) },
  }
}
