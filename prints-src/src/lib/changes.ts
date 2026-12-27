import type { Change, Redline } from './types'
import { bbox } from './shapes'
import type { TextHit } from './printread'

/** Change numbers (#1, #2 …) in the order they were logged, so the PDF tags match spreadsheet rows. */
export function changeNumbers(changes: Change[]): Map<string, number> {
  const s = [...changes].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id))
  return new Map(s.map((c, i) => [c.id, i + 1]))
}

/** Print text under or near a markup, best first: handy defaults for the "Item" box. */
export function nearbyText(r: Redline, texts: TextHit[], pad = 24): string[] {
  const b = bbox(r)
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2
  const hits = texts
    .filter((t) => t.text.trim().length > 1 && t.x >= b.x0 - pad && t.x <= b.x1 + pad && t.y >= b.y0 - pad && t.y <= b.y1 + pad)
    .sort((a, z) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(z.x - cx, z.y - cy))
  return [...new Set(hits.map((t) => t.text.trim()))].slice(0, 6)
}

export function guessType(texts: string[]): Change['change_type'] {
  const s = texts.join(' ').toUpperCase()
  if (/\bTERM\b|\bTRM\b/.test(s)) return 'terminal'
  if (/SPLICE/.test(s)) return 'splice'
  if (/\d+\s*['’′]/.test(s)) return 'footage'
  if (/^P\.|\bP\.\s?\d/.test(s)) return 'pole'
  if (/\d+\s?F\b/.test(s)) return 'cable'
  return 'note'
}
