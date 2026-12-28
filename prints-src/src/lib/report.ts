import { TERM_TYPE_NAME, type Change, type Entry, type Loc, type Print, type Run } from './types'
import { changeNumbers } from './changes'
import { computeFootage, type Who } from './footage'
import { billing, finished } from './billing'
import { loadPart } from './update'
import type { Unlock, Version } from './ledger'

export type ReportData = { prints: Print[]; entries: Entry[]; runs: Run[]; locs: Loc[]; changes?: Change[]; history: Version[]; unlocks?: Unlock[] }  // history: what billing is worked out from


const KIND: Record<string, string> = { pole: 'Pole', terminal: 'Terminal', splice: 'Splice', other: 'Other' }

const styleHead = (ws: any) => { ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFB00000' } }; ws.views = [{ state: 'frozen', ySplit: 1 }] }

/** Display names for pins: the pole/terminal number a worker typed, else "Pole <page>-<n>" numbered top to bottom. */
export function locNames(locs: Loc[]): Map<string, string> {
  const m = new Map<string, string>()
  const groups = new Map<string, Loc[]>()
  for (const l of locs) { const k = `${l.print_id}:${l.page}:${l.kind}`; groups.set(k, [...(groups.get(k) ?? []), l]) }
  for (const g of groups.values()) {
    g.sort((a, b) => a.y - b.y || a.x - b.x)
    g.forEach((l, i) => m.set(l.id, l.label || `${KIND[l.kind]} ${l.page}-${i + 1}`))
  }
  return m
}

/**
 * Build the as-built footage workbook. Totals are live Excel formulas so edits in Excel still add up.
 */
export async function buildWorkbook(d: ReportData, keep: (w: Who) => boolean = () => true): Promise<Blob> {
  const ExcelJS = (await loadPart(() => import('exceljs'))).default
  const wb = new ExcelJS.Workbook()
  const live = locNames(d.locs.filter((l) => !l.deleted))
  const bill = billing(d, live, keep)
  wb.creator = 'LineworX'
  const head = styleHead
  const totalRow = (ws: any, label: string, cols: string[]) => {
    const last = ws.rowCount
    const r = ws.addRow([])
    r.getCell(1).value = label
    for (const c of cols) r.getCell(c).value = { formula: `SUM(${c}2:${c}${last})` }
    r.font = { bold: true }
  }
  const locs = new Map(d.locs.map((l) => [l.id, l]))
  const names = live
  const prints = new Map(d.prints.map((p) => [p.id, p]))
  const runs = new Map(d.runs.map((r) => [r.id, r]))
  const f = computeFootage(d.runs, d.locs, d.entries, keep)
  const runKey = new Map(f.runs.map((r, i) => [r.run.id, `${i + 1}. ${r.run.label || r.run.cable_size} (${prints.get(r.run.print_id)?.file_name ?? ''} p${r.run.page})`]))
  const nm = (l: Loc | null) => (l ? names.get(l.id) ?? l.label ?? '' : '')

  // Totals by size. Placed is a live formula over the span and tail sheets, so edits in Excel still add up.
  const ws1 = wb.addWorksheet('Totals by size')
  ws1.columns = [
    { header: 'Cable size', key: 'size', width: 12 }, { header: 'Planned (ft)', key: 'planned', width: 14 },
    { header: 'Placed (ft)', key: 'placed', width: 14 }, { header: 'Remaining (ft)', key: 'left', width: 15 },
    { header: 'Coil, in placed (ft)', key: 'coil', width: 18 },
  ]
  f.sizes.forEach((t, i) => {
    const r = i + 2
    const placed = t.size === 'Tail'
      ? { formula: `SUMIF('Terminal tails'!A:A,"<>Total",'Terminal tails'!G:G)`, result: t.placed }
      : { formula: `SUMIF('Cable spans'!D:D,A${r},'Cable spans'!I:I)`, result: t.placed }
    ws1.addRow({ size: t.size, planned: t.planned || null, placed, left: t.planned ? { formula: `MAX(0,B${r}-C${r})`, result: Math.max(0, t.planned - t.placed) } : null, coil: t.coil || null })
  })
  head(ws1); totalRow(ws1, 'Total', ['B', 'C', 'D', 'E'])

  const ws2 = wb.addWorksheet('By crew & date')
  ws2.columns = [
    { header: 'Date', key: 'date', width: 12 }, { header: 'Crew', key: 'crew', width: 18 },
    { header: 'Cable (ft)', key: 'cable', width: 12 }, { header: 'Tails (ft)', key: 'tails', width: 12 },
    { header: 'Total (ft)', key: 'total', width: 12 }, { header: 'Coil, in cable (ft)', key: 'coil', width: 18 },
  ]
  f.byCrewDate.forEach((c, i) => ws2.addRow({ ...c, total: { formula: `C${i + 2}+D${i + 2}`, result: c.cable + c.tails } }))
  head(ws2); totalRow(ws2, 'Total', ['C', 'D', 'E', 'F'])

  // One row per span: feet = |mark at one end - mark at the other|.
  const ws4s = wb.addWorksheet('Cable spans')
  ws4s.columns = [
    { header: 'Print', key: 'print', width: 26 }, { header: 'Page', key: 'page', width: 6 }, { header: 'Run', key: 'run', width: 30 },
    { header: 'Cable size', key: 'size', width: 10 }, { header: 'From', key: 'from', width: 12 }, { header: 'From mark', key: 'markA', width: 11 },
    { header: 'To', key: 'to', width: 12 }, { header: 'To mark', key: 'markB', width: 11 }, { header: 'Feet', key: 'ft', width: 10 },
    { header: 'Planned (ft)', key: 'planned', width: 12 }, { header: 'From', key: 'how', width: 12 },
    { header: 'Date', key: 'date', width: 12 }, { header: 'Crew', key: 'crew', width: 16 },
  ]
  for (const r of f.runs) for (const sp of r.spans) {
    const row = ws4s.addRow({ print: prints.get(r.run.print_id)?.file_name ?? '', page: r.run.page, run: runKey.get(r.run.id), size: r.run.cable_size,
      from: nm(sp.a), markA: sp.markA, to: nm(sp.b), markB: sp.markB, planned: sp.planned,
      how: sp.how === 'marks' ? 'tic marks' : sp.how === 'typed' ? 'typed feet' : '', date: sp.who?.date ?? '', crew: sp.who?.crew ?? '' })
    const counted = sp.ft != null && (!sp.who || keep(sp.who))
    if (counted && sp.how === 'marks') row.getCell('ft').value = { formula: `ABS(H${row.number}-F${row.number})`, result: sp.ft! }
    else if (counted) row.getCell('ft').value = sp.ft!
  }
  head(ws4s); totalRow(ws4s, 'Total', ['I', 'J'])

  const ws4 = wb.addWorksheet('Cable runs')
  ws4.columns = [
    { header: 'Print', key: 'print', width: 26 }, { header: 'Page', key: 'page', width: 6 }, { header: 'Run', key: 'run', width: 30 },
    { header: 'Cable size', key: 'size', width: 10 }, { header: 'Start mark', key: 'start', width: 11 }, { header: 'End mark', key: 'end', width: 11 },
    { header: 'Planned (ft)', key: 'planned', width: 12 }, { header: 'Placed (ft)', key: 'placed', width: 12 },
  ]
  for (const r of f.runs) {
    const row = ws4.addRow({ print: prints.get(r.run.print_id)?.file_name ?? '', page: r.run.page, run: runKey.get(r.run.id), size: r.run.cable_size,
      start: r.start, end: r.end, planned: r.planned || null })
    row.getCell('placed').value = { formula: `SUMIF('Cable spans'!C:C,C${row.number},'Cable spans'!I:I)`, result: r.placed }
  }
  head(ws4); totalRow(ws4, 'Total', ['G', 'H'])

  const ws3 = wb.addWorksheet('Entries (log)')
  ws3.columns = [
    { header: 'Date', key: 'date', width: 12 }, { header: 'Crew', key: 'crew', width: 16 }, { header: 'Worker', key: 'worker', width: 18 },
    { header: 'Print', key: 'print', width: 28 }, { header: 'Page', key: 'page', width: 6 }, { header: 'Location', key: 'loc', width: 14 },
    { header: 'Type', key: 'kind', width: 10 }, { header: 'Cable size', key: 'size', width: 10 }, { header: 'Run', key: 'run', width: 16 },
    { header: 'Planned span (ft)', key: 'planned', width: 16 }, { header: 'Footage placed (ft)', key: 'footage', width: 18 },
    { header: 'Coil (ft)', key: 'coil', width: 10 }, { header: 'Sequential mark', key: 'reading', width: 15 },
    { header: 'Second mark (T.)', key: 'readingOut', width: 15 }, { header: 'Coil IN', key: 'coilIn', width: 10 },
    { header: 'Coil OUT', key: 'coilOut', width: 10 }, { header: 'Notes', key: 'notes', width: 30 },
  ]
  const sorted = [...d.entries].sort((a, b) => a.work_date.localeCompare(b.work_date) || (a.crew_name ?? '').localeCompare(b.crew_name ?? ''))
  for (const e of sorted) {
    const l = e.location_id ? locs.get(e.location_id) : undefined
    const r = e.run_id ? runs.get(e.run_id) : undefined
    let planned: number | null = null
    if (r && l) {
      const i = r.points.findIndex((p) => p.loc === l.id)
      if (i >= 0) planned = r.spans[i < r.spans.length ? i : i - 1] ?? null
    }
    ws3.addRow({
      date: e.work_date, crew: e.crew_name ?? '', worker: e.author_name ?? '', print: prints.get(e.print_id)?.file_name ?? '',
      page: e.page, loc: l ? names.get(l.id) ?? l.label ?? '' : '', kind: l?.kind ?? '', size: e.cable_size ?? '', run: r ? r.label || r.cable_size : '',
      planned, footage: e.footage, coil: e.coil, reading: e.reading ?? null, readingOut: e.reading_out ?? null,
      coilIn: e.coil_in ?? null, coilOut: e.coil_out ?? null, notes: e.notes ?? '',
    })
  }
  head(ws3) // a log of every entry; totals come from the latest marks on the other sheets

  // Terminal tails: length = end tic mark (at the splice) minus starting tic mark (at the terminal).
  const ws5 = wb.addWorksheet('Terminal tails')
  ws5.columns = [
    { header: 'Print', key: 'print', width: 26 }, { header: 'Page', key: 'page', width: 6 }, { header: 'Terminal', key: 'term', width: 12 },
    { header: 'Ends at splice', key: 'splice', width: 16 }, { header: 'Start tic mark', key: 'start', width: 14 },
    { header: 'End tic mark', key: 'end', width: 14 }, { header: 'Tail length (ft)', key: 'len', width: 16 },
    { header: 'Date', key: 'date', width: 12 }, { header: 'Crew', key: 'crew', width: 16 },
    { header: 'Terminal type', key: 'type', width: 14 },
  ]
  for (const t of f.tails) {
    const row = ws5.addRow({ print: prints.get(t.term.print_id)?.file_name ?? '', page: t.term.page, term: nm(t.term), splice: nm(t.splice),
      start: t.start, end: t.end, date: t.who?.date ?? '', crew: t.who?.crew ?? '', type: t.type ? TERM_TYPE_NAME[t.type] : 'Not set' })
    if (t.ft != null && (!t.who || keep(t.who))) row.getCell('len').value = { formula: `ABS(F${row.number}-E${row.number})`, result: t.ft }
  }
  head(ws5); totalRow(ws5, 'Total', ['G'])

  // Primary and secondary terminals are billed at different rates: count and tail feet of each. Only terminals with
  // feet on the tails sheet count (finished, inside the chosen dates), so the count and the feet always match up.
  const ws6 = wb.addWorksheet('Terminals by type')
  ws6.columns = [{ header: 'Terminal type', key: 'type', width: 16 }, { header: 'Finished terminals', key: 'n', width: 18 }, { header: 'Tail length (ft)', key: 'len', width: 16 }]
  const types = ['Primary', 'Secondary', 'Not set']
  types.forEach((ty, i) => {
    const r = i + 2, these = f.tails.filter((t) => (t.type ? TERM_TYPE_NAME[t.type] : 'Not set') === ty && t.ft != null && (!t.who || keep(t.who)))
    ws6.addRow({ type: ty,
      n: { formula: `COUNTIFS('Terminal tails'!J:J,A${r},'Terminal tails'!G:G,">=0")`, result: these.length },
      len: { formula: `SUMIF('Terminal tails'!J:J,A${r},'Terminal tails'!G:G)`, result: these.reduce((s, t) => s + t.ft!, 0) } })
  })
  head(ws6); totalRow(ws6, 'Total', ['B', 'C'])

  // Changed or typed in after its week locked: the billing sheets carry only these differences.
  if (bill.changes.length) {
    const ws7 = wb.addWorksheet('Changed after billing')
    ws7.columns = [
      { header: 'Date changed', key: 'date', width: 14 }, { header: 'Type', key: 'type', width: 10 }, { header: 'Cable run / terminal', key: 'item', width: 34 },
      { header: 'Print', key: 'print', width: 28 }, { header: 'Page', key: 'page', width: 6 }, { header: 'First finished', key: 'first', width: 14 },
      { header: 'Billed before', key: 'was', width: 20 }, { header: 'Now', key: 'now', width: 20 }, { header: 'Old feet', key: 'wasFt', width: 10 }, { header: 'New feet', key: 'nowFt', width: 10 }, { header: 'Difference (ft)', key: 'diff', width: 14 }, { header: 'Crew', key: 'crew', width: 16 },
    ]
    for (const c of bill.changes) {
      const row = ws7.addRow({ ...c, was: c.was ? finished(c.was, c.type === 'Cable') : 'nothing (typed in late)', now: finished(c.now, c.type === 'Cable'), wasFt: c.was?.ft ?? 0, nowFt: c.now?.ft ?? 0 })
      row.getCell('diff').value = { formula: `J${row.number}-I${row.number}`, result: (c.now?.ft ?? 0) - (c.was?.ft ?? 0) }
    }
    head(ws7)
  }

  if (d.changes?.length) addChangesSheet(wb, d.changes, d.prints)

  const buf = await wb.xlsx.writeBuffer()
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

const CHANGE_NAME: Record<string, string> = { footage: 'Footage', pole: 'Pole', splice: 'Splice', terminal: 'Terminal', cable: 'Cable', note: 'Note', other: 'Other' }

/** One row per logged redline change. "#" matches the numbered tags on the redlined PDF (numbered per print). */
export function addChangesSheet(wb: any, changes: Change[], prints: Print[]) {
  const names = new Map(prints.map((p) => [p.id, p.file_name]))
  const ws = wb.addWorksheet('Redline changes')
  ws.columns = [
    { header: '#', key: 'num', width: 5 }, { header: 'Print', key: 'print', width: 28 }, { header: 'Page', key: 'page', width: 6 },
    { header: 'Type', key: 'type', width: 10 }, { header: 'Item', key: 'item', width: 24 }, { header: 'Planned', key: 'planned', width: 14 },
    { header: 'As-built', key: 'as_built', width: 14 }, { header: 'Comment', key: 'comment', width: 44 },
    { header: 'Logged by', key: 'by', width: 18 }, { header: 'Date', key: 'date', width: 12 },
  ]
  const byPrint = new Map<string, Change[]>()
  for (const c of changes) byPrint.set(c.print_id, [...(byPrint.get(c.print_id) ?? []), c])
  for (const [pid, list] of byPrint) {
    const nums = changeNumbers(list)
    for (const c of [...list].sort((a, b) => nums.get(a.id)! - nums.get(b.id)!)) {
      ws.addRow({
        num: nums.get(c.id), print: names.get(pid) ?? '', page: c.page, type: CHANGE_NAME[c.change_type] ?? c.change_type,
        item: c.item ?? '', planned: c.planned ?? '', as_built: c.as_built ?? '', comment: c.comment ?? '',
        by: c.author_name ?? '', date: c.created_at ? new Date(c.created_at).toLocaleDateString('en-CA') : '',
      })
    }
  }
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFB00000' } }
  ws.views = [{ state: 'frozen', ySplit: 1 }]
  ws.getColumn('as_built').font = { bold: true, color: { argb: 'FFB00000' } }
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
  ws.getColumn('comment').alignment = { wrapText: true, vertical: 'top' }
  ws.autoFilter = { from: 'A1', to: 'J1' }
}

/** Spreadsheet for one print's change log, from the viewer. */
export async function buildChangesWorkbook(changes: Change[], print: Print): Promise<Blob> {
  const ExcelJS = (await loadPart(() => import('exceljs'))).default
  const wb = new ExcelJS.Workbook()
  wb.creator = 'LineworX'
  addChangesSheet(wb, changes, [print])
  const buf = await wb.xlsx.writeBuffer()
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}
