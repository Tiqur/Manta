import { useId, useState } from 'react'

export function Geometry() {
  const [angle, rotate] = useState(18)
  const rad = (angle * Math.PI) / 180
  const x = Math.cos(rad),
    y = Math.sin(rad)
  const id = useId()
  const colors = ['#e6e6e6', '#88bbed']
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
            stroke={i === 3 ? '#585858' : '#303030'}
            d={`M${(i - 3) * 32} -100 v200 M-117 ${(i - 3) * 32} h234`}
          />
        ))}
        <ellipse
          rx="96"
          ry="32"
          transform="rotate(-45)"
          stroke={colors[1]}
          strokeOpacity=".48"
          strokeDasharray="3 4"
          fill="none"
        />
        <circle r="32" fill={colors[0]} fillOpacity=".045" stroke={colors[0]} strokeOpacity=".55" />
        {[
          [2 * x + y, x + 2 * y],
          [x, y],
        ].map(([a, b], i) => (
          <line
            key={i}
            x2={32 * a}
            y2={-32 * b}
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
        </div>
        <p>Drag to rotate. Can you also find a direction where the length stays the same?</p>
      </div>
    </div>
  )
}
