import { useState } from 'react'
import { applyUpdate, useUpdateReady } from '../lib/update'

/** Shown when a new version is ready but something is open, so the app doesn't reload by itself. */
export default function UpdateBar() {
  const ready = useUpdateReady()
  const [going, setGoing] = useState(false)
  if (!ready) return null
  return (
    <div className="updatebar" role="status">
      <span className="grow">A new version is ready. Save what you're typing first.</span>
      <button className="primary" disabled={going} onClick={() => { setGoing(true); applyUpdate() }}>{going ? 'Updating…' : 'Update now'}</button>
    </div>
  )
}
