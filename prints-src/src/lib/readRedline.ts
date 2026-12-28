import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { PDFDocument as PdfLibDocument } from 'pdf-lib'
import { loadPart } from './update'
import { PRINT_TAG } from './exportPdf'
import type { Pt } from './types'

/**
 * Reads the as-built callouts off a completed redline: a PDF marked up in Bluebeam (its callouts are PDF comments with
 * a leader line) or a redlined PDF downloaded from this app (its callouts are drawn on the page, see exportPdf.ts).
 *   7778              the footage mark at a pole
 *   IN:2652 OUT:2752  a slack coil
 *   144CT P.1850 T.1750   a cable's marks at a splice; a pole with several cables has the size over each mark
 *   C1:4978           a terminal tail's mark, once at the terminal and once at its splice
 * Then works out which marks belong to one cable. Nothing here saves anything: the office checks it first.
 */

type Box = { x0: number; y0: number }
export type RawCallout = { page: number; tip: Pt; box: Box; lines: string[] }

/** One cable's marks at one place. P and T (or a coil in a splice) make lo and hi differ. */
export type CableMark = {
  page: number; tip: Pt; box: Box; at: 'pole' | 'splice'; size: string | null; pole: string | null
  p: number | null; t: number | null; coilIn: number | null; coilOut: number | null; coilBox?: Box
}
export type ReadCable = { size: string | null; marks: CableMark[]; ft: number; longest: number
  through: CableMark[] }          // splices the marks carry on past, so it was taken as one cable
type TailEnd = { page: number; tip: Pt; box: Box; mark: number; pole: string | null }
export type ReadTerminal = { label: string; start: TailEnd; end: TailEnd; ft: number }
export type RedlineRead = {
  printId: string | null         // the print a PDF from this app came from
  callouts: number; pages: number
  cables: ReadCable[]; terminals: ReadTerminal[]
  problems: string[]             // what a person has to look at on the print
}

/** Marks further apart than this are never taken for the same cable. */
const MAX_GAP_FT = 700
/** Callouts whose arrows land this close together point at the same place. */
export const SAME_SPOT = 25

const num = (s: string) => Number(s.replace(/,/g, ''))
const MARK = /^(\d[\d,]*)\s*['’]?$/, SIZE = /^(\d{1,4})\s*(?:CTF?|F)\s?\w{0,3}$/i, PT = /^([PT])\s*[.:]\s*([\d,]*)$/i
const COIL = /^(IN|OUT)\s*:\s*([\d,]*)$/i, TAIL = /^([\w .-]{1,20}?)\s*:\s*(\d[\d,]*)$/
const understood = (l: string) => MARK.test(l) || SIZE.test(l) || PT.test(l) || COIL.test(l) || TAIL.test(l)
const value = (s: string) => (s ? num(s) : null)

/* ---------------- the callouts in the file ---------------- */

const n = String.raw`(-?[\d.]+(?:e-?\d+)?)`, PATH = String.raw`((?:-?[\d.e-]+ -?[\d.e-]+ [ml]\s+)+)`
const OPEN = String.raw`q\s+(?:[-\d.e]+ [-\d.e]+ [-\d.e]+ [-\d.e]+ [-\d.e]+ [-\d.e]+ cm\s+)*`
const STROKED = String.raw`${OPEN}1 0\.50196\d* 0 RG\s+[\d.]+ w\s+\[\] 0 d\s+${PATH}S\s+Q\s+`
/** One callout as exportPdf.ts draws it: leader, arrowhead, yellow box, then a line of text at a time. */
const drawn = () => new RegExp(`${STROKED}${STROKED}${OPEN}1 1 0\\.50196\\d* rg\\s+\\[\\] 0 d\\s+${PATH}h\\s+f\\s+Q\\s+((?:q\\s+BT\\s+0 0 0 rg[^<>]*?<[0-9A-F]*> Tj\\s+T\\*\\s+ET\\s+Q\\s*)+)`, 'gi')
/** drawSvgPath turns y over, so what is in the file is (x, -y). */
const points = (path: string): Pt[] => [...path.matchAll(new RegExp(`${n} ${n} [ml]`, 'g'))].map((m) => [Number(m[1]), -Number(m[2])])

type View = (x: number, y: number) => Pt

/** The callouts on each page. With `strip`, takes them off the pages as well, because the app draws its own in their place. */
async function takeCallouts(pdf: PdfLibDocument, view: View[], strip: boolean): Promise<RawCallout[]> {
  const { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFString, decodePDFRawStream } = await loadPart(() => import('pdf-lib'))
  const out: RawCallout[] = []
  const corner = (v: View, pts: Pt[]): Box => { const q = pts.map(([x, y]) => v(x, y)); return { x0: Math.min(...q.map((p) => p[0])), y0: Math.min(...q.map((p) => p[1])) } }
  const clean = (lines: string[]) => lines.map((l) => l.trim()).filter(Boolean)

  pdf.getPages().forEach((page, i) => {
    const v = view[i], ctx = page.node.context
    const annots = page.node.Annots()
    for (let k = (annots?.size() ?? 0) - 1; k >= 0; k--) {
      const a = ctx.lookup(annots!.get(k))
      if (!(a instanceof PDFDict) || a.lookup(PDFName.of('Subtype')) !== PDFName.of('FreeText')) continue
      const text = a.lookup(PDFName.of('Contents'))
      if (!(text instanceof PDFString || text instanceof PDFHexString)) continue
      const lines = clean(text.decodeText().split(/\r\n|\r|\n/))
      const nums = (key: string) => { const x = a.lookup(PDFName.of(key)); return x instanceof PDFArray ? x.asArray().map((e) => { const y = ctx.lookup(e); return y instanceof PDFNumber ? y.asNumber() : 0 }) : [] }
      const r = nums('Rect'), cl = nums('CL'), rd = nums('RD')
      if (!lines.length || r.length < 4) continue
      const [l, b, rt, t] = rd.length === 4 ? rd : [0, 0, 0, 0]
      const x0 = r[0] + l, y0 = r[1] + b, x1 = r[2] - rt, y1 = r[3] - t
      const tip = cl.length >= 4 ? v(cl[0], cl[1]) : v((x0 + x1) / 2, (y0 + y1) / 2)
      out.push({ page: i + 1, tip, box: corner(v, [[x0, y0], [x1, y1]]), lines })
      if (strip && lines.every(understood)) annots!.remove(k)
    }

    const contents = page.node.Contents()
    if (!(contents instanceof PDFArray)) return   // this app always adds its drawing to what was there
    for (let k = 0; k < contents.size(); k++) {
      const s = ctx.lookup(contents.get(k))
      if (!(s instanceof PDFRawStream)) continue
      let body = ''
      try { const bytes = decodePDFRawStream(s).decode(); for (let j = 0; j < bytes.length; j += 8192) body += String.fromCharCode(...bytes.subarray(j, j + 8192)) } catch { continue }
      if (!body.includes('0.50196')) continue
      const rest = body.replace(drawn(), (all, leader: string, _arrow: string, box: string, text: string) => {
        const lines = clean([...text.matchAll(/<([0-9A-F]*)> Tj/gi)].map((m) => m[1].replace(/../g, (h) => String.fromCharCode(parseInt(h, 16)))))
        const tip = points(leader).pop()!
        out.push({ page: i + 1, tip: v(...tip), box: corner(v, points(box)), lines })
        return strip && lines.every(understood) ? '' : all
      })
      if (strip && rest !== body) contents.set(k, ctx.register(ctx.flateStream(Uint8Array.from(rest, (c) => c.charCodeAt(0)))))
    }
  })
  return out
}

/* ---------------- what they mean ---------------- */

/** Each cable has one row of marks: cheapest way to tie every mark to the next one up, at most one each way. */
function matchUp(cost: number[][], none: number): number[] {
  // Hungarian method. A pairing that costs `none` is the same as leaving both alone.
  const N = cost.length, u = Array(N + 1).fill(0), v = Array(N + 1).fill(0), p = Array(N + 1).fill(0), way = Array(N + 1).fill(0)
  for (let i = 1; i <= N; i++) {
    p[0] = i
    let j0 = 0
    const min = Array(N + 1).fill(Infinity), used = Array(N + 1).fill(false)
    do {
      used[j0] = true
      const i0 = p[j0]
      let d = Infinity, j1 = 0
      for (let j = 1; j <= N; j++) if (!used[j]) {
        const c = cost[i0 - 1][j - 1] - u[i0] - v[j]
        if (c < min[j]) { min[j] = c; way[j] = j0 }
        if (min[j] < d) { d = min[j]; j1 = j }
      }
      for (let j = 0; j <= N; j++) if (used[j]) { u[p[j]] += d; v[j] -= d } else min[j] -= d
      j0 = j1
    } while (p[j0])
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1 } while (j0)
  }
  const next = Array(N).fill(-1)
  for (let j = 1; j <= N; j++) if (cost[p[j] - 1][j - 1] < none) next[p[j] - 1] = j - 1
  return next
}

export const marksOf = (m: CableMark) => [m.p, m.t].filter((x): x is number => x != null)
const reach = (m: CableMark) => { const a = [m.p, m.t, m.coilIn, m.coilOut].filter((x): x is number => x != null); return { lo: Math.min(...a), hi: Math.max(...a) } }
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1])
const sheet = (m: { page: number; pole: string | null }) => `${m.pole ? `${m.pole}, ` : ''}page ${m.page}`

function groupCables(marks: CableMark[]): ReadCable[] {
  const NONE = 6
  const r = marks.map(reach)
  // The tail (T.) is on the far side of the splice from the rest of the cable. The cable may be cut there, or the marks
  // may carry on past T. through the splice, so past T. it takes a neighbouring mark that fits.
  const endsUp = (m: CableMark) => m.p != null && m.t != null && m.t > m.p, endsDown = (m: CableMark) => m.p != null && m.t != null && m.t < m.p
  const cost = marks.map((a, i) => marks.map((b, j) => {
    const gap = r[j].lo - r[i].hi
    if (i === j || gap <= 0 || gap > MAX_GAP_FT || (a.size && b.size && a.size !== b.size)) return NONE
    const past = endsUp(a) || endsDown(b)
    if (past && Math.abs(a.page - b.page) > 1) return NONE
    return Math.min(NONE, (past ? 1.5 : 0) + gap / 250 + (a.page === b.page ? dist(a.tip, b.tip) / 300 : 1 + Math.min(6, Math.abs(a.page - b.page) - 1) * 0.25))
  }))
  const next = matchUp(cost, NONE), from = new Set(next)
  return marks.flatMap((_, i) => {
    if (from.has(i)) return []
    const chain: CableMark[] = []
    for (let k = i; k >= 0; k = next[k]) chain.push(marks[k])
    const through = chain.slice(0, -1).filter((m) => endsUp(m)).concat(chain.slice(1).filter((m) => endsDown(m)))
    const all = chain.flatMap(marksOf).sort((x, y) => x - y)
    const sizes = [...new Set(chain.map((m) => m.size).filter((s): s is string => !!s))]
    return [{ size: sizes[0] ?? null, marks: chain, through, ft: all.length ? all[all.length - 1] - all[0] : 0, longest: Math.max(0, ...all.slice(1).map((x, k) => x - all[k])) }]
  }).sort((a, b) => a.marks[0].page - b.marks[0].page || b.ft - a.ft)
}

type PoleName = { page: number; text: string; x: number; y: number }

export function understand(raw: RawCallout[], poles: PoleName[] = [], printId: string | null = null, pages = 0): RedlineRead {
  const problems: string[] = [], marks: CableMark[] = [], coils: CableMark[] = []
  const tails = new Map<string, (TailEnd & { listed: number })[]>()
  const poleAt = (page: number, tip: Pt) => {
    const near = poles.filter((p) => p.page === page).map((p) => ({ p, d: dist([p.x, p.y], tip) })).sort((a, b) => a.d - b.d)[0]
    return near && near.d < 45 ? near.p.text : null
  }
  let used = 0
  for (const c of raw) {
    const pole = poleAt(c.page, c.tip), spot = { page: c.page, tip: c.tip, box: c.box, pole }
    if (!c.lines.every(understood)) {
      // Plain notes are fine as they are. One with a number that looks like a mark might be footage.
      if (c.lines.some(understood)) problems.push(`Not read, ${sheet(spot)}: "${c.lines.join(' / ')}"`)
      continue
    }
    used++
    const isTail = (l: string) => !COIL.test(l) && !PT.test(l) && TAIL.test(l)
    const listed = c.lines.filter(isTail).length
    let cur: CableMark | null = null
    const blank = (size: string | null, at: CableMark['at']): CableMark => ({ ...spot, at, size, p: null, t: null, coilIn: null, coilOut: null })
    const cables: CableMark[] = []
    for (const l of c.lines) {
      let m: RegExpExecArray | null
      if (isTail(l)) { m = TAIL.exec(l)!; const k = m[1].trim().toUpperCase(); tails.set(k, [...(tails.get(k) ?? []), { ...spot, mark: num(m[2]), listed }]); continue }
      if ((m = SIZE.exec(l))) { cables.push(cur = blank(`${m[1]}F`, 'splice')); continue }
      if (!cur) cables.push(cur = blank(null, 'pole'))
      if ((m = PT.exec(l))) { cur.at = 'splice'; if (m[1].toUpperCase() === 'P') cur.p = value(m[2]); else cur.t = value(m[2]) }
      else if ((m = COIL.exec(l))) { if (m[1].toUpperCase() === 'IN') cur.coilIn = value(m[2]); else cur.coilOut = value(m[2]) }
      else if ((m = MARK.exec(l))) { cur.p = num(m[1]); if (cur.size) cur.at = 'pole' }
    }
    for (const x of cables) {
      if (![x.p, x.t, x.coilIn, x.coilOut].some((y) => y != null)) problems.push(`No marks filled in for a ${x.size ?? ''} cable, ${sheet(x)}`.replace('  ', ' '))
      else if (!x.size && x.p == null && x.t == null) coils.push(x)
      else marks.push(x)
    }
  }

  // A coil has its own callout beside its pole's: it goes with the pole on that page whose mark it follows.
  for (const c of coils) {
    const v = (c.coilIn ?? c.coilOut)!
    const near = marks.filter((m) => m.page === c.page && m.coilIn == null && m.coilOut == null)
      .map((m) => ({ m, s: Math.min(...marksOf(m).map((x) => Math.abs(x - v))) / 5 + dist(m.tip, c.tip) })).filter((x) => x.s < 150).sort((a, b) => a.s - b.s)[0]
    if (near) Object.assign(near.m, { coilIn: c.coilIn, coilOut: c.coilOut, coilBox: c.box })
    else problems.push(`Coil IN:${c.coilIn ?? ''} OUT:${c.coilOut ?? ''} doesn't go with a pole, ${sheet(c)}`)
  }

  const cables: ReadCable[] = []
  for (const c of groupCables(marks)) {
    if (c.ft > 0) cables.push(c)
    else problems.push(`Mark ${marksOf(c.marks[0]).join(' / ') || `IN:${c.marks[0].coilIn}`} doesn't follow on from any other mark, so it has no footage, ${sheet(c.marks[0])}`)
  }

  const terminals: ReadTerminal[] = []
  for (const [label, at] of [...tails].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))) {
    if (at.length !== 2) {
      problems.push(at.length === 1 ? `Terminal ${label} has only one mark (${at[0].mark}, ${sheet(at[0])}), so its tail can't be worked out`
        : `Terminal ${label} is on the print ${at.length} times (${at.map((x) => `${x.mark}, page ${x.page}`).join('; ')}). Use each terminal name once`)
      continue
    }
    // The splice end is the one listed with other terminals, or the one beside a splice's marks.
    const spliceness = (x: (typeof at)[0]) => (x.listed > 1 ? 100 : 0) + (marks.some((m) => m.at === 'splice' && m.page === x.page && dist(m.tip, x.tip) < SAME_SPOT) ? 10 : 0)
    const [end, start] = [...at].sort((a, b) => spliceness(b) - spliceness(a))
    terminals.push({ label, start, end, ft: Math.abs(end.mark - start.mark) })
  }
  return { printId, callouts: used, pages, cables, terminals, problems }
}

/* ---------------- a file from start to end ---------------- */

const views = async (doc: PDFDocumentProxy) => {
  const out: View[] = []
  for (let i = 1; i <= doc.numPages; i++) { const vp = (await doc.getPage(i)).getViewport({ scale: 1 }); out.push((x, y) => vp.convertToViewportPoint(x, y) as Pt) }
  return out
}
const open = async (file: ArrayBuffer) => (await loadPart(() => import('pdf-lib'))).PDFDocument.load(file, { ignoreEncryption: true, updateMetadata: false })

/** Null when the file is a plain print with no as-built callouts on it. */
export async function readRedline(file: ArrayBuffer, doc: PDFDocumentProxy): Promise<RedlineRead | null> {
  const pdf = await open(file), view = await views(doc)
  const raw = await takeCallouts(pdf, view, false)
  if (!raw.some((c) => c.lines.every(understood))) return null
  const poles: PoleName[] = []
  const isPole = /^P\.\s?[A-Z]{0,3}-?\d{1,5}[A-Z]?$/
  for (const page of new Set(raw.map((c) => c.page))) {
    const pg = await doc.getPage(page), v = view[page - 1]
    const add = (s: string, x: number, y: number) => { const text = s.trim(); if (isPole.test(text)) { const [px, py] = v(x, y); poles.push({ page, text, x: px, y: py }) } }
    for (const it of (await pg.getTextContent()).items as { str?: string; transform: number[] }[]) if (it.str) add(it.str, it.transform[4], it.transform[5])
    // AutoCAD prints keep their lettering as comments.
    for (const a of (await pg.getAnnotations()) as { contentsObj?: { str: string }; rect: number[] }[])
      if (a.contentsObj?.str) add(a.contentsObj.str, (a.rect[0] + a.rect[2]) / 2, (a.rect[1] + a.rect[3]) / 2)
  }
  // A redline from this app has its own lettering in the page text: a splice's P.1850 is a mark, not a pole.
  const real = poles.filter((p) => !raw.some((c) => c.page === p.page && c.lines.includes(p.text) && dist([c.box.x0, c.box.y0], [p.x, p.y]) < 150))
  const tag = pdf.getKeywords()?.split(/[\s,;]+/).find((k) => k.startsWith(PRINT_TAG))
  return understand(raw, real, tag?.slice(PRINT_TAG.length) ?? null, doc.numPages)
}

/** The same file without the callouts that were read, since the app draws those from the saved marks. Everything else stays. */
export async function withoutCallouts(file: ArrayBuffer, doc: PDFDocumentProxy): Promise<Uint8Array> {
  const pdf = await open(file)
  await takeCallouts(pdf, await views(doc), true)
  return pdf.save()
}
