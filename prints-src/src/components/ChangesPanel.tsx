import { useState } from 'react'
import type { Change } from '../lib/types'
import { changeLabel } from './ChangeDialog'

/** Every logged change on this print, with the two exports the office needs. */
export default function ChangesPanel({ canExport, changes, numbers, onOpen, onExcel, onPdf, onClose }: {
  canExport: boolean  // admins only
  changes: Change[]
  numbers: Map<string, number>
  onOpen: (c: Change) => void
  onExcel: () => Promise<void>
  onPdf: () => Promise<void>
  onClose: () => void
}) {
  const [busy, setBusy] = useState<'xlsx' | 'pdf' | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const run = (k: 'xlsx' | 'pdf', f: () => Promise<void>) => async () => {
    setBusy(k); setErr(null)
    try { await f() } catch (e) { setErr((e as Error).message) } finally { setBusy(null) }
  }
  const sorted = [...changes].sort((a, b) => (numbers.get(a.id) ?? 0) - (numbers.get(b.id) ?? 0))
  return (
    <div className="modal" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheetcard wide">
        <div className="mhead"><b>As-built changes ({changes.length})</b><span className="grow" />
          <button onClick={onClose} aria-label="Close">✕</button></div>
        {canExport && <div className="row">
          <button className="primary" disabled={!!busy} onClick={run('pdf', onPdf)}>{busy === 'pdf' ? 'Building PDF…' : '⬇ Redlined PDF'}</button>
          <button className="primary" disabled={!!busy} onClick={run('xlsx', onExcel)}>{busy === 'xlsx' ? 'Building…' : '⬇ Excel'}</button>
        </div>}
        {err && <p className="msg">{err}</p>}
        {!sorted.length ? (
          <p className="muted">No changes logged yet. Select a markup (or draw one) and tap <b>Log change</b>.</p>
        ) : (
          <div className="tablewrap">
            <table className="chgtable">
              <thead><tr><th>#</th><th>Pg</th><th>Type</th><th>Item</th><th>Planned</th><th>As-built</th><th>Comment</th><th>By</th></tr></thead>
              <tbody>
                {sorted.map((c) => (
                  <tr key={c.id} onClick={() => onOpen(c)}>
                    <td><span className="badge">{numbers.get(c.id)}</span></td><td>{c.page}</td><td>{changeLabel(c.change_type)}</td>
                    <td>{c.item}</td><td>{c.planned}</td><td><b>{c.as_built}</b></td><td>{c.comment}</td><td className="muted">{c.author_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
