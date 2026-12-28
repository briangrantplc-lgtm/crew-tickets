import type { Who } from './footage'
import { replayWork, type Finished } from './ledger'
import type { ReportData } from './report'
import { TERM_TYPE_NAME, type TermType } from './types'

/**
 * Turns finished cable runs and terminals into billing codes by day. Prices aren't known here: LineworX looks them up
 * when the work goes on a ticket (office.ts).
 */

export const BILL_CODES = {
  cable: 'FP22D',                                                                   // place aerial cable, per ft
  tail: { primary: 'FP033A', secondary: 'FP034A' } as Record<TermType, string>,     // terminal tail, per ft
  install: 'FP015',                                                                 // fiber terminal installation, each
}
/** FP033A / FP034A pay only for the tail feet past the first 25'. */
export const FREE_TAIL_FT = 25

export type BillLine = {
  id: string  // the terminal or cable run
  change?: boolean; first?: { date: string; crew: string }  // a change to a week that had locked, and when the work was first finished
  date: string; crew: string; type: 'Cable' | 'Terminal'; item: string; print: string; page: number
  code: string | null; qty: number; note?: string
}
/** Billed after its own week locked: a change to earlier work (old and new), or work typed in late (no old). */
export type BillChange = { date: string; crew: string; type: 'Cable' | 'Terminal'; item: string; print: string; page: number; first: string
  was: Finished | null; now: Finished | null }

/** "250' Secondary", or "not finished". */
export const finished = (x: Finished | null, cable = false) =>
  x ? `${x.ft}'${cable ? '' : ` ${x.type ? TERM_TYPE_NAME[x.type] : 'type not set'}`}` : 'not finished'

/**
 * One line per cable run per day and crew, and the lines for each terminal, on the day it was first finished.
 * Whatever happens after a week has locked adds only the difference, on the day it happens (see ledger.ts).
 */
export function billing(d: ReportData, names: Map<string, string>, keep: (w: Who) => boolean = () => true): { lines: BillLine[]; changes: BillChange[] } {
  const file = new Map(d.prints.map((p) => [p.id, p.file_name]))
  const lines: BillLine[] = [], changes: BillChange[] = [], cable = new Map<string, BillLine>()
  const round = (n: number) => Math.round(n * 100) / 100
  /** Units of each code for a terminal as it stands. */
  const units = (x: Finished | null): Record<string, number> => (!x?.type ? {}
    : { [BILL_CODES.install]: 1, [BILL_CODES.tail[x.type]]: Math.max(0, x.ft - FREE_TAIL_FT) })

  for (const w of replayWork(d.history, d.unlocks)) {
    if (!keep(w.who)) continue
    const on = (w.term ?? w.run)!, isCable = !w.term
    const span = w.from && w.to ? `${names.get(w.from.id) ?? w.from.label ?? ''} to ${names.get(w.to.id) ?? w.to.label ?? ''}` : ''
    const base = { id: on.id, date: w.who.date, crew: w.who.crew, type: isCable ? 'Cable' as const : 'Terminal' as const, print: file.get(on.print_id) ?? '', page: on.page,
      ...(w.change && !w.reopened ? { change: true, first: { date: w.first.date, crew: w.first.crew } } : {}),
      item: w.term ? names.get(w.term.id) ?? w.term.label ?? '' : [w.run!.cable_size, w.run!.label].filter(Boolean).join(' · ') }
    const why = !w.change ? '' : w.reopened ? `Corrected while the week was unlocked: ${w.was ? finished(w.was, isCable) : 'not entered'} is now ${finished(w.now, isCable)}` : !w.was ? `Added after its week was billed, work dated ${w.first.date}`
      : `Changed after its week was billed: ${isCable && span ? `${span}, ` : ''}${finished(w.was, isCable)} is now ${finished(w.now, isCable)}, first finished ${w.first.date}`
    if (w.change && !w.reopened) changes.push({ ...base, item: span ? `${base.item} (${span})` : base.item, first: w.first.date, was: w.was, now: w.now })

    if (isCable) {
      const qty = round((w.now?.ft ?? 0) - (w.was?.ft ?? 0))
      if (!qty) continue
      if (w.change) { lines.push({ ...base, code: BILL_CODES.cable, qty, note: why }); continue }
      const k = `${w.run!.id}|${base.date}|${base.crew}`, line = cable.get(k)
      if (line) line.qty = round(line.qty + qty)
      else { const l = { ...base, code: BILL_CODES.cable, qty }; cable.set(k, l); lines.push(l) }
      continue
    }
    if (w.now && !w.now.type && !w.was) { lines.push({ ...base, code: null, qty: w.now.ft, note: 'Not billed: mark this terminal Primary or Secondary' }); continue }
    const was = units(w.was), now = units(w.now)
    for (const code of new Set([...Object.keys(was), ...Object.keys(now)])) {
      const qty = round((now[code] ?? 0) - (was[code] ?? 0))
      const tail = code !== BILL_CODES.install && w.now ? `${w.now.ft}' tail, less the first ${FREE_TAIL_FT}'` : ''
      if (qty) lines.push({ ...base, code, qty, note: [w.was ? '' : tail, why].filter(Boolean).join('. ') || undefined })
    }
  }
  const order = (a: BillLine | BillChange, b: BillLine | BillChange) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type) || a.item.localeCompare(b.item, undefined, { numeric: true })
  return { lines: lines.sort(order), changes: changes.sort(order) }
}

export type DayTotal = { date: string; code: string; qty: number }
/** Total units of each code on each day. */
export function dayTotals(lines: BillLine[]): DayTotal[] {
  const m = new Map<string, DayTotal>()
  for (const l of lines) {
    if (!l.code) continue
    const k = `${l.date}|${l.code}`
    const t = m.get(k) ?? { date: l.date, code: l.code, qty: 0 }
    t.qty = Math.round((t.qty + l.qty) * 100) / 100
    m.set(k, t)
  }
  return [...m.values()].filter((t) => t.qty)
}
