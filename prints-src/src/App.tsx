import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './lib/supabase'
import type { Job, Print } from './lib/types'
import Projects from './components/Projects'
import Viewer from './components/Viewer'
import HoursBlock from './components/HoursBlock'
import { useHours } from './lib/hours'

type Me = { id: string; name: string; office: boolean; company_id: string }
const HOME = '../'

/** Signing in happens in LineworX. This section uses the same sign-in, and sends people there when there is none. */
export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [me, setMe] = useState<Me | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [view, setView] = useState<{ job: Job; print: Print } | null>(null)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])
  const uid = session?.user.id
  useEffect(() => { if (session === null) location.replace(HOME) }, [session])
  useEffect(() => {
    if (!uid) return
    type Row = { id: string; name: string | null; role: string; approved: boolean; company_id: string }
    const use = (p: Row) => p.approved ? setMe({ id: p.id, name: p.name ?? 'Me', office: p.role === 'office', company_id: p.company_id }) : location.replace(HOME)
    // LineworX keeps the last profile it saw: start with that, so there's no wait when there's no signal.
    let kept: Row | null = null
    try { kept = JSON.parse(localStorage.getItem('ct-profile') ?? 'null') } catch { /* unreadable */ }
    if (kept?.id === uid && kept.approved) use(kept)
    else kept = null
    supabase.from('profiles').select('id,name,role,approved,company_id').eq('id', uid).maybeSingle().then(({ data, error }) => {
      if (data) use(data as Row)
      else if (!error) { setMe(null); setMsg('This login has no access. Ask the office.') }
      else if (!kept) setMsg('No signal. Open LineworX once with signal first.')
    })
  }, [uid])

  const hours = useHours(me && !me.office ? me.id : null)

  if (!me) return <div className="center muted">{msg ?? 'Loading…'}</div>
  if (view) return <Viewer print={view.print} job={view.job} admin={me.office} crewName={me.name} me={me} hours={hours} onBack={() => setView(null)} />
  return (
    <div className="app">
      {hours.overdue[0] && <HoursBlock day={hours.overdue[0]} />}
      <header className="top">
        <a href={HOME}>‹ LineworX</a><b>Prints</b><span className="who">{me.name}</span>
      </header>
      <Projects office={me.office} companyId={me.company_id} me={me} onOpen={(print, job) => setView({ print, job })} />
    </div>
  )
}
