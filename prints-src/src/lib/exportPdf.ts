import { loadPart } from './update'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Change, Entry, Loc, Pt, Redline } from './types'
import { CALLOUT, layoutPage } from './callouts'
import { STROKE, arrowHead, bbox, rectOf } from './shapes'
import { changeLabel } from '../components/ChangeDialog'

type Meta = { jobName: string; jobNumber: string | null; fileName: string; printId: string }
/** Says which print a redlined PDF came from, so uploading it again updates that print (readRedline.ts). */
export const PRINT_TAG = 'lineworx-print:'

/** Polylines (in viewport units) that trace a cloud's scallops, matching cloudPath() on screen. */
function cloudLines(a: Pt, b: Pt, r = 9): Pt[] {
  const { x0, y0, x1, y1 } = rectOf(a, b)
  const corners: Pt[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
  const out: Pt[] = [[x0, y0]]
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = corners[i], [bx, by] = corners[i + 1]
    const len = Math.hypot(bx - ax, by - ay)
    if (!len) continue
    const n = Math.max(1, Math.round(len / (r * 1.6)))
    const dx = (bx - ax) / len, dy = (by - ay) / len
    for (let k = 0; k < n; k++) {
      const p0: Pt = [ax + (bx - ax) * k / n, ay + (by - ay) * k / n]
      const p1: Pt = [ax + (bx - ax) * (k + 1) / n, ay + (by - ay) * (k + 1) / n]
      const c = len / n, rr = c / 1.6, h = Math.sqrt(Math.max(0, rr * rr - (c / 2) ** 2))
      // centre sits on the inside of the edge; the scallop bulges outward
      const cx = (p0[0] + p1[0]) / 2 - dy * h, cy = (p0[1] + p1[1]) / 2 + dx * h
      const a0 = Math.atan2(p0[1] - cy, p0[0] - cx)
      let d = Math.atan2(p1[1] - cy, p1[0] - cx) - a0
      while (d > Math.PI) d -= 2 * Math.PI
      while (d < -Math.PI) d += 2 * Math.PI
      for (let s = 1; s <= 8; s++) out.push([cx + rr * Math.cos(a0 + d * s / 8), cy + rr * Math.sin(a0 + d * s / 8)])
    }
  }
  return out
}

/** Standard PDF fonts only cover Latin-1; swap the usual lookalikes and drop the rest. */
const safe = (s: string) => s.replace(/[′]/g, "'").replace(/[″]/g, '"').replace(/[^\x20-\x7E\u00A0-\u00FF‘’“”–—…•]/g, '?')

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number]

/**
 * Draw every redline (and its change number) onto a copy of the original print,
 * then append a change-log page so the PDF stands on its own.
 */
export async function buildRedlinedPdf(original: ArrayBuffer, doc: PDFDocumentProxy, redlines: Redline[],
  changes: Change[], numbers: Map<string, number>, locs: Loc[], entries: Entry[], meta: Meta): Promise<Blob> {
  const { PDFDocument, StandardFonts, rgb, degrees, LineCapStyle } = await loadPart(() => import('pdf-lib'))
  const pdf = await PDFDocument.load(original, { ignoreEncryption: true })
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const pages = pdf.getPages()
  const byRedline = new Map(changes.filter((c) => c.redline_id).map((c) => [c.redline_id!, c]))

  for (let i = 0; i < pages.length; i++) {
    const onPage = redlines.filter((r) => r.page === i + 1 && !r.deleted)
    const boxes = layoutPage(locs.filter((l) => l.page === i + 1), entries, null, locs).map((c) => c.box)
    if (!onPage.length && !boxes.length) continue
    const vp = (await doc.getPage(i + 1)).getViewport({ scale: 1 })
    const P = (p: Pt) => vp.convertToPdfPoint(p[0], p[1]) as [number, number]
    const page = pages[i]
    const path = (pts: Pt[], close = false) =>
      pts.map((p, k) => { const [x, y] = P(p); return `${k ? 'L' : 'M'}${x.toFixed(2)},${(-y).toFixed(2)}` }).join(' ') + (close ? ' Z' : '')
    const stroke = (pts: Pt[], color: string, w: number) =>
      page.drawSvgPath(path(pts), { x: 0, y: 0, borderColor: rgb(...hex(color)), borderWidth: w, borderLineCap: LineCapStyle.Round })
    const angleOf = (p: Pt) => { const a = P(p), b = P([p[0] + 1, p[1]]); return Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI }

    // As-built callouts: yellow box, black text, orange leader with an open arrow at the pin.
    const leader = rgb(...hex(CALLOUT.leader))
    for (const b of boxes) {
      page.drawSvgPath(path(b.leader), { x: 0, y: 0, borderColor: leader, borderWidth: CALLOUT.leaderW })
      page.drawSvgPath(path(b.arrow), { x: 0, y: 0, borderColor: leader, borderWidth: CALLOUT.leaderW })
      page.drawSvgPath(path([[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]], true), { x: 0, y: 0, color: rgb(...hex(CALLOUT.fill)), borderWidth: 0 })
      b.lines.forEach((t, k) => {
        const at: Pt = [b.x0 + CALLOUT.pad + 1, b.y0 + CALLOUT.pad + CALLOUT.line * k + CALLOUT.font * 0.9]
        const [x, y] = P(at)
        page.drawText(safe(t), { x, y, size: CALLOUT.font, font, color: rgb(...hex(CALLOUT.text)), rotate: degrees(angleOf(at)) })
      })
    }

    for (const r of onPage) {
      const d = r.data as any
      switch (r.kind) {
        case 'pen': stroke(d.points, r.color, STROKE); break
        case 'line': stroke([d.a, d.b], r.color, STROKE); break
        case 'strike': stroke([d.a, d.b], r.color, STROKE * 1.6); break
        case 'arrow':
          stroke([d.a, d.b], r.color, STROKE)
          page.drawSvgPath(path(arrowHead(d.a, d.b), true), { x: 0, y: 0, color: rgb(...hex(r.color)), borderWidth: 0 })
          break
        case 'cloud': stroke(cloudLines(d.a, d.b), r.color, STROKE); break
        case 'text': {
          const [x, y] = P(d.at)
          page.drawText(safe(d.text), { x, y, size: d.size, font: bold, color: rgb(...hex(r.color)), rotate: degrees(angleOf(d.at)) })
          break
        }
      }
      const c = byRedline.get(r.id)
      if (c && numbers.get(c.id)) {
        const b = bbox(r), at: Pt = [b.x1 + 4, b.y0 - 4]
        const [x, y] = P(at), label = String(numbers.get(c.id))
        page.drawCircle({ x, y, size: 8, color: rgb(0.8, 0, 0), borderColor: rgb(1, 1, 1), borderWidth: 1 })
        const w = bold.widthOfTextAtSize(label, 9), rot = angleOf(at) * Math.PI / 180
        // centre the number in the badge, turned the same way as the page reads
        const ox = -w / 2, oy = -3.2
        page.drawText(label, { x: x + ox * Math.cos(rot) - oy * Math.sin(rot), y: y + ox * Math.sin(rot) + oy * Math.cos(rot),
          size: 9, font: bold, color: rgb(1, 1, 1), rotate: degrees(angleOf(at)) })
      }
    }
  }

  if (changes.length) appendLog(pdf, changes, numbers, meta, font, bold, rgb)
  pdf.setTitle(`${meta.jobName} as-built redlines`)
  pdf.setProducer('LineworX')
  pdf.setKeywords([PRINT_TAG + meta.printId])
  const bytes = await pdf.save()
  return new Blob([bytes as BlobPart], { type: 'application/pdf' })
}

function appendLog(pdf: any, changes: Change[], numbers: Map<string, number>, meta: Meta, font: any, bold: any, rgb: any) {
  const W = 1224, H = 792, M = 40
  const cols = [{ h: '#', w: 30 }, { h: 'Pg', w: 30 }, { h: 'Type', w: 70 }, { h: 'Item', w: 190 }, { h: 'Planned', w: 110 },
    { h: 'As-built', w: 110 }, { h: 'Comment', w: 420 }, { h: 'By', w: 110 }, { h: 'Date', w: 74 }]
  const fit = (s: string, w: number, f: any, size: number) => {
    if (f.widthOfTextAtSize(s, size) <= w - 6) return s
    while (s && f.widthOfTextAtSize(s + '…', size) > w - 6) s = s.slice(0, -1)
    return s + '…'
  }
  const rows = [...changes].sort((a, b) => (numbers.get(a.id) ?? 0) - (numbers.get(b.id) ?? 0))
  let page: any, y = 0
  const header = () => {
    page = pdf.addPage([W, H]); y = H - M
    page.drawText(safe(`As-built change log - ${meta.jobName}${meta.jobNumber ? ` #${meta.jobNumber}` : ''}`), { x: M, y, size: 16, font: bold, color: rgb(0.7, 0, 0) })
    y -= 18
    page.drawText(safe(`${meta.fileName} - exported ${new Date().toLocaleString()}`), { x: M, y, size: 9, font, color: rgb(0.4, 0.4, 0.4) })
    y -= 22
    page.drawRectangle({ x: M, y: y - 5, width: W - 2 * M, height: 18, color: rgb(0.69, 0, 0) })
    let x = M
    for (const c of cols) { page.drawText(c.h, { x: x + 3, y, size: 9, font: bold, color: rgb(1, 1, 1) }); x += c.w }
    y -= 18
  }
  header()
  for (const c of rows) {
    if (y < M) header()
    const vals = [String(numbers.get(c.id) ?? ''), String(c.page), changeLabel(c.change_type), c.item ?? '', c.planned ?? '', c.as_built ?? '',
      c.comment ?? '', c.author_name ?? '', c.created_at ? new Date(c.created_at).toLocaleDateString() : '']
    let x = M
    vals.forEach((v, i) => {
      const f = i === 5 ? bold : font
      page.drawText(fit(safe(v.replace(/\s+/g, ' ')), cols[i].w, f, 9), { x: x + 3, y, size: 9, font: f, color: i === 5 ? rgb(0.7, 0, 0) : rgb(0, 0, 0) })
      x += cols[i].w
    })
    page.drawLine({ start: { x: M, y: y - 5 }, end: { x: W - M, y: y - 5 }, thickness: 0.5, color: rgb(0.85, 0.85, 0.85) })
    y -= 17
  }
}
