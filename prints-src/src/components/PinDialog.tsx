import { useEffect, useState } from 'react'
import { useLiveField } from '../lib/live'
import { LONG_SPAN_FT } from '../lib/footage'
import { Edits, cableGroup, newestWith, typedFeet } from '../lib/edits'
import type { Entry, Loc, LocKind, Run } from '../lib/types'

export const KIND_NAME: Record<LocKind, string> = { pole: 'Pole', terminal: 'Terminal', splice: 'Splice', other: 'Other' }
export const KEEPS_DAY = 'Date and crew are for new numbers. A saved number you change stays on its first day and crew.'
export const today = () => new Date().toLocaleDateString('en-CA') // YYYY-MM-DD in local time

/** The crew name last typed while working as this crew. Kept per crew, so footage never defaults to another crew's name. */
export function rememberedCrew(crewName: string) {
  let ticket = ''
  try { ticket = JSON.parse(localStorage.getItem('ct-lastcrew') ?? '""') } catch { /* unreadable */ }   // as on the last daily ticket
  return localStorage.getItem(`crew-name:${crewName}`) || ticket || crewName
}
export function rememberCrew(crewName: string, typed: string) {
  localStorage.setItem(`crew-name:${crewName}`, typed.trim())
}

/** A terminal on the print, with its tail's start and end tic marks so far. */
const CABLE_SIZES = ['12F', '24F', '48F', '96F', '144F', '288F', '432F']

export type TermInfo = { loc: Loc; name: string; start: number | null; end: number | null
  at: string | null }   // the splice its tail ends at now; null: free to end at any splice
/** A cable added at a pole or splice, named so its tic marks at other pins add up as one cable. */
export type CableInfo = { key: string; size: string; label: string }
const isUuid = (k: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(k)
const sizeTag = (s: string) => s.replace(/F$/i, '')

type Row = { key: string; run: Run | null; size: string; planned: number | null; to: string | null; toId: string | null
  group: string | null   // the entries saved here for this cable (cableGroup)
  size0: string          // the size as saved
  ft: string; rd: string; rdOut: string   // as shown: the saved number until someone types over it
  ck?: string | null; auto?: boolean      // ck: which cable (its name); auto: name picked for it
  ck0?: string | null                     // the cable as saved, for a row already here
  rest?: boolean }                         // moving to another cable: take the old cable's higher marks along
/** What this person typed over in a row. Fields they haven't touched keep following the crew's changes. */
type Typed = Partial<Pick<Row, 'ft' | 'rd' | 'rdOut' | 'size' | 'ck' | 'auto' | 'rest'>>

/** The box a worker fills in at a pole or terminal: what was placed there, by which crew, on what day. */
export default function PinDialog({ loc, name, runs, names, entries, allEntries, readingAt, terminals = [], cables = [], sizes, me, crewName, onSaveLoc, onDeleteLoc, onSaveEntries, onDeleteEntry, onMove, onClose }: {
  loc: Loc
  name: string
  runs: Run[]                         // runs on this page
  names: Map<string, string>          // location id -> display name
  entries: Entry[]                    // entries at this location
  allEntries: Entry[]                 // every entry on the print
  readingAt: (locId: string, runId: string | null) => number | null  // latest sequential mark at another pin
  terminals?: TermInfo[]              // every terminal on the print (for a splice: whose tails end here)
  cables?: CableInfo[]                // named cables already on the print
  sizes: string[]
  me: { id: string; name: string }
  crewName: string
  onSaveLoc: (l: Loc) => void
  onDeleteLoc: () => void
  onSaveEntries: (e: Entry[]) => void
  onDeleteEntry: (e: Entry) => void
  onMove: () => void
  onClose: () => void
}) {
  const [label, setLabel] = useLiveField(loc.label ?? '')
  const [kind, setKind] = useLiveField<LocKind>(loc.kind)
  const [date, setDate] = useState(today())
  const [crew, setCrew] = useState(() => rememberedCrew(crewName))
  const text = (n: number | null | undefined) => (n == null ? '' : String(n))
  const savedCoil = {
    in: newestWith(entries, (e) => e.coil_in != null)?.coil_in ?? null,
    out: newestWith(entries, (e) => e.coil_out != null)?.coil_out ?? null,
    ft: newestWith(entries, (e) => e.coil != null || e.coil_in != null || e.coil_out != null),
  }
  // Coil feet show as typed only when they don't come from the IN and OUT marks.
  const savedCoilFt = savedCoil.ft && (savedCoil.ft.coil_in == null || savedCoil.ft.coil_out == null) ? savedCoil.ft.coil : null
  const [coil, setCoil] = useLiveField(text(savedCoilFt))
  const [coilIn, setCoilIn] = useLiveField(text(savedCoil.in))
  const [coilOut, setCoilOut] = useLiveField(text(savedCoil.out))
  const [callText, setCallText] = useLiveField(loc.callout?.text ?? '')
  const noted = newestWith(entries, (e) => !!e.notes)
  const [notes, setNotes] = useLiveField(noted?.notes ?? '')
  const [msg, setMsg] = useState<string | null>(null)
  // Splice: the terminals whose tails end here, and the end tic mark typed for each.
  // Listed: terminals already ending here, plus every terminal free to end at any splice.
  const [gone, setGone] = useState<string[]>([])
  const [dropped, setDropped] = useState<string[]>([])
  const listed = terminals
    .filter((t) => (t.at === loc.id || !t.at) && !dropped.includes(t.loc.id))
    .sort((a, b) => (a.at === loc.id ? 0 : 1) - (b.at === loc.id ? 0 : 1)
      || (a.loc.page === loc.page ? 0 : 1) - (b.loc.page === loc.page ? 0 : 1)
      || a.name.localeCompare(b.name, undefined, { numeric: true }))
  const [ends, setEnds] = useState<Record<string, string>>({})
  const savedEnd = (t: TermInfo) => (t.at === loc.id ? t.end : null)
  const endText = (t: TermInfo) => ends[t.loc.id] ?? text(savedEnd(t))

  /** Next free name for a new cable of this size on the print: 144 A, 144 B, ... */
  const newName = (size: string, rs: Row[]) => {
    const taken = new Set([...cables.map((c) => c.key), ...rs.map((r) => r.ck ?? '')])
    for (let i = 0; ; i++) {
      const n = `${sizeTag(size)} ${i < 26 ? String.fromCharCode(65 + i) : i + 1}`
      if (!taken.has(n)) return n
    }
  }
  const onRow = (rs: Row[], key: string) => rs.some((r) => r.ck === key)
  /** The cable for a row whose size was changed: one of that size not already listed here, else a new one. Never a cable of another size. */
  const cableOfSize = (rs: Row[], size: string) => {
    const c = cables.find((x) => x.size === size && !onRow(rs, x.key))
    return c ? { ck: c.key, size, auto: false } : { ck: newName(size, rs), size, auto: true }
  }
  /** The cable a new row most likely is: the latest cable on the print not already listed here, else a new one. */
  const nextCable = (rs: Row[], size: string) => {
    const c = cables.find((x) => !onRow(rs, x.key))
    return c ? { ck: c.key, size: c.size, auto: false } : { ck: newName(size, rs), size, auto: true }
  }
  /** What is saved here for a cable: the latest of each number, whichever entry holds it. */
  const savedAt = (group: string) => {
    const here = entries.filter((e) => cableGroup(e) === group)
    return { here, p: newestWith(here, (e) => e.reading != null)?.reading ?? null, t: newestWith(here, (e) => e.reading_out != null)?.reading_out ?? null,
      ft: newestWith(here, typedFeet)?.footage ?? null }
  }
  const [typed, setTyped] = useState<Record<string, Typed>>({})
  const savedRows: Row[] = []
  // One line per cable run that leaves this pole, with the planned span read off the print.
  for (const r of runs) {
    r.points.forEach((p, i) => {
      if (p.loc !== loc.id) return
      const nextIdx = i < r.points.length - 1 ? i + 1 : i - 1
      if (nextIdx < 0) return
      const to = r.points[nextIdx].loc, group = `run:${r.id}`, s = savedAt(group)
      const size = (loc.kind === 'splice' && newestWith(s.here, (e) => !!e.cable_size)?.cable_size) || r.cable_size
      savedRows.push({ key: `${r.id}:${i}`, run: r, size, size0: size, planned: r.spans[Math.min(i, nextIdx)] ?? null, to: to ? names.get(to) ?? null : null, toId: to ?? null,
        group, ft: text(s.ft), rd: text(s.p), rdOut: text(s.t) })
    })
  }
  if (loc.kind !== 'terminal') {
    // Cables already entered at this pole or splice, one row each, even when several share a size.
    const bare = (e: Entry) => loc.kind === 'splice' && !!e.cable_key && e.coil == null && e.coil_in == null && e.coil_out == null && !e.notes // added before its marks were known
    const latestBy = new Map<string, Entry>()
    for (const e of [...entries].filter((e) => !e.deleted && (e.reading != null || e.reading_out != null || typedFeet(e) || bare(e)))
      .sort((a, b) => (a.work_date + (a.created_at ?? '')).localeCompare(b.work_date + (b.created_at ?? ''))))
      latestBy.set(cableGroup(e), e)
    for (const [group, e] of latestBy) {
      if (gone.includes(group) || savedRows.some((r) => r.group === group)) continue
      const s = savedAt(group), size = e.cable_size ?? ''
      savedRows.push({ key: `saved:${group}`, run: null, size, size0: size, planned: null, to: null, toId: null, group, ft: text(s.ft), rd: text(s.p), rdOut: text(s.t), ck: e.cable_key ?? null, ck0: e.cable_key ?? null })
    }
  }
  const blank = { run: null, group: null, size0: '', planned: null, to: null, toId: null, ft: '', rd: '', rdOut: '' }
  const [added, setAdded] = useState<Row[]>(() => (savedRows.length ? []
    : loc.kind === 'terminal' ? [{ ...blank, key: 'free', size: 'Tail' }]
    : [{ ...blank, key: 'addfree', ...nextCable([], sizes[0] ?? '144F') }]))
  const untouched = (r: Row) => r.key === 'addfree' && !r.ft && !r.rd && !r.rdOut
  const rows: Row[] = [...savedRows.map((r) => ({ ...r, ...typed[r.key] })), ...added.filter((r) => !(untouched(r) && savedRows.length))]
  // Someone else just used the name picked here for a new cable: move on to the next free one, or the two would add up as one cable.
  useEffect(() => {
    const clash = (r: Row) => r.auto && cables.some((c) => c.key === r.ck)
    if (added.some(clash)) setAdded((rs) => rs.reduce<Row[]>((out, r, i) => [...out, clash(r) ? { ...r, ck: newName(r.size, [...out, ...rs.slice(i + 1)]) } : r], []))
  })
  const setRow = (k: string, patch: Partial<Row>) => {
    if (added.some((r) => r.key === k)) setAdded((rs) => rs.map((r) => (r.key === k ? { ...r, ...patch } : r)))
    else setTyped((t) => ({ ...t, [k]: { ...t[k], ...(patch as Typed) } }))
  }
  const cableName = (k: string | null | undefined) => (!k || isUuid(k) ? null : cables.find((c) => c.key === k)?.label ?? k)
  const moved = (r: Row) => !!r.ck0 && r.ck !== r.ck0
  const marksOf = (e: Entry) => [e.reading, e.reading_out].filter((m): m is number => m != null)
  /** The old cable's entries at other pins with marks past this one: where one cable was carried on under another's name. */
  const further = (r: Row) => {
    const here = allEntries.filter((e) => !e.deleted && e.location_id === loc.id && e.cable_key === r.ck0).flatMap(marksOf)
    return here.length ? allEntries.filter((e) => !e.deleted && e.location_id !== loc.id && e.cable_key === r.ck0 && marksOf(e).some((m) => m > Math.max(...here))) : []
  }
  /** Feet from the mark typed here to the nearest mark on the same cable at another pin, when that's too far to be one cable. */
  const tooFar = (r: Row) => {
    const mine = [r.rd, r.rdOut].filter((s) => s.trim() && Number.isFinite(Number(s))).map(Number)
    const others = allEntries.filter((e) => !e.deleted && e.location_id !== loc.id && e.cable_key === r.ck).flatMap(marksOf)
    if (!r.ck || moved(r) || !mine.length || !others.length) return null
    const d = Math.min(...mine.flatMap((m) => others.map((o) => Math.abs(m - o))))
    return d > LONG_SPAN_FT ? d : null
  }

  const num = (s: string) => (s.trim() === '' ? null : Number(s))
  const bad = [...rows.flatMap((r) => [r.ft, r.rd, r.rdOut]), coil, coilIn, coilOut, ...Object.values(ends)].some((v) => v.trim() !== '' && !Number.isFinite(Number(v)))

  // Span footage worked out from the sequential marks at both ends, when the other end has one.
  const other = (r: Row) => (r.toId ? readingAt(r.toId, r.run?.id ?? null) : null)
  const autoFt = (r: Row) => { const a = num(r.rd), b = other(r); return a !== null && b !== null ? Math.abs(a - b) : null }
  const autoCoil = () => { const a = num(coilIn), b = num(coilOut); return a !== null && b !== null ? Math.abs(b - a) : null }

  function save(): boolean {
    if (bad) { setMsg('Footage and tic marks must be numbers.'); return false }
    const words = callText.trim() || null
    if (label !== (loc.label ?? '') || kind !== loc.kind || words !== (loc.callout?.text ?? null))
      onSaveLoc({ ...loc, label: label.trim() || null, kind, callout: loc.callout || words ? { ...(loc.callout ?? { dx: NaN, dy: NaN }), text: words } : loc.callout })
    const base = {
      print_id: loc.print_id, location_id: loc.id, page: loc.page, work_date: date, crew_name: crew.trim() || null,
      author: me.id, author_name: me.name, created_at: new Date().toISOString(),
    }
    const edits = new Edits()
    const fresh: Entry[] = saveTails(edits)
    const tails = fresh.length
    const entryFor = (r: Row): Entry => ({
      ...base, id: crypto.randomUUID(), run_id: r.run?.id ?? null, cable_size: r.size || null, cable_key: r.ck ?? null,
      footage: null, coil: null, notes: null, reading: null, reading_out: null, coil_in: null, coil_out: null,
    })

    for (const r of rows) {
      const s = r.group ? savedAt(r.group) : { here: [] as Entry[], p: null, t: null, ft: null }
      const rd = num(r.rd), out = num(r.rdOut), ft = num(r.ft)
      // Numbers that were already here: change them where they are.
      if (s.p !== null && rd !== s.p) {
        edits.number(s.here, 'reading', rd)
        const e = newestWith(s.here, (e) => e.reading != null)!
        if (rd !== null && e.footage != null && autoFt(r) !== null) edits.set(e, { footage: autoFt(r) })
      }
      if (s.t !== null && out !== s.t) edits.number(s.here, 'reading_out', out)
      if (s.ft !== null && ft !== s.ft) edits.number(s.here, 'footage', ft, typedFeet)
      if (moved(r)) {
        // These marks belong to another cable: this pin's go, and the higher ones when asked. The rest of the old cable stays.
        for (const e of [...s.here, ...(r.rest ? further(r) : [])]) edits.set(e, { cable_key: r.ck, cable_size: r.size })
      } else if (r.group && r.size !== r.size0) {
        // A named cable is the same cable at every pin it passes.
        for (const e of r.ck ? allEntries.filter((e) => e.cable_key === r.ck) : s.here) edits.set(e, { cable_size: r.size })
      }
      // Numbers that weren't: a new entry, for the day and crew above.
      const newMark = (s.p === null && rd !== null) || (s.t === null && out !== null), newFt = s.ft === null && ft !== null
      // At a splice, a cable added or changed is worth saving even before its marks are known.
      const newCable = kind === 'splice' && !s.here.length && ((r.key.startsWith('add') && r.key !== 'addfree') || (r.run != null && r.size !== r.run.cable_size))
      if (newMark || newFt || newCable)
        fresh.push({ ...entryFor(r), reading: newMark ? rd : null, reading_out: newMark ? out : null, footage: newFt ? ft : newMark ? autoFt(r) : null })
    }
    /** The new entry a coil or note goes on: the first new one for this pin, else one of its own. */
    const extra = () => {
      if (fresh.length === tails) fresh.push(entryFor(rows[0] ?? { ...blank, key: 'none', size: '' }))
      return fresh[tails]
    }

    const cIn = num(coilIn), cOut = num(coilOut), cFt = num(coil)
    if (cIn !== savedCoil.in || cOut !== savedCoil.out || cFt !== savedCoilFt) {
      const e = savedCoil.ft, has = (x: Entry) => x.coil != null || x.coil_in != null || x.coil_out != null
      const total = cFt ?? autoCoil()
      const adds = (cIn !== null && e?.coil_in == null) || (cOut !== null && e?.coil_out == null) || (cFt !== null && e?.coil == null)
      if (cIn === null && cOut === null && cFt === null) for (const x of entries.filter(has)) edits.set(x, { coil: null, coil_in: null, coil_out: null })
      else if (e && !adds) {
        // A mark that was cleared must not come back from an older entry.
        for (const x of entries.filter((x) => x.id !== e.id)) {
          if (cIn === null && x.coil_in != null) edits.set(x, { coil_in: null, coil: null })
          if (cOut === null && x.coil_out != null) edits.set(x, { coil_out: null, coil: null })
        }
        edits.set(e, { coil: total, coil_in: cIn, coil_out: cOut })
      } else Object.assign(extra(), { coil: total, coil_in: cIn, coil_out: cOut })
    }
    const note = notes.trim() || null
    if (noted && note !== noted.notes) edits.set(noted, { notes: note })
    else if (!noted && note) extra().notes = note

    const { save: changed, remove } = edits.done((e) => kind === 'splice' && !!e.cable_key)
    // Cables taken off this pin: their entries go, except a coil or note that was entered along with them.
    const off = (e: Entry) => e.location_id === loc.id && gone.includes(cableGroup(e))
    const kept = entries.filter(off).map((e) => edits.now(e)).filter((e) => e.coil != null || e.coil_in != null || e.coil_out != null || e.notes)
      .map((e) => ({ ...e, cable_key: null, run_id: null, reading: null, reading_out: null, footage: null }))
    if (fresh.length) rememberCrew(crewName, crew)
    const list = [...changed.filter((e) => !off(e)), ...kept, ...fresh]
    if (list.length) onSaveEntries(list)
    for (const e of [...remove.filter((e) => !off(e)), ...entries.filter((e) => off(e) && !kept.some((k) => k.id === e.id))]) onDeleteEntry(e)
    onClose()
    return true
  }

  /** Tie each terminal with an end tic mark to this splice (untie any taken off), change end marks already here, and build entries for new ones. */
  function saveTails(edits: Edits): Entry[] {
    if (kind !== 'splice') return []
    const link = (t: TermInfo, on: boolean) =>
      onSaveLoc({ ...t.loc, callout: { dx: NaN, dy: NaN, ...(t.loc.callout ?? {}), ends_at: on ? loc.id : null } })
    for (const id of dropped) { const t = terminals.find((x) => x.loc.id === id); if (t?.loc.callout?.ends_at === loc.id) link(t, false) }
    const out: Entry[] = []
    for (const t of listed) {
      const end = num(endText(t)), was = savedEnd(t)
      if (end === was) continue
      if (was !== null) {
        const here = allEntries.filter((e) => e.location_id === t.loc.id)
        edits.number(here, 'reading_out', end); edits.tail(here)
        if (end === null) link(t, false) // end mark cleared: free for the right splice
        continue
      }
      if (t.loc.callout?.ends_at !== loc.id) link(t, true)
      out.push({
        id: crypto.randomUUID(), print_id: t.loc.print_id, location_id: t.loc.id, run_id: null, page: t.loc.page,
        work_date: date, crew_name: crew.trim() || null, cable_size: 'Tail',
        // The tail's length is counted once, on whichever end is entered second.
        footage: end !== null && t.start != null ? Math.abs(end - t.start) : null, coil: null, notes: null,
        reading: null, reading_out: end, coil_in: null, coil_out: null,
        author: me.id, author_name: me.name, created_at: new Date().toISOString(),
      })
    }
    return out
  }

  const isTerm = kind === 'terminal'
  const isSplice = kind === 'splice'
  const history = [...entries].sort((a, b) => (b.work_date + (b.created_at ?? '')).localeCompare(a.work_date + (a.created_at ?? '')))

  return (
    <div className="modal" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="sheetcard" onSubmit={(e) => { e.preventDefault(); save() }}>
        <div className="mhead">
          <b>{name}</b>
          <span className="muted">page {loc.page}</span>
          <span className="grow" />
          <button type="button" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="grid2">
          <label>Type
            <select value={kind} onChange={(e) => setKind(e.target.value as LocKind)}>
              {(Object.keys(KIND_NAME) as LocKind[]).map((k) => <option key={k} value={k}>{KIND_NAME[k]}</option>)}
            </select>
          </label>
          <label>{isTerm ? 'Terminal ID' : isSplice ? 'Splice at' : 'Pole #'}
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={isTerm ? 'e.g. F1' : 'e.g. P.14'} />
          </label>
          <label>Date<input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></label>
          <label>Crew<input value={crew} onChange={(e) => setCrew(e.target.value)} placeholder="Crew name" /></label>
        </div>

        {isSplice && (
          <div className="entryrows">
            <b>Terminals at this splice <span className="muted small">type each end tic mark</span></b>
            {!listed.length && <p className="muted small">No terminal pins waiting for an end mark. Drop terminal pins with their starting tic marks first.</p>}
            {listed.map((t) => {
              const here = t.at === loc.id
              const end = num(endText(t))
              const len = end != null && t.start != null && Number.isFinite(end) ? Math.abs(end - t.start) : null
              return (
                <div key={t.loc.id} className="entryrow">
                  <div className="what">
                    <b>{t.name}{t.loc.page !== loc.page && <span className="muted small"> · page {t.loc.page}</span>}</b>
                    <span className="muted">start {t.start ?? '—'}{len != null && <> · tail <b>{len.toLocaleString()}'</b></>}</span>
                  </div>
                  <label className="seq">End
                    <input inputMode="decimal" value={endText(t)} placeholder="mark" aria-label={`${t.name} end tic mark`}
                      onChange={(e) => setEnds({ ...ends, [t.loc.id]: e.target.value })} />
                  </label>
                  {here && <button type="button" className="small" aria-label={`${t.name} doesn't end here`} title="Doesn't end here"
                    onClick={() => setDropped([...dropped, t.loc.id])}>✕</button>}
                </div>
              )
            })}
          </div>
        )}

        <div className="entryrows">
          {rows.map((r) => (
            <div key={r.key} className="entryrow">
              <div className="what">
                {r.run && !isSplice ? <b>{r.size}</b> : (
                  <select value={r.size} onChange={(e) => setRow(r.key, r.ck && (r.key.startsWith('add') || moved(r)) ? cableOfSize(rows.filter((x) => x.key !== r.key), e.target.value) : { size: e.target.value })} aria-label="Cable size">
                    {[...new Set([r.size, ...sizes, ...CABLE_SIZES, 'Tail'])].filter(Boolean).map((s) => <option key={s}>{s}</option>)}
                  </select>
                )}
                {r.ck && (
                  <select value={r.ck} aria-label="Which cable" title="Pick the same cable name at every pole it passes"
                    onChange={(e) => {
                      const v = e.target.value, rest = rows.filter((x) => x.key !== r.key)
                      setRow(r.key, v === '__new' ? { ck: newName(r.size, rest), auto: true }
                        : { ck: v, auto: false, size: cables.find((c) => c.key === v)?.size ?? r.size })
                    }}>
                    <option value={r.ck}>{cableName(r.ck) ?? cables.find((c) => c.key === r.ck)?.label ?? r.size}{r.auto ? ' (new)' : ''}</option>
                    {cables.filter((c) => c.key !== r.ck && !rows.some((x) => x.key !== r.key && x.ck === c.key)).sort((a, b) => (a.size === r.size ? 0 : 1) - (b.size === r.size ? 0 : 1) || a.label.localeCompare(b.label, undefined, { numeric: true }))
                      .map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                    {!r.auto && <option value="__new">New cable</option>}
                  </select>
                )}
                <span className="muted">
                  {isSplice && r.run && r.size !== r.run.cable_size && <>changed from {r.run.cable_size} · </>}
                  {!r.run && r.key.startsWith('add') && r.key !== 'addfree' && 'added cable · '}
                  {r.run ? `span${r.to ? ` to ${r.to}` : ''}` : isTerm ? 'tail footage' : r.ck ? moved(r) ? 'these marks move to this cable when you save' : r.ck0 && r.size !== r.size0 ? 'size changes at every pin this cable passes' : 'same name at every pin it passes' : 'footage placed'}
                  {r.planned != null && <> · planned <b>{r.planned}'</b></>}
                </span>
                {moved(r) && further(r).length > 0 && (
                  <label className="check small"><input type="checkbox" checked={!!r.rest} onChange={(e) => setRow(r.key, { rest: e.target.checked })} />
                    Also move the higher {cableName(r.ck0) ?? 'cable'} marks at {new Set(further(r).map((e) => e.location_id)).size} other pins</label>
                )}
                {tooFar(r) != null && <span className="msg small">{tooFar(r)!.toLocaleString()}' from the nearest {cableName(r.ck) ?? 'mark on this cable'} mark. Is this a different cable?</span>}
              </div>
              <label className="seq">{isSplice ? 'P.' : isTerm ? 'Tail seq #' : 'Seq #'}
                <input inputMode="decimal" value={r.rd} onChange={(e) => setRow(r.key, { rd: e.target.value })} placeholder="mark" aria-label="Sequential footage mark" />
              </label>
              {isSplice && (
                <label className="seq">T.
                  <input inputMode="decimal" value={r.rdOut} onChange={(e) => setRow(r.key, { rdOut: e.target.value })} placeholder="mark" aria-label="Second sequential mark" />
                </label>
              )}
              {/* A named cable's footage comes from its tic marks at each pin, so there are no feet to type. */}
              {!r.ck && <input inputMode="decimal" value={r.ft} onChange={(e) => setRow(r.key, { ft: e.target.value })}
                placeholder={autoFt(r) != null ? String(autoFt(r)) : r.planned != null ? String(r.planned) : 'feet'} aria-label="Feet placed" />}
              {r.planned != null && !r.ft && autoFt(r) == null && (
                <button type="button" className="small" onClick={() => setRow(r.key, { ft: String(r.planned) })}>= plan</button>
              )}
              {autoFt(r) != null && !r.ft && <span className="muted small">{autoFt(r)}' from {r.to} mark {other(r)}</span>}
              {((r.key.startsWith('add') && r.key !== 'addfree') || r.key.startsWith('saved:')) && <button type="button" className="small" aria-label="Remove this cable"
                onClick={() => {
                  if (r.key.startsWith('saved:') && !confirm(`Take this ${r.size} cable off the ${isSplice ? 'splice' : 'pole'}? Its tic marks here are deleted when you save.`)) return
                  if (r.key.startsWith('saved:')) setGone((g) => [...g, r.group!])
                  else setAdded((rs) => rs.filter((x) => x.key !== r.key))
                }}>✕</button>}
            </div>
          ))}
          {!isTerm && (
            <button type="button" className="small" onClick={() => setAdded((rs) => [...rs, { ...blank, key: `add${Date.now()}`, ...nextCable(rows, sizes[0] ?? '144F') }])}>+ Add cable at this {isSplice ? 'splice' : 'pole'}</button>
          )}
          <div className="entryrow">
            <div className="what"><b>Coil / slack</b><span className="muted">IN and OUT marks</span></div>
            <label className="seq">IN<input inputMode="decimal" value={coilIn} onChange={(e) => setCoilIn(e.target.value)} placeholder="mark" aria-label="Coil IN mark" /></label>
            <label className="seq">OUT<input inputMode="decimal" value={coilOut} onChange={(e) => setCoilOut(e.target.value)} placeholder="mark" aria-label="Coil OUT mark" /></label>
            <input inputMode="decimal" value={coil} onChange={(e) => setCoil(e.target.value)} placeholder={autoCoil() != null ? String(autoCoil()) : 'feet'} aria-label="Coil feet" />
          </div>
        </div>
        <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes (optional)" />
        {history.length > 0 && <p className="muted small">{KEEPS_DAY}</p>}
        <details className="calltext">
          <summary>Redline callout text <span className="muted small">{callText.trim() ? 'typed by hand' : 'filled in from the marks'}</span></summary>
          <textarea rows={3} value={callText} onChange={(e) => setCallText(e.target.value)}
            placeholder={'Leave blank to fill in automatically, or type lines like\n144CT\nP.1850'} />
        </details>
        {msg && <p className="msg">{msg}</p>}
        <div className="row">
          <button className="primary grow" disabled={bad}>Save</button>
          <button type="button" onClick={() => { if (save()) onMove() }}>Move pin</button>
          <button type="button" className="danger" onClick={() => { if (confirm(`Remove ${name} and keep its entries in the report?`)) { onDeleteLoc(); onClose() } }}>Remove pin</button>
        </div>

        {history.length > 0 && (
          <div className="history">
            <b>Entered here</b>
            {history.map((e) => (
              <div key={e.id} className="hrow">
                <span>{e.work_date}</span>
                <span>{e.crew_name ?? '—'}</span>
                <span>{e.cable_size ?? ''}</span>
                <span>{e.reading != null && <>#{e.reading}{e.reading_out != null ? `/${e.reading_out}` : ''} · </>}<b>{e.footage ?? 0}'</b>{e.coil ? ` + ${e.coil}' coil` : ''}{e.coil_in != null ? ` (IN ${e.coil_in} OUT ${e.coil_out ?? ''})` : ''}</span>
                <span className="muted">{e.author_name}{e.notes ? ` · ${e.notes}` : ''}</span>
                {e.author === me.id && <button type="button" className="small" onClick={() => onDeleteEntry(e)} aria-label="Delete entry">🗑</button>}
              </div>
            ))}
          </div>
        )}
      </form>
    </div>
  )
}
