import { useEffect, useRef, useState } from 'react'
import type { PageMark } from '../shared/chat.ts'
import { tintDarkCanvas, useDarkPages } from './Courses.tsx'

export type NotebookVersion = { fileId: string; label: string }
export type RectAction = 'explain' | 'check' | 'scratch'

const MARK_COLORS: Record<PageMark['kind'], string> = {
  correction: '#e05a4e',
  hint: '#e0b341',
  key: '#3f9e6e',
}

export function Notebook({
  fileId,
  title,
  marks,
  versions,
  onVersion,
  onClose,
  onRectAction,
}: {
  fileId: string
  title: string
  marks: PageMark[]
  versions?: NotebookVersion[]
  onVersion?: (fileId: string) => void
  onClose: () => void
  onRectAction: (action: RectAction, box: [number, number, number, number]) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const dark = useDarkPages()
  const [scale, setScale] = useState(1)
  const [showMarks, setShowMarks] = useState(true)
  const [highlight, setHighlight] = useState(-1)
  const [pendingBox, setPendingBox] = useState<[number, number, number, number] | null>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const [dragBox, setDragBox] = useState<[number, number, number, number] | null>(null)
  const [imgTick, setImgTick] = useState(0)

  useEffect(() => {
    let revoke = ''
    let cancelled = false
    void (async () => {
      const res = await fetch(`/api/files/${fileId}/original`, {
        headers: { 'x-manta': '1' },
      })
      if (!res.ok) throw Error()
      revoke = URL.createObjectURL(await res.blob())
      const img = new Image()
      img.src = revoke
      await img.decode()
      if (cancelled) return
      imgRef.current = img
      setImgTick((t) => t + 1)
    })().catch(() => {})
    return () => {
      cancelled = true
      if (revoke) URL.revokeObjectURL(revoke)
    }
  }, [fileId])

  useEffect(() => {
    const img = imgRef.current
    const c = canvas.current
    if (!img || !c) return
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const ctx = c.getContext('2d')
    if (!ctx) return
    ctx.drawImage(img, 0, 0)
    if (dark) tintDarkCanvas(c)
    if (showMarks)
      marks.forEach((m, i) => {
        const [l, t, r, b] = m.box
        const x = l * c.width
        const y = t * c.height
        const w = (r - l) * c.width
        const h = (b - t) * c.height
        const color = MARK_COLORS[m.kind]
        ctx.save()
        ctx.fillStyle = color + (i === highlight ? '55' : '30')
        ctx.fillRect(x, y, w, h)
        ctx.strokeStyle = color
        ctx.lineWidth = Math.max(2, c.width / 400) * (i === highlight ? 1.8 : 1)
        ctx.strokeRect(x, y, w, h)
        ctx.fillStyle = color
        const size = Math.max(24, c.width / 36)
        ctx.fillRect(x, y - size, size, size)
        ctx.fillStyle = '#111'
        ctx.font = `700 ${size * 0.62}px sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(String(i + 1), x + size / 2, y - size / 2)
        ctx.restore()
      })
  }, [imgTick, marks, dark, showMarks, highlight, fileId])

  const fractionFromEvent = (e: React.PointerEvent) => {
    const rect = canvas.current?.getBoundingClientRect()
    if (!rect) return null
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div className="row between" style={{ padding: '10px 14px', gap: 10, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 14 }}>{title}</strong>
        <span className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {versions && versions.length > 1 && (
            <select
              aria-label="Page version"
              value={fileId}
              onChange={(e) => onVersion?.(e.target.value)}
            >
              {versions.map((v) => (
                <option key={v.fileId} value={v.fileId}>
                  {v.label}
                </option>
              ))}
            </select>
          )}
          <button type="button" onClick={() => setScale((s) => Math.max(0.5, s - 0.25))}>
            −
          </button>
          <span className="mono" style={{ fontSize: 12 }}>
            {Math.round(scale * 100)}%
          </span>
          <button type="button" onClick={() => setScale((s) => Math.min(3, s + 0.25))}>
            +
          </button>
          <button type="button" onClick={() => setScale(1)}>
            Fit
          </button>
          <label className="row" style={{ alignItems: 'center', gap: 4, fontSize: 12 }}>
            <input
              type="checkbox"
              checked={showMarks}
              onChange={(e) => setShowMarks(e.target.checked)}
            />
            Annotations
          </label>
          <button type="button" onClick={onClose} aria-label="Close notebook page">
            ×
          </button>
        </span>
      </div>
      <div
        ref={wrap}
        style={{ flex: 1, overflow: 'auto', minHeight: 0, padding: 14 }}
        onPointerDown={(e) => {
          const p = fractionFromEvent(e)
          if (p) drag.current = p
        }}
        onPointerMove={(e) => {
          if (!drag.current) return
          const p = fractionFromEvent(e)
          if (!p) return
          setDragBox([
            Math.min(drag.current.x, p.x),
            Math.min(drag.current.y, p.y),
            Math.max(drag.current.x, p.x),
            Math.max(drag.current.y, p.y),
          ])
        }}
        onPointerUp={() => {
          if (dragBox && dragBox[2] - dragBox[0] > 0.02 && dragBox[3] - dragBox[1] > 0.02)
            setPendingBox(dragBox)
          drag.current = null
          setDragBox(null)
        }}
      >
        <div style={{ position: 'relative', width: `${scale * 100}%`, lineHeight: 0 }}>
          <canvas
            ref={canvas}
            aria-label="Notebook page"
            style={{ width: '100%', height: 'auto', touchAction: 'none', cursor: 'crosshair' }}
          />
          {dragBox && (
            <div
              style={{
                position: 'absolute',
                left: `${dragBox[0] * 100}%`,
                top: `${dragBox[1] * 100}%`,
                width: `${(dragBox[2] - dragBox[0]) * 100}%`,
                height: `${(dragBox[3] - dragBox[1]) * 100}%`,
                border: '2px solid var(--accent)',
                background: 'rgba(128,128,128,0.25)',
                pointerEvents: 'none',
              }}
            />
          )}
        </div>
        {pendingBox && (
          <div className="row" style={{ gap: 8, marginTop: 8, lineHeight: 1.4 }}>
            <span style={{ fontSize: 12 }}>Selected region:</span>
            {(['explain', 'check', 'scratch'] as RectAction[]).map((a) => (
              <button
                key={a}
                type="button"
                onClick={() => {
                  onRectAction(a, pendingBox)
                  setPendingBox(null)
                }}
              >
                {a[0].toUpperCase() + a.slice(1)}
              </button>
            ))}
            <button type="button" onClick={() => setPendingBox(null)}>
              Clear
            </button>
          </div>
        )}
      </div>
      {showMarks && marks.length > 0 && (
        <div style={{ padding: '8px 14px', borderTop: '1px solid var(--line)' }}>
          {marks.map((m, i) => (
            <button
              key={i}
              type="button"
              onMouseEnter={() => setHighlight(i)}
              onMouseLeave={() => setHighlight(-1)}
              onFocus={() => setHighlight(i)}
              onBlur={() => setHighlight(-1)}
              onClick={() => setHighlight(i)}
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'left',
                fontSize: 12,
                padding: '3px 6px',
                color: MARK_COLORS[m.kind],
              }}
            >
              #{i + 1} {m.kind} — {m.text}
            </button>
          ))}
        </div>
      )}
      <p style={{ margin: 0, padding: '6px 14px', fontSize: 11, color: 'var(--muted)' }}>
        Drag on the page to select a region, then Explain / Check / Scratch.
      </p>
    </div>
  )
}
