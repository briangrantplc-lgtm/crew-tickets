import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist'
import { supabase } from '../lib/supabase'
import { useRedlines } from '../lib/sync'
import { useSynced } from '../lib/synced'
import { SYMBOL_SCALE, findSymbol, makeTemplate, nearest, onText, readPage, renderInk, spanFeet, templatePreview, type Bitmap, type PageRead, type Template } from '../lib/printread'
import type { Change, Entry, Job, Loc, LocKind, Print, Pt, Redline, Run, RunPoint, Symbol, Tool } from '../lib/types'
import Shape from './Shape'
import { bbox } from '../lib/shapes'
import PinDialog, { KIND_NAME, type CableInfo, type TermInfo } from './PinDialog'
import { ReadPanel, RunDialog, TeachDialog, sizeColor } from './FootageDialogs'
import Report from './Report'
import { buildChangesWorkbook, locNames } from '../lib/report'
import { changeNumbers, guessType, nearbyText } from '../lib/changes'
import { buildRedlinedPdf } from '../lib/exportPdf'
import { CALLOUT, layoutPage, lastReading, tailEnd, tailSplice, tailStart, type CalloutBox, type CalloutKey } from '../lib/callouts'
import type { Callout, Offset } from '../lib/types'
import TerminalDialog from './TerminalDialog'
import ChangeDialog from './ChangeDialog'
import ChangesPanel from './ChangesPanel'
import HoursBlock from './HoursBlock'
import { dayName, hoursLink, keepPrintProject, type HoursState } from '../lib/hours'

const TOOLS: { id: Tool; label: string; icon: string }[] = [
  { id: 'pan', label: 'Move / select', icon: '✋' },
  { id: 'pen', label: 'Pen', icon: '✏️' },
  { id: 'line', label: 'Line', icon: '╱' },
  { id: 'arrow', label: 'Arrow', icon: '↗' },
  { id: 'cloud', label: 'Cloud', icon: '☁' },
  { id: 'strike', label: 'Strike out', icon: '⨯' },
  { id: 'text', label: 'Text', icon: 'T' },
]
const FOOTAGE_TOOLS: { id: Tool; label: string; icon: string }[] = [
  { id: 'pan', label: 'Move / open pin', icon: '✋' },
  { id: 'pole', label: 'Pole pin', icon: '◯' },
  { id: 'terminal', label: 'Terminal pin', icon: '▢' },
  { id: 'splice', label: 'Splice pin', icon: '◇' },
  { id: 'run', label: 'Cable run', icon: '〰' },
  { id: 'teach', label: 'Teach symbol', icon: '🎯' },
]
const COLORS = ['#e00000', '#00a000', '#0050e0']
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const BASE_PIXELS = 6_000_000
const MAX_ZOOM = 12

type Draft = Omit<Redline, 'id' | 'print_id'> | null

export default function Viewer({ print, job, admin, crewName, me, hours, onBack }: {
  print: Print; job: Job; admin: boolean; crewName: string; me: { id: string; name: string }; hours: HoursState; onBack: () => void
}) {
  const [mode, setMode] = useState<'markup' | 'footage'>(() => (localStorage.getItem('viewer-mode') as 'footage') || 'markup')
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [pageNo, setPageNo] = useState(1)
  const [page, setPage] = useState<PDFPageProxy | null>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [zoom, setZoom] = useState(1)
  const [tool, setTool] = useState<Tool>(() => (mode === 'footage' || window.matchMedia('(pointer: coarse)').matches ? 'pan' : 'pen'))
  const [color, setColor] = useState(COLORS[0])
  const [draft, setDraft] = useState<Draft>(null)
  const [textAt, setTextAt] = useState<Pt | null>(null)
  const [textVal, setTextVal] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [mine, setMine] = useState<Redline[]>([])

  const stage = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const baseCv = useRef<HTMLCanvasElement>(null)
  const detailCv = useRef<HTMLCanvasElement>(null)
  const detailTask = useRef<RenderTask | null>(null)
  const pendingScroll = useRef<{ x: number; y: number } | null>(null)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ dist: number; zoom: number; px: number; py: number } | null>(null)
  const panLast = useRef<{ x: number; y: number } | null>(null)

  const { redlines, add, remove, pending: redPending } = useRedlines(print.id, me)
  const locs = useSynced<Loc>('locations', 'print_id', print.id)
  const runs = useSynced<Run>('runs', 'print_id', print.id)
  const entries = useSynced<Entry>('entries', 'print_id', print.id)
  const symbols = useSynced<Symbol>('symbols', 'company_id', job.company_id)
  const changes = useSynced<Change>('changes', 'print_id', print.id)
  const [leaving, setLeaving] = useState(false)
  // Hourly project: this crew's footage calls for hours, so look again whenever some is saved, sent or removed.
  const { check: checkHours } = hours
  useEffect(() => { keepPrintProject(print.id, job.id) }, [print.id, job.id])
  useEffect(() => { checkHours() }, [entries.pending, checkHours])
  const hoursDue = hours.owed.find((d) => d.project_id === job.id)
  const pending = redPending + locs.pending + runs.pending + entries.pending + symbols.pending + changes.pending
  const original = useRef<ArrayBuffer | null>(null)
  const pendingSelect = useRef<string | null>(null)
  const [openChange, setOpenChange] = useState<{ c: Change; isNew: boolean; suggestions: string[] } | null>(null)
  const numbers = useMemo(() => changeNumbers(changes.rows), [changes.rows])
  const changeOf = useMemo(() => new Map(changes.rows.filter((c) => c.redline_id).map((c) => [c.redline_id!, c])), [changes.rows])

  const [reads, setReads] = useState<Map<number, PageRead>>(new Map())
  const [openLoc, setOpenLoc] = useState<string | null>(null)
  const [moving, setMoving] = useState<string | null>(null)   // pin waiting for its new spot
  const downAt = useRef<{ x: number; y: number } | null>(null)
  const [runDraft, setRunDraft] = useState<RunPoint[] | null>(null)
  const [editRun, setEditRun] = useState<{ run: Run; isNew: boolean } | null>(null)
  const [teachBox, setTeachBox] = useState<{ a: Pt; b: Pt } | null>(null)
  const [teachTpl, setTeachTpl] = useState<{ tpl: Template; preview: string } | null>(null)
  const [panel, setPanel] = useState<'read' | 'report' | 'changes' | null>(null)
  const [drag, setDrag] = useState<{ loc: string; key: CalloutKey; start: Pt; orig: Offset; off: Offset; moved: boolean } | null>(null)
  const [find, setFind] = useState<{ busy: boolean; progress: string | null; result: string | null }>({ busy: false, progress: null, result: null })
  const inkCache = useRef<{ page: number; bmp: Bitmap } | null>(null)

  useEffect(() => { localStorage.setItem('viewer-mode', mode) }, [mode])

  // Load the PDF (cached for offline use).
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const cache = 'caches' in window ? await caches.open('prints') : null
        const key = `/print-cache/${print.storage_path}`
        let buf: ArrayBuffer | null = null
        const hit = await cache?.match(key)
        if (hit) buf = await hit.arrayBuffer()
        else {
          const { data, error } = await supabase.storage.from('prints').download(print.storage_path)
          if (error) throw error
          buf = await data.arrayBuffer()
          await cache?.put(key, new Response(buf.slice(0), { headers: { 'content-type': 'application/pdf' } }))
        }
        original.current = buf.slice(0) // pdf.js takes ownership of the buffer it's given
        const d = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise
        if (alive) setDoc(d)
      } catch (e) { if (alive) setErr((e as Error).message) }
    })()
    return () => { alive = false }
  }, [print.id, print.storage_path])

  // Load the page, fit to width, draw the base image.
  useEffect(() => {
    if (!doc) return
    let alive = true
    doc.getPage(pageNo).then((p) => {
      if (!alive) return
      const vp = p.getViewport({ scale: 1 })
      setPage(p); setSize({ w: vp.width, h: vp.height }); setSelected(pendingSelect.current); pendingSelect.current = null; setRunDraft(null); setMoving(null)
      readPage(p).then((r) => alive && setReads((m) => new Map(m).set(pageNo, r))).catch(() => {})
      const el = stage.current!
      setZoom(Math.min(el.clientWidth / vp.width, el.clientHeight / vp.height) * 0.98)
      pendingScroll.current = { x: 0, y: 0 }
    })
    return () => { alive = false }
  }, [doc, pageNo])

  // Draw the base image once the sheet (and its canvas) is on screen.
  useEffect(() => {
    const cv = baseCv.current
    if (!page || !size || !cv) return
    const s = Math.sqrt(BASE_PIXELS / (size.w * size.h))
    const v = page.getViewport({ scale: s })
    cv.width = Math.floor(v.width); cv.height = Math.floor(v.height)
    const task = page.render({ canvas: cv, canvasContext: cv.getContext('2d')!, viewport: v } as any)
    task.promise.catch(() => {})
    return () => task.cancel()
  }, [page, size])

  useLayoutEffect(() => {
    if (pendingScroll.current && stage.current) {
      stage.current.scrollLeft = pendingScroll.current.x
      stage.current.scrollTop = pendingScroll.current.y
      pendingScroll.current = null
    }
  })

  // Sharp detail for the visible area when zoomed in.
  const renderDetail = useCallback(() => {
    const el = stage.current, cv = detailCv.current
    if (!el || !cv || !page || !size) return
    detailTask.current?.cancel()
    const dpr = Math.min(window.devicePixelRatio || 1, 3)
    const baseScale = Math.sqrt(BASE_PIXELS / (size.w * size.h))
    if (zoom * dpr <= baseScale * 1.1) { cv.style.display = 'none'; return }
    const left = el.scrollLeft, top = el.scrollTop
    const w = Math.min(el.clientWidth, size.w * zoom), h = Math.min(el.clientHeight, size.h * zoom)
    cv.width = Math.ceil(w * dpr); cv.height = Math.ceil(h * dpr)
    const vp = page.getViewport({ scale: zoom * dpr })
    const task = page.render({
      canvas: cv, canvasContext: cv.getContext('2d')!, viewport: vp,
      transform: [1, 0, 0, 1, -left * dpr, -top * dpr],
    } as any)
    detailTask.current = task
    task.promise.then(() => {
      Object.assign(cv.style, { display: 'block', left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${h}px` })
    }).catch(() => {})
  }, [page, size, zoom])

  useEffect(() => {
    if (detailCv.current) detailCv.current.style.display = 'none'
    const t = setTimeout(renderDetail, 150)
    return () => clearTimeout(t)
  }, [renderDetail])

  const onScroll = useRef<number | undefined>(undefined)
  function handleScroll() {
    clearTimeout(onScroll.current)
    onScroll.current = window.setTimeout(renderDetail, 150)
  }

  const zoomAt = useCallback((next: number, cx: number, cy: number) => {
    const el = stage.current
    if (!el || !size) return
    const fit = Math.min(el.clientWidth / size.w, el.clientHeight / size.h) * 0.5
    next = Math.max(fit, Math.min(MAX_ZOOM, next))
    const px = (el.scrollLeft + cx) / zoom, py = (el.scrollTop + cy) / zoom
    pendingScroll.current = { x: px * next - cx, y: py * next - cy }
    setZoom(next)
  }, [size, zoom])

  // Ctrl/trackpad-pinch wheel zoom.
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const h = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoomAt(zoom * Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top)
    }
    el.addEventListener('wheel', h, { passive: false })
    return () => el.removeEventListener('wheel', h)
  }, [zoom, zoomAt])

  // On a touch screen, the tap that opens a box also "clicks" whatever part of the box lands under the finger. Drop that click.
  useEffect(() => {
    let onPrint = false
    const inStage = (e: Event) => !!stage.current?.contains(e.target as Node)
    const down = (e: Event) => { onPrint = inStage(e) }
    const drop = (e: MouseEvent) => {
      if (onPrint && e.detail > 0 && !inStage(e)) { e.preventDefault(); e.stopPropagation() }
      if (e.type === 'click') onPrint = false
    }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('mousedown', drop, true)
    document.addEventListener('click', drop, true)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('mousedown', drop, true)
      document.removeEventListener('click', drop, true)
    }
  }, [])

  function toPdf(e: { clientX: number; clientY: number }): Pt {
    const r = inner.current!.getBoundingClientRect()
    return [(e.clientX - r.left) / zoom, (e.clientY - r.top) / zoom]
  }

  function onDown(e: React.PointerEvent) {
    if (textAt) return
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    downAt.current = pointers.current.size === 1 ? { x: e.clientX, y: e.clientY } : null
    if (pointers.current.size === 2) {
      setDraft(null); panLast.current = null
      const [a, b] = [...pointers.current.values()]
      const r = stage.current!.getBoundingClientRect()
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom, px: (a.x + b.x) / 2 - r.left, py: (a.y + b.y) / 2 - r.top }
      return
    }
    if (pointers.current.size > 2) return
    const panning = tool === 'pan' || e.button === 1 || (e.pointerType === 'mouse' && e.button === 2)
    if (panning) { panLast.current = { x: e.clientX, y: e.clientY }; if (tool === 'pan') setSelected(null); return }
    const p = toPdf(e)
    if (tool === 'teach') { setTeachBox({ a: p, b: p }); return }
    if (tool === 'pole' || tool === 'terminal' || tool === 'splice' || tool === 'run') return // placed on pointer up
    const base = { page: pageNo, color }
    if (tool === 'pen') setDraft({ ...base, kind: 'pen', data: { points: [p] } })
    else if (tool === 'text') { /* placed on pointer up */ }
    else setDraft({ ...base, kind: tool, data: { a: p, b: p } } as Draft)
  }

  function onMove(e: React.PointerEvent) {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pinch.current && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()]
      const d = Math.hypot(a.x - b.x, a.y - b.y)
      zoomAt(pinch.current.zoom * (d / pinch.current.dist), pinch.current.px, pinch.current.py)
      return
    }
    if (panLast.current) {
      stage.current!.scrollLeft -= e.clientX - panLast.current.x
      stage.current!.scrollTop -= e.clientY - panLast.current.y
      panLast.current = { x: e.clientX, y: e.clientY }
      return
    }
    if (teachBox) { setTeachBox({ ...teachBox, b: toPdf(e) }); return }
    if (!draft) return
    const p = toPdf(e)
    if (draft.kind === 'pen') {
      const pts = (draft.data as { points: Pt[] }).points
      const last = pts[pts.length - 1]
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) * zoom > 2) setDraft({ ...draft, data: { points: [...pts, p] } })
    } else setDraft({ ...draft, data: { ...(draft.data as any), b: p } })
  }

  function onUp(e: React.PointerEvent) {
    if (!pointers.current.has(e.pointerId)) return
    const wasPinch = pinch.current
    pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) pinch.current = null
    if (wasPinch) return
    panLast.current = null
    // Moving a pin: a tap sets its new spot, a drag still slides the print.
    if (moving && e.type === 'pointerup') {
      if (downAt.current && Math.hypot(e.clientX - downAt.current.x, e.clientY - downAt.current.y) < 8) movePin(toPdf(e))
      return
    }
    if (tool === 'text' && e.type === 'pointerup') { setTextAt(toPdf(e)); setTextVal(''); return }
    if ((tool === 'pole' || tool === 'terminal' || tool === 'splice') && e.type === 'pointerup') { addPin(toPdf(e), tool); return }
    if (tool === 'run' && e.type === 'pointerup') { addRunPoint(toPdf(e)); return }
    if (tool === 'teach' && teachBox) { finishTeach(teachBox); setTeachBox(null); return }
    if (!draft) return
    const d = draft.data as any
    const tiny = draft.kind === 'pen' ? d.points.length < 2 : Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1]) * zoom < 6
    if (!tiny) { const row = add(draft); setMine((m) => [...m, row]); setSelected(row.id) }
    setDraft(null)
  }

  function placeText() {
    if (textAt && textVal.trim()) {
      const row = add({ page: pageNo, color, kind: 'text', data: { at: textAt, text: textVal.trim(), size: 14 } })
      setMine((m) => [...m, row]); setSelected(row.id)
    }
    setTextAt(null)
  }

  function undo() {
    const last = mine[mine.length - 1]
    if (!last) return
    remove(last); setMine((m) => m.slice(0, -1))
  }
  function deleteSelected() {
    const r = redlines.find((x) => x.id === selected)
    if (r) {
      remove(r); setMine((m) => m.filter((x) => x.id !== r.id))
      const c = changeOf.get(r.id)
      if (c) changes.remove(c)
    }
    setSelected(null)
  }

  /* ---------------- Change log ---------------- */
  function logChange(r: Redline) {
    const existing = changeOf.get(r.id)
    const texts = reads.get(r.page)?.texts ?? []
    const suggestions = nearbyText(r, texts)
    if (existing) return setOpenChange({ c: existing, isNew: false, suggestions })
    const d = r.data as any
    setOpenChange({
      isNew: true, suggestions,
      c: { id: crypto.randomUUID(), print_id: print.id, redline_id: r.id, page: r.page, change_type: guessType(suggestions),
        item: suggestions[0] ?? null, planned: null, as_built: r.kind === 'text' ? d.text : null, comment: null,
        author: me.id, author_name: me.name, created_at: new Date().toISOString() },
    })
  }
  function openFromList(c: Change) {
    setPanel(null)
    if (c.page !== pageNo) { pendingSelect.current = c.redline_id; setPageNo(c.page) } else setSelected(c.redline_id)
    setTool('pan')
    const r = redlines.find((x) => x.id === c.redline_id)
    setOpenChange({ c, isNew: false, suggestions: r ? nearbyText(r, reads.get(c.page)?.texts ?? []) : [] })
  }
  function download(blob: Blob, name: string) {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = name; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10000)
  }
  const baseName = `${job.number}${job.name ? `_${job.name}` : ''}`.replace(/[^\w-]+/g, '_')
  async function exportExcel() {
    download(await buildChangesWorkbook(changes.rows, print), `${baseName}_as-built_changes.xlsx`)
  }
  async function exportPdf() {
    if (!original.current || !doc) throw new Error('The print is still loading.')
    const blob = await buildRedlinedPdf(original.current, doc, redlines, changes.rows, numbers, locs.rows, entries.rows,
      { jobName: job.name || 'Project', jobNumber: job.number, fileName: print.file_name, printId: print.id })
    download(blob, `${baseName}_REDLINE.pdf`)
  }

  /* ---------------- Footage: pins, runs, teaching ---------------- */

  const pageLocs = useMemo(() => locs.rows.filter((l) => l.page === pageNo), [locs.rows, pageNo])
  const pageRuns = useMemo(() => runs.rows.filter((r) => r.page === pageNo), [runs.rows, pageNo])
  const doneLocs = useMemo(() => new Set(entries.rows.map((e) => e.location_id)), [entries.rows])
  const printSizes = useMemo(() => [...new Set([...reads.values()].flatMap((r) => r.cableSizes))], [reads])
  const names = useMemo(() => locNames(locs.rows), [locs.rows])
  const pageCallouts = useMemo(() => layoutPage(pageLocs, entries.rows, drag, locs.rows), [pageLocs, entries.rows, drag])
  const snapR = 22 / zoom
  const picking = tool === 'pan' && !moving

  /* Drag a callout box to tidy the redline; a tap without moving opens the pin. */
  function startDrag(e: React.PointerEvent, l: Loc, b: CalloutBox) {
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    const off = { dx: b.x0 - l.x, dy: b.y0 - l.y }
    setDrag({ loc: l.id, key: b.key, start: toPdf(e), orig: off, off, moved: false })
  }
  function moveDrag(e: React.PointerEvent) {
    if (!drag) return
    e.stopPropagation()
    const p = toPdf(e), dx = p[0] - drag.start[0], dy = p[1] - drag.start[1]
    if (!drag.moved && Math.hypot(dx, dy) * zoom < 4) return
    setDrag({ ...drag, moved: true, off: { dx: drag.orig.dx + dx, dy: drag.orig.dy + dy } })
  }
  function endDrag(e: React.PointerEvent) {
    if (!drag) return
    e.stopPropagation()
    const l = locs.rows.find((x) => x.id === drag.loc)
    if (l && drag.moved) {
      const off = { dx: Math.round(drag.off.dx * 10) / 10, dy: Math.round(drag.off.dy * 10) / 10 }
      // Pin down where this pin's other boxes are showing now, so they stay put.
      const c: Callout = { dx: NaN, dy: NaN, ...(l.callout ?? {}) }
      const put = (key: CalloutKey, o: Offset) => { if (key === 'main') { c.dx = o.dx; c.dy = o.dy } else c[key] = o }
      for (const { loc: x, box: b } of pageCallouts) if (x.id === l.id) put(b.key, { dx: b.x0 - l.x, dy: b.y0 - l.y })
      put(drag.key, off)
      locs.save({ ...l, callout: c })
    } else if (l && e.type === 'pointerup') setOpenLoc(l.id)
    setDrag(null)
  }

  function addPin(p: Pt, kind: LocKind) {
    // A pin of the same kind here opens. A pin of another kind (a splice on a pole) gets a new pin beside it,
    // so a pole and a splice (or a terminal) can share one spot and each keep their own marks.
    const same = nearest(pageLocs.filter((l) => l.kind === kind), p[0], p[1], snapR)
    if (same) { setOpenLoc(same.id); return }
    const other = nearest(pageLocs, p[0], p[1], snapR)
    const at: Pt = other ? [other.x + 14 / zoom, other.y + 14 / zoom] : p
    const poleOf = kind === 'pole' ? null : other?.kind === 'pole' ? other : null
    const label = kind === 'pole' ? nearest(reads.get(pageNo)?.poleLabels ?? [], p[0], p[1], 30)?.text ?? null
      : kind === 'splice' && poleOf?.label ? poleOf.label : null
    const loc: Loc = { id: crypto.randomUUID(), print_id: print.id, page: pageNo, kind, label, x: at[0], y: at[1], source: 'manual', symbol_id: null }
    locs.save(loc)
    setOpenLoc(loc.id)
  }

  /** Put a pin in a new spot. Its callout boxes and the cable runs through it move along. */
  function movePin([x, y]: Pt) {
    const l = locs.rows.find((r) => r.id === moving)
    setMoving(null)
    if (!l) return
    locs.save({ ...l, x, y })
    const through = runs.rows.filter((r) => r.points.some((p) => p.loc === l.id))
    if (through.length) runs.save(through.map((r) => ({ ...r, points: r.points.map((p) => (p.loc === l.id ? { ...p, x, y } : p)) })))
  }

  function addRunPoint(p: Pt) {
    const near = nearest(pageLocs, p[0], p[1], snapR)
    const pt: RunPoint = near ? { x: near.x, y: near.y, loc: near.id } : { x: p[0], y: p[1] }
    setRunDraft((d) => [...(d ?? []), pt])
  }

  function finishRun() {
    if (!runDraft || runDraft.length < 2) return
    const spans = spanFeet(runDraft, reads.get(pageNo)?.footages ?? [])
    const planned = spans.reduce<number>((t, s) => t + (s ?? 0), 0)
    const last = [...runs.rows].reverse().find((r) => r.page === pageNo)?.cable_size
    setEditRun({ isNew: true, run: { id: crypto.randomUUID(), print_id: print.id, page: pageNo, cable_size: last ?? printSizes[0] ?? '144F', label: null, points: runDraft, spans, planned_ft: planned || null } })
    setRunDraft(null)
  }

  async function pageInk(n: number) {
    if (inkCache.current?.page === n) return inkCache.current.bmp
    const bmp = await renderInk(await doc!.getPage(n), SYMBOL_SCALE)
    inkCache.current = { page: n, bmp }
    return bmp
  }

  async function finishTeach(box: { a: Pt; b: Pt }) {
    if (Math.abs(box.b[0] - box.a[0]) * zoom < 8 || Math.abs(box.b[1] - box.a[1]) * zoom < 8) return
    const bmp = await pageInk(pageNo)
    const S = SYMBOL_SCALE
    const tpl = makeTemplate(bmp, Math.min(box.a[0], box.b[0]) * S, Math.min(box.a[1], box.b[1]) * S, Math.max(box.a[0], box.b[0]) * S, Math.max(box.a[1], box.b[1]) * S)
    if (!tpl) { alert('No symbol found in that box. Zoom in and drag a snug box around one symbol, with a little white space around it.'); return }
    setTeachTpl({ tpl, preview: templatePreview(tpl) })
  }

  function saveSymbol(name: string, kind: LocKind) {
    if (!teachTpl) return
    const sym: Symbol = { id: crypto.randomUUID(), company_id: job.company_id, name, kind, w: teachTpl.tpl.w, h: teachTpl.tpl.h, scale: SYMBOL_SCALE, mask: teachTpl.tpl.mask, preview: teachTpl.preview }
    symbols.save(sym)
    setTeachTpl(null); setTool('pan'); setPanel('read')
    findAll([...symbols.rows, sym])
  }

  async function readAllText() {
    if (!doc) return
    for (let i = 1; i <= doc.numPages; i++) {
      if (reads.has(i)) continue
      const r = await readPage(await doc.getPage(i))
      setReads((m) => new Map(m).set(i, r))
    }
  }

  async function findAll(syms: Symbol[] = symbols.rows) {
    if (!doc || find.busy || !syms.length) return
    setFind({ busy: true, progress: 'Starting…', result: null })
    const placed: Loc[] = []
    const counts: Record<string, number> = {}
    const skipped: string[] = []
    try {
      for (let i = 1; i <= doc.numPages; i++) {
        setFind((f) => ({ ...f, progress: `Looking at page ${i} of ${doc.numPages}…` }))
        await new Promise((r) => setTimeout(r, 30))
        const pg = await doc.getPage(i)
        const read = reads.get(i) ?? await readPage(pg)
        setReads((m) => new Map(m).set(i, read))
        const bmp = await pageInk(i)
        const have = [...locs.rows.filter((l) => l.page === i), ...placed.filter((l) => l.page === i)]
        for (const sym of syms) {
          const ms = findSymbol(bmp, { w: sym.w, h: sym.h, mask: sym.mask })
          if (ms.length > 250) { skipped.push(`${sym.name} (page ${i})`); continue }
          for (const m of ms) {
            const x = m.x / SYMBOL_SCALE, y = m.y / SYMBOL_SCALE
            if (nearest(have, x, y, Math.max(sym.w, sym.h) / SYMBOL_SCALE * 0.6)) continue
            if (onText(read.texts, x, y)) continue
            const label = sym.kind === 'pole' ? nearest(read.poleLabels, x, y, 30)?.text ?? null : null
            const loc: Loc = { id: crypto.randomUUID(), print_id: print.id, page: i, kind: sym.kind, label, x, y, source: 'found', symbol_id: sym.id }
            placed.push(loc); have.push(loc)
            counts[sym.kind] = (counts[sym.kind] ?? 0) + 1
          }
        }
      }
      inkCache.current = null
      if (placed.length) locs.save(placed)
      const parts = Object.entries(counts).map(([k, n]) => `${n} ${KIND_NAME[k as LocKind].toLowerCase()}${n === 1 ? '' : 's'}`)
      setFind({ busy: false, progress: null, result:
        (placed.length ? `Placed ${placed.length} new pins: ${parts.join(', ')}. Tap a pin to enter footage; remove any that are wrong.` : 'No new pins. Every match already has a pin.')
        + (skipped.length ? ` Skipped ${skipped.join(', ')}: too many matches, so that symbol is too plain. Teach it again with a snugger box.` : '') })
    } catch (e) {
      setFind({ busy: false, progress: null, result: `Stopped: ${(e as Error).message}` })
    }
  }

  const onPage = redlines.filter((r) => r.page === pageNo)
  const pages = doc?.numPages ?? print.page_count ?? 1
  const fit = () => size && stage.current && (setZoom(Math.min(stage.current.clientWidth / size.w, stage.current.clientHeight / size.h) * 0.98), (pendingScroll.current = { x: 0, y: 0 }))
  const center = () => { const el = stage.current!; return [el.clientWidth / 2, el.clientHeight / 2] as const }

  return (
    <div className="viewer">
      <div className="vbar">
        <button onClick={() => (hoursDue ? setLeaving(true) : onBack())} aria-label="Back">‹ Projects</button>
        <div className="vtitle"><b>{job.number}</b> <span className="muted">{print.file_name}</span></div>
        <div className="seg" role="tablist">
          <button className={mode === 'markup' ? 'on' : ''} onClick={() => { setMode('markup'); setTool('pan'); setRunDraft(null); setMoving(null) }}>Redline</button>
          <button className={mode === 'footage' ? 'on' : ''} onClick={() => { setMode('footage'); setTool('pan'); setSelected(null); setMoving(null) }}>Footage</button>
        </div>
        <div className="pager">
          <button disabled={pageNo <= 1} onClick={() => setPageNo(pageNo - 1)} aria-label="Previous page">◀</button>
          <span>{pageNo} / {pages}</span>
          <button disabled={pageNo >= pages} onClick={() => setPageNo(pageNo + 1)} aria-label="Next page">▶</button>
        </div>
        <div className="pager">
          <button onClick={() => zoomAt(zoom / 1.4, ...center())} aria-label="Zoom out">−</button>
          <button onClick={fit}>Fit</button>
          <button onClick={() => zoomAt(zoom * 1.4, ...center())} aria-label="Zoom in">+</button>
        </div>
        <span className={pending ? 'sync off' : 'sync'} title={pending ? `${pending} change(s) waiting to upload` : 'All changes saved'}>
          {pending ? `● ${pending} unsaved` : '● Saved'}
        </span>
      </div>

      {hoursDue && (
        <div className="hoursbar">
          <span>Hourly job: no hours yet for {dayName(hoursDue.date)}.</span>
          <a className="button" href={hoursLink(hoursDue)}>Enter hours</a>
        </div>
      )}
      {hours.overdue[0] && !openLoc && !editRun && !openChange && !teachTpl && !runDraft && !textAt && <HoursBlock day={hours.overdue[0]} />}
      {leaving && hoursDue && (
        <div className="modal">
          <div className="sheetcard">
            <div className="mhead"><b>Done for the day on {job.number}?</b></div>
            <p>This job is paid by the hour. If you're done, enter everyone's hours now.</p>
            <div className="row">
              <button onClick={() => { setLeaving(false); onBack() }}>Not done yet</button>
              <span className="grow" />
              <a className="button primary" href={hoursLink(hoursDue)}>Done, enter hours</a>
            </div>
          </div>
        </div>
      )}

      <div className="stage" ref={stage} onScroll={handleScroll}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onContextMenu={(e) => e.preventDefault()} style={{ cursor: picking ? 'grab' : 'crosshair' }}>
        {err && <p className="msg">Couldn't open print: {err}</p>}
        {!doc && !err && <p className="muted pad">Loading print…</p>}
        {size && (
          <div className="sheet" ref={inner} style={{ width: size.w * zoom, height: size.h * zoom }}>
            <canvas ref={baseCv} className="base" />
            <canvas ref={detailCv} className="detail" />
            <svg viewBox={`0 0 ${size.w} ${size.h}`} className="overlay">
              {onPage.map((r) => (
                <Shape key={r.id} r={r} selected={r.id === selected}
                  onSelect={picking && mode === 'markup' ? () => setSelected(r.id) : undefined} />
              ))}
              {draft && <Shape r={{ ...draft, id: 'draft', print_id: print.id }} />}
              {pageCallouts.map(({ loc: l, box: b }) => (
                <g key={`${l.id}:${b.key}`} className="callout" style={{ cursor: picking ? 'move' : undefined }}
                  onPointerDown={picking ? (e) => startDrag(e, l, b) : undefined}
                  onPointerMove={picking ? moveDrag : undefined} onPointerUp={picking ? endDrag : undefined} onPointerCancel={picking ? endDrag : undefined}>
                  <polyline points={b.leader.map((p) => p.join(',')).join(' ')} fill="none" stroke={CALLOUT.leader} strokeWidth={CALLOUT.leaderW} />
                  <polyline points={b.arrow.map((p) => p.join(',')).join(' ')} fill="none" stroke={CALLOUT.leader} strokeWidth={CALLOUT.leaderW} />
                  <rect x={b.x0} y={b.y0} width={b.x1 - b.x0} height={b.y1 - b.y0} fill={CALLOUT.fill} />
                  {b.lines.map((t, i) => (
                    <text key={i} x={b.x0 + CALLOUT.pad + 1} y={b.y0 + CALLOUT.pad + CALLOUT.line * i + CALLOUT.font * 0.9} fontSize={CALLOUT.font}
                      fontFamily="Helvetica, Arial, sans-serif" fill={CALLOUT.text}>{t}</text>
                  ))}
                </g>
              ))}
              {mode === 'markup' && onPage.map((r) => {
                const c = changeOf.get(r.id)
                if (!c) return null
                const b = bbox(r), rr = clamp(9 / zoom, 5, 14)
                return (
                  <g key={`n${r.id}`} style={{ cursor: 'pointer' }} onPointerDown={(e) => { e.stopPropagation(); setSelected(r.id); logChange(r) }}>
                    <circle cx={b.x1 + rr * 0.6} cy={b.y0 - rr * 0.6} r={rr} fill="#c00000" stroke="#fff" strokeWidth={rr / 6} />
                    <text x={b.x1 + rr * 0.6} y={b.y0 - rr * 0.6} fill="#fff" fontSize={rr * 1.1} fontWeight="bold" textAnchor="middle" dominantBaseline="central">{numbers.get(c.id)}</text>
                  </g>
                )
              })}
              {mode === 'footage' && (() => {
                const pr = clamp(9 / zoom, 3, 12), sw = clamp(2 / zoom, 0.8, 3), fs = clamp(11 / zoom, 6, 16)
                const tappable = picking || tool === 'pole' || tool === 'terminal' || tool === 'splice'
                return (
                  <g>
                    {pageRuns.map((r) => {
                      const c = sizeColor(r.cable_size, printSizes)
                      const pts = r.points.map((p) => `${p.x},${p.y}`).join(' ')
                      let li = 0, ll = -1
                      r.points.slice(1).forEach((p, i) => { const L = Math.hypot(p.x - r.points[i].x, p.y - r.points[i].y); if (L > ll) { ll = L; li = i } })
                      const a = r.points[li], b = r.points[li + 1]
                      return (
                        <g key={r.id}>
                          <polyline points={pts} fill="none" stroke={c} strokeWidth={sw * 3} strokeOpacity={0.45} strokeLinejoin="round" strokeLinecap="round" />
                          {picking && <polyline points={pts} fill="none" stroke="#000" strokeOpacity={0} strokeWidth={16 / zoom} style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                            onPointerDown={(e) => { e.stopPropagation(); setEditRun({ run: r, isNew: false }) }} />}
                          <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - pr} fill={c} fontSize={fs} fontWeight="bold" textAnchor="middle" stroke="#fff" strokeWidth={fs / 5} paintOrder="stroke">
                            {r.cable_size}{r.planned_ft ? ` · ${r.planned_ft}'` : ''}
                          </text>
                        </g>
                      )
                    })}
                    {runDraft && (
                      <g>
                        <polyline points={runDraft.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#0050e0" strokeWidth={sw * 2} strokeDasharray={`${6 / zoom} ${4 / zoom}`} />
                        {runDraft.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={pr * 0.6} fill="#0050e0" />)}
                      </g>
                    )}
                    {pageLocs.map((l) => {
                      const done = doneLocs.has(l.id)
                      const fill = done ? '#00a000' : '#ff8c00', c = { fill, fillOpacity: 0.35, stroke: fill, strokeWidth: sw * 1.5 }
                      return (
                        <g key={l.id} style={{ cursor: tappable ? 'pointer' : undefined }}
                          onPointerDown={tappable ? (e) => {
                            e.stopPropagation()
                            // With a pin tool, tapping a pin of another kind adds this kind at the same spot.
                            if (tool === 'pole' || tool === 'terminal' || tool === 'splice') addPin([l.x, l.y], tool)
                            else setOpenLoc(l.id)
                          } : undefined}>
                          {l.kind === 'terminal' ? <rect x={l.x - pr} y={l.y - pr * 0.75} width={pr * 2} height={pr * 1.5} {...c} />
                            : l.kind === 'splice' ? <polygon points={`${l.x},${l.y - pr} ${l.x + pr},${l.y} ${l.x},${l.y + pr} ${l.x - pr},${l.y}`} {...c} />
                            : <circle cx={l.x} cy={l.y} r={pr} {...c} />}
                          {tappable && <circle cx={l.x} cy={l.y} r={Math.max(pr, 18 / zoom)} fill="#000" fillOpacity={0} />}
                          {zoom > 1.4 && <text x={l.x + pr * 1.3} y={l.y - pr * 0.9} fontSize={fs * 0.85} fill={fill} fontWeight="bold" stroke="#fff" strokeWidth={fs / 5} paintOrder="stroke">{names.get(l.id)}</text>}
                        </g>
                      )
                    })}
                    {teachBox && (
                      <rect x={Math.min(teachBox.a[0], teachBox.b[0])} y={Math.min(teachBox.a[1], teachBox.b[1])}
                        width={Math.abs(teachBox.b[0] - teachBox.a[0])} height={Math.abs(teachBox.b[1] - teachBox.a[1])}
                        fill="#0050e0" fillOpacity={0.1} stroke="#0050e0" strokeWidth={sw} strokeDasharray={`${4 / zoom} ${3 / zoom}`} />
                    )}
                  </g>
                )
              })()}
            </svg>
            {textAt && (
              <form className="textbox" style={{ left: textAt[0] * zoom, top: textAt[1] * zoom - 20 }}
                onSubmit={(e) => { e.preventDefault(); placeText() }} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
                <input autoFocus value={textVal} onChange={(e) => setTextVal(e.target.value)} placeholder="Type note"
                  onKeyDown={(e) => e.key === 'Escape' && setTextAt(null)} style={{ color }} />
                <button className="primary">Add</button>
                <button type="button" onClick={() => setTextAt(null)}>✕</button>
              </form>
            )}
          </div>
        )}
      </div>

      {moving ? (
      <div className="tools">
        <span className="hint">Tap the new spot for <b>{names.get(moving) ?? 'the pin'}</b></span>
        <button onClick={() => setMoving(null)}>Cancel</button>
      </div>
      ) : mode === 'footage' ? (
      <div className="tools">
        {FOOTAGE_TOOLS.map((t) => (
          <button key={t.id} className={tool === t.id ? 'tool on' : 'tool'} onClick={() => { setTool(t.id); if (t.id !== 'run') setRunDraft(null) }} title={t.label} aria-label={t.label}>
            <span>{t.icon}</span><small>{t.label.split(' ')[0]}</small>
          </button>
        ))}
        <span className="sep" />
        {tool === 'run' && (runDraft?.length ? (
          <>
            <button className="tool on" onClick={finishRun} disabled={runDraft.length < 2}><span>✓</span><small>Finish ({runDraft.length})</small></button>
            <button className="tool" onClick={() => setRunDraft(runDraft.length > 1 ? runDraft.slice(0, -1) : null)}><span>↶</span><small>Back</small></button>
          </>
        ) : <span className="hint">Tap each pole along the cable, then Finish</span>)}
        {tool === 'teach' && <span className="hint">Drag a box around one symbol</span>}
        {(tool === 'pole' || tool === 'terminal' || tool === 'splice') && <span className="hint">Tap the print to add a pin</span>}
        <button className="tool" onClick={() => { setPanel('read'); readAllText() }}><span>🔎</span><small>Read print</small></button>
        {admin && <button className="tool" onClick={() => setPanel('report')}><span>📊</span><small>Report</small></button>}
      </div>
      ) : (
      <div className="tools">
        {TOOLS.map((t) => (
          <button key={t.id} className={tool === t.id ? 'tool on' : 'tool'} onClick={() => { setTool(t.id); setSelected(null) }} title={t.label} aria-label={t.label}>
            <span>{t.icon}</span><small>{t.label.split(' ')[0]}</small>
          </button>
        ))}
        <span className="sep" />
        {COLORS.map((c) => (
          <button key={c} className={color === c ? 'swatch on' : 'swatch'} style={{ background: c }} onClick={() => setColor(c)} aria-label={`Color ${c}`} />
        ))}
        <span className="sep" />
        <button className="tool" onClick={undo} disabled={!mine.length} title="Undo my last markup"><span>↶</span><small>Undo</small></button>
        {selected && (() => {
          const r = redlines.find((x) => x.id === selected)
          const c = r && changeOf.get(r.id)
          return r && <button className="tool on" onClick={() => logChange(r)}><span>📝</span><small>{c ? `Change #${numbers.get(c.id)}` : 'Log change'}</small></button>
        })()}
        {selected && <button className="tool danger" onClick={deleteSelected}><span>🗑</span><small>Delete</small></button>}
        <span className="sep" />
        <button className="tool" onClick={() => setPanel('changes')}><span>📋</span><small>Changes{changes.rows.length ? ` (${changes.rows.length})` : ''}</small></button>
      </div>
      )}

      {openLoc && (() => {
        const l = locs.rows.find((x) => x.id === openLoc)
        if (!l) return null
        const terms: TermInfo[] = locs.rows.filter((t) => t.kind === 'terminal' && !t.deleted)
          .map((t) => {
            const end = tailEnd(entries.rows, t.id)
            return { loc: t, name: names.get(t.id) ?? t.label ?? 'Terminal', start: tailStart(entries.rows, t.id), end, at: tailSplice(t, locs.rows, end) }
          })
        if (l.kind === 'terminal') {
          const me_ = terms.find((t) => t.loc.id === l.id)
          return (
            <TerminalDialog key={l.id} loc={l} name={names.get(l.id) ?? ''} entries={entries.rows.filter((e) => e.location_id === l.id)}
              splices={locs.rows.filter((x) => x.kind === 'splice' && !x.deleted)} names={names} start={me_?.start ?? null} end={me_?.end ?? null}
              me={me} crewName={crewName} onSaveLoc={(x) => locs.save(x)} onDeleteLoc={() => locs.remove(l)} onSaveEntries={(es) => entries.save(es)}
              onDeleteEntry={(e) => entries.remove(e)} onMove={() => { setTool('pan'); setMoving(l.id) }} onClose={() => setOpenLoc(null)} />
          )
        }
        // Cables named at poles and splices on this print, the most recently marked first.
        const byKey = new Map<string, Entry>()
        for (const e of entries.rows) if (e.cable_key && !e.deleted && (!byKey.has(e.cable_key) || (e.work_date + (e.created_at ?? '')) > (byKey.get(e.cable_key)!.work_date + (byKey.get(e.cable_key)!.created_at ?? '')))) byKey.set(e.cable_key, e)
        const cables: CableInfo[] = [...byKey.entries()]
          .sort((a, b) => (b[1].work_date + (b[1].created_at ?? '')).localeCompare(a[1].work_date + (a[1].created_at ?? '')))
          .map(([key, e]) => ({ key, size: e.cable_size ?? '', label: /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(key) ? `${e.cable_size ?? 'Cable'} at ${names.get(e.location_id ?? '') ?? 'a splice'}` : key }))
        return (
          <PinDialog terminals={terms} cables={cables} key={l.id} loc={l} name={names.get(l.id) ?? ''} runs={runs.rows.filter((r) => r.page === l.page && r.points.some((p) => p.loc === l.id))}
            names={names} entries={entries.rows.filter((e) => e.location_id === l.id)} allEntries={entries.rows} readingAt={(id, run) => lastReading(entries.rows, id, run)} sizes={printSizes} me={me} crewName={crewName}
            onSaveLoc={(x) => locs.save(x)} onDeleteLoc={() => locs.remove(l)} onSaveEntries={(es) => entries.save(es)}
            onDeleteEntry={(e) => entries.remove(e)} onMove={() => { setTool('pan'); setMoving(l.id) }} onClose={() => setOpenLoc(null)} />
        )
      })()}
      {editRun && (() => {
        const run = editRun.isNew ? editRun.run : runs.rows.find((r) => r.id === editRun.run.id)
        return run && ( // gone if someone else just deleted it
          <RunDialog key={run.id} run={run} isNew={editRun.isNew} sizes={printSizes}
            onSave={(r) => runs.save(r)} onDelete={() => { if (!editRun.isNew) runs.remove(run) }} onClose={() => setEditRun(null)} />
        )
      })()}
      {teachTpl && <TeachDialog preview={teachTpl.preview} onSave={saveSymbol} onClose={() => setTeachTpl(null)} />}
      {panel === 'read' && (
        <ReadPanel symbols={symbols.rows} reads={reads} pages={pages} busy={find.busy} progress={find.progress} result={find.result}
          onFind={() => findAll()} onDeleteSymbol={(sy) => symbols.remove(sy)} onTeach={() => { setPanel(null); setTool('teach') }}
          onClose={() => { setPanel(null); setFind((f) => ({ ...f, result: null })) }} />
      )}
      {panel === 'report' && admin && <Report job={job} onClose={() => setPanel(null)} />}
      {panel === 'changes' && (
        <ChangesPanel canExport={admin} changes={changes.rows} numbers={numbers} onOpen={openFromList} onExcel={exportExcel} onPdf={exportPdf} onClose={() => setPanel(null)} />
      )}
      {openChange && (() => {
        const change = openChange.isNew ? openChange.c : changes.rows.find((c) => c.id === openChange.c.id)
        return change && (
        <ChangeDialog key={change.id} change={change} num={openChange.isNew ? null : numbers.get(openChange.c.id) ?? null}
          suggestions={openChange.suggestions} onSave={(c) => changes.save(c)}
          onDelete={openChange.isNew ? null : () => changes.remove(change)} onClose={() => setOpenChange(null)} />
        )
      })()}
    </div>
  )
}
