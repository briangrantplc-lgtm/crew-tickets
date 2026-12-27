import type { Workbook, Worksheet, Cell } from 'exceljs'
import { supabase } from './supabase'
import { weekStart } from './dates'

/**
 * The company's own weekly billing workbook: one sheet per week, six day blocks per sheet, rates on "Sheet2".
 * It holds rates, so it lives in storage only the office can open (009_prints.sql), never in the app itself.
 */

/** One line of a ticket, with the price it was billed at. */
export type SheetLine = { date: string; project: string; crew: string; work: string; code: string; name: string; qty: number; unit: string; rate: number; note?: string }

export type TemplateRef = { path: string; name: string }
const files = () => supabase.storage.from('billing')

/** The newest template that was uploaded, if any. */
export async function findTemplate(companyId: string): Promise<TemplateRef | null> {
  const { data, error } = await files().list(companyId, { limit: 1, sortBy: { column: 'name', order: 'desc' } })
  if (error) throw error
  const f = data?.[0]
  return f ? { path: `${companyId}/${f.name}`, name: f.name.replace(/^\d+_/, '') } : null
}

export async function downloadTemplate(t: TemplateRef): Promise<ArrayBuffer> {
  const { data, error } = await files().download(t.path)
  if (error) throw error
  return data.arrayBuffer()
}

/** Saves a new template. Older ones are kept; the newest is used. */
export async function uploadTemplate(companyId: string, file: File): Promise<TemplateRef> {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  try { await wb.xlsx.load(await file.arrayBuffer()) } catch { throw new Error("That file isn't an Excel workbook (.xlsx).") }
  checkTemplate(wb)
  const safe = file.name.replace(/[^\w.-]+/g, '_')
  const path = `${companyId}/${Date.now()}_${safe}`
  const { error } = await files().upload(path, file, { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  if (error) throw error
  return { path, name: safe }
}


const RATES = 'Sheet2'
const DETAIL = 'Billing detail'
const BLOCK_COLS = [1, 13, 25]      // A, M, Y: the first column of each day block
const BLOCK_ROWS = [1, 19]          // the "Date" row of each day block
const LINES_PER_DAY = 14            // rows 3-16; the last row of a block is a flat add-on, not units x price

const text = (c: Cell) => String(c.value ?? '').trim()
const isWeek = (ws: Worksheet) => text(ws.getCell('A1')).toLowerCase() === 'date' && text(ws.getCell('A2')).toLowerCase() === 'codes'

function rateTable(ws: Worksheet) {
  const m = new Map<string, { name: string; rate: number; unit: string }>()
  ws.eachRow((row) => {
    const code = text(row.getCell('J')).toUpperCase()
    if (code && !m.has(code)) m.set(code, { name: text(row.getCell('K')), rate: Number(row.getCell('R').value) || 0, unit: text(row.getCell('S')).toUpperCase() })
  })
  return m
}

function checkTemplate(wb: Workbook) {
  const rates = wb.getWorksheet(RATES)
  const weeks = wb.worksheets.filter(isWeek)
  if (!rates || !weeks.length) throw new Error('That file doesn\'t look like the weekly billing template: it needs week sheets with "Date" and "Codes" at the top left, and the rate list on "Sheet2".')
  const table = rateTable(rates)
  return { weeks, table }
}

const excelDate = (d: string) => new Date(`${d}T00:00:00Z`)

/** Fill in the template loaded in `wb` with these lines, and add a sheet listing what makes up each number. */
export function fillTemplate(wb: Workbook, all: SheetLine[]) {
  const { weeks, table } = checkTemplate(wb)
  const lines = all.map((l) => ({ ...l, code: l.code.toUpperCase() })).sort((a, b) => a.date.localeCompare(b.date) || a.project.localeCompare(b.project) || a.code.localeCompare(b.code))

  // LineworX's prices are the ones that count: put them on Sheet2, and add the codes it doesn't have.
  const sheet2 = wb.getWorksheet(RATES)!, rowOf = new Map<string, number>()
  sheet2.eachRow((row, n) => { const code = text(row.getCell('J')).toUpperCase(); if (code && !rowOf.has(code)) rowOf.set(code, n) })
  const priced = new Map<string, number>()
  for (const l of lines) {
    if (priced.has(l.code) && priced.get(l.code) !== l.rate) throw new Error(`${l.code} was billed at two prices in these tickets ($${priced.get(l.code)} and $${l.rate}), and the template only has room for one. Pick one project at a time.`)
    if (priced.has(l.code)) continue
    priced.set(l.code, l.rate)
    let n = rowOf.get(l.code)
    if (!n) { n = Math.max(0, ...rowOf.values()) + 1; rowOf.set(l.code, n); sheet2.getCell(n, 10).value = l.code; sheet2.getCell(n, 11).value = l.name; sheet2.getCell(n, 19).value = l.unit }
    sheet2.getCell(n, 18).value = l.rate
    table.set(l.code, { name: table.get(l.code)?.name || l.name, rate: l.rate, unit: table.get(l.code)?.unit || l.unit })
  }

  // The template's prices look up a rate list in another workbook on someone's computer. Use its own Sheet2.
  // Excel also stores copied-down formulas as links to the first one: read them all, then write each out in full.
  const formulas: [Cell, string][] = []
  for (const ws of weeks) ws.eachRow((row) => row.eachCell((c) => { if (c.formula && !(c.isMerged && c.master !== c)) formulas.push([c, c.formula]) }))
  for (const [c, f] of formulas) c.value = { formula: f.replace(/\[\d+\]Sheet2!/g, `${RATES}!`) } as Cell['value']

  // exceljs reads a table with a normal header row as having none, which makes Excel offer to repair the file.
  for (const ws of wb.worksheets) for (const t of Object.values((ws as unknown as { tables: Record<string, { table: { headerRow: boolean; totalsRow: boolean } }> }).tables ?? {})) {
    t.table.headerRow = true
    t.table.totalsRow = false
  }

  const byDay = new Map<string, Map<string, number>>()
  for (const l of lines) {
    const d = byDay.get(l.date) ?? new Map<string, number>()
    d.set(l.code, Math.round(((d.get(l.code) ?? 0) + l.qty) * 100) / 100)
    byDay.set(l.date, d)
  }
  const byWeek = new Map<string, string[]>()
  for (const [date, codes] of [...byDay].sort(([a], [b]) => a.localeCompare(b))) if ([...codes.values()].some(Boolean)) byWeek.set(weekStart(date), [...(byWeek.get(weekStart(date)) ?? []), date])
  // Six day blocks to a sheet: a seven-day week runs onto the next sheet.
  const perSheet = BLOCK_COLS.length * BLOCK_ROWS.length
  const pages: string[][] = []
  for (const days of byWeek.values()) for (let i = 0; i < days.length; i += perSheet) pages.push(days.slice(i, i + perSheet))
  if (pages.length > weeks.length) throw new Error(`These dates need ${pages.length} billing sheets, but the template has ${weeks.length}. `)

  pages.forEach((days, p) => days.forEach((date, n) => {
    const ws = weeks[p], top = BLOCK_ROWS[Math.floor(n / BLOCK_COLS.length)], col = BLOCK_COLS[n % BLOCK_COLS.length]
    const day = ws.getCell(top, col + 1)
    day.value = excelDate(date)
    day.numFmt = 'm/d/yyyy'
    const todays = [...byDay.get(date)!].filter(([, qty]) => qty).map(([code, qty]) => ({ code, qty }))
    if (todays.length > LINES_PER_DAY) throw new Error(`${date} has more billing codes than the template has rows for.`)
    for (let i = 0; i < LINES_PER_DAY; i++) {
      const row = top + 2 + i, code = ws.getCell(row, col), units = ws.getCell(row, col + 8), t = todays[i]
      code.value = t ? t.code : null
      units.value = t ? { formula: `SUMIFS('${DETAIL}'!$G:$G,'${DETAIL}'!$A:$A,${day.$col$row},'${DETAIL}'!$E:$E,${code.address})`, result: t.qty } : null
    }
  }))

  const ws = wb.addWorksheet(DETAIL)
  ws.columns = [
    { header: 'Date', key: 'date', width: 12, style: { numFmt: 'm/d/yyyy' } }, { header: 'Project', key: 'project', width: 14 }, { header: 'Crew', key: 'crew', width: 16 },
    { header: 'Work', key: 'work', width: 34 }, { header: 'Code', key: 'code', width: 10 }, { header: 'Description', key: 'name', width: 34 },
    { header: 'Units', key: 'qty', width: 10 }, { header: 'Unit', key: 'unit', width: 6 },
    { header: 'Price', key: 'rate', width: 10, style: { numFmt: '"$"#,##0.00' } }, { header: 'Total', key: 'total', width: 12, style: { numFmt: '"$"#,##0.00' } },
    { header: 'Note', key: 'note', width: 46 },
  ]
  for (const l of lines) {
    const row = ws.addRow({ ...l, date: excelDate(l.date), note: l.note ?? '' })
    row.getCell('total').value = { formula: `G${row.number}*I${row.number}`, result: l.qty * l.rate }
  }
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B1F4B' } }
  ws.views = [{ state: 'frozen', ySplit: 1 }]

  cacheResults(wb, weeks, table)
  wb.calcProperties.fullCalcOnLoad = true
}

/**
 * Store each template formula's answer in the file, so phone and email previews (which don't calculate)
 * show the right numbers. Covers the kinds of formula the template uses; Excel recalculates everything on open.
 */
function cacheResults(wb: Workbook, weeks: Worksheet[], table: ReturnType<typeof rateTable>) {
  const done = new Map<string, number | string | null>()
  const num = (v: unknown) => (typeof v === 'number' ? v : 0)
  const REF = String.raw`\$?[A-Z]+\$?\d+`

  const cells = (ws: Worksheet, range: string): Cell[] => {
    const [a, b = a] = range.replace(/\$/g, '').split(':').map((x) => ws.getCell(x))
    const out: Cell[] = []
    for (let r = +a.row; r <= +b.row; r++) for (let c = +a.col; c <= +b.col; c++) out.push(ws.getCell(r, c))
    return out
  }
  const at = (ws: Worksheet, ref: string) => value(ws, ws.getCell(ref.replace(/\$/g, '')))

  function value(ws: Worksheet, c: Cell): number | string | null {
    if (c.isMerged && c.master !== c) return null   // the rest of a merged cell is empty, not a copy
    if (!c.formula) return typeof c.value === 'number' || typeof c.value === 'string' ? c.value : null
    const key = `${ws.name}!${c.address}`
    if (!done.has(key)) { done.set(key, null); done.set(key, calc(ws, c)) }
    return done.get(key)!
  }

  function calc(ws: Worksheet, c: Cell): number | string | null {
    const f = c.formula
    let m: RegExpMatchArray | null
    if ((m = f.match(new RegExp(`^IF\\(ISNA\\(VLOOKUP\\((${REF}),Sheet2!\\$?J:\\$?R,([29]),FALSE\\)`)))) {
      const hit = table.get(String(at(ws, m[1]) ?? '').trim().toUpperCase())
      return m[2] === '2' ? hit?.name ?? ' ' : hit?.rate ?? 0
    }
    if ((m = f.match(new RegExp(`^(${REF})(?:([*-])(${REF}))?$`)))) {
      const a = num(at(ws, m[1]))
      if (!m[2]) return a
      const b = num(at(ws, m[3]))
      return m[2] === '*' ? a * b : a - b
    }
    if ((m = f.match(new RegExp(`^SUM\\((${REF})\\*([\\d.]+)\\)$`)))) return num(at(ws, m[1])) * Number(m[2])
    if ((m = f.match(/^SUM\(([^()]*)\)$/))) {
      let sum = 0
      for (const part of m[1].split(',')) {
        const [, sheet, range] = part.match(/^(?:'?([^'!]+)'?!)?(.+)$/)!
        const on = sheet ? wb.getWorksheet(sheet) : ws
        if (on) for (const x of cells(on, range)) sum += num(value(on, x))
      }
      return sum
    }
    const parts = [...f.matchAll(/SUMIFS\(([^,()]+),([^,()]+),([^,()]+)\)/g)]
    if (parts.length && parts.map((p) => p[0]).join('+') === f) {
      let sum = 0
      for (const [, sums, codes, want] of parts) {
        const code = String(at(ws, want) ?? '').toUpperCase(), units = cells(ws, sums)
        if (code) cells(ws, codes).forEach((x, i) => { if (String(value(ws, x) ?? '').toUpperCase() === code) sum += num(value(ws, units[i])) })
      }
      return sum
    }
    return (typeof c.result === 'number' || typeof c.result === 'string') ? c.result : null
  }

  for (const ws of weeks) ws.eachRow((row) => row.eachCell((c) => {
    if (!c.formula || (c.isMerged && c.master !== c)) return
    const result = value(ws, c)
    if (result !== null) c.value = { formula: c.formula, result } as Cell['value']
  }))
}
