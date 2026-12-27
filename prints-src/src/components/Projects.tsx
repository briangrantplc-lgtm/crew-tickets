import { useCallback, useEffect, useState } from 'react'
import * as pdfjs from 'pdfjs-dist'
import { supabase } from '../lib/supabase'
import { useRefresh } from '../lib/live'
import { keepCopy, readCopy } from '../lib/store'
import type { Job, Print } from '../lib/types'
import Report from './Report'

const added = (p: Print) => new Date(p.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const shortDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

type Listed = { jobs: Job[]; prints: Print[] }

/** The LineworX projects this person can use, with their prints. The office adds prints and opens footage reports. */
export default function Projects({ office, companyId, onOpen }: { office: boolean; companyId: string; onOpen: (p: Print, j: Job) => void }) {
  const [list, setList] = useState<Listed | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [report, setReport] = useState<Job | null>(null)
  const [find, setFind] = useState('')

  const load = useCallback(async () => {
    // Crews can't read the projects table, because it also holds the money rules.
    const [p, pr] = await Promise.all([
      office ? supabase.from('projects').select('id,number,name,city,active').order('number') : supabase.rpc('crew_ref'),
      supabase.from('prints').select('*').order('created_at'),
    ])
    const error = p.error ?? pr.error
    if (error) {
      const kept = await readCopy<Listed>(`projects:${companyId}`)
      setList((l) => l ?? kept ?? { jobs: [], prints: [] })
      return setMsg(navigator.onLine ? error.message : 'No signal. Prints you have opened before still work.')
    }
    const rows = (office ? p.data : (p.data as { projects: Job[] } | null)?.projects) as Job[] | null
    const got = { jobs: (rows ?? []).map((j) => ({ ...j, company_id: companyId })), prints: pr.data as Print[] }
    setList(got); setMsg(null)
    keepCopy(`projects:${companyId}`, got)
  }, [office, companyId])
  useEffect(() => { load() }, [load])
  useRefresh(load)

  async function upload(job: Job, file: File) {
    setBusy(job.id); setMsg(null)
    try {
      const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
      const path = `${companyId}/${job.id}/${Date.now()}_${file.name.replace(/[^\w.-]+/g, '_')}`
      const up = await supabase.storage.from('prints').upload(path, file, { contentType: 'application/pdf' })
      if (up.error) throw up.error
      const { error } = await supabase.from('prints').insert({ project_id: job.id, file_name: file.name, storage_path: path, page_count: doc.numPages })
      if (error) throw error
      await load()
    } catch (err) { setMsg(`Couldn't add the print: ${(err as Error).message}`) } finally { setBusy(null) }
  }

  /** Two uploads of the same print look alike in the list, so say what is on this one before it goes. */
  async function remove(p: Print, j: Job) {
    setBusy(p.id); setMsg(null)
    try {
      const count = (table: string) => supabase.from(table).select('id', { count: 'exact', head: true }).eq('print_id', p.id).eq('deleted', false)
      const [entries, pins, marks, locked] = await Promise.all([count('entries'), count('locations'), count('redlines'), supabase.rpc('print_locked_weeks', { p: p.id })])
      const bad = [entries, pins, marks, locked].find((r) => r.error)
      if (bad) throw new Error(navigator.onLine ? bad.error!.message || 'try again' : 'there is no signal')
      const weeks = (locked.data as string[]).map(shortDay)
      if (weeks.length) return alert(`"${p.file_name}" has work in ${weeks.length > 1 ? 'locked weeks' : 'a locked week'} (week of ${weeks.join(', ')}), so it can't be deleted.\n\nIf it really should go, unlock ${weeks.length > 1 ? 'those weeks' : 'that week'} under Billing first. Its footage then comes off that week's bill.`)
      const n = (c: number | null, one: string, many: string) => (c ? [`${c} ${c === 1 ? one : many}`] : [])
      const on = [...n(entries.count, 'footage entry', 'footage entries'), ...n(pins.count, 'pin', 'pins'), ...n(marks.count, 'redline markup', 'redline markups')]
      const what = `"${p.file_name}", added ${added(p)}, on project ${j.number}`
      if (!confirm(on.length
        ? `Delete ${what}?\n\nWARNING: this print has ${on.join(', ')} on it. All of it is deleted too, for everyone${entries.count ? ', and its footage comes off the tickets and billing' : ''}. This can't be undone.`
        : `Delete ${what}?\n\nNothing has been entered on it. This can't be undone.`)) return
      const { data, error } = await supabase.from('prints').delete().eq('id', p.id).select('id')
      if (error) throw error
      if (!data.length) throw new Error('it was already deleted, or this login is not allowed to')
      // The print is gone at this point; a file left behind shows nowhere.
      const file = await supabase.storage.from('prints').remove([p.storage_path])
      if (file.error) console.warn('print file not removed', file.error.message)
    } catch (err) { setMsg(`Couldn't delete the print: ${(err as Error).message}`); return } finally { setBusy(null); load() }
  }

  const card = (j: Job) => {
    const prints = list!.prints.filter((p) => p.project_id === j.id)
    return (
      <div key={j.id} className="card job">
        <div className="jobhead">
          <b>{j.number}{j.name && ` · ${j.name}`}{j.city && <span className="muted"> {j.city}</span>}</b>
          {office && <>
            {prints.length > 0 && <button onClick={() => setReport(j)}>Footage report</button>}
            <label className="upload" data-busy={busy === j.id || undefined}>{busy === j.id ? 'Uploading…' : 'Add print (PDF)'}
              <input type="file" accept="application/pdf" hidden disabled={!!busy}
                onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(j, f); e.target.value = '' }} />
            </label>
          </>}
        </div>
        <ul className="list">
          {prints.map((p) => <li key={p.id} className="print">
            <button onClick={() => onOpen(p, j)}>{p.file_name}<span className="muted">{p.page_count} pages{office && ` · added ${added(p)}`}</span></button>
            {office && <button className="danger" disabled={!!busy} onClick={() => remove(p, j)} aria-label={`Delete ${p.file_name}`}>{busy === p.id ? '…' : 'Delete'}</button>}
          </li>)}
          {!prints.length && <li className="muted">No prints yet.</li>}
        </ul>
      </div>
    )
  }

  if (!list) return <div className="center muted">Loading…</div>
  const wanted = (j: Job) => `${j.number} ${j.name ?? ''} ${j.city ?? ''}`.toLowerCase().includes(find.trim().toLowerCase())
  const on = list.jobs.filter((j) => j.active !== false && wanted(j)), done = list.jobs.filter((j) => j.active === false && wanted(j))
  return (
    <div className="page">
      <h2>Projects</h2>
      {list.jobs.length > 6 && <input placeholder="Find a project" aria-label="Find a project" value={find} onChange={(e) => setFind(e.target.value)} />}
      {msg && <p className="msg">{msg}</p>}
      {on.map(card)}
      {!on.length && <p className="muted">{office ? 'No projects yet. Add them in LineworX under Setup, then come back to add prints.' : 'No projects yet. Ask the office to put you on one.'}</p>}
      {done.length > 0 && <details className="members"><summary>Removed projects ({done.length})</summary>
        <p className="muted small">Finished jobs. Only the office can open their prints.</p>{done.map(card)}</details>}
      {report && <Report job={report} onClose={() => setReport(null)} />}
    </div>
  )
}
