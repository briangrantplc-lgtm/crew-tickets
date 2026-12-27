import { SAME_SPOT, marksOf, type CableMark, type ReadCable, type ReadTerminal, type RedlineRead } from './readRedline'
import { computeFootage } from './footage'
import { Edits, cableGroup, newestWith } from './edits'
import { tailEnd, tailStart } from './callouts'
import type { Callout, Entry, Loc, Pt, Run, TermType } from './types'

/**
 * Turns a completed redline into the pins and numbers a crew would have entered, so billing, the redline and the
 * reports all work from it as usual. On a print that already has work, numbers that match are left alone and different
 * ones are changed where they are, so nothing bills twice and a correction bills only the difference (ledger.ts).
 */

export type Pick = { on: boolean; date: string; crew: string; size?: string | null; type?: TermType | null }
export type Existing = { locs: Loc[]; entries: Entry[]; runs: Run[] }
export type Work = { locs: Loc[]; entries: Entry[]; notes: string[] }

const dist = (a: Pt, l: { x: number; y: number }) => Math.hypot(a[0] - l.x, a[1] - l.y)
const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toUpperCase() === (b ?? '').trim().toUpperCase()
const named = (group: string) => !/^(run|size):/.test(group)

export function buildWork(cables: { read: ReadCable; pick: Pick }[], terminals: { read: ReadTerminal; pick: Pick }[],
  printId: string, on: Existing, me: { id: string; name: string }): Work {
  const locs = new Map(on.locs.filter((l) => !l.deleted).map((l) => [l.id, l])), entries = on.entries.filter((e) => !e.deleted && (!e.location_id || locs.has(e.location_id)))
  const touched = new Set<string>(), fresh: Entry[] = [], notes: string[] = [], edits = new Edits()
  const at = new Date().toISOString()
  const put = (l: Loc) => { locs.set(l.id, l); touched.add(l.id); return l }
  const offset = (box: { x0: number; y0: number }, l: { x: number; y: number }) => ({ dx: box.x0 - l.x, dy: box.y0 - l.y })
  const pin = (kind: Loc['kind'], page: number, tip: Pt, label: string | null, callout: Callout): Loc =>
    put({ id: crypto.randomUUID(), print_id: printId, page, kind, label, x: tip[0], y: tip[1], source: 'found', symbol_id: null, callout })
  const nearest = (page: number, tip: Pt, ok: (l: Loc) => boolean) =>
    [...locs.values()].filter((l) => l.page === page && ok(l) && dist(tip, l) < SAME_SPOT).sort((a, b) => dist(tip, a) - dist(tip, b))[0] as Loc | undefined
  const entry = (l: Loc, pick: Pick, o: Partial<Entry>): Entry => ({
    id: crypto.randomUUID(), print_id: printId, location_id: l.id, run_id: null, page: l.page, work_date: pick.date, crew_name: pick.crew.trim() || null,
    cable_size: null, cable_key: null, footage: null, coil: null, notes: null, reading: null, reading_out: null, coil_in: null, coil_out: null,
    author: me.id, author_name: me.name, created_at: at, ...o })

  const names = new Set(entries.map((e) => e.cable_key).filter(Boolean))
  const newName = (size: string) => {
    for (let i = 0; ; i++) { const k = `${size.replace(/F$/i, '')} ${i < 26 ? String.fromCharCode(65 + i) : i + 1}`; if (!names.has(k)) { names.add(k); return k } }
  }
  const marked = new Set(entries.filter((e) => e.reading != null || e.reading_out != null).map((e) => e.location_id))

  for (const { read, pick } of cables) {
    if (!pick.on) continue
    const size = read.size ?? pick.size ?? ''
    // Which cable already on the print this is: the one most of its marks are on.
    const tally = new Map<string, number>(), hit = new Map<CableMark, Entry>()
    for (const m of read.marks) {
      const e = entries.find((e) => e.page === m.page && e.cable_size !== 'Tail' && marksOf(m).some((x) => x === e.reading || x === e.reading_out)
        && dist(m.tip, locs.get(e.location_id!) ?? { x: Infinity, y: 0 }) < SAME_SPOT * 3)
      if (e) { hit.set(m, e); tally.set(cableGroup(e), (tally.get(cableGroup(e)) ?? 0) + 1) }
    }
    const main = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0]
    const key = !main ? newName(size) : named(main) ? main : null
    const left: CableMark[] = [], took = new Set([...hit.values()].map((e) => e.location_id!))
    for (const m of read.marks) {
      const e0 = hit.get(m)
      // A pin already used for another of this cable's marks is a different pole. Pins made just now only count for the
      // same callout (a splice with two cables), since every callout has its own arrow.
      const free = (l: Loc) => l.kind !== 'terminal' && !took.has(l.id) && (touched.has(l.id) ? dist(m.tip, l) < 2 : !marked.has(l.id) || !!main || l.kind === m.at)
      let l = (e0 && locs.get(e0.location_id!)) ?? nearest(m.page, m.tip, free)
      if (l) took.add(l.id)
      const group = e0 ? cableGroup(e0) : main
      const here = l ? entries.filter((e) => e.location_id === l!.id && cableGroup(e) === group) : []
      const p = newestWith(here, (e) => e.reading != null), t = newestWith(here, (e) => e.reading_out != null), c = newestWith(here, (e) => e.coil_in != null || e.coil_out != null)
      // Numbers already here: change the ones that differ, on the day and crew that first entered them.
      if (p && m.p != null && p.reading !== m.p) edits.number(here, 'reading', m.p)
      if (t && m.t != null && t.reading_out !== m.t) edits.number(here, 'reading_out', m.t)
      if (c && m.coilIn != null && m.coilOut != null && (c.coil_in !== m.coilIn || c.coil_out !== m.coilOut)) edits.set(c, { coil_in: m.coilIn, coil_out: m.coilOut, coil: Math.abs(m.coilOut - m.coilIn) })
      const add: Partial<Entry> = {
        reading: p ? null : m.p, reading_out: t ? null : m.t,
        // An older coil may have been saved apart from its cable.
        ...(c || (l && entries.some((e) => e.location_id === l!.id && (e.coil_in != null || e.coil_out != null))) ? {} : { coil_in: m.coilIn, coil_out: m.coilOut, coil: m.coilIn != null && m.coilOut != null ? Math.abs(m.coilOut - m.coilIn) : null }),
      }
      if (![add.reading, add.reading_out, add.coil_in, add.coil_out].some((x) => x != null)) continue
      if (!key) { left.push(m); continue }
      l ??= pin(m.at, m.page, m.tip, m.pole, offset(m.box, { x: m.tip[0], y: m.tip[1] }))
      if (m.coilBox && !l.callout?.coil && touched.has(l.id)) l = put({ ...l, callout: { ...l.callout!, coil: offset(m.coilBox, l) } })
      if (m.at === 'splice' && l.kind === 'pole') l = put({ ...l, kind: 'splice' })
      took.add(l.id)
      fresh.push(entry(l, pick, { cable_size: size, cable_key: key, ...add }))
      marked.add(l.id)
    }
    if (left.length) notes.push(`${left.length} new mark${left.length > 1 ? 's' : ''} on a cable drawn as a run (${left.map((m) => `${marksOf(m).join(' / ') || m.coilIn}, page ${m.page}`).join('; ')}). Type ${left.length > 1 ? 'these' : 'this'} in on the print.`)
  }

  for (const { read: r, pick } of terminals) {
    if (!pick.on) continue
    const terms = [...locs.values()].filter((l) => l.kind === 'terminal')
    let l = terms.find((t) => same(t.label, r.label)) ?? nearest(r.start.page, r.start.tip, (t) => t.kind === 'terminal' && !t.label)
    const here = l ? entries.filter((e) => e.location_id === l!.id) : []
    const start = l ? tailStart(entries, l.id) : null, end = l && l.callout?.ends_at !== null ? tailEnd(entries, l.id) : null
    let splice = l?.callout?.ends_at && end != null ? locs.get(l.callout.ends_at) : undefined
    if (!splice) {
      splice = nearest(r.end.page, r.end.tip, (s) => s.kind === 'splice')
        ?? pin('splice', r.end.page, r.end.tip, r.end.pole, { ...offset(r.end.box, { x: r.end.tip[0], y: r.end.tip[1] }) })
      if (touched.has(splice.id) && !splice.callout?.tails) put({ ...splice, callout: { ...splice.callout!, tails: offset(r.end.box, splice) } })
    }
    l ??= pin('terminal', r.start.page, r.start.tip, r.label, offset(r.start.box, { x: r.start.tip[0], y: r.start.tip[1] }))
    const type = pick.type ?? l.callout?.term_type ?? null
    if (!same(l.label, r.label) || l.callout?.ends_at !== splice.id || (l.callout?.term_type ?? null) !== type)
      put({ ...l, label: l.label || r.label, callout: { dx: NaN, dy: NaN, ...l.callout, ends_at: splice.id, term_type: type } })
    // Which end is which doesn't change the feet, and someone may have typed them the other way round.
    const turned = start === r.end.mark && end === r.start.mark
    const s = turned ? r.end.mark : r.start.mark, t = turned ? r.start.mark : r.end.mark
    if (start != null && start !== s) edits.number(here, 'reading', s)
    if (end != null && end !== t) edits.number(here, 'reading_out', t)
    if ((start != null && start !== s) || (end != null && end !== t)) edits.tail(here)
    if (start == null || end == null)
      fresh.push(entry(l, pick, { cable_size: 'Tail', reading: start == null ? s : null, reading_out: end == null ? t : null, footage: Math.abs(t - s) }))
  }
  return { locs: [...touched].map((id) => locs.get(id)!), entries: [...edits.done().save, ...fresh], notes }
}

/** Feet and finished terminals on the print before and after. */
export function totals(on: Existing, work?: Work) {
  const over = <T extends { id: string }>(a: T[], b: T[] = []) => [...new Map([...a, ...b].map((x) => [x.id, x])).values()]
  const f = computeFootage(on.runs, over(on.locs, work?.locs), over(on.entries, work?.entries))
  return { cable: f.totals.cable, tails: f.totals.tails, terminals: f.tails.filter((t) => t.ft != null).length }
}

/** The share of this redline's marks that are already on a print. */
export function overlap(read: RedlineRead, entries: Entry[]): number {
  const have = new Set(entries.filter((e) => !e.deleted).flatMap((e) => [e.reading, e.reading_out].filter((x) => x != null).map((x) => `${e.page}:${x}`)))
  const mine = [...read.cables.flatMap((c) => c.marks.flatMap((m) => marksOf(m).map((x) => `${m.page}:${x}`))), ...read.terminals.map((t) => `${t.start.page}:${t.start.mark}`)]
  return mine.length ? mine.filter((x) => have.has(x)).length / mine.length : 0
}

/** Is this cable or terminal already entered on these other prints? Pages can differ, so it goes by the marks alone. */
export function enteredOn(read: ReadCable | ReadTerminal, on: Existing): boolean {
  if ('marks' in read) {
    const mine = read.marks.flatMap(marksOf)
    const cables = new Map<string, Set<number>>()
    for (const e of on.entries) if (!e.deleted && e.cable_size !== 'Tail') for (const x of [e.reading, e.reading_out]) if (x != null) { const k = `${e.print_id}|${e.cable_key ?? 'runs'}`; cables.set(k, (cables.get(k) ?? new Set()).add(x)) }
    return [...cables.values()].some((have) => { const n = mine.filter((x) => have.has(x)).length; return n >= 2 && n >= mine.length / 2 })
  }
  return on.locs.some((l) => l.kind === 'terminal' && !l.deleted && same(l.label, read.label)
    && [read.start.mark, read.end.mark].every((x) => x === tailStart(on.entries, l.id) || x === tailEnd(on.entries, l.id)))
}
