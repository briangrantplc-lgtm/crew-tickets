import type { SupabaseClient } from '@supabase/supabase-js'
import { billing } from './lib/billing'
import { setWeekStarts } from './lib/dates'
import type { Unlock, Version } from './lib/ledger'
import { locNames } from './lib/report'
import { everyRow } from './lib/rows'
import { setSupabase, supabase } from './lib/supabase'
import { downloadTemplate, fillTemplate, type SheetLine, type TemplateRef } from './lib/template'
import { norm, planTickets, type ProjectRef, type Ticket } from './lib/tickets'
import type { Loc, Print } from './lib/types'

/** What LineworX's office pages (../app.js) use from the Prints section. Built as prints/office.js. */
export { findTemplate, uploadTemplate } from './lib/template'

export function connect(client: SupabaseClient, weekStartsOn: number) { setSupabase(client); setWeekStarts(weekStartsOn) }

const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data as T }

/** Puts the work entered on prints onto tickets. Returns what the office needs to look at. */
export async function syncPrintWork(projects: ProjectRef[], people: Map<string, string>): Promise<string[]> {
  const prints = must(await supabase.from('prints').select('*')) as Print[]
  // A project whose last print was deleted can still have that print's work on its tickets.
  const left = must(await supabase.from('tickets').select('project_id,job').neq('print_lines', '[]').order('updated_at', { ascending: false }).limit(1000)) as { project_id: string | null; job: string }[]
  const hasWork = (p: ProjectRef) => left.some((t) => t.project_id === p.id || norm(t.job) === norm(p.number))
  if (!prints.length && !left.length) return []
  const unlocks = must(await supabase.from('week_unlocks').select('week,opened_at,closes_at')) as Unlock[]
  const notes: string[] = []
  await Promise.all(projects.map(async (project) => {
    const its = prints.filter((p) => p.project_id === project.id)
    if (!its.length && !hasWork(project)) return
    const ids = its.map((p) => p.id)
    const [locs, history] = (await Promise.all([everyRow('locations', ids), everyRow('billing_history', ids)])).map(must) as [Loc[], Version[]]
    if (!history.length && !hasWork(project)) return
    const { lines } = billing({ prints: its, entries: [], runs: [], locs, history, unlocks }, locNames(locs.filter((l) => !l.deleted)))
    for (const l of lines) if (!l.code && locs.some((x) => x.id === l.id && !x.deleted && !x.callout?.term_type))
      notes.push(`Project ${project.number}: terminal ${l.item} isn't billed until it's marked Primary or Secondary on ${l.print}, page ${l.page}.`)

    const existing: Ticket[] = []
    for (;;) {
      const page = must(await supabase.from('tickets').select('id,date,job,crew,created_by,project_id,source,roster,lines,print_lines')
        .or(`job.ilike.${JSON.stringify(project.number.replace(/[\\%_*]/g, (c) => (c === '*' ? c : `\\${c}`)))},project_id.eq.${project.id}`).order('id').range(existing.length, existing.length + 999)) as Ticket[]
      existing.push(...page)
      if (page.length < 1000) break
    }
    const plan = planTickets(project, lines, existing, people)
    // New places first, so an interruption never leaves work on no ticket.
    if (plan.make.length) must(await supabase.from('tickets').upsert(plan.make))
    for (const s of plan.set) must(await supabase.from('tickets').update({ print_lines: s.print_lines }).eq('id', s.id))
    if (plan.drop.length) must(await supabase.from('tickets').delete().in('id', plan.drop))
  }))
  return notes
}

/** The company's own billing template, filled in with these lines. */
export async function weeklyWorkbook(template: TemplateRef, lines: SheetLine[]): Promise<Blob> {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(await downloadTemplate(template))
  fillTemplate(wb, lines)
  wb.creator = 'LineworX'
  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 0, visibility: 'visible' }]
  return new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}
