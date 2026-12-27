import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { oneAtATime, watchLive } from '../lib/live'
import { everyRow } from '../lib/rows'
import { buildWorkbook, locNames, type ReportData } from '../lib/report'
import { LONG_SPAN_FT, computeFootage, type TailCalc, type Who } from '../lib/footage'
import { billing, dayTotals, finished } from '../lib/billing'
import { addDays, billingDay, weekStart } from '../lib/dates'
import type { Unlock, Version } from '../lib/ledger'
import { TERM_TYPE_NAME, type Change, type Entry, type Job, type Loc, type Print, type Run } from '../lib/types'

const ft = (n: number) => `${Math.round(n).toLocaleString()}'`

/**
 * Footage for a whole job, worked out live from the latest tic marks: cable per run and size,
 * terminal tails, and coils. Office only. Updates as the crew enters marks; nothing is a running total.
 */
export default function Report({ job, onClose }: { job: Job; onClose: () => void }) {
  const [data, setData] = useState<ReportData | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [crew, setCrew] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const ids = useRef<string[]>([])

  const load = useCallback(async () => {
    const { data: prints, error } = await supabase.from('prints').select('*').eq('project_id', job.id)
    if (error) return setErr(error.message)
    ids.current = (prints ?? []).map((p) => p.id)
    if (!ids.current.length) return setData({ prints: [], entries: [], runs: [], locs: [], history: [] })
    const [e, r, l, c, x, u] = await Promise.all([
      everyRow('entries', ids.current, true),
      everyRow('runs', ids.current, true),
      everyRow('locations', ids.current),
      everyRow('changes', ids.current, true),
      everyRow('billing_history', ids.current),
      supabase.from('week_unlocks').select('week,opened_at,closes_at'),
    ])
    const bad = e.error ?? r.error ?? l.error ?? x.error ?? u.error
    if (bad) return setErr(bad.message)
    setData({ prints: prints as Print[], entries: e.data as Entry[], runs: r.data as Run[], locs: l.data as Loc[], changes: (c.data ?? []) as Change[], history: x.data as Version[], unlocks: u.data as Unlock[] })
  }, [job.id])

  // Live: reload whenever anyone on the crew changes a mark, a run or a pin on this job.
  useEffect(() => {
    let t: number | undefined
    const reload = oneAtATime(load)
    // A burst of changes (200 pins found at once) is one reload, at most every 0.4 seconds.
    const soon = () => { t ??= window.setTimeout(() => { t = undefined; reload() }, 400) }
    reload()
    const stop = watchLive(`report:${job.id}`, ['entries', 'runs', 'locations', 'changes'].map((table) => ({ table })), soon, soon)
    return () => { clearTimeout(t); stop() }
  }, [job.id, load])

  const keep = useCallback((w: Who) => (!from || w.date >= from) && (!to || w.date <= to) && (!crew || w.crew === crew), [from, to, crew])
  const f = useMemo(() => (data ? computeFootage(data.runs, data.locs, data.entries, keep) : null), [data, keep])
  const all = useMemo(() => (data ? computeFootage(data.runs, data.locs, data.entries) : null), [data])
  const crews = useMemo(() => [...new Set((all?.byCrewDate ?? []).map((c) => c.crew))].sort(), [all])
  const names = useMemo(() => locNames((data?.locs ?? []).filter((l) => !l.deleted)), [data])
  const nm = (l: Loc | null) => (l ? names.get(l.id) ?? l.label ?? '' : '—')

  const bill = useMemo(() => (data ? billing(data, names, keep) : { lines: [], changes: [] }), [data, names, keep])
  const billDays = useMemo(() => dayTotals(bill.lines), [bill])
  const unbilled = bill.lines.filter((l) => !l.code && data?.locs.some((x) => x.id === l.id && !x.deleted && !x.callout?.term_type))
  const day = (n: number) => { const d = addDays(billingDay(), n); setFrom(d); setTo(d) }
  const week = (n: number) => { const s = weekStart(billingDay(), n); setFrom(s); setTo(addDays(s, 6)) }

  async function download() {
    if (!data) return
    setBusy(true); setErr(null)
    try {
      const blob = await buildWorkbook(data, keep)
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      const range = from || to ? `_${from || 'start'}_to_${to || 'now'}` : ''
      a.download = `${job.number.replace(/[^\w-]+/g, '_')}_footage${crew ? `_${crew.replace(/[^\w-]+/g, '_')}` : ''}${range}.xlsx`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 5000)
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  const pins = data?.locs.filter((l) => !l.deleted).length ?? 0

  /** Mark every row of a table on this job's prints as deleted. Returns false, and shows why, if it didn't work. */
  async function deleteAll(table: 'entries' | 'locations') {
    const { error } = await supabase.from(table).update({ deleted: true, updated_at: new Date().toISOString() })
      .in('print_id', ids.current).eq('deleted', false)
    if (error) setErr(error.message)
    return !error
  }

  async function clearAll() {
    if (!data?.entries.length) return
    const n = data.entries.length
    if (!confirm(`Delete all ${n} footage entries (every tic mark, coil and typed foot) on all prints on project ${job.number}?\n\nPins, cable runs and redline markups stay. Weeks that were already billed don't change, so the feet they billed are taken off this week's billing. This can't be undone from the app.`)) return
    setBusy(true); setErr(null); setMsg(null)
    const ok = await deleteAll('entries')
    setBusy(false)
    if (ok) setMsg(`Deleted ${n} entries. Footage starts from zero.`)
    load()
  }

  /** Removes the pins and the footage: marks left behind by a deleted pin would still count in the totals and billing. */
  async function clearPins() {
    if (!data || !pins) return
    const n = data.entries.length
    // Units that finished weeks have billed so far. With no footage left, all of them come off the current week
    // (already done if the footage was deleted before).
    const thisWeek = weekStart(billingDay()), billed = new Map<string, number>()
    if (n) for (const t of dayTotals(billing(data, names).lines)) if (t.date < thisWeek) billed.set(t.code, (billed.get(t.code) ?? 0) + t.qty)
    const back = [...billed].filter(([, qty]) => qty > 0).map(([code, qty]) => `${code}: ${qty.toLocaleString(undefined, { maximumFractionDigits: 2 })}`)
    if (!confirm([
      `Delete all ${pins} pins (poles, terminals and splices) on all prints on project ${job.number}${n ? `, along with all ${n} footage entries` : ''}?`,
      ...(back.length ? [`WARNING: earlier weeks already billed footage on this job. Those weeks don't change, so these units come off THIS week's billing:\n${back.join('\n')}`] : []),
      `Redline markups and cable runs stay, but the runs won't be connected to new pins, so redraw them if you start over. This can't be undone from the app.`,
    ].join('\n\n'))) return
    setBusy(true); setErr(null); setMsg(null)
    // Footage first: if the second step fails, no marks are left counting without a pin, and the button can be used again.
    const ok = await deleteAll('entries') && await deleteAll('locations')
    setBusy(false)
    if (ok) setMsg(`Deleted ${pins} pins${n ? ` and ${n} footage entries` : ''}.`)
    load()
  }

  // Terminals finished inside the chosen dates and crew: the ones whose feet are in the totals.
  const counted = (t: TailCalc) => t.ft != null && (!t.who || keep(t.who))
  const done = f?.tails.filter(counted) ?? []
  const long = f?.runs.filter((r) => !r.run.points.length).flatMap((r) => r.spans.filter((s) => s.how === 'marks' && s.ft! > LONG_SPAN_FT && (!s.who || keep(s.who)))) ?? []
  const total = f ? f.totals.cable + f.totals.tails : 0

  return (
    <div className="modal" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheetcard wide">
        <div className="mhead"><b>Footage report · {job.number}</b><span className="grow" />
          <button onClick={onClose} aria-label="Close">✕</button></div>
        {err && <p className="msg">{err}</p>}
        {msg && <p className="small">{msg}</p>}
        {!data && !err && <p className="muted">Loading…</p>}
        {f && data && (
          <>
            <div className="grid3">
              <label>From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
              <label>To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
              <label>Crew
                <select value={crew} onChange={(e) => setCrew(e.target.value)}>
                  <option value="">All crews</option>
                  {crews.map((c) => <option key={c}>{c}</option>)}
                </select>
              </label>
            </div>
            <div className="chips">
              <button className="chip" onClick={() => day(0)}>Today</button>
              <button className="chip" onClick={() => day(-1)}>Yesterday</button>
              <button className="chip" onClick={() => week(0)}>This week</button>
              <button className="chip" onClick={() => week(-1)}>Last week</button>
              <button className="chip" onClick={() => { setFrom(''); setTo('') }}>All dates</button>
            </div>
            <div className="stats">
              <div><small>Cable</small><b>{ft(f.totals.cable)}</b></div>
              <div><small>Tails</small><b>{ft(f.totals.tails)}</b></div>
              <div><small>Total</small><b>{ft(total)}</b></div>
              <div><small>Coil (in cable)</small><b>{ft(f.totals.coil)}</b></div>
            </div>
            <p className="muted small">Worked out live from the latest tic marks: cable = end mark − start mark of each span, tails = end tic at the splice − starting tic at the terminal.</p>
            {long.length > 0 && (
              <p className="msg small">Check these long spans. A mark may be on the wrong cable, or the cable changed reels. They are counted in the totals: {long.map((s) =>
                `${s.run.label || s.run.cable_size} from ${nm(s.a)} (${s.markA}) to ${nm(s.b)} (${s.markB}), ${ft(s.ft!)}`).join('; ')}</p>
            )}
            <button className="primary" onClick={download} disabled={busy || (!data.entries.length && !data.runs.length)}>
              {busy ? 'Working…' : 'Download footage (Excel)'}
            </button>

            <b>Units to bill</b>
            <p className="muted small">These go on LineworX tickets by themselves. See Billing for prices and the weekly spreadsheet.</p>
            {unbilled.length > 0 && <p className="msg small">Not billed until marked Primary or Secondary: {unbilled.map((l) => l.item).join(', ')}</p>}
            <table className="tbl">
              <thead><tr><th>Date</th><th>Code</th><th>Units</th></tr></thead>
              <tbody>
                {billDays.map((t) => <tr key={t.date + t.code}><td>{t.date}</td><td>{t.code}</td><td><b>{t.qty.toLocaleString()}</b></td></tr>)}
                {!billDays.length && <tr><td colSpan={3} className="muted">Nothing finished to bill in these dates.</td></tr>}
              </tbody>
            </table>
            {bill.changes.length > 0 && (
              <>
                <b>Changed after billing</b>
                <p className="muted small">Changed or typed in after its week locked. The old week stays as billed, and only the difference is billed here.</p>
                <table className="tbl">
                  <thead><tr><th>Changed</th><th>Item</th><th>First finished</th><th>Billed before</th><th>Now</th></tr></thead>
                  <tbody>
                    {bill.changes.map((c, i) => <tr key={i}><td>{c.date}</td><td>{c.item}</td><td>{c.first}</td><td>{c.was ? finished(c.was, c.type === 'Cable') : '—'}</td><td><b>{finished(c.now, c.type === 'Cable')}</b></td></tr>)}
                  </tbody>
                </table>
              </>
            )}
            <b>By cable size</b>
            <table className="tbl">
              <thead><tr><th>Size</th><th>Planned</th><th>Placed</th><th>Left</th></tr></thead>
              <tbody>
                {f.sizes.map((r) => <tr key={r.size}><td>{r.size}</td><td>{r.planned ? ft(r.planned) : '—'}</td><td>{ft(r.placed)}</td><td>{r.planned ? ft(Math.max(0, r.planned - r.placed)) : '—'}</td></tr>)}
                {!f.sizes.length && <tr><td colSpan={4} className="muted">No cable runs or tails yet.</td></tr>}
              </tbody>
            </table>

            <b>Cable runs</b>
            <table className="tbl">
              <thead><tr><th>Run</th><th>Size</th><th>Start mark</th><th>End mark</th><th>Placed</th><th>Planned</th></tr></thead>
              <tbody>
                {f.runs.map((r) => <tr key={r.run.id}><td>{r.run.label || `Page ${r.run.page}`}</td><td>{r.run.cable_size}</td><td>{r.start ?? '—'}</td><td>{r.end ?? '—'}</td><td><b>{ft(r.placed)}</b></td><td>{r.planned ? ft(r.planned) : '—'}</td></tr>)}
                {!f.runs.length && <tr><td colSpan={6} className="muted">Draw cable runs pole to pole on the print to get cable footage.</td></tr>}
              </tbody>
            </table>

            <b>Terminal tails</b>
            {f.tails.length > 0 && <p className="muted small">Finished: {(['primary', 'secondary', null] as const).map((ty) => {
              const these = done.filter((t) => t.type === ty)
              return ty || these.length ? `${these.length} ${ty ? TERM_TYPE_NAME[ty].toLowerCase() : 'not set'} (${ft(these.reduce((s, t) => s + t.ft!, 0))})` : ''
            }).filter(Boolean).join(' · ')}</p>}
            <table className="tbl">
              <thead><tr><th>Terminal</th><th>Type</th><th>Splice</th><th>Start</th><th>End</th><th>Tail</th></tr></thead>
              <tbody>
                {f.tails.map((t) => <tr key={t.term.id}><td>{nm(t.term)}</td><td>{t.type ? TERM_TYPE_NAME[t.type] : <span className="muted">not set</span>}</td><td>{nm(t.splice)}</td><td>{t.start ?? '—'}</td><td>{t.end ?? '—'}</td><td>{counted(t) ? <b>{ft(t.ft!)}</b> : t.ft != null ? <span className="muted">not in this filter</span> : '—'}</td></tr>)}
                {!f.tails.length && <tr><td colSpan={6} className="muted">No terminal pins yet.</td></tr>}
              </tbody>
            </table>

            <b>By crew and date</b>
            <table className="tbl">
              <thead><tr><th>Date</th><th>Crew</th><th>Cable</th><th>Tails</th><th>Total</th></tr></thead>
              <tbody>
                {f.byCrewDate.map((c) => <tr key={c.date + c.crew}><td>{c.date}</td><td>{c.crew}</td><td>{ft(c.cable)}</td><td>{ft(c.tails)}</td><td><b>{ft(c.cable + c.tails)}</b></td></tr>)}
                {!f.byCrewDate.length && <tr><td colSpan={5} className="muted">Nothing finished yet. A span counts once both its ends have tic marks.</td></tr>}
              </tbody>
            </table>

            <details>
              <summary>Every span ({f.runs.reduce((n, r) => n + r.spans.length, 0)})</summary>
              <table className="tbl">
                <thead><tr><th>Size</th><th>From</th><th>Mark</th><th>To</th><th>Mark</th><th>Feet</th><th>Planned</th></tr></thead>
                <tbody>
                  {f.runs.flatMap((r) => r.spans.map((s, i) => (
                    <tr key={`${r.run.id}:${i}`}><td>{r.run.cable_size}</td><td>{nm(s.a)}</td><td>{s.markA ?? '—'}</td><td>{nm(s.b)}</td><td>{s.markB ?? '—'}</td>
                      <td><b>{s.ft != null ? ft(s.ft) : '—'}</b>{s.how === 'typed' ? ' (typed)' : ''}</td><td>{s.planned != null ? ft(s.planned) : '—'}</td></tr>
                  )))}
                </tbody>
              </table>
            </details>

            <p className="muted small">{pins} pins and {data.entries.length} footage entries on this job</p>
            <div className="row">
              <button className="danger" onClick={clearPins} disabled={busy || !pins}>Delete all pins</button>
              <button className="danger" onClick={clearAll} disabled={busy || !data.entries.length}>Delete all footage</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
