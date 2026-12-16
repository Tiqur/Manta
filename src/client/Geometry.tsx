import { useId, useState } from 'react'
import type { EigenVisual, VisualSpec } from '../shared/chat.ts'
import { OpenUIView } from './openui.tsx'

const round = (n: number) => Math.round(n * 100) / 100

export function Visual({ spec, onAsk }: { spec: VisualSpec; onAsk?: (summary: string) => void }) {
  return spec.kind === 'openui' ? <OpenUIView spec={spec} onAsk={onAsk} /> : <EigenWidget spec={spec} onAsk={onAsk} />
}

export function VisualSkeleton({ label }: { label: string }) {
  return <div className="visualSkeleton" role="status"><span>{label}…</span><i /><i /></div>
}

function EigenWidget({ spec, onAsk }: { spec: EigenVisual; onAsk?: (summary: string) => void }) {
  const [angle, rotate] = useState(spec.angleDeg)
  const rad = (angle * Math.PI) / 180
  const x = Math.cos(rad),
    y = Math.sin(rad)
  const [a, b, c, d] = spec.matrix
  const avx = a * x + b * y,
    avy = c * x + d * y
  const cross = x * avy - y * avx
  const dot = x * avx + y * avy
  const parallel = Math.abs(cross) < 1e-6 && dot > 0
  const id = useId()
  const colors = ['var(--text)', 'var(--study-rail)']
  return (
    <div className="geometry">
      <svg
        viewBox="-130 -108 260 216"
        aria-label="Unit vector and matrix-transformed vector"
        role="img"
      >
        <defs>
          {colors.map((fill, i) => (
            <marker
              key={i}
              id={id + i}
              markerWidth="5"
              markerHeight="5"
              refX="4.5"
              refY="2.5"
              orient="auto"
            >
              <path d="M0 0L5 2.5L0 5Z" fill={fill} />
            </marker>
          ))}
        </defs>
        {Array.from({ length: 7 }, (_, i) => (
          <path
            key={i}
            stroke={i === 3 ? 'var(--edge)' : 'var(--line)'}
            d={`M${(i - 3) * 32} -100 v200 M-117 ${(i - 3) * 32} h234`}
          />
        ))}
        <circle r="32" fill={colors[0]} fillOpacity=".045" stroke={colors[0]} strokeOpacity=".55" />
        {[
          [avx, avy],
          [x, y],
        ].map(([u, v], i) => (
          <line
            key={i}
            x2={32 * u}
            y2={-32 * v}
            stroke={colors[1 - i]}
            strokeWidth="2"
            markerEnd={`url(#${id}${1 - i})`}
          />
        ))}
      </svg>
      <div className="controls">
        <span className="mono">θ = {angle}°</span>
        <input
          type="range"
          min="0"
          max="180"
          aria-label="Vector angle"
          value={angle}
          onChange={(e) => rotate(+e.target.value)}
        />
        <div className="row">
          <span style={{ color: colors[0] }}>● v</span>
          <span style={{ color: colors[1] }}>● Av</span>
          <span className="mono">
            ({round(x)}, {round(y)}) → ({round(avx)}, {round(avy)})
          </span>
        </div>
        {parallel && <p className="mono">Av ∥ v (Av ≈ {round(dot)}v)</p>}
        {spec.question && <p>{spec.question}</p>}
        <div className="row">
          <button type="button" onClick={() => rotate(spec.angleDeg)}>
            Reset
          </button>
          {onAsk && (
            <button
              type="button"
              onClick={() =>
                onAsk(
                  parallel
                    ? `[visual: θ=${angle}°, Av is parallel to v, Av ≈ ${round(dot)}v]`
                    : `[visual: θ=${angle}°, v=(${round(x)}, ${round(y)}), Av=(${round(avx)}, ${round(avy)})]`,
                )
              }
            >
              Ask about these values
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export function Geometry() {
  return (
    <Visual
      spec={{
        version: 1,
        kind: 'eigen',
        matrix: [2, 1, 1, 2],
        angleDeg: 18,
        question: 'Drag to rotate. Can you also find a direction where the length stays the same?',
      }}
    />
  )
}
