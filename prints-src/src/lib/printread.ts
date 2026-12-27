import type { PDFPageProxy } from 'pdfjs-dist'
import type { RunPoint } from './types'

/* ------------------------------------------------------------------ */
/* Reading the print's text layer                                      */
/* ------------------------------------------------------------------ */

/** A piece of text on the page, centred at x,y in viewport units (scale 1, y-down). */
export type TextHit = { text: string; x: number; y: number; h: number; box: [number, number, number, number] }
export type PageRead = {
  texts: TextHit[]
  footages: (TextHit & { ft: number })[]        // span labels like 112'
  poleLabels: TextHit[]                          // P.14, P.SB-15 …
  cableSizes: string[]                           // 144F, 48F …
  materials: { ft: number; size: string; what: string }[] // "2400' OF 144F FIBER CABLE - HUB TO P.8"
}

const FOOT = /^(\d{1,5})\s*['’′]$/
const POLE = /^P\.?\s?[A-Z]{0,3}-?\d{1,4}[A-Z]?$/
const SIZE = /(?:^|\s)(\d{1,4})\s?F(?:\s|$)|\bFO\s?(\d{1,4})\b/g
const MATERIAL = /(\d[\d,]*)\s*['’]\s*OF\s*(\d{1,4})\s?F\s*(?:FIBER\s*)?CABLE\s*-?\s*(.*)/i

export async function readPage(page: PDFPageProxy): Promise<PageRead> {
  const vp = page.getViewport({ scale: 1 })
  const tc = await page.getTextContent()
  const texts: TextHit[] = []
  for (const it of tc.items as any[]) {
    const s = (it.str ?? '').trim()
    if (!s) continue
    const [a, b, c, d, e, f] = it.transform as number[]
    const fs = Math.hypot(c, d), len = Math.hypot(a, b) || 1
    if (fs < 3) continue // tiny duplicates (key map, hidden layers)
    const ux = a / len, uy = b / len, vx = c / fs, vy = d / fs
    const cx = e + ux * (it.width / 2) + vx * fs * 0.35
    const cy = f + uy * (it.width / 2) + vy * fs * 0.35
    const [x, y] = vp.convertToViewportPoint(cx, cy)
    if (x < 0 || y < 0 || x > vp.width || y > vp.height) continue
    const corners = [[e, f], [e + ux * it.width, f + uy * it.width], [e + vx * fs, f + vy * fs], [e + ux * it.width + vx * fs, f + uy * it.width + vy * fs]]
      .map(([px, py]) => vp.convertToViewportPoint(px, py))
    const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1])
    texts.push({ text: s, x, y, h: fs, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] })
  }
  const footages = texts.flatMap((t) => { const m = FOOT.exec(t.text); return m ? [{ ...t, ft: +m[1] }] : [] })
  const poleLabels = texts.filter((t) => POLE.test(t.text))
  const sizes = new Set<string>()
  const materials: PageRead['materials'] = []
  for (const t of texts) {
    for (const m of t.text.matchAll(SIZE)) { const n = +(m[1] ?? m[2]); if (n >= 2 && n <= 1728) sizes.add(`${n}F`) }
    const mm = MATERIAL.exec(t.text)
    if (mm) materials.push({ ft: +mm[1].replace(/,/g, ''), size: `${mm[2]}F`, what: mm[3].trim() })
  }
  const cableSizes = [...sizes].sort((p, q) => parseInt(q) - parseInt(p))
  return { texts, footages, poleLabels, cableSizes, materials }
}

/** Planned feet for each segment of a run: the closest footage label sitting along that segment. */
export function spanFeet(points: RunPoint[], footages: PageRead['footages'], maxDist = 30): (number | null)[] {
  const best: { d: number; ft: number }[] = points.slice(1).map(() => ({ d: Infinity, ft: NaN }))
  for (const f of footages) {
    let bi = -1, bd = Infinity
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1]
      const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy || 1
      const t = ((f.x - a.x) * dx + (f.y - a.y) * dy) / L2
      if (t < 0.02 || t > 0.98) continue
      const d = Math.hypot(a.x + t * dx - f.x, a.y + t * dy - f.y)
      if (d < bd) { bd = d; bi = i }
    }
    if (bi >= 0 && bd < maxDist && bd < best[bi].d) best[bi] = { d: bd, ft: f.ft }
  }
  return best.map((b) => (Number.isFinite(b.ft) ? b.ft : null))
}

/** True when x,y sits on a word of the print's text (so a symbol match there is really a letter). */
export function onText(texts: TextHit[], x: number, y: number, pad = 0.5) {
  return texts.some((t) => x > t.box[0] - pad && x < t.box[2] + pad && y > t.box[1] - pad && y < t.box[3] + pad && !POLE.test(t.text) && !FOOT.test(t.text))
}

export function nearest<T extends { x: number; y: number }>(items: T[], x: number, y: number, maxDist: number): T | null {
  let best: T | null = null, bd = maxDist
  for (const it of items) { const d = Math.hypot(it.x - x, it.y - y); if (d < bd) { bd = d; best = it } }
  return best
}

/* ------------------------------------------------------------------ */
/* Teaching and finding symbols                                        */
/* ------------------------------------------------------------------ */

export const SYMBOL_SCALE = 2 // pixels per PDF point when matching
export type Bitmap = { w: number; h: number; ink: Uint8Array; canvas: HTMLCanvasElement }
export type Template = { w: number; h: number; mask: string }

/** Render a page and mark the dark ("ink") pixels. */
export async function renderInk(page: PDFPageProxy, scale = SYMBOL_SCALE): Promise<Bitmap> {
  const vp = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvas, canvasContext: ctx, viewport: vp } as any).promise
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const ink = new Uint8Array(canvas.width * canvas.height)
  for (let i = 0, j = 0; i < ink.length; i++, j += 4) {
    ink[i] = data[j] * 0.3 + data[j + 1] * 0.59 + data[j + 2] * 0.11 < 153 ? 1 : 0
  }
  return { w: canvas.width, h: canvas.height, ink, canvas }
}

/**
 * Cut a symbol out of the page. Ink that runs out of the box (cable lines, street edges)
 * is dropped so only the symbol itself is learned.
 */
export function makeTemplate(bmp: Bitmap, x0: number, y0: number, x1: number, y1: number): Template | null {
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0))
  x1 = Math.min(bmp.w, Math.ceil(x1)); y1 = Math.min(bmp.h, Math.ceil(y1))
  const w = x1 - x0, h = y1 - y0
  if (w < 6 || h < 6) return null
  const T = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) T[y * w + x] = bmp.ink[(y0 + y) * bmp.w + x0 + x]
  const all = T.reduce((s, v) => s + v, 0)
  // Label 8-connected components; drop those touching the border.
  const lab = new Int32Array(w * h)
  const kept = T.slice()
  let n = 0
  for (let i = 0; i < w * h; i++) {
    if (!T[i] || lab[i]) continue
    n++
    const stack = [i], comp: number[] = []
    let touches = false
    lab[i] = n
    while (stack.length) {
      const p = stack.pop()!; comp.push(p)
      const px = p % w, py = (p - px) / w
      if (px === 0 || py === 0 || px === w - 1 || py === h - 1) touches = true
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const qx = px + dx, qy = py + dy
        if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue
        const q = qy * w + qx
        if (T[q] && !lab[q]) { lab[q] = n; stack.push(q) }
      }
    }
    if (touches) for (const p of comp) kept[p] = 0
  }
  let left = kept.reduce((s, v) => s + v, 0)
  let mask = kept
  if (left < 0.4 * all) {
    // The symbol itself touches a line (e.g. a terminal box on the cable): keep it, trim a thin border.
    mask = T.slice()
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < 3 || y < 3 || x >= w - 3 || y >= h - 3) mask[y * w + x] = 0
    left = mask.reduce((s, v) => s + v, 0)
  }
  if (left < 12) return null
  return { w, h, mask: Array.from(mask).join('') }
}

function rot90(m: Uint8Array, w: number, h: number): Uint8Array {
  const r = new Uint8Array(w * h) // new size h x w
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) r[x * h + (h - 1 - y)] = m[y * w + x]
  return r
}

function dilate(src: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(src.length)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!src[y * w + x]) continue
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy
      if (yy < 0 || yy >= h) continue
      for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx >= 0 && xx < w) out[yy * w + xx] = 1 }
    }
  }
  return out
}

function integral(src: Uint8Array, w: number, h: number): Int32Array {
  const I = new Int32Array((w + 1) * (h + 1))
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) { row += src[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row }
  }
  return I
}
const boxSum = (I: Int32Array, W1: number, x0: number, y0: number, x1: number, y1: number) =>
  I[y1 * W1 + x1] - I[y0 * W1 + x1] - I[y1 * W1 + x0] + I[y0 * W1 + x0]

export type Match = { x: number; y: number; w: number; h: number; score: number } // centre in bitmap pixels

/**
 * Find every place on the page that looks like the taught symbol (any 90° rotation).
 * Score = share of the symbol's ink that is present, gated by "nothing extra inside"
 * and "blank where the symbol is blank" checks so letters and solid fills don't match.
 */
export function findSymbol(bmp: Bitmap, tpl: Template, opts = { recall: 0.9, inner: 0.9, blank: 0.85 }): Match[] {
  const cache = bmp as Bitmap & { _dil?: Uint8Array; _iD?: Int32Array; _iI?: Int32Array }
  const D = cache._dil ??= dilate(bmp.ink, bmp.w, bmp.h)
  const iD = cache._iD ??= integral(D, bmp.w, bmp.h)
  const iI = cache._iI ??= integral(bmp.ink, bmp.w, bmp.h)
  const W1 = bmp.w + 1
  const base = Uint8Array.from(tpl.mask, (c) => (c === '1' ? 1 : 0))
  const variants: { m: Uint8Array; w: number; h: number }[] = []
  let m: Uint8Array = base, w = tpl.w, h = tpl.h
  const seen = new Set<string>()
  for (let r = 0; r < 4; r++) {
    const k = `${w}x${h}:${Array.from(m).join('')}`
    if (!seen.has(k)) { seen.add(k); variants.push({ m, w, h }) }
    m = rot90(m, w, h); [w, h] = [h, w]
  }
  const W = bmp.w, ink = bmp.ink
  const out: Match[] = []
  for (const v of variants) {
    // Tight box around the symbol's ink.
    let bx0 = v.w, by0 = v.h, bx1 = 0, by1 = 0
    const on: number[] = []
    for (let y = 0; y < v.h; y++) for (let x = 0; x < v.w; x++) if (v.m[y * v.w + x]) {
      on.push(y * W + x); bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x + 1); by1 = Math.max(by1, y + 1)
    }
    // Each separate piece of the symbol (e.g. a pole's centre dot) must be there, not just most of the ink.
    const parts: number[][] = []
    {
      const seen = new Uint8Array(v.m.length)
      for (let i = 0; i < v.m.length; i++) {
        if (!v.m[i] || seen[i]) continue
        const st = [i], part: number[] = []; seen[i] = 1
        while (st.length) {
          const q = st.pop()!, qx = q % v.w, qy = (q - qx) / v.w
          part.push(qy * W + qx)
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const nx = qx + dx, ny = qy + dy, k = ny * v.w + nx
            if (nx >= 0 && ny >= 0 && nx < v.w && ny < v.h && v.m[k] && !seen[k]) { seen[k] = 1; st.push(k) }
          }
        }
        parts.push(part)
      }
    }
    const dm = dilate(v.m, v.w, v.h)
    const near: number[] = [], blank: number[] = [], box: number[] = []
    for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) {
      const o = y * W + x
      box.push(o)
      if (dm[y * v.w + x]) near.push(o); else blank.push(o)
    }
    // Shuffle so misses show up early and we can stop checking.
    for (let i = on.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [on[i], on[j]] = [on[j], on[i]] }
    const N = on.length, maxMiss = Math.floor(N * (1 - opts.recall))
    // Quick rejects from box sums: too little ink near the window, or too much inside the symbol's box.
    const maxBoxInk = near.length / opts.inner + 1
    for (let y = 0; y + v.h <= bmp.h; y++) {
      for (let x = 0; x + v.w <= W; x++) {
        if (boxSum(iD, W1, x, y, x + v.w, y + v.h) < N - maxMiss) continue
        if (boxSum(iI, W1, x + bx0, y + by0, x + bx1, y + by1) > maxBoxInk) continue
        const o = y * W + x
        let miss = 0, i = 0
        for (; i < N; i++) if (!D[o + on[i]] && ++miss > maxMiss) break
        if (i < N) continue
        let inBox = 0, onNear = 0, blankInk = 0
        for (const q of box) inBox += ink[o + q]
        for (const q of near) onNear += ink[o + q]
        for (const q of blank) blankInk += ink[o + q]
        if (onNear / Math.max(inBox, 1) < opts.inner) continue
        if (blank.length && 1 - blankInk / blank.length < opts.blank) continue
        if (parts.some((pt) => { let hit = 0; for (const q of pt) hit += D[o + q]; return hit < pt.length * 0.7 })) continue
        out.push({ x: x + v.w / 2, y: y + v.h / 2, w: v.w, h: v.h, score: 1 - miss / N })
      }
    }
  }
  // Keep the best match in each neighbourhood.
  out.sort((a, b) => b.score - a.score)
  const kept: Match[] = []
  for (const c of out) {
    const r = Math.max(c.w, c.h) * 0.6
    if (!kept.some((k) => Math.abs(k.x - c.x) < r && Math.abs(k.y - c.y) < r)) kept.push(c)
  }
  return kept
}

/** Small PNG of the taught symbol for the legend. */
export function templatePreview(tpl: Template): string {
  const c = document.createElement('canvas')
  c.width = tpl.w; c.height = tpl.h
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(tpl.w, tpl.h)
  for (let i = 0; i < tpl.mask.length; i++) {
    const v = tpl.mask[i] === '1' ? 0 : 255
    img.data.set([v, v, v, 255], i * 4)
  }
  ctx.putImageData(img, 0, 0)
  return c.toDataURL('image/png')
}
