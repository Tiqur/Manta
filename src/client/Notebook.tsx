import { useEffect, useRef, useState } from 'react'
import { Download, X } from 'lucide-react'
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
  const stage = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const dark = useDarkPages()
  const [image, setImage] = useState<{ url: string; width: number; height: number } | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [stageBox, setStageBox] = useState({ width: 0, height: 0 })
  const [fitMode, setFitMode] = useState(true)
  const [manualScale, setManualScale] = useState(1)
  const [showMarks, setShowMarks] = useState(true)
  const [highlight, setHighlight] = useState(-1)
  const [pendingBox, setPendingBox] = useState<[number, number, number, number] | null>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const [dragBox, setDragBox] = useState<[number, number, number, number] | null>(null)

  useEffect(() => {
    let cancelled = false
    let revoke = ''
    imgRef.current = null
    setImage(null)
    setStatus('loading')
    setFitMode(true)
    setManualScale(1)
    setHighlight(-1)
    setPendingBox(null)
    setDragBox(null)
    drag.current = null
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
      setImage({ url: revoke, width: img.naturalWidth, height: img.naturalHeight })
      setStatus('ready')
    })().catch(() => {
      if (!cancelled) setStatus('error')
    })
    return () => {
      cancelled = true
      if (revoke) URL.revokeObjectURL(revoke)
    }
  }, [fileId])

  useEffect(() => {
    const el = stage.current
    if (!el) return
    function measure() {
      const current = stage.current
      if (!current) return
      const style = getComputedStyle(current)
      const width =
        current.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const height =
        current.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
      setStageBox((previous) =>
        previous.width === width && previous.height === height
          ? previous
          : { width: Math.max(0, width), height: Math.max(0, height) },
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    closeButton.current?.focus()
  }, [])

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])

  useEffect(() => {
    const img = imgRef.current
    const c = canvas.current
    if (!img || !c || !image) return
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
  }, [image, marks, dark, showMarks, highlight, fileId])

  const fallbackWidth = Math.max(1, window.innerWidth - 60)
  const fallbackHeight = Math.max(1, window.innerHeight - 120)
  const viewWidth = stageBox.width || fallbackWidth
  const viewHeight = stageBox.height || fallbackHeight
  const fitScale =
    image && image.width > 0 && image.height > 0
      ? Math.min(1, viewWidth / image.width, viewHeight / image.height)
      : 1
  const scale = fitMode ? fitScale : manualScale
  const displayWidth = image ? Math.max(1, Math.round(image.width * scale)) : 0
  const displayHeight = image ? Math.max(1, Math.round(image.height * scale)) : 0

  function zoomBy(factor: number) {
    setFitMode(false)
    setManualScale(Math.max(0.1, Math.min(4, Math.round(scale * factor * 100) / 100)))
  }

  const fractionFromEvent = (e: React.PointerEvent) => {
    const rect = wrap.current?.getBoundingClientRect()
    if (!rect || !rect.width || !rect.height) return null
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    }
  }

  return (
    <div
      className="notebookViewer"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <header className="notebookViewerHeader">
        <div className="notebookViewerTitle">
          <strong>{title}</strong>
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
        </div>
        <div className="notebookViewerControls">
          <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoomBy(0.8)}>
            −
          </button>
          <span className="notebookZoomValue mono">{Math.round(scale * 100)}%</span>
          <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoomBy(1.25)}>
            +
          </button>
          <button
            type="button"
            aria-pressed={fitMode}
            title="Fit to screen"
            onClick={() => setFitMode(true)}
          >
            Fit
          </button>
          <label className="notebookViewerToggle" title="Show annotations">
            <input
              type="checkbox"
              checked={showMarks}
              onChange={(e) => setShowMarks(e.target.checked)}
            />
            Annotations
          </label>
          {image && (
            <a
              className="notebookViewerButton"
              href={image.url}
              download={title}
              aria-label={`Download ${title}`}
              title="Download"
            >
              <Download size={15} aria-hidden />
            </a>
          )}
          <button
            ref={closeButton}
            type="button"
            className="notebookViewerClose"
            onClick={onClose}
            aria-label="Close notebook page"
            title="Close (Esc)"
          >
            <X size={16} aria-hidden />
          </button>
        </div>
      </header>
      <div
        ref={stage}
        className="notebookViewerStage"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose()
        }}
      >
        {status === 'loading' && (
          <div className="notebookViewerSkeleton" role="status" aria-label="Loading page" />
        )}
        {status === 'error' && <p className="notebookViewerError">Page preview unavailable.</p>}
        {status === 'ready' && image && (
          <div
            ref={wrap}
            className="notebookCanvasWrap"
            style={{ width: displayWidth, height: displayHeight }}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              const p = fractionFromEvent(e)
              if (!p) return
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = p
              setDragBox(null)
            }}
            onPointerMove={(e) => {
              if (!drag.current) return
              const p = fractionFromEvent(e)
              if (!p) return
              const box: [number, number, number, number] = [
                Math.min(drag.current.x, p.x),
                Math.min(drag.current.y, p.y),
                Math.max(drag.current.x, p.x),
                Math.max(drag.current.y, p.y),
              ]
              setDragBox(box)
            }}
            onPointerUp={() => {
              if (dragBox && dragBox[2] - dragBox[0] > 0.02 && dragBox[3] - dragBox[1] > 0.02)
                setPendingBox(dragBox)
              drag.current = null
              setDragBox(null)
            }}
            onPointerCancel={() => {
              drag.current = null
              setDragBox(null)
            }}
          >
            <canvas ref={canvas} aria-label={title} className="notebookCanvas" />
            {dragBox && (
              <div
                className="notebookDragBox"
                style={{
                  left: `${dragBox[0] * 100}%`,
                  top: `${dragBox[1] * 100}%`,
                  width: `${(dragBox[2] - dragBox[0]) * 100}%`,
                  height: `${(dragBox[3] - dragBox[1]) * 100}%`,
                }}
              />
            )}
          </div>
        )}
      </div>
      {pendingBox && (
        <div className="notebookSelectionBar" role="group" aria-label="Selected region actions">
          <span>Selected region</span>
          {(['explain', 'check', 'scratch'] as RectAction[]).map((action) => (
            <button
              key={action}
              type="button"
              onClick={() => {
                onRectAction(action, pendingBox)
                setPendingBox(null)
              }}
            >
              {action[0].toUpperCase() + action.slice(1)}
            </button>
          ))}
          <button type="button" onClick={() => setPendingBox(null)}>
            Clear
          </button>
        </div>
      )}
      {showMarks && marks.length > 0 && !pendingBox && (
        <div className="notebookMarksList" aria-label="Page annotations">
          {marks.map((m, i) => (
            <button
              key={i}
              type="button"
              onMouseEnter={() => setHighlight(i)}
              onMouseLeave={() => setHighlight(-1)}
              onFocus={() => setHighlight(i)}
              onBlur={() => setHighlight(-1)}
              onClick={() => setHighlight(i)}
              style={{ color: MARK_COLORS[m.kind] }}
            >
              #{i + 1} {m.kind} — {m.text}
            </button>
          ))}
        </div>
      )}
      <p className="notebookViewerHint">
        Drag on the page to select a region, then Explain / Check / Scratch.
      </p>
    </div>
  )
}
