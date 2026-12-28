import { useCallback, useEffect, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { useRefresh } from './live'
import { supabase } from './supabase'

/** A day with footage on an hourly project. The rules are in ../../../hours.js, which LineworX uses too. */
export type HoursDay = { project_id: string; number: string; date: string; crew: string; done: boolean }
type Hours = {
  owed: (uid: string) => HoursDay[]; overdue: (uid: string) => HoursDay[]
  refresh: (sb: SupabaseClient, uid: string) => Promise<void>; openPrint: (print: string, project: string) => void
}
const Hours = () => (window as unknown as { Hours: Hours }).Hours

export type HoursState = { owed: HoursDay[]; overdue: HoursDay[]; check: () => void }

/** Hours a crew still has to enter. `uid`: null for the office, who never has to. */
export function useHours(uid: string | null): HoursState {
  const [days, setDays] = useState<{ owed: HoursDay[]; overdue: HoursDay[] }>({ owed: [], overdue: [] })
  const check = useCallback(async () => {
    if (!uid) return
    const show = () => setDays({ owed: Hours().owed(uid), overdue: Hours().overdue(uid) })
    show()   // what this device knows, without waiting for the signal
    await Hours().refresh(supabase, uid)
    show()
  }, [uid])
  useEffect(() => { check() }, [check])
  useRefresh(check)
  return { ...days, check }
}

export const keepPrintProject = (print: string, project: string) => Hours().openPrint(print, project)
export const hoursLink = (d: HoursDay) => `../#hours=${d.project_id}:${d.date}`
export const dayName = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
