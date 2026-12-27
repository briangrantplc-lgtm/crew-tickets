import type { Redline } from '../lib/types'
import { STROKE, arrowHead, cloudPath, penPath } from '../lib/shapes'

function draw(r: Redline, sw: number, color: string) {
  const d = r.data as any
  const c = { stroke: color, strokeWidth: sw, fill: 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  switch (r.kind) {
    case 'pen': return <path d={penPath(d.points)} {...c} />
    case 'line': case 'strike': return <line x1={d.a[0]} y1={d.a[1]} x2={d.b[0]} y2={d.b[1]} {...c} />
    case 'arrow': return <g><line x1={d.a[0]} y1={d.a[1]} x2={d.b[0]} y2={d.b[1]} {...c} />
      <polygon points={arrowHead(d.a, d.b).map((p) => p.join(',')).join(' ')} fill={color} stroke={color} strokeWidth={sw - STROKE} /></g>
    case 'cloud': return <path d={cloudPath(d.a, d.b)} {...c} />
    case 'text': return <text x={d.at[0]} y={d.at[1]} fill={color} fontSize={d.size} fontFamily="Arial, sans-serif"
      fontWeight="bold" stroke={sw > STROKE * 2 ? color : 'none'} strokeWidth={sw - STROKE * 2 > 0 ? sw : 0} style={{ whiteSpace: 'pre' }}>{d.text}</text>
  }
}

export default function Shape({ r, selected, onSelect }: { r: Redline; selected?: boolean; onSelect?: () => void }) {
  const sw = r.kind === 'strike' ? STROKE * 1.6 : STROKE
  return (
    <g>
      {selected && <g opacity={0.3}>{draw(r, sw + 8, '#1e90ff')}</g>}
      {draw(r, sw, r.color)}
      {onSelect && (
        <g opacity={0} style={{ cursor: 'pointer', pointerEvents: 'all' }}
          onPointerDown={(e) => { e.stopPropagation(); onSelect() }}>{draw(r, 16, '#000')}</g>
      )}
    </g>
  )
}
