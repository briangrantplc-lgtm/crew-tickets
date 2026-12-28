import { useEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { supabase } from '../lib/supabase'
import { everyRow } from '../lib/rows'
import { LONG_SPAN_FT } from '../lib/footage'
import { FREE_TAIL_FT } from '../lib/billing'
import { billingDay, weekStart } from '../lib/dates'
import { withoutCallouts, marksOf, type CableMark, type RedlineRead } from '../lib/readRedline'
import { buildWork, enteredOn, overlap, totals, type Existing, type Pick, type Work } from '../lib/applyRedline'
import { TERM_TYPE_NAME, type Entry, type Job, type Loc, type Print, type Run, type TermType } from '../lib/types'
import { addPrint, storePdf } from './Projects'

export type Upload = { job: Job; file: File; doc: PDFDocumentProxy; read: RedlineRead }
type Own = { on?: boolean; date?: string; crew?: string; size?: string; type?: TermType }

const ft = (n: number) => `${Math.round(n).toLocaleString()}'`
const s = (n: number) => (n === 1 ? '' : 's')
const NOTHING: Existing = { locs: [], entries: [], runs: [] }
/** The number at the front of a print's file name, e.g. 3267381 in 3267381_H2053_MIDDLETOWN_REDLINE.pdf. */
const printNumber = (name: string) => /\d{5,}/.exec(name)?.[0] ?? name.toLowerCase().replace(/(_redline|\s*\(\d+\)|\.pdf)/g, '').trim()
const spot = (m: CableMark) => `${m.pole ?? 'page'}${m.pole ? ` (p. ${m.page})` : ` ${m.page}`}`

/**
 * What was read off a completed redline, for the office to check before it counts. Saving enters it on the print the
 * way a crew would have, and billing follows from that.
 */
export default function RedlineReview({ up, prints, companyId, me, onClose }: {
  up: Upload; prints: Print[]; companyId: string; me: { id: string; name: string }; onClose: (said?: string) => void
}) {
  const { read, job, file } = up
  const [have, setHave] = useState<Existing | null>(null)
  const [target, setTarget] = useState('new')
  const [date, setDate] = useState('')
  const [crew, setCrew] = useState('')
  const [crews, setCrews] = useState<string[]>([])
  const [own, setOwn] = useState<Record<string, Own>>({})
  const [split, setSplit] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const top = useRef<HTMLDivElement>(null)

  const ids = useMemo(() => prints.map((p) => p.id), [prints])
  const fetchWork = async (of: string[]): Promise<Existing> => {
    if (!of.length) return NOTHING
    const [l, e, r] = await Promise.all([everyRow('locations', of, true), everyRow('entries', of, true), everyRow('runs', of, true)])
    const bad = l.error ?? e.error ?? r.error
    if (bad) throw new Error(bad.message)
    return { locs: l.data as Loc[], entries: e.data as Entry[], runs: r.data as Run[] }
  }
  const asked = useRef(false)
  useEffect(() => {
    if (asked.current) return
    asked.current = true
    fetchWork(ids).then((w) => {
      // The print it came from, else one that already has these marks, else one with the same print number.
      const share = prints.map((p) => ({ p, n: overlap(read, w.entries.filter((e) => e.print_id === p.id)) })).sort((a, b) => b.n - a.n)[0]
      const match = prints.find((p) => p.id === read.printId) ?? (share?.n >= 0.5 ? share.p : undefined)
        ?? prints.find((p) => printNumber(p.file_name) === printNumber(file.name) && (p.page_count ?? 0) <= read.pages)
      if (match) setTarget(match.id)
      setHave(w)
    }).catch((e) => setErr(`Couldn't look at the prints already on this project: ${e.message}`))
    supabase.from('profiles').select('name,role,approved').eq('company_id', companyId).then(({ data }) =>
      setCrews((data ?? []).filter((p) => p.approved && p.role !== 'office' && p.name).map((p) => p.name as string).sort()))
  })

  const part = (all: Existing, keep: (id: string) => boolean): Existing => ({ locs: all.locs.filter((x) => keep(x.print_id)), entries: all.entries.filter((x) => keep(x.print_id)), runs: all.runs.filter((x) => keep(x.print_id)) })
  const here = useMemo(() => (have ? part(have, (id) => id === target) : NOTHING), [have, target])
  const elsewhere = useMemo(() => (have ? part(have, (id) => id !== target) : NOTHING), [have, target])
  const fileOf = (id: string) => prints.find((p) => p.id === id)?.file_name ?? ''

  /** known: all of it is on this print already. fix: only numbers already there change, so their crew and day stay. */
  const compare = (w: Work) => {
    const old = new Set(here.entries.map((e) => e.id))
    return { known: old.size > 0 && !w.entries.length, fix: w.entries.length > 0 && w.entries.every((e) => old.has(e.id)) }
  }
  const blank: Pick = { on: true, date: '2000-01-01', crew: '' }
  const cables = useMemo(() => read.cables.map((c, i) => {
    const w = buildWork([{ read: c, pick: { ...blank, size: c.size ?? '?F' } }], [], target, here, me)
    return { key: `c${i}`, read: c, twice: enteredOn(c, elsewhere), ...compare(w), note: w.notes }
  }), [read, here, elsewhere, target])   // eslint-disable-line
  const terms = useMemo(() => read.terminals.map((t) => {
    const w = buildWork([], [{ read: t, pick: blank }], target, here, me)
    const type = here.locs.find((l) => l.kind === 'terminal' && l.label?.trim().toUpperCase() === t.label)?.callout?.term_type ?? null
    return { key: `t${t.label}`, read: t, twice: enteredOn(t, elsewhere), ...compare(w), type }
  }), [read, here, elsewhere, target])   // eslint-disable-line

  const set = (k: string, o: Own) => setOwn((all) => ({ ...all, [k]: { ...all[k], ...o } }))
  const on = (r: { key: string; twice: boolean }) => own[r.key]?.on ?? !r.twice
  const pick = (r: { key: string; twice: boolean }): Pick => ({ on: on(r), date: (split && own[r.key]?.date) || date, crew: (split && own[r.key]?.crew) || crew })
  const typeOf = (t: (typeof terms)[0]) => own[t.key]?.type ?? t.type
  const sizeOf = (c: (typeof cables)[0]) => c.read.size ?? own[c.key]?.size ?? null

  const work = (printId: string, base: Existing) => buildWork(cables.map((c) => ({ read: c.read, pick: { ...pick(c), size: sizeOf(c) } })),
    terms.map((t) => ({ read: t.read, pick: { ...pick(t), type: typeOf(t) } })), printId, base, me)
  const preview = have && work(target, here)
  const before = totals(here), after = preview ? totals(here, preview) : before
  const add = { cable: after.cable - before.cable, terminals: after.terminals - before.terminals, tails: after.tails - before.tails }
  const changes = !!preview && (preview.entries.length > 0 || preview.locs.length > 0)

  const picked = [...cables, ...terms].filter(on), fresh = picked.filter((r) => !r.known && !r.fix)
  const noSize = cables.filter((c) => on(c) && !sizeOf(c)), noType = terms.filter((t) => on(t) && !typeOf(t))
  const noWho = fresh.filter((r) => { const p = pick(r); return !p.crew.trim() || !p.date })
  const today = billingDay()
  const old = [...new Set(fresh.map((r) => pick(r).date).filter((d) => d && weekStart(d) < weekStart(today)))].sort()

  async function save(plain = false) {
    setErr(null)
    if (!plain) {
      const need = noWho.length ? 'Fill in the crew and the date the work was finished.' : noSize.length ? 'Pick the size of each cable.'
        : fresh.some((r) => pick(r).date > today) ? "The date can't be in the future." : null
      if (need) { setErr(need); top.current?.scrollIntoView({ block: 'start' }); return }
    }
    setBusy(true)
    let made: Print | null = null
    try {
      const body = await file.arrayBuffer()
      if (plain) { await addPrint(companyId, job.id, file.name, file, read.pages); return onClose(`${file.name} was added as a plain print. Nothing on it was sent to billing.`) }
      const isNew = target === 'new'
      // The app draws these callouts itself from now on, so they come off the PDF. Everything else on it stays.
      const bare = async () => new Blob([await withoutCallouts(body, up.doc) as BlobPart], { type: 'application/pdf' })
      if (isNew) made = await addPrint(companyId, job.id, file.name, await bare(), read.pages)
      const id = made?.id ?? target
      // What the crew entered while this was open counts too.
      const base = isNew ? NOTHING : await fetchWork([id]), w = work(id, base)
      if (!isNew && !base.locs.length && !base.entries.length) {
        // Nothing entered on that print yet: show this file, which may have red marks and photos the plain one doesn't.
        const old = prints.find((p) => p.id === id)!, path = await storePdf(companyId, job.id, file.name, await bare())
        const { error } = await supabase.from('prints').update({ storage_path: path, page_count: read.pages }).eq('id', id)
        await supabase.storage.from('prints').remove([error ? path : old.storage_path])
        if (error) throw error
      }
      const was = totals(base), is = totals(base, w)
      const now = new Date().toISOString()
      if (w.locs.length) {
        const { error } = await supabase.from('locations').upsert(w.locs.map((l) => ({ id: l.id, print_id: l.print_id, page: l.page, kind: l.kind, label: l.label, x: l.x, y: l.y, source: l.source, symbol_id: l.symbol_id, callout: l.callout ?? null, deleted: false, updated_at: now })))
        if (error) throw error
      }
      if (w.entries.length) {
        // One request, so it is all saved or none of it is.
        const { error } = await supabase.from('entries').upsert(w.entries.map((e) => ({ id: e.id, print_id: e.print_id, location_id: e.location_id, run_id: e.run_id, page: e.page, work_date: e.work_date,
          crew_name: e.crew_name, cable_size: e.cable_size, cable_key: e.cable_key ?? null, footage: e.footage, coil: e.coil, reading: e.reading ?? null, reading_out: e.reading_out ?? null,
          coil_in: e.coil_in ?? null, coil_out: e.coil_out ?? null, notes: e.notes, author: e.author ?? me.id, author_name: e.author_name ?? me.name, created_at: e.created_at ?? now, deleted: false, updated_at: now })))
        if (error) throw error
      }
      const cable = is.cable - was.cable, t = is.terminals - was.terminals
      const amount = [cable && `${cable < 0 ? '-' : ''}${ft(Math.abs(cable))} of cable`, t && `${t} terminal${s(t)}`].filter(Boolean).join(' and ')
      onClose(`${isNew ? file.name : fileOf(target)}: ${amount ? `${amount} added.` : w.entries.length ? 'numbers updated.' : 'it was all in already, so billing stays the same.'}${noType.length ? ` ${noType.length} terminal${s(noType.length)} won't bill until marked Primary or Secondary on the print.` : ''}`)
    } catch (e) {
      // Take back a half-made print, or it would sit there looking finished.
      if (made) {
        const { error } = await supabase.from('prints').delete().eq('id', made.id)
        if (!error) await supabase.storage.from('prints').remove([made.storage_path])
      }
      setErr(`Couldn't save: ${(e as Error).message}`); top.current?.scrollIntoView({ block: 'start' })
    } finally { setBusy(false) }
  }

  const who = (r: { key: string; known: boolean; fix: boolean; twice: boolean }) => split && !r.known && !r.fix && on(r) && (
    <span className="who">
      <input type="date" max={today} aria-label="Date for this one" value={own[r.key]?.date ?? date} onChange={(e) => set(r.key, { date: e.target.value })} />
      <input list="rl-crews" aria-label="Crew for this one" placeholder="Crew" value={own[r.key]?.crew ?? crew} onChange={(e) => set(r.key, { crew: e.target.value })} />
    </span>
  )
  const status = (r: { known: boolean; fix: boolean; twice: boolean }) => r.known ? <span className="muted">already entered on this print, no change</span>
    : r.fix ? <span className="msg">Marks differ from the ones on this print. Saving changes those, on their own day and crew.</span>
    : r.twice && <span className="msg">Already entered on another print in this project, so it's left out. Tick it only if it is different work.</span>
  const setAll = (type: TermType) => setOwn((all) => ({ ...all, ...Object.fromEntries(terms.map((t) => [t.key, { ...all[t.key], type }])) }))

  return (
    <div className="modal">
      <form className="sheetcard wide redline" onChange={() => setErr(null)} onSubmit={(e) => { e.preventDefault(); save() }}>
        <div className="mhead" ref={top}><b>Completed redline</b><span className="grow" /><button type="button" disabled={busy} onClick={() => onClose()} aria-label="Close">✕</button></div>
        <p>{file.name} already has footage on it: {read.callouts} callouts read. Check it over, then save to send it to billing. Nothing is saved yet.</p>
        {err && <p className="msg" role="alert">{err}</p>}
        {!have ? !err && <p className="muted">Checking what's already on project {job.number}…</p> : <>
          {prints.length > 0 && <label>Which print is this?
            <select value={target} onChange={(e) => { setTarget(e.target.value); setOwn({}) }}>
              <option value="new">A new print on project {job.number}</option>
              {prints.map((p) => <option key={p.id} value={p.id}>Update {p.file_name} (added {new Date(p.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })})</option>)}
            </select>
          </label>}
          {fresh.length > 0 && <>
            <div className="grid2">
              <label>Crew that did the work<input list="rl-crews" value={crew} onChange={(e) => setCrew(e.target.value)} placeholder="Crew name" /></label>
              <label>Date finished<input type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} /></label>
            </div>
            <datalist id="rl-crews">{crews.map((c) => <option key={c} value={c} />)}</datalist>
            <label className="check small"><input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />More than one crew or day</label>
            {old.length > 0 && <p className="muted small">{old.length === 1 ? `${old[0]} is` : 'Some dates are'} in a week that has ended. That work bills in this week, unless you unlock that week under Billing first.</p>}
          </>}

          {cables.length > 0 && <section>
            <b>Cable</b>
            {cables.map((c) => {
              const m = c.read.marks, a = m[0], z = m[m.length - 1]
              return <div key={c.key} className={`rlrow${on(c) ? '' : ' off'}`}>
                <input type="checkbox" checked={on(c)} aria-label={`Include cable from ${spot(a)}`} onChange={(e) => set(c.key, { on: e.target.checked })} />
                <span className="what">
                  <b>{c.read.size ?? <select className={sizeOf(c) ? '' : 'needs'} aria-label="Cable size" value={own[c.key]?.size ?? ''} onChange={(e) => set(c.key, { size: e.target.value })}>
                    <option value="">Size?</option>{['12F', '24F', '48F', '96F', '144F', '288F', '432F'].map((x) => <option key={x}>{x}</option>)}</select>} from {spot(a)} to {spot(z)}</b>
                  <span className="muted">marks {Math.min(...m.flatMap(marksOf)).toLocaleString()} to {Math.max(...m.flatMap(marksOf)).toLocaleString()} at {m.length} places</span>
                  {c.read.through.length > 0 && <span className="muted">counted straight through the splice{s(c.read.through.length)} at {c.read.through.map(spot).join(', ')}, because the marks carry on</span>}
                  {c.read.longest > LONG_SPAN_FT && <span className="msg">Two marks next to each other are {ft(c.read.longest)} apart. Check that it is one cable.</span>}
                  {status(c)}
                  {c.note.map((n) => <span key={n} className="msg">{n}</span>)}
                </span>
                <span className="feet">{ft(c.read.ft)}</span>
                {who(c)}
              </div>
            })}
          </section>}

          {terms.length > 0 && <section>
            <div className="mhead"><b>Terminals</b><span className="grow" /><span className="small muted">Mark all</span>
              {(['primary', 'secondary'] as const).map((t) => <button key={t} type="button" className="small" onClick={() => setAll(t)}>{TERM_TYPE_NAME[t]}</button>)}</div>
            {terms.map((t) => <div key={t.key} className={`rlrow${on(t) ? '' : ' off'}`}>
              <input type="checkbox" checked={on(t)} aria-label={`Include terminal ${t.read.label}`} onChange={(e) => set(t.key, { on: e.target.checked })} />
              <span className="what">
                <b>{t.read.label}{t.read.start.pole && ` at ${t.read.start.pole}`}</b>
                <span className="muted">marks {t.read.start.mark.toLocaleString()} and {t.read.end.mark.toLocaleString()}, bills {ft(Math.max(0, t.read.ft - FREE_TAIL_FT))} of tail</span>
                {status(t)}
              </span>
              <span className="feet">{ft(t.read.ft)}</span>
              <select className={on(t) && !typeOf(t) ? 'needs' : ''} aria-label={`Type of terminal ${t.read.label}`} value={typeOf(t) ?? ''} onChange={(e) => set(t.key, { type: e.target.value as TermType })}>
                <option value="" disabled>Type?</option><option value="primary">Primary</option><option value="secondary">Secondary</option></select>
              {who(t)}
            </div>)}
          </section>}

          {read.problems.length > 0 && <section>
            <b className="msg">Not counted: look at {read.problems.length === 1 ? 'this' : 'these'} on the print</b>
            <ul className="warnlist">{read.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
          </section>}

          <section>
            <p><b>{!changes ? 'Everything ticked is already in, so billing stays the same.' : `Billing goes up by ${ft(add.cable)} of cable and ${add.terminals} terminal${s(add.terminals)}.`.replace(/goes up by -/, 'goes down by ')}</b></p>
            {noType.length > 0 && <p className="muted small">{noType.length} terminal{s(noType.length)} still need{noType.length === 1 ? 's' : ''} Primary or Secondary. {noType.length === 1 ? "It won't" : "They won't"} bill until that is picked, here or later on the print.</p>}
            <div className="row">
              <button className="primary" disabled={busy || !changes}>{busy ? 'Saving…' : 'Save and send to billing'}</button>
              {target === 'new' && <button type="button" disabled={busy} onClick={() => save(true)}>Add as a plain print</button>}
            </div>
          </section>
        </>}
      </form>
    </div>
  )
}
