import { useState } from 'react'
import { TERM_TYPE_NAME, type Entry, type Loc, type LocKind, type TermType } from '../lib/types'
import { useLiveField } from '../lib/live'
import { Edits, newestWith } from '../lib/edits'
import { KEEPS_DAY, KIND_NAME, rememberCrew, rememberedCrew, today } from './PinDialog'

/**
 * The box a worker fills in at a terminal: the terminal number and the starting tic mark of its tail.
 * The end tic mark is entered at the splice the tail runs back to.
 */
export default function TerminalDialog({ loc, name, entries, splices, names, start, end, me, crewName, onSaveLoc, onDeleteLoc, onSaveEntries, onDeleteEntry, onMove, onClose }: {
  loc: Loc
  name: string
  entries: Entry[]          // entries at this terminal
  splices: Loc[]            // splice pins on this print
  names: Map<string, string>
  start: number | null      // latest start tic mark
  end: number | null        // latest end tic mark (entered at the splice)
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
  const [tic, setTic] = useLiveField(start != null ? String(start) : '')
  const [date, setDate] = useState(today())
  const [crew, setCrew] = useState(() => rememberedCrew(crewName))
  const noted = newestWith(entries, (e) => !!e.notes)
  const [notes, setNotes] = useLiveField(noted?.notes ?? '')
  const [termType, setTermType] = useLiveField<TermType | null>(loc.callout?.term_type ?? null)
  const [msg, setMsg] = useState<string | null>(null)

  const n = tic.trim() === '' ? null : Number(tic)
  const bad = n !== null && !Number.isFinite(n)
  const tail = n != null && end != null ? Math.abs(n - end) : null

  function save(): boolean {
    if (bad) { setMsg('The tic mark must be a number.'); return false }
    if (label.trim() !== (loc.label ?? '') || kind !== loc.kind || termType !== (loc.callout?.term_type ?? null))
      onSaveLoc({ ...loc, label: label.trim() || null, kind,
        callout: termType !== (loc.callout?.term_type ?? null) ? { dx: NaN, dy: NaN, ...(loc.callout ?? {}), term_type: termType } : loc.callout })
    const edits = new Edits(), note = notes.trim() || null
    if (start != null && n !== start) { edits.number(entries, 'reading', n); edits.tail(entries) }
    if (noted && note !== noted.notes) edits.set(noted, { notes: note })
    const newTic = start == null ? n : null, newNote = noted ? null : note
    const { save: list, remove } = edits.done()
    if (newTic !== null || newNote) {
      rememberCrew(crewName, crew)
      list.push({
        id: crypto.randomUUID(), print_id: loc.print_id, location_id: loc.id, run_id: null, page: loc.page,
        work_date: date, crew_name: crew.trim() || null, cable_size: 'Tail',
        // The tail's length is counted once, on whichever end is entered second.
        footage: newTic !== null && end != null ? Math.abs(newTic - end) : null, coil: null, notes: newNote,
        reading: newTic, reading_out: null, coil_in: null, coil_out: null,
        author: me.id, author_name: me.name, created_at: new Date().toISOString(),
      })
    }
    if (list.length) onSaveEntries(list)
    for (const e of remove) onDeleteEntry(e)
    onClose()
    return true
  }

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
          <label>Terminal name
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. C1" autoFocus={!loc.label} />
          </label>
          <label>Starting tic mark
            <input inputMode="decimal" value={tic} onChange={(e) => setTic(e.target.value)} placeholder="mark" autoFocus={!!loc.label} />
          </label>
        </div>

        {/* Primary and secondary terminals are paid at different rates. */}
        <div className="row termtype" role="group" aria-label="Terminal type">
          {(Object.keys(TERM_TYPE_NAME) as TermType[]).map((t) => (
            <label key={t} className="check">
              <input type="checkbox" checked={termType === t} onChange={(e) => setTermType(e.target.checked ? t : null)} />
              {TERM_TYPE_NAME[t]}
            </label>
          ))}
        </div>

        <p className="small muted">
          End tic mark: {end != null ? <b>{end}</b> : 'entered at the splice'}
          {end != null && loc.callout?.ends_at && splices.some((sp) => sp.id === loc.callout!.ends_at) && <> at {names.get(loc.callout.ends_at) ?? 'splice'}</>}
          {tail != null && <> · tail <b>{tail.toLocaleString()}'</b></>}
        </p>

        <details>
          <summary className="small">Date, crew, type, notes</summary>
          <div className="grid2">
            <label>Date<input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></label>
            <label>Crew<input value={crew} onChange={(e) => setCrew(e.target.value)} placeholder="Crew name" /></label>
            <label>Type
              <select value={kind} onChange={(e) => setKind(e.target.value as LocKind)}>
                {(Object.keys(KIND_NAME) as LocKind[]).map((k) => <option key={k} value={k}>{KIND_NAME[k]}</option>)}
              </select>
            </label>
          </div>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes (optional)" />
          {history.length > 0 && <p className="muted small">{KEEPS_DAY}</p>}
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
                <span>{e.reading != null ? `start ${e.reading}` : e.reading_out != null ? `end ${e.reading_out}` : ''}</span>
                <span>{e.footage ? <b>{e.footage}'</b> : ''}</span>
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
