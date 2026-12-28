import { useState } from 'react'
import { useLiveField } from '../lib/live'
import type { LocKind, Run, Symbol } from '../lib/types'
import type { PageRead } from '../lib/printread'
import { KIND_NAME } from './PinDialog'

export const COMMON_SIZES = ['12F', '24F', '48F', '96F', '144F', '288F', '432F']
export const SIZE_COLORS = ['#e00000', '#0050e0', '#00a000', '#b000b0', '#e07000', '#008080', '#806000']
export function sizeColor(size: string, sizes: string[]) {
  const i = sizes.indexOf(size)
  return SIZE_COLORS[(i < 0 ? sizes.length : i) % SIZE_COLORS.length]
}

/** Choose the cable size for a run and check the planned span footages read from the print. */
export function RunDialog({ run, sizes, isNew, onSave, onDelete, onClose }: {
  run: Run; sizes: string[]; isNew: boolean
  onSave: (r: Run) => void; onDelete: () => void; onClose: () => void
}) {
  const [size, setSize] = useLiveField(run.cable_size)
  const [label, setLabel] = useLiveField(run.label ?? '')
  const [spans, setSpans] = useLiveField(run.spans.map((s) => (s == null ? '' : String(s))))
  const total = spans.reduce((t, s) => t + (Number(s) || 0), 0)
  const missing = spans.filter((s) => !s.trim()).length
  const all = [...new Set([...sizes, ...COMMON_SIZES])]

  function save() {
    const nums = spans.map((s) => (s.trim() === '' || !Number.isFinite(Number(s)) ? null : Number(s)))
    onSave({ ...run, cable_size: size, label: label.trim() || null, spans: nums, planned_ft: total || null })
    onClose()
  }

  return (
    <div className="modal" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="sheetcard" onSubmit={(e) => { e.preventDefault(); save() }}>
        <div className="mhead"><b>{isNew ? 'New cable run' : 'Cable run'}</b><span className="grow" />
          <button type="button" onClick={onClose} aria-label="Close">✕</button></div>
        <div>Cable size</div>
        <div className="chips">
          {all.map((s) => (
            <button type="button" key={s} className={s === size ? 'chip on' : 'chip'} onClick={() => setSize(s)}>
              {s}{sizes.includes(s) && <small> on print</small>}
            </button>
          ))}
        </div>
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Run name (optional, e.g. HUB to P.8)" />
        <div>
          Planned spans <span className="muted">read from the footage labels along the run{missing ? `, ${missing} not found` : ''}</span>
        </div>
        <div className="spans">
          {spans.map((s, i) => (
            <input key={i} inputMode="decimal" value={s} placeholder="?" aria-label={`Span ${i + 1} feet`}
              onChange={(e) => setSpans(spans.map((v, j) => (j === i ? e.target.value : v)))} />
          ))}
        </div>
        <div>Total planned: <b>{total.toLocaleString()}'</b></div>
        <div className="row">
          <button className="primary grow" disabled={!size}>Save run</button>
          <button type="button" className="danger" onClick={() => { onDelete(); onClose() }}>{isNew ? 'Discard' : 'Delete run'}</button>
        </div>
      </form>
    </div>
  )
}

/** Name a symbol the user boxed on the print, so the app can find the rest of them. */
export function TeachDialog({ preview, onSave, onClose }: {
  preview: string; onSave: (name: string, kind: LocKind) => void; onClose: () => void
}) {
  const [kind, setKind] = useState<LocKind>('pole')
  const [name, setName] = useState('')
  return (
    <div className="modal" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="sheetcard" onSubmit={(e) => { e.preventDefault(); onSave(name.trim() || KIND_NAME[kind], kind) }}>
        <div className="mhead"><b>What is this symbol?</b><span className="grow" />
          <button type="button" onClick={onClose} aria-label="Close">✕</button></div>
        <img src={preview} alt="Symbol you boxed" className="symprev big" />
        <div className="chips">
          {(Object.keys(KIND_NAME) as LocKind[]).map((k) => (
            <button type="button" key={k} className={k === kind ? 'chip on' : 'chip'} onClick={() => setKind(k)}>{KIND_NAME[k]}</button>
          ))}
        </div>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={`Name (e.g. ${kind === 'terminal' ? '8 port terminal' : 'Existing pole'})`} />
        <p className="muted small">The app will look for this shape on every page and drop a {KIND_NAME[kind].toLowerCase()} pin on each one. Your whole crew can use it on future prints.</p>
        <button className="primary">Save and find on all pages</button>
      </form>
    </div>
  )
}

/** What the app knows about the print: taught symbols, cable sizes and planned footage from the print's text. */
export function ReadPanel({ symbols, reads, pages, busy, progress, result, onFind, onDeleteSymbol, onTeach, onClose }: {
  symbols: Symbol[]; reads: Map<number, PageRead>; pages: number; busy: boolean; progress: string | null; result: string | null
  onFind: () => void; onDeleteSymbol: (s: Symbol) => void; onTeach: () => void; onClose: () => void
}) {
  const all = [...reads.values()]
  const sizes = [...new Set(all.flatMap((r) => r.cableSizes))]
  const mats = new Map<string, { ft: number; size: string; what: string }>()
  for (const r of all) for (const m of r.materials) mats.set(`${m.ft}|${m.size}|${m.what}`, m)
  const bySize = new Map<string, number>()
  for (const m of mats.values()) bySize.set(m.size, (bySize.get(m.size) ?? 0) + m.ft)
  const spanLabels = all.reduce((n, r) => n + r.footages.length, 0)

  return (
    <div className="modal" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="sheetcard">
        <div className="mhead"><b>Read print</b><span className="grow" />
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close">✕</button></div>

        <section>
          <b>Symbols your crew taught</b>
          {!symbols.length && <p className="muted small">None yet. Tap <b>Teach</b>, then drag a box around one pole symbol (and one terminal symbol) on the print.</p>}
          <div className="symlist">
            {symbols.map((s) => (
              <div key={s.id} className="sym">
                {s.preview && <img src={s.preview} alt="" className="symprev" />}
                <span><b>{s.name}</b> <span className="muted">{KIND_NAME[s.kind]}</span></span>
                <button className="small" disabled={busy} onClick={() => confirm(`Forget "${s.name}"? Pins already placed stay.`) && onDeleteSymbol(s)} aria-label="Forget symbol">🗑</button>
              </div>
            ))}
          </div>
          <div className="row">
            <button className="primary grow" disabled={busy || !symbols.length} onClick={onFind}>{busy ? 'Reading…' : 'Find symbols on all pages'}</button>
            <button disabled={busy} onClick={onTeach}>Teach a symbol</button>
          </div>
          {progress && <p className="muted small">{progress}</p>}
          {result && <p className="small">{result}</p>}
        </section>

        <section>
          <b>From the print's text</b> <span className="muted small">({reads.size} of {pages} pages read)</span>
          <p className="small">Cable sizes on print: {sizes.length ? sizes.join(', ') : <span className="muted">none found</span>}</p>
          <p className="small">Span footage labels found: {spanLabels}</p>
          {mats.size > 0 && (
            <table className="tbl">
              <thead><tr><th>Planned cable (material list)</th><th>Size</th><th>Feet</th></tr></thead>
              <tbody>
                {[...mats.values()].map((m, i) => <tr key={i}><td>{m.what}</td><td>{m.size}</td><td>{m.ft.toLocaleString()}</td></tr>)}
                {[...bySize].map(([s, ft]) => <tr key={s} className="tot"><td>Total {s}</td><td>{s}</td><td>{ft.toLocaleString()}</td></tr>)}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  )
}
