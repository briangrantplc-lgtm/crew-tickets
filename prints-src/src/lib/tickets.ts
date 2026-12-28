import type { BillLine } from './billing'

/**
 * Which LineworX ticket each piece of print work goes on: one per crew, day and project.
 * The crew's own daily ticket for that project and day if they sent one, because it says who worked. Otherwise a
 * ticket made for it. Working it out from scratch every time means corrections, deleted work and daily tickets that
 * arrive late all end up in the right place.
 */

export type PrintLine = { code: string; qty: number; note: string; change?: true }
export type Ticket = {
  id: string; date: string; job: string; crew: string | null; created_by: string | null; project_id: string | null
  source: 'ticket' | 'print'; roster: string[]; lines: unknown[]; print_lines: PrintLine[]
}
export type ProjectRef = { id: string; number: string; city: string | null; book_id: string }
export type NewTicket = { id: string; date: string; job: string; project_id: string; city: string; crew: string; book_id: string; roster: string[]; print_lines: PrintLine[]; source: 'print' }
export type Plan = { make: NewTicket[]; set: { id: string; print_lines: PrintLine[] }[]; drop: string[] }

export const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
export const printTicketId = (project: string, date: string, crew: string) => `print:${project}:${date}:${norm(crew) || 'crew'}`

/** `existing`: every ticket of this project. `people`: names of the logins, since a ticket's crew name may be blank. */
export function planTickets(project: ProjectRef, lines: BillLine[], existing: Ticket[], people: Map<string, string>): Plan {
  const made = new Map(existing.filter((t) => t.source === 'print').map((t) => [t.id, t]))
  const daily = existing.filter((t) => t.source !== 'print')
  /** The crew's own ticket for a day: by crew name, by the login that sent it, or the only one there is. */
  const ownTicket = (date: string, crew: string, crewsThatDay: number) => {
    const day = daily.filter((t) => t.date === date).sort((a, b) => a.id.localeCompare(b.id))
    return day.find((t) => norm(t.crew) === norm(crew)) ?? day.find((t) => norm(people.get(t.created_by ?? '')) === norm(crew))
      ?? (day.length === 1 && crewsThatDay === 1 ? day[0] : undefined)
  }

  const work = new Map<string, { date: string; crew: string; lines: BillLine[] }>()
  for (const l of lines) {
    if (!l.code) continue
    const k = `${l.date}|${norm(l.crew)}`, w = work.get(k) ?? { date: l.date, crew: l.crew, lines: [] }
    w.lines.push(l)
    work.set(k, w)
  }
  const crewsOn = (date: string) => [...work.values()].filter((w) => w.date === date).length
  const ticketFor = (date: string, crew: string) => {
    const mine = made.get(printTicketId(project.id, date, crew)), own = ownTicket(date, crew, crewsOn(date))
    return mine?.roster.length ? mine : own ?? mine    // the office has already filled that one in: leave the work on it
  }

  const want = new Map<string, PrintLine[]>(), make: NewTicket[] = []
  for (const w of work.values()) {
    const list: PrintLine[] = w.lines.map((l) => ({ code: l.code!, qty: l.qty, note: [l.item, l.note].filter(Boolean).join('. '), ...(l.change ? { change: true as const } : {}) }))
    const t = ticketFor(w.date, w.crew)
    if (t) { want.set(t.id, [...(want.get(t.id) ?? []), ...list]); continue }
    // Only corrections: they belong to whoever did the work in the first place.
    const from = w.lines.every((l) => l.change) ? w.lines[0].first : undefined
    make.push({ id: printTicketId(project.id, w.date, w.crew), date: w.date, job: project.number, project_id: project.id, city: project.city ?? '',
      crew: w.crew, book_id: project.book_id, roster: (from && ticketFor(from.date, from.crew)?.roster) || [], print_lines: list, source: 'print' })
  }

  const set: Plan['set'] = [], drop: string[] = []
  // The database keeps the parts of a line in its own order.
  const same = (a: PrintLine[], b: PrintLine[]) => {
    const flat = (l: PrintLine[]) => JSON.stringify(l.map((x) => [x.code, Number(x.qty), x.note, !!x.change]))
    return flat(a) === flat(b)
  }
  for (const t of existing) {
    const lines = want.get(t.id) ?? []
    if (!lines.length && t.source === 'print' && !t.roster.length && !t.lines.length) drop.push(t.id)
    else if (!same(lines, t.print_lines)) set.push({ id: t.id, print_lines: lines })
  }
  return { make, set, drop }
}
