import type { Pt, Redline } from './types'

export const STROKE = 2.5 // PDF points

export function rectOf(a: Pt, b: Pt) {
  return { x0: Math.min(a[0], b[0]), y0: Math.min(a[1], b[1]), x1: Math.max(a[0], b[0]), y1: Math.max(a[1], b[1]) }
}

/** Revision-cloud path around a rectangle (y-down coordinates, outward scallops). */
export function cloudPath(a: Pt, b: Pt, r = 9): string {
  const { x0, y0, x1, y1 } = rectOf(a, b)
  const corners: Pt[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
  let d = `M${x0},${y0}`
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = corners[i], [bx, by] = corners[i + 1]
    const len = Math.hypot(bx - ax, by - ay)
    const n = Math.max(1, Math.round(len / (r * 1.6)))
    for (let k = 1; k <= n; k++) {
      const x = ax + ((bx - ax) * k) / n, y = ay + ((by - ay) * k) / n
      const rr = len / n / 1.6
      d += ` A${rr.toFixed(2)},${rr.toFixed(2)} 0 0 1 ${x.toFixed(2)},${y.toFixed(2)}`
    }
  }
  return d
}

export function arrowHead(a: Pt, b: Pt, size = 12): Pt[] {
  const ang = Math.atan2(b[1] - a[1], b[0] - a[0])
  const s = 0.45
  return [b, [b[0] - size * Math.cos(ang - s), b[1] - size * Math.sin(ang - s)], [b[0] - size * Math.cos(ang + s), b[1] - size * Math.sin(ang + s)]]
}

export function penPath(points: Pt[]): string {
  if (!points.length) return ''
  return 'M' + points.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' L')
}

/** Rough bounding box, used for hit testing and spreadsheet "location". */
export function bbox(r: Redline) {
  const d = r.data as any
  if ('points' in d) {
    const xs = d.points.map((p: Pt) => p[0]), ys = d.points.map((p: Pt) => p[1])
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
  }
  if ('at' in d) return { x0: d.at[0], y0: d.at[1] - d.size, x1: d.at[0] + d.text.length * d.size * 0.6, y1: d.at[1] }
  return rectOf(d.a, d.b)
}
