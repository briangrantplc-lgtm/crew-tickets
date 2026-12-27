import { useLiveField } from '../lib/live'
import type { Change, ChangeType } from '../lib/types'

export const CHANGE_TYPES: { id: ChangeType; label: string }[] = [
  { id: 'footage', label: 'Footage' }, { id: 'pole', label: 'Pole' }, { id: 'splice', label: 'Splice' },
  { id: 'terminal', label: 'Terminal' }, { id: 'cable', label: 'Cable' }, { id: 'note', label: 'Note' }, { id: 'other', label: 'Other' },
]
export const changeLabel = (t: ChangeType) => CHANGE_TYPES.find((c) => c.id === t)?.label ?? t

/** The as-built line behind a redline: what changed, planned vs as-built. One row of the spreadsheet. */
export default function ChangeDialog({ change, num, suggestions, onSave, onDelete, onClose }: {
  change: Change
  num: number | null
  suggestions: string[]           // print text near the markup, e.g. "TERM P1 (WP5)"
  onSave: (c: Change) => void
  onDelete: (() => void) | null
  onClose: () => void
}) {
  const [type, setType] = useLiveField<ChangeType>(change.change_type)
  const [item, setItem] = useLiveField(change.item ?? '')
  const [planned, setPlanned] = useLiveField(change.planned ?? '')
  const [asBuilt, setAsBuilt] = useLiveField(change.as_built ?? '')
  const [comment, setComment] = useLiveField(change.comment ?? '')

  function save(e: React.FormEvent) {
    e.preventDefault()
    const t = (s: string) => s.trim() || null
    onSave({ ...change, change_type: type, item: t(item), planned: t(planned), as_built: t(asBuilt), comment: t(comment) })
    onClose()
  }

  return (
    <div className="modal" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="sheetcard" onSubmit={save}>
        <div className="mhead"><b>{num ? `Change #${num}` : 'Log change'} · page {change.page}</b><span className="grow" />
          <button type="button" onClick={onClose} aria-label="Close">✕</button></div>
        <section>
          <span className="muted">What changed</span>
          <div className="chips">
            {CHANGE_TYPES.map((c) => (
              <button type="button" key={c.id} className={type === c.id ? 'chip on' : 'chip'} onClick={() => setType(c.id)}>{c.label}</button>
            ))}
          </div>
        </section>
        <section>
          <label className="muted" htmlFor="chg-item">Item (pole, terminal, splice, span…)</label>
          <input id="chg-item" value={item} onChange={(e) => setItem(e.target.value)} placeholder="e.g. TERM P1, P.14 to P.15" />
          {suggestions.length > 0 && (
            <div className="chips">
              {suggestions.map((s) => <button type="button" key={s} className="chip" onClick={() => setItem(s)}>{s}</button>)}
            </div>
          )}
        </section>
        <section className="two">
          <div><label className="muted" htmlFor="chg-plan">Planned (print)</label>
            <input id="chg-plan" value={planned} onChange={(e) => setPlanned(e.target.value)} placeholder={type === 'footage' ? "e.g. 112'" : ''} /></div>
          <div><label className="muted" htmlFor="chg-built">As-built</label>
            <input id="chg-built" value={asBuilt} onChange={(e) => setAsBuilt(e.target.value)} placeholder={type === 'footage' ? "e.g. 126'" : ''} /></div>
        </section>
        <section>
          <label className="muted" htmlFor="chg-note">Comment</label>
          <textarea id="chg-note" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Why it changed, where, anything the office needs to know" />
        </section>
        <div className="row">
          {onDelete && <button type="button" className="danger" onClick={() => { onDelete(); onClose() }}>Remove from log</button>}
          <span className="grow" />
          <button className="primary">Save</button>
        </div>
      </form>
    </div>
  )
}
